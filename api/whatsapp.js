// Porta de entrada do WhatsApp oficial. Três usos na mesma rota, porque o plano da Vercel
// só deixa ter 12 funções:
//   GET  /api/whatsapp                  → verificação do webhook (a Meta chama uma vez)
//   POST /api/whatsapp                  → o webhook em si: guarda a mensagem e sai na frente
//   POST /api/whatsapp?acao=processar   → o agente lê as conversas pendentes (cron/interno)
//   GET  /api/whatsapp?acao=painel      → números do painel CRM Inteligente (app logado)
//
// Roda na nuvem. Não depende de computador ligado, navegador aberto nem usuário logado.
import { auth, donoDoSistema, lerColecao, gravar } from './prospect/_lib.js'
import {
  assinaturaConfere, diagnosticarAssinatura, lerWebhook, formatarTelefone, chaveTelefone,
  transcrever, descreverAnexo, checarNumero, configurado, VERIFY_TOKEN,
  ehHistorico, lerHistorico, ehAgenda, lerAgenda, pedirSincronizacao,
} from './_whatsapp.js'
import { analisarConversa, aplicarNaFicha } from './_crm_agente.js'

const agora = () => new Date().toISOString()
const MAX_POR_RODADA = 8          // conversas analisadas por chamada, para caber no tempo
const MAX_MSG_GUARDADAS = 120     // histórico por conversa

/* ===== estado da ligação ===== */

async function lerEstado(cab) {
  const r = await fetch(
    `${process.env.VITE_SUPABASE_URL}/rest/v1/orc_registros?colecao=eq.config&id=eq.whatsapp&select=dados`,
    { headers: cab },
  )
  if (!r.ok) return {}
  return (await r.json())?.[0]?.dados || {}
}
const gravarEstado = (cab, uid, estado) =>
  gravar('config', [{ id: 'whatsapp', ...estado }], cab, uid).catch(() => {})

/* ===== 1. webhook ===== */

async function receber(request) {
  // request.arrayBuffer() devolve os bytes exatos que a Meta assinou. O helper req.body
  // da Vercel já vem parseado, e reserializar nunca reproduz os mesmos bytes.
  const cru = Buffer.from(await request.arrayBuffer())
  const cabecalho = request.headers.get('x-hub-signature-256')
  if (!assinaturaConfere(cru, cabecalho)) {
    const porque = diagnosticarAssinatura(cru, cabecalho)
    // Vai para os Runtime Logs da Vercel. Não imprime segredo nem conteúdo de conversa.
    console.warn('[whatsapp] entrega recusada:', porque)
    return Response.json({ erro: 'assinatura inválida', porque }, { status: 401 })
  }

  let corpo
  try { corpo = JSON.parse(cru.toString('utf8')) } catch { return Response.json({ ok: true }) }

  const campos = (corpo?.entry || []).flatMap((e) => (e.changes || []).map((c) => c.field))
  // O histórico da coexistência tem caminho próprio: vem em volume e é disparo único.
  if (campos.some(ehHistorico)) return receberHistorico(corpo)
  if (campos.some(ehAgenda)) return receberAgenda(corpo)

  const novas = lerWebhook(corpo)
  if (!novas.length) return Response.json({ ok: true, nada: true })

  const cab = auth()
  const uid = await donoDoSistema(cab)

  // Áudio vira texto aqui, porque depois do webhook a mídia expira na Meta.
  for (const m of novas) {
    if (m.tipo === 'audio' && m.midia) {
      const t = await transcrever(m.midia.id)
      m.texto = t.texto ? `(áudio) ${t.texto}` : `(áudio não transcrito: ${t.erro})`
      m.transcrito = !!t.texto
    } else if (!m.texto) {
      m.texto = descreverAnexo(m)
    }
  }

  // O id da mensagem é a chave: se a Meta reenviar o mesmo webhook, grava por cima.
  await gravar('wa_mensagens', novas.map((m) => ({
    id: m.id, telefone: m.telefone, chave: chaveTelefone(m.telefone), nomePerfil: m.nomePerfil,
    daEmpresa: m.daEmpresa, tipo: m.tipo, texto: m.texto, em: m.em, processada: false,
  })), cab, uid)

  // Marca quem precisa ser relido pelo agente.
  const porTelefone = new Map()
  novas.forEach((m) => porTelefone.set(m.telefone, m))
  const conversas = [...porTelefone.values()].map((m) => ({
    id: chaveTelefone(m.telefone), telefone: m.telefone,
    nomePerfil: m.nomePerfil || '', ultimaEm: m.em, pendente: true,
  }))
  await gravar('wa_conversas', conversas, cab, uid)

  const estado = await lerEstado(cab)
  await gravarEstado(cab, uid, {
    ...estado,
    ultimoWebhookEm: agora(),
    recebidas: (estado.recebidas || 0) + novas.length,
    ultimoErro: '',
  })

  // Cutuca o processamento numa chamada à parte e desiste de esperar em 900ms: a análise
  // segue rodando lá, e a Meta recebe a resposta rápido. Se a cutucada falhar, o cron das
  // 8h varre a fila do mesmo jeito — nada se perde.
  await cutucarProcessamento()
  return Response.json({ ok: true, recebidas: novas.length })
}

