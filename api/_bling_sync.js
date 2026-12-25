// BLING → VIGIAR: o serviço de sincronização. Roda no servidor, sem ninguém logado e
// com o computador do Gelvan desligado.
//
// SENTIDO ÚNICO: tudo aqui é GET. Nenhuma função deste arquivo escreve na Bling.
// A loja continua trabalhando na Bling exatamente como hoje.
//
// Como não estourar os limites (3 req/s, 120.000/dia) nem o relógio da Vercel (300s):
//   - a listagem é incremental, por dataAlteracao, a partir da última marca d'água;
//   - o detalhe do pedido (itens, parcelas, taxas) só é buscado para pedido novo ou
//     alterado — é 1 requisição por pedido, o gasto mais caro do processo;
//   - há teto de requisições por rodada e um cursor: o que sobrar continua na próxima.

import {
  abrirSessao, blingGet, paginar, gravarEstado, lerEstado,
  SITUACAO_VENDA, SITUACAO_CONTA, FORMA_PAGAMENTO, AGRUPADOR_CANAL,
  VENDA_CANCELADA, VENDA_RASCUNHO, limitarAUmAno, hojeBR, DIA,
} from './_bling.js'
import { gravar, lerColecao } from './prospect/_lib.js'

// Teto por rodada. 300s de função, 3 req/s → ~830 requisições cabem com folga; fico
// bem abaixo para sobrar tempo de gravar no banco.
const TETO_REQUISICOES = 420
const LOTE_GRAVACAO = 300

const n = (v) => (v === null || v === undefined || v === '' ? null : Number(v))
const num = (v) => Number(v) || 0
const so = (t) => String(t || '').replace(/\D/g, '')

async function emLotes(colecao, itens, cab, uid) {
  for (let i = 0; i < itens.length; i += LOTE_GRAVACAO) {
    await gravar(colecao, itens.slice(i, i + LOTE_GRAVACAO), cab, uid)
  }
}

/* ===== origem do pedido: loja física × Mercado Livre × pendente =====
   A Bling marca o canal em loja.id. O que NÃO der para afirmar fica 'pendente' e
   aparece na tela para você classificar — nunca entra como loja física por chute. */

const ML = /mercado\s*li[bv]re|mercadolivre|\bmeli\b|\bml\b/i
const CNPJ_ML = '03361252000134' // Mercado Livre.com Atividades de Internet Ltda

export function classificarCanais(canais = [], manual = {}) {
  const mapa = {}
  for (const c of canais) {
    const id = String(c.id)
    if (manual[id]) { mapa[id] = { origem: manual[id], nome: c.descricao || '', manual: true }; continue }
    const texto = `${c.descricao || ''} ${c.tipo || ''}`
    mapa[id] = {
      origem: ML.test(texto) ? 'mercadolivre' : 'pendente',
      nome: c.descricao || c.tipo || `Canal ${id}`,
      tipo: c.tipo || '',
      agrupador: AGRUPADOR_CANAL[c.agrupador] || '',
    }
  }
  return mapa
}

export function origemDoPedido(pedido, mapa = {}) {
  const idLoja = pedido?.loja?.id
  // Sem canal de venda: é venda lançada dentro da própria Bling, no balcão da loja.
  // Isso é informação da Bling, não suposição: não existe canal porque não houve canal.
  if (!idLoja) return { origem: 'loja', canal: 'Balcão / Bling', motivo: 'pedido sem canal de venda' }

  const c = mapa[String(idLoja)]
  if (c && c.origem !== 'pendente') {
    return { origem: c.origem, canal: c.nome, motivo: c.manual ? 'classificado por você' : 'canal de venda da Bling' }
  }
  // Último sinal objetivo: o intermediador declarado na nota é o Mercado Livre.
  if (so(pedido?.intermediador?.cnpj) === CNPJ_ML) {
    return { origem: 'mercadolivre', canal: c?.nome || 'Mercado Livre', motivo: 'CNPJ do intermediador' }
  }
  return {
    origem: 'pendente',
    canal: c?.nome || `Canal ${idLoja}`,
    motivo: 'canal de venda não classificado',
  }
}

