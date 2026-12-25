// FINANCEIRO — a única porta do módulo. Tudo entra por ?acao=.
//
// Está tudo num endereço só porque o plano da Vercel tem teto de 12 funções e o projeto
// já estava no teto. Não é gosto: é o limite da hospedagem.
//
// QUEM PODE O QUÊ (conferido aqui, no servidor, em toda chamada):
//   dono       → tudo
//   escritório → só ?acao=interpretar, ?acao=confirmar e ?acao=meus
//   técnico    → nada
// A tela não decide nada disso. Quem não é dono não recebe o número, nem para esconder.

import {
  identificar, exigirDono, exigirLancador, cabDoDono, cabDeServico,
  lerConfigFin, gravarConfigFin, auditar, lerTudo, COLECOES,
  num, cent, hojeBR, idDe, montarParcelas, possivelDuplicata, situacaoParcela, saldoParcela,
  PAPEIS,
} from './_fin.js'
import { montarPainel, projetar, alertas, montarEstoque, aReceber, aPagar } from './_fin_painel.js'
import { interpretar } from './_fin_agente.js'
import {
  configurado as blingConfigurado, urlDeAutorizacao, trocarCodigo, desconectar,
  lerEstado as lerBling, gravarEstado as gravarBling, resumoPublico,
} from './_bling.js'
import { sincronizar } from './_bling_sync.js'
import { gravar, lerColecao, donoDoSistema } from './prospect/_lib.js'

const jwtDa = (req) => {
  const a = req.headers.authorization || ''
  if (a.startsWith('Bearer ')) return a.slice(7)
  return String(req.query?.token || '')
}

const erro = (res, status, mensagem) => res.status(status).json({ erro: mensagem })

/* ===== estado do OAuth: assinado, para a volta da Bling ser conferível ===== */

import { createHmac, timingSafeEqual } from 'node:crypto'

const segredoEstado = () => process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.BLING_CLIENT_SECRET || 'vigiar'

function criarEstado(dados) {
  const corpo = Buffer.from(JSON.stringify({ ...dados, em: Date.now() })).toString('base64url')
  const assinatura = createHmac('sha256', segredoEstado()).update(corpo).digest('base64url')
  return `${corpo}.${assinatura}`
}

function lerEstadoOAuth(state) {
  const [corpo, assinatura] = String(state || '').split('.')
  if (!corpo || !assinatura) return null
  const esperada = createHmac('sha256', segredoEstado()).update(corpo).digest('base64url')
  const a = Buffer.from(assinatura)
  const b = Buffer.from(esperada)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  try {
    const d = JSON.parse(Buffer.from(corpo, 'base64url').toString())
    // 15 minutos: tempo de sobra para autorizar, curto para reaproveitar.
    if (Date.now() - Number(d.em || 0) > 15 * 60 * 1000) return null
    return d
  } catch {
    return null
  }
}

/* =========================== GET =========================== */

