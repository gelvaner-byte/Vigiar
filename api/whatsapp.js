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
  assinaturaConfere, diagnosticarAssinatura, lerCorpoCru, lerWebhook, formatarTelefone, chaveTelefone,
  transcrever, descreverAnexo, checarNumero, configurado, VERIFY_TOKEN,
} from './_whatsapp.js'
import { analisarConversa, aplicarNaFicha } from './_crm_agente.js'

export const config = { api: { bodyParser: false } }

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

async function receber(req, res) {
  const cru = await lerCorpoCru(req)
  if (!assinaturaConfere(cru, req.headers['x-hub-signature-256'])) {
    const porque = diagnosticarAssinatura(cru, req.headers['x-hub-signature-256'])
    // Vai para os Runtime Logs da Vercel. Não imprime segredo nem conteúdo de conversa.
    console.warn('[whatsapp] entrega recusada:', porque)
    return res.status(401).json({ erro: 'assinatura inválida', porque })
  }

  let corpo
  try { corpo = JSON.parse(cru.toString('utf8')) } catch { return res.status(200).json({ ok: true }) }
  const novas = lerWebhook(corpo)
  if (!novas.length) return res.status(200).json({ ok: true, nada: true })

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

  // Responde já e cutuca o processamento numa chamada à parte: se a análise demorar, a
  // Meta não fica esperando (e, se esta cutucada falhar, o cron das 8h varre do mesmo jeito).
  res.status(200).json({ ok: true, recebidas: novas.length })
  cutucarProcessamento(req)
}

function cutucarProcessamento(req) {
  const base = process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : ''
  if (!base || !process.env.CRON_SECRET) return
  const parar = new AbortController()
  setTimeout(() => parar.abort(), 900)
  fetch(`${base}/api/whatsapp?acao=processar`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.CRON_SECRET}`, 'content-type': 'application/json' },
    body: '{}', signal: parar.signal,
  }).catch(() => {})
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

async function painel(req, res) {
  const jwt = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  if (!jwt) return res.status(401).json({ erro: 'Entre no sistema para ver o painel.' })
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

  return res.status(200).json({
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

const autorizadoInterno = (req) => {
  const s = process.env.CRON_SECRET
  if (s && (req.headers.authorization || '') === `Bearer ${s}`) return true
  return !s && !!(req.headers['x-vercel-cron'] || /vercel-cron/i.test(req.headers['user-agent'] || ''))
}

export default async function handler(req, res) {
  const acao = String(req.query?.acao || '')

  if (req.method === 'GET' && acao === 'painel') return painel(req, res)

  // A Meta confirma o webhook uma vez, batendo aqui com o token que você escolheu.
  if (req.method === 'GET') {
    const q = req.query || {}
    if (q['hub.mode'] === 'subscribe' && q['hub.verify_token'] === VERIFY_TOKEN() && VERIFY_TOKEN()) {
      return res.status(200).send(String(q['hub.challenge'] || ''))
    }
    return res.status(403).json({ erro: 'verificação recusada' })
  }

  if (req.method === 'POST' && acao === 'processar') {
    const jwt = (req.headers.authorization || '').replace(/^Bearer\s+/i, '')
    const interno = autorizadoInterno(req)
    // Ou é o cron/a própria rota, ou é alguém logado apertando "sincronizar agora".
    if (!interno && !jwt) return res.status(401).json({ erro: 'não autorizado' })
    try {
      const cab = interno ? auth() : auth({ jwt })
      const uid = await donoDoSistema(cab)
      return res.status(200).json(await processarPendentes({ cab, uid }))
    } catch (e) {
      return res.status(500).json({ erro: String(e.message || e) })
    }
  }

  if (req.method === 'POST') {
    try { return await receber(req, res) } catch (e) {
      // 200 de propósito: erro nosso não deve fazer a Meta reenviar em loop.
      if (!res.headersSent) res.status(200).json({ ok: false, erro: String(e.message || e) })
      return undefined
    }
  }

  return res.status(405).json({ erro: 'método não suportado' })
}