/* ===== conversão: pedido da Bling → registro nosso ===== */

export function converterPedido(lista, detalhe, mapa) {
  const p = { ...(lista || {}), ...(detalhe || {}) }
  const o = origemDoPedido(p, mapa)
  const itens = (p.itens || []).map((i) => ({
    codigo: i.codigo || '', descricao: i.descricao || '', unidade: i.unidade || 'UN',
    quantidade: num(i.quantidade), valorUnitario: num(i.valor), descontoPct: num(i.desconto),
    produtoId: i.produto?.id ?? null,
    total: num(i.quantidade) * num(i.valor) * (1 - num(i.desconto) / 100),
  }))
  const parcelas = (p.parcelas || []).map((x) => ({
    id: x.id ?? null, vencimento: x.dataVencimento || null, valor: num(x.valor),
    formaPagamentoId: x.formaPagamento?.id ?? null, observacoes: x.observacoes || '',
  }))
  const valor = p.situacao?.valor
  return {
    id: `bp-${p.id}`,
    blingId: p.id,
    numero: p.numero ?? null,
    numeroLoja: p.numeroLoja || '',
    data: p.data || null,
    dataSaida: p.dataSaida || null,
    origem: o.origem,
    canal: o.canal,
    origemMotivo: o.motivo,
    idLoja: p.loja?.id ?? null,
    cliente: p.contato?.nome || '',
    clienteDocumento: p.contato?.numeroDocumento || '',
    clienteBlingId: p.contato?.id ?? null,
    situacao: valor ?? null,
    situacaoNome: SITUACAO_VENDA[valor] || (valor === null || valor === undefined ? '' : `Situação ${valor}`),
    cancelado: valor === VENDA_CANCELADA,
    rascunho: VENDA_RASCUNHO.includes(valor),
    totalProdutos: num(p.totalProdutos),
    total: num(p.total),
    desconto: num(p.desconto?.valor),
    descontoUnidade: p.desconto?.unidade || '',
    outrasDespesas: num(p.outrasDespesas),
    // Taxas: é aqui que mora a comissão do marketplace e o custo do frete.
    taxaComissao: n(p.taxas?.taxaComissao),
    custoFrete: n(p.taxas?.custoFrete),
    valorBaseTaxas: n(p.taxas?.valorBase),
    frete: n(p.transporte?.frete),
    intermediadorCnpj: p.intermediador?.cnpj || '',
    intermediadorUsuario: p.intermediador?.nomeUsuario || '',
    // A nota fiscal é referência do MESMO pedido. Nunca vira receita por si só.
    notaFiscalId: p.notaFiscal?.id ?? null,
    vendedorId: p.vendedor?.id ?? null,
    observacoes: p.observacoes || '',
    itens,
    parcelas,
    formasPagamento: [...new Set(parcelas.map((x) => x.formaPagamentoId).filter(Boolean))],
    detalhado: !!detalhe,
    fonte: 'bling',
    sincronizadoEm: new Date().toISOString(),
  }
}

export const converterProduto = (p) => ({
  id: `bprod-${p.id}`,
  blingId: p.id,
  nome: p.nome || '',
  codigo: p.codigo || '',
  sku: p.codigo || '',
  preco: num(p.preco),
  precoCusto: n(p.precoCusto),
  saldo: num(p.estoque?.saldoVirtualTotal),
  tipo: p.tipo || '',
  situacao: p.situacao || '',
  formato: p.formato || '',
  variacaoDe: p.idProdutoPai ?? null,
  descricao: p.descricaoCurta || '',
  imagem: p.imagemURL || '',
  fonte: 'bling',
  sincronizadoEm: new Date().toISOString(),
})