async function get(req, res) {
  const acao = String(req.query.acao || '')

  /* --- volta da Bling (o link de redirecionamento aponta para /api/financeiro) --- */
  if (req.query.code || req.query.state) {
    const estado = lerEstadoOAuth(req.query.state)
    if (!estado) return res.status(400).send('Pedido de autorização inválido ou vencido. Tente conectar de novo pelo painel.')
    if (req.query.error) {
      return res.status(400).send(`A Bling recusou a autorização: ${req.query.error_description || req.query.error}`)
    }
    try {
      const cab = cabDeServico()
      const uid = estado.userId || await donoDoSistema(cab)
      await trocarCodigo({ cab, uid, codigo: String(req.query.code), quem: estado.email })
      await auditar(cab, uid, { o: 'conectou', quem: { email: estado.email, papel: 'dono' }, alvo: 'bling', detalhe: 'integração autorizada' })
      res.setHeader('content-type', 'text/html; charset=utf-8')
      return res.status(200).send(`<!doctype html><meta charset="utf-8">
<title>Bling conectada</title>
<body style="font-family:system-ui;background:#0b1118;color:#e6eef8;display:grid;place-items:center;height:100vh;margin:0;text-align:center">
<div><h1 style="color:#58d68d">Bling conectada</h1>
<p>Pode fechar esta aba e voltar ao painel Financeiro.</p>
<p style="opacity:.6;font-size:13px">A primeira sincronização pode levar alguns minutos.</p></div>`)
    } catch (e) {
      console.error('[financeiro] callback bling', e)
      return res.status(502).send(`Não consegui concluir a conexão com a Bling: ${e.message}`)
    }
  }

  const jwt = jwtDa(req)
  const quem = await identificar(jwt)
  if (!quem) return erro(res, 401, 'Entre no sistema.')

  /* --- começar a conexão: manda o dono para a tela de autorização da Bling --- */
  if (acao === 'conectar') {
    try { exigirDono(quem) } catch (e) { return res.status(e.status || 403).send(e.message) }
    if (!blingConfigurado()) {
      return res.status(503).send('Integração não configurada: faltam BLING_CLIENT_ID e BLING_CLIENT_SECRET na Vercel.')
    }
    const state = criarEstado({ userId: quem.id, email: quem.email })
    res.writeHead(302, { Location: urlDeAutorizacao(state) })
    return res.end()
  }

  /* --- o que a funcionária pode ver: SÓ os lançamentos dela --- */
  if (acao === 'meus') {
    try { exigirLancador(quem) } catch (e) { return erro(res, e.status || 403, e.message) }
    try {
      const cab = cabDeServico()
      const [despesas, compras] = await Promise.all([
        lerColecao(COLECOES.despesas, cab, { limite: 4000 }),
        lerColecao(COLECOES.fornecedores, cab, { limite: 3000 }),
      ])
      const meu = (x) => quem.papel === PAPEIS.DONO || String(x.lancadoPor || '').toLowerCase() === quem.email
      const recorta = (x, tipo) => ({
        id: x.id, tipo,
        descricao: x.descricao || x.fornecedor || '',
        categoriaNome: x.categoriaNome || '',
        valor: cent(x.valor ?? x.total),
        data: x.data || x.dataCompra || null,
        parcelas: (x.parcelas || []).length || 1,
        situacao: x.situacao || (x.parcelas?.length ? 'parcelado' : 'a_pagar'),
        lancadoEm: x.lancadoEm || null,
        cancelada: !!x.cancelada,
      })
      const lista = [
        ...despesas.filter(meu).map((x) => recorta(x, 'despesa')),
        ...compras.filter(meu).map((x) => recorta(x, 'fornecedor')),
      ].sort((a, b) => String(b.lancadoEm || '').localeCompare(String(a.lancadoEm || '')))
      return res.status(200).json({
        papel: quem.papel, quem: quem.nome || quem.email,
        lancamentos: lista.slice(0, 60),
        // Nenhum total da empresa vai junto. Só a conta do que esta pessoa lançou hoje.
        meuDia: cent(lista.filter((l) => l.data === hojeBR() && !l.cancelada).reduce((s, l) => s + l.valor, 0)),
      })
    } catch (e) {
      console.error('[financeiro] meus', e)
      return erro(res, 502, String(e.message || e))
    }
  }

  /* --- daqui para baixo: só o dono --- */
  try { exigirDono(quem) } catch (e) { return erro(res, e.status || 403, e.message) }

  const cab = cabDoDono(jwt)
  try {
    if (acao === 'painel' || acao === '') {
      const dados = await lerTudo(cab)
      const hoje = String(req.query.hoje || hojeBR())
      const painel = montarPainel(dados, {
        hoje,
        origem: String(req.query.origem || 'todas'),
        categoria: String(req.query.categoria || ''),
        de: req.query.de ? String(req.query.de) : undefined,
        ate: req.query.ate ? String(req.query.ate) : undefined,
      })
      const projecao = projetar(dados, { hoje })
      const bling = resumoPublico(await lerBling(cab))
      return res.status(200).json({
        ...painel,
        projecao,
        alertas: alertas(dados, projecao, { hoje, cfg: dados.cfg }),
        bling,
        cfg: {
          categorias: dados.cfg.categorias,
          alertas: dados.cfg.alertas,
          // Consumo da IA: contagem de tokens por mês, nunca a chave nem o conteúdo.
          custoIA: dados.cfg.custoIA || {},
        },
        canais: dados.canais.map((c) => ({ id: c.blingId, descricao: c.descricao, tipo: c.tipo, origem: c.origem })),
        iaConfigurada: !!process.env.ANTHROPIC_API_KEY,
        lidoEm: new Date().toISOString(),
      })
    }

    if (acao === 'estoque') {
      const dados = await lerTudo(cab)
      return res.status(200).json({
        ...montarEstoque(dados, { cfg: dados.cfg }),
        bling: resumoPublico(await lerBling(cab)),
      })
    }

    if (acao === 'projecao') {
      const dados = await lerTudo(cab)
      return res.status(200).json({ meses: projetar(dados, { hoje: String(req.query.hoje || hojeBR()), meses: Number(req.query.meses) || 12 }) })
    }

    if (acao === 'listas') {
      const dados = await lerTudo(cab)
      const hoje = String(req.query.hoje || hojeBR())
      const tipo = String(req.query.tipo || 'receber')
      if (tipo === 'receber') return res.status(200).json({ linhas: aReceber(dados.receber, dados.blingReceber, hoje), contas: dados.receber })
      if (tipo === 'pagar') return res.status(200).json({ linhas: aPagar(dados.despesas, dados.fornecedores, dados.blingPagar, hoje), despesas: dados.despesas, fornecedores: dados.fornecedores })
      if (tipo === 'pedidos') {
        const origem = String(req.query.origem || '')
        const lista = dados.pedidos
          .filter((p) => !origem || p.origem === origem)
          .sort((a, b) => String(b.data || '').localeCompare(String(a.data || '')))
        return res.status(200).json({ pedidos: lista.slice(0, 800), total: lista.length })
      }
      if (tipo === 'auditoria') {
        const aud = await lerColecao(COLECOES.auditoria, cab, { limite: 500 })
        return res.status(200).json({ linhas: aud.sort((a, b) => String(b.em).localeCompare(String(a.em))).slice(0, 300) })
      }
      return erro(res, 400, `Lista desconhecida: ${tipo}`)
    }

    return erro(res, 400, `Ação desconhecida: ${acao}`)
  } catch (e) {
    console.error('[financeiro] get', acao, e)
    return erro(res, 502, String(e.message || e))
  }
}

/* =========================== POST =========================== */