/* ===== 1b. o histórico da coexistência =====
   Disparo único, no momento em que o número é conectado: a Meta manda até 180 dias de
   conversa, possivelmente milhares de mensagens num só webhook. A regra da própria Meta
   é "capture primeiro, processe depois" — então aqui não há transcrição, não há chamada
   de modelo e não há cutucada no agente. Só guarda e marca para o agente ler com calma. */

const LOTE_GRAVACAO = 400

async function emLotes(colecao, itens, cab, uid) {
  for (let i = 0; i < itens.length; i += LOTE_GRAVACAO) {
    await gravar(colecao, itens.slice(i, i + LOTE_GRAVACAO), cab, uid)
  }
}

async function receberHistorico(corpo) {
  const { mensagens, progresso, erros } = lerHistorico(corpo)
  const cab = auth()
  const uid = await donoDoSistema(cab)
  const estado = await lerEstado(cab)

  if (erros.length) {
    // O caso mais comum: a empresa recusou compartilhar o histórico no celular.
    console.warn('[whatsapp] histórico recusado pela Meta:', erros.join(' | '))
    await gravarEstado(cab, uid, { ...estado, historicoErro: erros.join(' | '), historicoEm: agora() })
    return Response.json({ ok: true, historico: true, erros })
  }

  if (mensagens.length) {
    await emLotes('wa_mensagens', mensagens.map((m) => ({
      id: m.id, telefone: m.telefone, chave: chaveTelefone(m.telefone), nomePerfil: m.nomePerfil,
      daEmpresa: m.daEmpresa, tipo: m.tipo, texto: m.texto, em: m.em,
      processada: false, doHistorico: true,
    })), cab, uid)

    // A agenda pode ter chegado antes ou depois: a ordem não é garantida. Se já houver
    // nome guardado, a conversa nasce com ele; senão receberAgenda batiza depois.
    const nomes = new Map(
      (await lerColecao('wa_contatos', cab, { limite: 4000 }))
        .filter((c) => c.nome && !c.removido)
        .map((c) => [String(c.id), c.nome]),
    )

    // Uma conversa por telefone, guardando a mensagem mais recente de cada.
    const porTelefone = new Map()
    for (const m of mensagens) {
      const k = chaveTelefone(m.telefone)
      const atual = porTelefone.get(k)
      if (!atual || m.em > atual.ultimaEm) {
        porTelefone.set(k, { id: k, telefone: m.telefone, nomePerfil: nomes.get(k) || m.nomePerfil || '', ultimaEm: m.em, pendente: true, doHistorico: true })
      }
    }
    await emLotes('wa_conversas', [...porTelefone.values()], cab, uid)
  }

  const porcento = progresso?.porcento ?? estado.historicoPorcento ?? 0
  await gravarEstado(cab, uid, {
    ...estado,
    historicoEm: agora(),
    historicoPorcento: Math.max(porcento, estado.historicoPorcento || 0),
    historicoFase: progresso?.fase ?? estado.historicoFase ?? null,
    historicoMensagens: (estado.historicoMensagens || 0) + mensagens.length,
    historicoErro: '',
  })

  return Response.json({ ok: true, historico: true, guardadas: mensagens.length, progresso })
}