export const converterContaReceber = (c) => ({
  id: `bcr-${c.id}`,
  blingId: c.id,
  situacao: c.situacao ?? null,
  situacaoNome: SITUACAO_CONTA[c.situacao] || '',
  vencimento: c.vencimento || null,
  dataEmissao: c.dataEmissao || null,
  valor: num(c.valor),
  cliente: c.contato?.nome || '',
  clienteDocumento: c.contato?.numeroDocumento || '',
  clienteBlingId: c.contato?.id ?? null,
  formaPagamentoId: c.formaPagamento?.id ?? null,
  formaPagamento: FORMA_PAGAMENTO[c.formaPagamento?.codigoFiscal] || '',
  contaContabil: c.contaContabil?.descricao || '',
  temBoleto: !!c.linkBoleto,
  temPix: !!c.linkQRCodePix,
  // De onde veio: amarra a conta ao pedido/nota que a gerou, para não contar duas vezes.
  origemTipo: c.origem?.tipoOrigem || '',
  origemId: c.origem?.id ?? null,
  origemNumero: c.origem?.numero || '',
  origemValor: n(c.origem?.valor),
  fonte: 'bling',
  sincronizadoEm: new Date().toISOString(),
})

export const converterContaPagar = (c) => ({
  id: `bcp-${c.id}`,
  blingId: c.id,
  situacao: c.situacao ?? null,
  situacaoNome: SITUACAO_CONTA[c.situacao] || '',
  vencimento: c.vencimento || null,
  vencimentoOriginal: c.vencimentoOriginal || null,
  dataEmissao: c.dataEmissao || null,
  competencia: c.competencia || null,
  valor: num(c.valor),
  saldo: n(c.saldo),
  historico: c.historico || '',
  numeroDocumento: c.numeroDocumento || '',
  fornecedorBlingId: c.contato?.id ?? null,
  fornecedor: c.contato?.nome || '',
  formaPagamentoId: c.formaPagamento?.id ?? null,
  categoriaId: c.categoria?.id ?? null,
  fonte: 'bling',
  sincronizadoEm: new Date().toISOString(),
})

export const converterContato = (c) => ({
  id: `bct-${c.id}`,
  blingId: c.id,
  nome: c.nome || '',
  fantasia: c.fantasia || '',
  documento: c.numeroDocumento || '',
  tipoPessoa: c.tipoPessoa || '',
  telefone: c.telefone || '',
  celular: c.celular || '',
  email: c.email || '',
  cidade: c.endereco?.geral?.municipio || c.endereco?.municipio || '',
  uf: c.endereco?.geral?.uf || c.endereco?.uf || '',
  fonte: 'bling',
  sincronizadoEm: new Date().toISOString(),
})

/* ===== a rodada ===== */

// Quantos dias para trás na PRIMEIRA sincronização. A Bling recusa período maior que
// um ano (400), então 365 é o teto real.
const JANELA_INICIAL = Number(process.env.BLING_DIAS_INICIAIS || 365)