async function post(req, res) {
  const acao = String(req.query.acao || '')
  const jwt = jwtDa(req)
  const quem = await identificar(jwt)
  if (!quem) return erro(res, 401, 'Entre no sistema.')

  const corpo = req.body || {}

  /* --- Tron Financeiro: interpretar (escritório e dono) --- */
  if (acao === 'interpretar') {
    try { exigirLancador(quem) } catch (e) { return erro(res, e.status || 403, e.message) }
    if (!process.env.ANTHROPIC_API_KEY) return erro(res, 503, 'Falta ANTHROPIC_API_KEY na Vercel.')
    try {
      const cab = cabDeServico()
      const cfg = await lerConfigFin(cab)
      const r = await interpretar({
        cab, quem,
        texto: String(corpo.texto || ''),
        imagens: Array.isArray(corpo.imagens) ? corpo.imagens : [],
        historico: Array.isArray(corpo.historico) ? corpo.historico : [],
        categorias: cfg.categorias,
        politicas: corpo.politicas ? String(corpo.politicas).slice(0, 1200) : '',
      })
      // Custo da IA: fica registrado para você acompanhar.
      if (r.uso) await registrarCusto(cab, await donoDoSistema(cab), r.uso, r.modelo)
      return res.status(200).json(r)
    } catch (e) {
      console.error('[financeiro] interpretar', e)
      return erro(res, e.status || 502, String(e.message || e))
    }
  }

  /* --- confirmar o lançamento proposto (escritório e dono) ---
     A proposta volta da tela, mas NADA aqui confia nela: valor, data e parcelas são
     reconferidos, e a pessoa que grava é a do token, nunca a que veio no corpo. */
  if (acao === 'confirmar') {
    try { exigirLancador(quem) } catch (e) { return erro(res, e.status || 403, e.message) }
    try {
      const cab = cabDeServico()
      const uid = await donoDoSistema(cab)
      const cfg = await lerConfigFin(cab)
      const r = await confirmarLancamento({ cab, uid, quem, corpo, cfg })
      return res.status(r.status || 200).json(r.corpo)
    } catch (e) {
      console.error('[financeiro] confirmar', e)
      return erro(res, e.status || 502, String(e.message || e))
    }
  }

  /* --- daqui para baixo: só o dono --- */
  try { exigirDono(quem) } catch (e) { return erro(res, e.status || 403, e.message) }

  const cab = cabDoDono(jwt)

  try {
    if (acao === 'sincronizar') {
      const r = await sincronizar({ cab, uid: quem.id, motivo: `manual (${quem.email})`, soEstoque: !!corpo.soEstoque })
      await auditar(cab, quem.id, { o: 'sincronizou', quem, alvo: 'bling', detalhe: `${r.pedidos} pedidos, ${r.produtos} produtos` })
      return res.status(200).json({ relatorio: r, bling: resumoPublico(await lerBling(cab)) })
    }

    if (acao === 'desconectar') {
      await desconectar({ cab, uid: quem.id, quem: quem.email })
      await auditar(cab, quem.id, { o: 'desconectou', quem, alvo: 'bling' })
      return res.status(200).json({ ok: true, bling: resumoPublico(await lerBling(cab)) })
    }

    if (acao === 'config') {
      const atual = await lerConfigFin(cab)
      const nova = {
        ...atual,
        ...(corpo.categorias ? { categorias: sanearCategorias(corpo.categorias) } : {}),
        ...(corpo.alertas ? { alertas: { ...atual.alertas, ...corpo.alertas } } : {}),
      }
      await gravarConfigFin(cab, quem.id, nova)
      // Classificação manual de canal de venda mora com o estado da Bling.
      if (corpo.canaisManuais) {
        const bl = await lerBling(cab)
        await gravarBling(cab, quem.id, { ...bl, canaisManuais: { ...(bl.canaisManuais || {}), ...corpo.canaisManuais } })
      }
      await auditar(cab, quem.id, { o: 'alterou', quem, alvo: 'config/financeiro', detalhe: Object.keys(corpo).join(', ') })
      return res.status(200).json({ ok: true, cfg: nova })
    }

    if (acao === 'salvar') {
      const r = await salvarRegistro({ cab, uid: quem.id, quem, corpo, cfg: await lerConfigFin(cab) })
      return res.status(r.status || 200).json(r.corpo)
    }

    if (acao === 'baixar') {
      const r = await darBaixa({ cab, uid: quem.id, quem, corpo })
      return res.status(r.status || 200).json(r.corpo)
    }

    if (acao === 'cancelar') {
      const { tipo, id, motivo } = corpo
      const colecao = tipo === 'despesa' ? COLECOES.despesas
        : tipo === 'fornecedor' ? COLECOES.fornecedores
          : tipo === 'receber' ? COLECOES.receber : null
      if (!colecao || !id) return erro(res, 400, 'Diga o tipo e o id do lançamento.')
      const todos = await lerColecao(colecao, cab, { limite: 6000 })
      const alvo = todos.find((x) => x.id === id)
      if (!alvo) return erro(res, 404, 'Lançamento não encontrado.')
      // Nunca apaga: marca como cancelado e guarda quem cancelou e por quê.
      const novo = {
        ...alvo, cancelada: true, canceladaEm: new Date().toISOString(),
        canceladaPor: quem.email, motivoCancelamento: String(motivo || '').slice(0, 300),
      }
      await gravar(colecao, [novo], cab, quem.id)
      await auditar(cab, quem.id, { o: 'cancelou', quem, alvo: `${tipo}/${id}`, antes: alvo, depois: novo, detalhe: motivo || '' })
      return res.status(200).json({ ok: true, registro: novo })
    }

    return erro(res, 400, `Ação desconhecida: ${acao}`)
  } catch (e) {
    console.error('[financeiro] post', acao, e)
    return erro(res, e.status || 502, String(e.message || e))
  }
}