/* ===== 1c. a agenda de contatos =====
   Chega junto com o histórico e depois a cada mudança no celular. Serve para a conversa
   ter nome e não só telefone. Nome de contato não decide nada sozinho: é só rótulo. */

async function receberAgenda(corpo) {
  const contatos = lerAgenda(corpo)
  if (!contatos.length) return Response.json({ ok: true, agenda: true, nada: true })

  const cab = auth()
  const uid = await donoDoSistema(cab)

  await emLotes('wa_contatos', contatos.map((c) => ({
    id: chaveTelefone(c.telefone), telefone: c.telefone, nome: c.nome, removido: c.removido,
  })), cab, uid)

  // Dá nome às conversas que já estavam guardadas sem ele.
  const porChave = new Map(contatos.filter((c) => c.nome && !c.removido).map((c) => [chaveTelefone(c.telefone), c.nome]))
  if (porChave.size) {
    const conversas = await lerColecao('wa_conversas', cab)
    const batizar = conversas
      .filter((v) => !v.nomePerfil && porChave.has(String(v.id)))
      .map((v) => ({ ...v, nomePerfil: porChave.get(String(v.id)) }))
    if (batizar.length) await emLotes('wa_conversas', batizar, cab, uid)
  }

  return Response.json({ ok: true, agenda: true, contatos: contatos.length })
}