export async function sincronizar({ cab, uid, motivo = 'automática', soEstoque = false }) {
  const inicio = Date.now()
  const relatorio = {
    em: new Date().toISOString(), motivo, ok: false,
    canais: 0, produtos: 0, pedidos: 0, pedidosDetalhados: 0,
    contasReceber: 0, contasPagar: 0, contatos: 0,
    pendentesClassificacao: 0, requisicoes: 0, incompleta: false, erros: [],
  }

  let sessao
  try {
    sessao = await abrirSessao({ cab, uid })
  } catch (e) {
    relatorio.erros.push(String(e.message || e))
    const estado = await lerEstado(cab)
    await gravarEstado(cab, uid, {
      ...estado, ultimoErro: String(e.message || e),
      ultimaTentativa: new Date().toISOString(),
      historico: [...(estado.historico || []), { em: relatorio.em, o: 'falhou', erro: String(e.message || e) }].slice(-40),
    })
    return relatorio
  }

  let gastas = 0
  const contar = () => { gastas += 1; relatorio.requisicoes = gastas }
  const temFolga = () => gastas < TETO_REQUISICOES && Date.now() - inicio < 240000
  const get = async (caminho, query) => { contar(); return blingGet(sessao, caminho, query) }

  const estado = sessao.estado
  const hoje = hojeBR()
  const marca = estado.marcas || {}

  try {
    /* --- canais de venda: é o que separa loja física de Mercado Livre --- */
    const canais = await paginar(sessao, '/canais-venda', {}, { maxPaginas: 5 })
    gastas += Math.max(1, Math.ceil(canais.length / 100))
    relatorio.canais = canais.length
    const mapaCanais = classificarCanais(canais, estado.canaisManuais || {})
    await emLotes('bling_canais', canais.map((c) => ({
      id: `bcv-${c.id}`, blingId: c.id, descricao: c.descricao || '', tipo: c.tipo || '',
      situacao: c.situacao ?? null, origem: mapaCanais[String(c.id)]?.origem || 'pendente',
      sincronizadoEm: new Date().toISOString(),
    })), cab, uid)

    /* --- produtos e estoque: a Bling é a fonte principal do estoque da loja ---
       GET /produtos já traz preco, precoCusto e estoque.saldoVirtualTotal: um único
       percurso resolve produto, custo e saldo. */
    if (temFolga()) {
      const produtos = []
      await paginar(sessao, '/produtos', { criterio: 5, tipo: 'T' }, {
        maxPaginas: 40,
        aoLote: (lote) => { contar(); produtos.push(...lote.map(converterProduto)) },
      })
      relatorio.produtos = produtos.length
      await emLotes('bling_produtos', produtos, cab, uid)
    }

    if (soEstoque) {
      relatorio.ok = true
    } else {
      /* --- pedidos de venda --- */
      const desdeAlteracao = marca.pedidos
        || DIA(new Date(Date.now() - JANELA_INICIAL * 86400000))
      const janela = limitarAUmAno(desdeAlteracao, hoje)

      // Lista: barata (1 requisição por 100 pedidos) e já traz total, cliente, situação
      // e canal. O detalhe vem depois, só para quem mudou.
      const lista = []
      if (temFolga()) {
        await paginar(sessao, '/pedidos/vendas', {
          dataAlteracaoInicial: `${janela.inicial} 00:00:00`,
          dataAlteracaoFinal: `${janela.final} 23:59:59`,
        }, {
          maxPaginas: 50,
          aoLote: (lote) => { contar(); lista.push(...lote) },
        })
      }

      // O que já está guardado, para só detalhar o que mudou de verdade.
      const guardados = new Map(
        (await lerColecao('bling_pedidos', cab, { limite: 6000 })).map((p) => [String(p.blingId), p]),
      )

      const pedidos = []
      let faltou = false
      for (const item of lista) {
        const antigo = guardados.get(String(item.id))
        const mudou = !antigo || !antigo.detalhado
          || num(antigo.total) !== num(item.total)
          || antigo.situacao !== (item.situacao?.valor ?? null)

        if (mudou && temFolga()) {
          try {
            const d = await get(`/pedidos/vendas/${item.id}`)
            pedidos.push(converterPedido(item, d?.data, mapaCanais))
            relatorio.pedidosDetalhados += 1
          } catch (e) {
            relatorio.erros.push(`pedido ${item.id}: ${e.message}`)
            pedidos.push(converterPedido(item, null, mapaCanais))
          }
        } else if (mudou) {
          // Acabou a folga: grava o resumo e marca para detalhar na próxima rodada.
          pedidos.push(converterPedido(item, null, mapaCanais))
          faltou = true
        } else {
          // Não mudou: só reavalia a origem (você pode ter classificado o canal).
          const o = origemDoPedido({ loja: { id: antigo.idLoja }, intermediador: { cnpj: antigo.intermediadorCnpj } }, mapaCanais)
          if (o.origem !== antigo.origem) {
            pedidos.push({ ...antigo, origem: o.origem, canal: o.canal, origemMotivo: o.motivo })
          }
        }
      }
      relatorio.pedidos = pedidos.length
      relatorio.incompleta = faltou
      await emLotes('bling_pedidos', pedidos, cab, uid)
      relatorio.pendentesClassificacao = pedidos.filter((p) => p.origem === 'pendente').length

      /* --- contas a receber (inclui o que a Bling gerou das vendas) --- */
      if (temFolga()) {
        const jr = limitarAUmAno(marca.contasReceber || janela.inicial, hoje)
        const cr = []
        await paginar(sessao, '/contas/receber', {
          tipoFiltroData: 'V', dataInicial: jr.inicial, dataFinal: DIA(new Date(Date.now() + 365 * 86400000)),
        }, { maxPaginas: 30, aoLote: (lote) => { contar(); cr.push(...lote.map(converterContaReceber)) } })
        relatorio.contasReceber = cr.length
        await emLotes('bling_contas_receber', cr, cab, uid)
      }

      /* --- contas a pagar: a listagem vem magra (id, situação, vencimento, valor),
             o fornecedor e o histórico só existem no detalhe. Detalha o que é recente
             ou ainda em aberto — é o que interessa para "quanto tenho que pagar". --- */
      if (temFolga()) {
        const jp = limitarAUmAno(marca.contasPagar || janela.inicial, hoje)
        const cp = []
        await paginar(sessao, '/contas/pagar', {
          dataVencimentoInicial: jp.inicial,
          dataVencimentoFinal: DIA(new Date(Date.now() + 365 * 86400000)),
        }, { maxPaginas: 30, aoLote: (lote) => { contar(); cp.push(...lote.map(converterContaPagar)) } })

        const jaTem = new Map(
          (await lerColecao('bling_contas_pagar', cab, { limite: 4000 })).map((c) => [String(c.blingId), c]),
        )
        const detalhadas = []
        for (const c of cp) {
          const antiga = jaTem.get(String(c.blingId))
          const precisa = !antiga || !antiga.fornecedor || antiga.situacao !== c.situacao
          if (precisa && temFolga()) {
            try {
              const d = await get(`/contas/pagar/${c.blingId}`)
              detalhadas.push({ ...c, ...converterContaPagar({ ...d?.data, id: c.blingId }) })
            } catch (e) {
              relatorio.erros.push(`conta a pagar ${c.blingId}: ${e.message}`)
              detalhadas.push(c)
            }
          } else {
            detalhadas.push(antiga ? { ...antiga, ...c, fornecedor: c.fornecedor || antiga.fornecedor, historico: c.historico || antiga.historico } : c)
            if (precisa) relatorio.incompleta = true
          }
        }
        relatorio.contasPagar = detalhadas.length
        await emLotes('bling_contas_pagar', detalhadas, cab, uid)
      }

      /* --- contatos: dá nome e documento a quem aparece nos pedidos --- */
      if (temFolga()) {
        const contatos = []
        await paginar(sessao, '/contatos', {
          criterio: 1,
          dataAlteracaoInicial: `${marca.contatos || janela.inicial} 00:00:00`,
          dataAlteracaoFinal: `${hoje} 23:59:59`,
        }, { maxPaginas: 30, aoLote: (lote) => { contar(); contatos.push(...lote.map(converterContato)) } })
        relatorio.contatos = contatos.length
        await emLotes('bling_contatos', contatos, cab, uid)
      }

      relatorio.ok = true
    }
  } catch (e) {
    relatorio.erros.push(String(e.message || e))
    relatorio.ok = false
  }

  /* --- marca d'água: só avança o que deu certo. Volto 2 dias para pegar alteração
         que a Bling tenha registrado com atraso. --- */
  const recuo = DIA(new Date(Date.now() - 2 * 86400000))
  const novoEstado = {
    ...(await lerEstado(cab)),
    ultimaSync: relatorio.ok ? relatorio.em : estado.ultimaSync || null,
    ultimaTentativa: relatorio.em,
    ultimoErro: relatorio.erros.length ? relatorio.erros.slice(0, 3).join(' | ') : '',
    ultimoRelatorio: relatorio,
    marcas: relatorio.ok && !soEstoque && !relatorio.incompleta
      ? { pedidos: recuo, contasReceber: recuo, contasPagar: recuo, contatos: recuo }
      : marca,
    historico: [...(estado.historico || []), {
      em: relatorio.em, o: relatorio.ok ? 'sincronizou' : 'falhou', motivo,
      pedidos: relatorio.pedidos, erro: relatorio.erros[0] || '',
    }].slice(-40),
  }
  await gravarEstado(cab, uid, novoEstado)
  return relatorio
}