/* ===== gravação do que o agente propôs ===== */

async function confirmarLancamento({ cab, uid, quem, corpo, cfg }) {
  const { tipo, registro, aceitarDuplicata } = corpo
  if (!tipo || !registro) return { status: 400, corpo: { erro: 'Proposta vazia.' } }

  // A pessoa que grava é SEMPRE a do token. Se a tela mandou outra, é descartada.
  const comAutor = {
    ...registro,
    lancadoPor: quem.email,
    lancadoPorNome: quem.nome || quem.email,
    lancadoEm: new Date().toISOString(),
    confirmadoEm: new Date().toISOString(),
    origem: 'tron_financeiro',
  }

  if (tipo === 'despesa') {
    const valor = cent(comAutor.valor)
    if (!(valor > 0)) return { status: 400, corpo: { erro: 'Valor inválido.' } }
    if (!cfg.categorias.some((c) => c.id === comAutor.categoria)) {
      return { status: 400, corpo: { erro: `Categoria "${comAutor.categoria}" não existe.` } }
    }
    const existentes = await lerColecao(COLECOES.despesas, cab, { limite: 4000 })
    const dup = possivelDuplicata(comAutor, existentes)
    if (dup && !aceitarDuplicata) {
      return { status: 409, corpo: { erro: 'duplicata', duplicata: { id: dup.id, descricao: dup.descricao, valor: cent(dup.valor), data: dup.data, lancadoPor: dup.lancadoPorNome || dup.lancadoPor } } }
    }
    const novo = { ...comAutor, id: comAutor.id || idDe('fd'), valor }
    await gravar(COLECOES.despesas, [novo], cab, uid)
    await auditar(cab, uid, { o: 'criou', quem, alvo: `despesa/${novo.id}`, depois: novo, detalhe: `${novo.descricao} R$ ${valor.toFixed(2)}` })
    return { corpo: { ok: true, tipo, registro: novo, mensagem: resumoDespesa(novo) } }
  }

  if (tipo === 'fornecedor') {
    const total = cent(comAutor.total)
    const parcelas = (comAutor.parcelas || []).map((p) => ({ ...p, valor: cent(p.valor), pago: cent(p.pago || 0) }))
    if (!(total > 0) || !parcelas.length) return { status: 400, corpo: { erro: 'Compra sem valor ou sem parcelas.' } }
    const somaP = cent(parcelas.reduce((s, p) => s + p.valor, 0))
    if (Math.abs(somaP - total) > 0.01) {
      return { status: 400, corpo: { erro: `As parcelas somam R$ ${somaP.toFixed(2)} e o total é R$ ${total.toFixed(2)}.` } }
    }
    if (parcelas.some((p) => !p.vencimento)) return { status: 400, corpo: { erro: 'Tem parcela sem data de vencimento.' } }
    const existentes = await lerColecao(COLECOES.fornecedores, cab, { limite: 3000 })
    const dup = possivelDuplicata(comAutor, existentes)
    if (dup && !aceitarDuplicata) {
      return { status: 409, corpo: { erro: 'duplicata', duplicata: { id: dup.id, descricao: dup.fornecedor, valor: cent(dup.total), data: dup.dataCompra, lancadoPor: dup.lancadoPorNome || dup.lancadoPor } } }
    }
    const novo = { ...comAutor, id: comAutor.id || idDe('ff'), total, parcelas }
    await gravar(COLECOES.fornecedores, [novo], cab, uid)
    await auditar(cab, uid, { o: 'criou', quem, alvo: `fornecedor/${novo.id}`, depois: novo, detalhe: `${novo.fornecedor} R$ ${total.toFixed(2)} em ${parcelas.length}x` })
    return { corpo: { ok: true, tipo, registro: novo, mensagem: resumoCompra(novo) } }
  }

  if (tipo === 'recebimento') {
    const valor = cent(comAutor.valor)
    if (!(valor > 0) || !comAutor.contaId) return { status: 400, corpo: { erro: 'Recebimento sem valor ou sem conta.' } }
    const contas = await lerColecao(COLECOES.receber, cab, { limite: 6000 })
    const conta = contas.find((c) => c.id === comAutor.contaId)
    if (!conta) return { status: 404, corpo: { erro: 'Conta a receber não encontrada.' } }
    const parcelas = [...(conta.parcelas || [])]
    const i = parcelas.findIndex((p) => p.numero === comAutor.parcela)
    if (i < 0) return { status: 404, corpo: { erro: 'Parcela não encontrada.' } }
    const antes = { ...parcelas[i] }
    const jaPago = cent(parcelas[i].pago ?? parcelas[i].recebido ?? 0)
    const saldo = cent(num(parcelas[i].valor) - jaPago)
    if (saldo <= 0.005) return { status: 409, corpo: { erro: 'Essa parcela já está quitada.' } }
    if (valor > saldo + 0.01) {
      return { status: 400, corpo: { erro: `O saldo da parcela é R$ ${saldo.toFixed(2)}. Para receber a mais, lance a sobra na parcela seguinte.` } }
    }
    parcelas[i] = {
      ...parcelas[i],
      pago: cent(jaPago + valor),
      recebido: cent(jaPago + valor),
      baixas: [...(parcelas[i].baixas || []), {
        valor, em: comAutor.data, formaPagamento: comAutor.formaPagamento || '',
        por: quem.email, lancadoEm: new Date().toISOString(),
        comprovantes: comAutor.comprovantes || [],
      }],
    }
    const nova = { ...conta, parcelas, atualizadoEm: new Date().toISOString() }
    await gravar(COLECOES.receber, [nova], cab, uid)
    await auditar(cab, uid, {
      o: 'baixou', quem, alvo: `receber/${conta.id}#${comAutor.parcela}`,
      antes, depois: parcelas[i], detalhe: `${conta.cliente} R$ ${valor.toFixed(2)}`,
    })
    const sobrou = cent(num(parcelas[i].valor) - cent(parcelas[i].pago))
    return {
      corpo: {
        ok: true, tipo, registro: nova,
        mensagem: `Recebimento lançado: ${conta.cliente}, R$ ${valor.toFixed(2).replace('.', ',')} na parcela ${comAutor.parcela}. ${sobrou > 0.005 ? `Ainda faltam R$ ${sobrou.toFixed(2).replace('.', ',')}.` : 'Parcela quitada.'}`,
      },
    }
  }

  return { status: 400, corpo: { erro: `Tipo desconhecido: ${tipo}` } }
}