async function cutucarProcessamento() {
  const base = process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : ''
  if (!base || !process.env.CRON_SECRET) return
  const parar = new AbortController()
  const relogio = setTimeout(() => parar.abort(), 900)
  await fetch(`${base}/api/whatsapp?acao=processar`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.CRON_SECRET}`, 'content-type': 'application/json' },
    body: '{}', signal: parar.signal,
  }).catch(() => {})
  clearTimeout(relogio)
}

/* ===== 2. o agente lendo as conversas ===== */

export async function processarPendentes({ cab, uid, limite = MAX_POR_RODADA }) {
  const inicio = Date.now()
  const conversas = (await lerColecao('wa_conversas', cab)).filter((c) => c.pendente)
  if (!conversas.length) return { analisadas: 0, novos: 0, atualizados: 0, revisoes: 0, falhas: [] }

  const [mensagens, clientes, revisoesAtuais] = await Promise.all([
    lerColecao('wa_mensagens', cab, { limite: 4000 }),
    lerColecao('clientes', cab),
    lerColecao('revisoes', cab),
  ])

  const porChave = new Map()
  for (const m of mensagens) {
    const k = m.chave || chaveTelefone(m.telefone)
    if (!porChave.has(k)) porChave.set(k, [])
    porChave.get(k).push(m)
  }
  // Um cliente é achado pelos 8 últimos dígitos, que é o que sobrevive ao 9 e ao +55.
  const clientePorChave = new Map()
  for (const c of clientes) {
    for (const t of [c.telefone, c.telefone2, ...(c.contatos || []).map((k) => k.telefone)]) {
      const k = chaveTelefone(t)
      if (k && !clientePorChave.has(k)) clientePorChave.set(k, c)
    }
  }

  const fila = conversas.sort((a, b) => String(b.ultimaEm).localeCompare(String(a.ultimaEm))).slice(0, limite)
  const fichas = []; const revisoes = []; const feitas = []; const falhas = []
  let novos = 0; let atualizados = 0

  for (const conv of fila) {
    if (Date.now() - inicio > 240000) break   // deixa margem antes do limite da função
    const msgs = (porChave.get(conv.id) || []).sort((a, b) => String(a.em).localeCompare(String(b.em)))
    if (!msgs.length) { feitas.push({ ...conv, pendente: false }); continue }
    try {
      const existente = clientePorChave.get(conv.id) || null
      const analise = await analisarConversa({
        telefone: formatarTelefone(conv.telefone),
        nomePerfil: conv.nomePerfil,
        mensagens: msgs,
        fichaAtual: existente,
      })
      const r = aplicarNaFicha({
        cliente: existente, analise, telefone: formatarTelefone(conv.telefone), agora: agora(),
      })
      fichas.push(r.ficha)
      revisoes.push(...r.revisoes)
      existente ? (atualizados += 1) : (novos += 1)
      feitas.push({
        ...conv, pendente: false, analisadaEm: agora(), clienteId: r.ficha.id,
        etapa: r.ficha.funil, resumo: analise.resumo, urgencia: analise.urgencia,
        mensagens: msgs.length,
      })
    } catch (e) {
      // Falhou: fica pendente e o próximo passe tenta de novo.
      falhas.push({ telefone: conv.telefone, erro: String(e.message || e) })
      feitas.push({ ...conv, ultimaFalha: String(e.message || e), falhaEm: agora() })
    }
  }

  if (fichas.length) await gravar('clientes', fichas, cab, uid)
  // Revisão que já existe e já foi resolvida não volta a abrir sozinha.
  const jaResolvidas = new Set(revisoesAtuais.filter((r) => r.situacao !== 'aberta').map((r) => r.id))
  const novasRevisoes = revisoes.filter((r) => !jaResolvidas.has(r.id))
  if (novasRevisoes.length) await gravar('revisoes', novasRevisoes, cab, uid)
  if (feitas.length) await gravar('wa_conversas', feitas, cab, uid)

  const marcadas = fila.flatMap((c) => (porChave.get(c.id) || []).filter((m) => !m.processada))
  if (marcadas.length) await gravar('wa_mensagens', marcadas.map((m) => ({ ...m, processada: true })), cab, uid)

  const estado = await lerEstado(cab)
  await gravarEstado(cab, uid, {
    ...estado,
    ultimaAnaliseEm: agora(),
    analisadas: (estado.analisadas || 0) + fila.length - falhas.length,
    criados: (estado.criados || 0) + novos,
    atualizados: (estado.atualizados || 0) + atualizados,
    falhas: falhas.length,
    ultimoErro: falhas[0]?.erro || '',
  })

  return { analisadas: fila.length, novos, atualizados, revisoes: novasRevisoes.length, falhas, restam: conversas.length - fila.length }
}

/* ===== 3. painel ===== */

async function painel(request) {
  const jwt = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
  if (!jwt) return Response.json({ erro: 'Entre no sistema para ver o painel.' }, { status: 401 })
  const cab = auth({ jwt })

  const [estado, conversas, revisoes, clientes, relatorios] = await Promise.all([
    lerEstado(cab),
    lerColecao('wa_conversas', cab),
    lerColecao('revisoes', cab),
    lerColecao('clientes', cab),
    lerColecao('relatorios', cab, { limite: 30 }),
  ])
  const numero = await checarNumero()
  const doAgente = clientes.filter((c) => c.doWhatsAppOficial)

  return Response.json({
    conexao: { configurado: configurado(), ...numero },
    agente: {
      ultimoWebhookEm: estado.ultimoWebhookEm || null,
      ultimaAnaliseEm: estado.ultimaAnaliseEm || null,
      recebidas: estado.recebidas || 0,
      analisadas: estado.analisadas || 0,
      criados: estado.criados || 0,
      atualizados: estado.atualizados || 0,
      falhas: estado.falhas || 0,
      ultimoErro: estado.ultimoErro || '',
    },
    historico: {
      pedidaEm: estado.importacaoPedidaEm || null,
      em: estado.historicoEm || null,
      porcento: estado.historicoPorcento || 0,
      fase: estado.historicoFase ?? null,
      mensagens: estado.historicoMensagens || 0,
      erro: estado.historicoErro || '',
    },
    fila: conversas.filter((c) => c.pendente).length,
    urgentes: doAgente.filter((c) => c.urgencia === 'urgente' || c.urgencia === 'alta').length,
    aguardandoResposta: doAgente.filter((c) => ['orcamento_enviado', 'aguardando_aprovacao'].includes(c.funil)).length,
    emNegociacao: doAgente.filter((c) => c.funil === 'negociacao').length,
    orcamentoPendente: doAgente.filter((c) => ['orcamento_elaboracao', 'visita_realizada'].includes(c.funil)).length,
    revisoes: revisoes.filter((r) => r.situacao === 'aberta'),
    relatorios: relatorios.sort((a, b) => String(b.id).localeCompare(String(a.id))).slice(0, 10),
  })
}

/* ===== porta ===== */

// Formato Web (Request → Response), e não (req, res), por um motivo específico: só assim
// dá para ler os bytes crus do corpo. O helper req.body da Vercel entrega o JSON já
// convertido, e a Meta assina os bytes originais — reserializar quebra toda verificação.
const autorizadoInterno = (request) => {
  const s = process.env.CRON_SECRET
  const h = request.headers
  if (s && (h.get('authorization') || '') === `Bearer ${s}`) return true
  return !s && !!(h.get('x-vercel-cron') || /vercel-cron/i.test(h.get('user-agent') || ''))
}

export async function GET(request) {
  const q = new URL(request.url).searchParams

  if (q.get('acao') === 'painel') {
    try { return await painel(request) } catch (e) {
      return Response.json({ erro: String(e.message || e) }, { status: 500 })
    }
  }

  // A Meta confirma o webhook uma vez, batendo aqui com o token que você escolheu.
  if (q.get('hub.mode') === 'subscribe' && VERIFY_TOKEN() && q.get('hub.verify_token') === VERIFY_TOKEN()) {
    return new Response(String(q.get('hub.challenge') || ''), {
      status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  }
  return Response.json({ erro: 'verificação recusada' }, { status: 403 })
}

export async function POST(request) {
  const q = new URL(request.url).searchParams

  // Tiro único e janela de 24h: só sai por ação de quem está logado, nunca sozinho.
  if (q.get('acao') === 'importar') {
    const jwt = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    if (!jwt) return Response.json({ erro: 'Entre no sistema para importar.' }, { status: 401 })
    try {
      const cab = auth({ jwt })
      const uid = await donoDoSistema(cab)
      const estado = await lerEstado(cab)
      if (estado.importacaoPedidaEm) {
        return Response.json({
          erro: 'A importação já foi pedida uma vez, em ' + estado.importacaoPedidaEm
            + '. A Meta não aceita repetir: só desconectando o número e refazendo o cadastro.',
        }, { status: 409 })
      }
      // Contatos primeiro, para o histórico já nascer com nome.
      const agendaPedido = await pedirSincronizacao('smb_app_state_sync')
      const historicoPedido = await pedirSincronizacao('history')
      await gravarEstado(cab, uid, {
        ...estado,
        importacaoPedidaEm: agora(),
        importacaoAgenda: agendaPedido.ok ? agendaPedido.pedido : `falhou: ${agendaPedido.erro}`,
        importacaoHistorico: historicoPedido.ok ? historicoPedido.pedido : `falhou: ${historicoPedido.erro}`,
      })
      return Response.json({ agenda: agendaPedido, historico: historicoPedido })
    } catch (e) {
      return Response.json({ erro: String(e.message || e) }, { status: 500 })
    }
  }

  if (q.get('acao') === 'processar') {
    const jwt = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
    const interno = autorizadoInterno(request)
    // Ou é o cron/a própria rota, ou é alguém logado apertando "sincronizar agora".
    if (!interno && !jwt) return Response.json({ erro: 'não autorizado' }, { status: 401 })
    try {
      const cab = interno ? auth() : auth({ jwt })
      const uid = await donoDoSistema(cab)
      return Response.json(await processarPendentes({ cab, uid }))
    } catch (e) {
      return Response.json({ erro: String(e.message || e) }, { status: 500 })
    }
  }

  try { return await receber(request) } catch (e) {
    // 200 de propósito: erro nosso não deve fazer a Meta reenviar em loop para sempre.
    return Response.json({ ok: false, erro: String(e.message || e) })
  }
}