const brl = (v) => `R$ ${cent(v).toFixed(2).replace('.', ',')}`
const dataBR = (d) => (d ? String(d).split('-').reverse().join('/') : '—')

const resumoDespesa = (d) =>
  `Lançado: ${d.descricao} — ${brl(d.valor)} em ${dataBR(d.data)}, categoria ${d.categoriaNome}${d.formaPagamento ? `, ${d.formaPagamento}` : ''}. ${d.situacao === 'pago' ? 'Marcado como pago.' : `Vence em ${dataBR(d.vencimento)}.`}`

const resumoCompra = (c) =>
  `Lançado: ${c.fornecedor} — ${brl(c.total)} em ${c.parcelas.length}x de ${brl(c.parcelas[0].valor)}, primeira em ${dataBR(c.parcelas[0].vencimento)}.`

/* ===== gravação direta pelo painel (só dono) ===== */

async function salvarRegistro({ cab, uid, quem, corpo, cfg }) {
  const { tipo } = corpo
  const hoje = hojeBR()

  if (tipo === 'despesa') {
    const d = corpo.registro || {}
    const valor = cent(d.valor)
    if (!(valor > 0)) return { status: 400, corpo: { erro: 'Informe um valor maior que zero.' } }
    if (!String(d.descricao || '').trim()) return { status: 400, corpo: { erro: 'Informe a descrição.' } }
    const cat = cfg.categorias.find((c) => c.id === d.categoria)
    if (!cat) return { status: 400, corpo: { erro: 'Escolha uma categoria.' } }
    const existentes = await lerColecao(COLECOES.despesas, cab, { limite: 4000 })
    const antes = existentes.find((x) => x.id === d.id) || null
    if (!antes && !corpo.aceitarDuplicata) {
      const dup = possivelDuplicata({ ...d, valor }, existentes)
      if (dup) return { status: 409, corpo: { erro: 'duplicata', duplicata: { id: dup.id, descricao: dup.descricao, valor: cent(dup.valor), data: dup.data } } }
    }
    const novo = {
      ...(antes || {}),
      id: d.id || idDe('fd'),
      descricao: String(d.descricao).trim().slice(0, 300),
      categoria: cat.id, categoriaNome: cat.nome,
      valor,
      data: d.data || hoje,
      vencimento: d.vencimento || d.data || hoje,
      formaPagamento: String(d.formaPagamento || '').slice(0, 60),
      situacao: d.situacao === 'pago' ? 'pago' : 'a_pagar',
      pago: d.situacao === 'pago' ? valor : cent(d.pago || 0),
      pagoEm: d.situacao === 'pago' ? (d.pagoEm || d.data || hoje) : null,
      fixa: !!d.fixa, recorrente: !!d.recorrente,
      recorrenteDe: d.recorrente ? `${cat.id}:${String(d.descricao).toLowerCase().slice(0, 40)}` : null,
      estoque: !!cat.estoque,
      observacoes: String(d.observacoes || '').slice(0, 1000),
      comprovantes: Array.isArray(d.comprovantes) ? d.comprovantes.slice(0, 6) : (antes?.comprovantes || []),
      lancadoPor: antes?.lancadoPor || quem.email,
      lancadoPorNome: antes?.lancadoPorNome || quem.nome || quem.email,
      lancadoEm: antes?.lancadoEm || new Date().toISOString(),
      atualizadoEm: new Date().toISOString(),
      atualizadoPor: quem.email,
      cancelada: false,
    }
    await gravar(COLECOES.despesas, [novo], cab, uid)
    await auditar(cab, uid, { o: antes ? 'alterou' : 'criou', quem, alvo: `despesa/${novo.id}`, antes, depois: novo, detalhe: `${novo.descricao} ${brl(valor)}` })
    return { corpo: { ok: true, registro: novo } }
  }

  if (tipo === 'fornecedor') {
    const f = corpo.registro || {}
    const total = cent(f.total)
    if (!(total > 0)) return { status: 400, corpo: { erro: 'Informe o valor total da compra.' } }
    if (!String(f.fornecedor || '').trim()) return { status: 400, corpo: { erro: 'Informe o fornecedor.' } }

    let parcelas = Array.isArray(f.parcelas) && f.parcelas.length
      ? f.parcelas.map((p, i) => ({
        numero: p.numero ?? i + 1, valor: cent(p.valor),
        vencimento: p.vencimento || null, pago: cent(p.pago || 0),
        comprovantes: Array.isArray(p.comprovantes) ? p.comprovantes.slice(0, 4) : [],
        baixas: p.baixas || [],
      }))
      : montarParcelas({
        total, quantidade: f.quantidadeParcelas || 1,
        primeiroVencimento: f.primeiroVencimento || f.dataCompra || hoje,
        periodicidade: f.periodicidade || 'mensal',
      }).map((p) => ({ ...p, pago: 0, comprovantes: [], baixas: [] }))

    if (parcelas.some((p) => !p.vencimento)) return { status: 400, corpo: { erro: 'Tem parcela sem data de vencimento.' } }
    const somaP = cent(parcelas.reduce((s, p) => s + p.valor, 0))
    if (Math.abs(somaP - total) > 0.01) {
      return { status: 400, corpo: { erro: `As parcelas somam ${brl(somaP)} e o total é ${brl(total)}.` } }
    }

    const existentes = await lerColecao(COLECOES.fornecedores, cab, { limite: 3000 })
    const antes = existentes.find((x) => x.id === f.id) || null
    if (!antes && !corpo.aceitarDuplicata) {
      const dup = possivelDuplicata({ ...f, total }, existentes)
      if (dup) return { status: 409, corpo: { erro: 'duplicata', duplicata: { id: dup.id, descricao: dup.fornecedor, valor: cent(dup.total), data: dup.dataCompra } } }
    }
    const cat = cfg.categorias.find((c) => c.id === (f.categoria || 'mercadoria'))
    const novo = {
      ...(antes || {}),
      id: f.id || idDe('ff'),
      fornecedor: String(f.fornecedor).trim().slice(0, 160),
      documento: String(f.documento || '').slice(0, 60),
      dataCompra: f.dataCompra || hoje,
      total, parcelas,
      categoria: cat?.id || 'mercadoria',
      categoriaNome: cat?.nome || 'Compra de mercadoria',
      periodicidade: f.periodicidade || 'mensal',
      formaPagamento: String(f.formaPagamento || '').slice(0, 60),
      observacoes: String(f.observacoes || '').slice(0, 1000),
      estoque: cat ? !!cat.estoque : true,
      comprovantes: Array.isArray(f.comprovantes) ? f.comprovantes.slice(0, 6) : (antes?.comprovantes || []),
      lancadoPor: antes?.lancadoPor || quem.email,
      lancadoPorNome: antes?.lancadoPorNome || quem.nome || quem.email,
      lancadoEm: antes?.lancadoEm || new Date().toISOString(),
      atualizadoEm: new Date().toISOString(),
      atualizadoPor: quem.email,
      cancelada: false,
    }
    await gravar(COLECOES.fornecedores, [novo], cab, uid)
    await auditar(cab, uid, { o: antes ? 'alterou' : 'criou', quem, alvo: `fornecedor/${novo.id}`, antes, depois: novo, detalhe: `${novo.fornecedor} ${brl(total)} em ${parcelas.length}x` })
    return { corpo: { ok: true, registro: novo } }
  }

  if (tipo === 'receber') {
    const r = corpo.registro || {}
    const total = cent(r.total ?? r.valor)
    if (!(total > 0)) return { status: 400, corpo: { erro: 'Informe o valor total.' } }
    if (!String(r.cliente || '').trim()) return { status: 400, corpo: { erro: 'Informe o cliente.' } }

    let parcelas = Array.isArray(r.parcelas) && r.parcelas.length
      ? r.parcelas.map((p, i) => ({
        numero: p.numero ?? i + 1, valor: cent(p.valor), vencimento: p.vencimento || null,
        pago: cent(p.pago ?? p.recebido ?? 0), recebido: cent(p.pago ?? p.recebido ?? 0),
        observacoes: String(p.observacoes || '').slice(0, 300),
        comprovantes: Array.isArray(p.comprovantes) ? p.comprovantes.slice(0, 4) : [],
        baixas: p.baixas || [], cancelada: !!p.cancelada, renegociada: !!p.renegociada,
      }))
      : montarParcelas({
        total, quantidade: r.quantidadeParcelas || 1,
        primeiroVencimento: r.primeiroVencimento || hoje,
        periodicidade: r.periodicidade || 'mensal',
      }).map((p) => ({ ...p, pago: 0, baixas: [], comprovantes: [] }))

    if (parcelas.some((p) => !p.vencimento)) return { status: 400, corpo: { erro: 'Tem parcela sem vencimento.' } }
    const somaP = cent(parcelas.reduce((s, p) => s + p.valor, 0))
    if (Math.abs(somaP - total) > 0.01) {
      return { status: 400, corpo: { erro: `As parcelas somam ${brl(somaP)} e o total é ${brl(total)}.` } }
    }

    const existentes = await lerColecao(COLECOES.receber, cab, { limite: 6000 })
    const antes = existentes.find((x) => x.id === r.id) || null

    // Não deixa lançar duas vezes a mesma OS / o mesmo orçamento.
    if (!antes && (r.ordemId || r.orcamentoId)) {
      const repetido = existentes.find((x) => !x.cancelada
        && ((r.ordemId && x.ordemId === r.ordemId) || (r.orcamentoId && x.orcamentoId === r.orcamentoId)))
      if (repetido && !corpo.aceitarDuplicata) {
        return { status: 409, corpo: { erro: 'duplicata', duplicata: { id: repetido.id, descricao: `${repetido.cliente} · ${repetido.descricao || ''}`, valor: cent(repetido.total), data: repetido.criadoEm } } }
      }
    }

    const novo = {
      ...(antes || {}),
      id: r.id || idDe('fr'),
      cliente: String(r.cliente).trim().slice(0, 160),
      clienteId: r.clienteId || null,
      telefone: String(r.telefone || '').slice(0, 30),
      descricao: String(r.descricao || r.servico || '').slice(0, 300),
      total, parcelas,
      formaPagamento: String(r.formaPagamento || '').slice(0, 60),
      periodicidade: r.periodicidade || 'mensal',
      orcamentoId: r.orcamentoId || null,
      ordemId: r.ordemId || null,
      observacoes: String(r.observacoes || '').slice(0, 1000),
      criadoEm: antes?.criadoEm || new Date().toISOString(),
      criadoPor: antes?.criadoPor || quem.email,
      atualizadoEm: new Date().toISOString(),
      atualizadoPor: quem.email,
      cancelada: false,
    }
    await gravar(COLECOES.receber, [novo], cab, uid)
    await auditar(cab, uid, { o: antes ? 'alterou' : 'criou', quem, alvo: `receber/${novo.id}`, antes, depois: novo, detalhe: `${novo.cliente} ${brl(total)} em ${parcelas.length}x` })
    return { corpo: { ok: true, registro: novo } }
  }

  return { status: 400, corpo: { erro: `Tipo desconhecido: ${tipo}` } }
}

/* ===== baixa: recebimento e pagamento, inclusive parcial, com juros e desconto ===== */

async function darBaixa({ cab, uid, quem, corpo }) {
  const { tipo, id, parcela, valor, data, formaPagamento, juros, desconto, observacoes, comprovantes, renegociar } = corpo
  const v = cent(valor)
  const hoje = hojeBR()
  if (!id) return { status: 400, corpo: { erro: 'Diga qual lançamento.' } }

  const colecao = tipo === 'receber' ? COLECOES.receber
    : tipo === 'fornecedor' ? COLECOES.fornecedores
      : tipo === 'despesa' ? COLECOES.despesas : null
  if (!colecao) return { status: 400, corpo: { erro: `Tipo desconhecido: ${tipo}` } }

  const todos = await lerColecao(colecao, cab, { limite: 6000 })
  const alvo = todos.find((x) => x.id === id)
  if (!alvo) return { status: 404, corpo: { erro: 'Lançamento não encontrado.' } }
  if (alvo.cancelada) return { status: 409, corpo: { erro: 'Esse lançamento está cancelado.' } }

  // Despesa simples: uma baixa só, sem parcela.
  if (tipo === 'despesa') {
    if (!(v > 0)) return { status: 400, corpo: { erro: 'Informe o valor pago.' } }
    const jaPago = cent(alvo.pago || 0)
    const saldo = cent(num(alvo.valor) - jaPago)
    if (saldo <= 0.005) return { status: 409, corpo: { erro: 'Essa despesa já está paga.' } }
    if (v > saldo + 0.01) return { status: 400, corpo: { erro: `O saldo é ${brl(saldo)}.` } }
    const pago = cent(jaPago + v)
    const novo = {
      ...alvo, pago,
      situacao: pago >= cent(alvo.valor) - 0.005 ? 'pago' : 'a_pagar',
      pagoEm: data || hoje,
      baixas: [...(alvo.baixas || []), { valor: v, em: data || hoje, formaPagamento: formaPagamento || '', por: quem.email, lancadoEm: new Date().toISOString(), comprovantes: comprovantes || [] }],
      atualizadoEm: new Date().toISOString(), atualizadoPor: quem.email,
    }
    await gravar(colecao, [novo], cab, uid)
    await auditar(cab, uid, { o: 'baixou', quem, alvo: `despesa/${id}`, antes: alvo, depois: novo, detalhe: `${brl(v)}` })
    return { corpo: { ok: true, registro: novo } }
  }

  const parcelas = [...(alvo.parcelas || [])]
  const i = parcelas.findIndex((p) => p.numero === Number(parcela))
  if (i < 0) return { status: 404, corpo: { erro: 'Parcela não encontrada.' } }
  const antes = { ...parcelas[i] }

  // Renegociação: muda vencimento e/ou valor, sem apagar o histórico de como era.
  if (renegociar) {
    const novoVenc = renegociar.vencimento || parcelas[i].vencimento
    const novoValor = renegociar.valor !== undefined ? cent(renegociar.valor) : cent(parcelas[i].valor)
    if (!novoVenc) return { status: 400, corpo: { erro: 'Informe o novo vencimento.' } }
    if (!(novoValor > 0)) return { status: 400, corpo: { erro: 'Informe o novo valor.' } }
    parcelas[i] = {
      ...parcelas[i], vencimento: novoVenc, valor: novoValor, renegociada: true,
      renegociacoes: [...(parcelas[i].renegociacoes || []), {
        de: { vencimento: antes.vencimento, valor: cent(antes.valor) },
        para: { vencimento: novoVenc, valor: novoValor },
        motivo: String(renegociar.motivo || '').slice(0, 300),
        por: quem.email, em: new Date().toISOString(),
      }],
    }
    const total = cent(parcelas.reduce((s, p) => s + num(p.valor), 0))
    const nova = { ...alvo, parcelas, total, atualizadoEm: new Date().toISOString(), atualizadoPor: quem.email }
    await gravar(colecao, [nova], cab, uid)
    await auditar(cab, uid, { o: 'renegociou', quem, alvo: `${tipo}/${id}#${parcela}`, antes, depois: parcelas[i], detalhe: renegociar.motivo || '' })
    return { corpo: { ok: true, registro: nova } }
  }

  if (!(v > 0)) return { status: 400, corpo: { erro: 'Informe o valor.' } }
  const jaPago = cent(parcelas[i].pago ?? parcelas[i].recebido ?? 0)
  const abatimento = cent(desconto || 0)
  const acrescimo = cent(juros || 0)
  // Juros é dinheiro a mais que entrou; desconto abate o que falta. Nenhum dos dois
  // altera o valor da parcela: ficam registrados ao lado dela.
  const saldo = cent(num(parcelas[i].valor) - jaPago - abatimento)
  if (saldo <= 0.005) return { status: 409, corpo: { erro: 'Essa parcela já está quitada.' } }
  if (v - acrescimo > saldo + 0.01) {
    return { status: 400, corpo: { erro: `O saldo da parcela é ${brl(saldo)}. Com juros de ${brl(acrescimo)}, o máximo a lançar é ${brl(cent(saldo + acrescimo))}.` } }
  }

  const aplicado = cent(v - acrescimo)
  parcelas[i] = {
    ...parcelas[i],
    pago: cent(jaPago + aplicado + abatimento),
    recebido: cent(jaPago + aplicado + abatimento),
    juros: cent(num(parcelas[i].juros) + acrescimo),
    desconto: cent(num(parcelas[i].desconto) + abatimento),
    baixas: [...(parcelas[i].baixas || []), {
      valor: v, aplicado, juros: acrescimo, desconto: abatimento,
      em: data || hoje, formaPagamento: formaPagamento || '',
      observacoes: String(observacoes || '').slice(0, 300),
      por: quem.email, lancadoEm: new Date().toISOString(),
      comprovantes: Array.isArray(comprovantes) ? comprovantes.slice(0, 4) : [],
    }],
  }
  const nova = { ...alvo, parcelas, atualizadoEm: new Date().toISOString(), atualizadoPor: quem.email }
  await gravar(colecao, [nova], cab, uid)
  await auditar(cab, uid, {
    o: 'baixou', quem, alvo: `${tipo}/${id}#${parcela}`, antes, depois: parcelas[i],
    detalhe: `${brl(v)}${acrescimo ? ` (juros ${brl(acrescimo)})` : ''}${abatimento ? ` (desconto ${brl(abatimento)})` : ''}`,
  })
  return { corpo: { ok: true, registro: nova, situacao: situacaoParcela(parcelas[i], hoje), saldo: saldoParcela(parcelas[i]) } }
}

/* ===== categorias e custo da IA ===== */

function sanearCategorias(lista) {
  const vistos = new Set()
  return (Array.isArray(lista) ? lista : [])
    .map((c) => ({
      id: String(c.id || '').toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 40),
      nome: String(c.nome || '').trim().slice(0, 60),
      fixa: !!c.fixa,
      estoque: !!c.estoque,
    }))
    .filter((c) => c.id && c.nome && !vistos.has(c.id) && vistos.add(c.id))
    .slice(0, 80)
}

// Acompanhamento de custo da IA: fica no próprio config, somado por mês.
async function registrarCusto(cab, uid, uso, modelo) {
  try {
    const cfg = await lerConfigFin(cab)
    const mes = hojeBR().slice(0, 7)
    const atual = cfg.custoIA || {}
    const m = atual[mes] || { entrada: 0, saida: 0, chamadas: 0 }
    atual[mes] = {
      entrada: m.entrada + (Number(uso.input_tokens) || 0),
      saida: m.saida + (Number(uso.output_tokens) || 0),
      chamadas: m.chamadas + 1,
      modelo: modelo || '',
    }
    // Guarda 13 meses.
    const chaves = Object.keys(atual).sort().slice(-13)
    await gravarConfigFin(cab, uid, { ...cfg, custoIA: Object.fromEntries(chaves.map((k) => [k, atual[k]])) })
  } catch (e) {
    console.error('[financeiro] custo IA', e)
  }
}

/* =========================== entrada =========================== */

export default async function handler(req, res) {
  if (req.method === 'GET') return get(req, res)
  if (req.method === 'POST') return post(req, res)
  return erro(res, 405, 'Use GET ou POST.')
}

// Usada pela rotina da madrugada (api/keepalive.js).
export { sincronizar }
