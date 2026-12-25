// FINANCEIRO — as contas. Tudo calculado no servidor; a tela só desenha o que chega.
//
// DUAS COISAS QUE NÃO SÃO A MESMA, E AQUI NUNCA SE MISTURAM:
//   faturamento = venda feita (competência, pela data do pedido/serviço)
//   recebido    = dinheiro que entrou de verdade (baixa confirmada)
// Do lado de lá, igual:
//   a pagar     = despesa prevista / boleto em aberto
//   pago        = saída confirmada
//
// E UMA QUE NÃO PODE CONTAR DUAS VEZES:
//   o pedido de venda é a receita. A nota fiscal dele é o MESMO dinheiro com outro papel,
//   e a conta a receber gerada por ele também. Receita sai de pedido; entrada de caixa
//   sai de baixa. Nunca somo os três.

import {
  COLECOES, num, cent, mesDe, hojeBR, situacaoParcela, saldoParcela,
  somarMeses, mesesDaqui,
} from './_fin.js'

const MES_CURTO = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const rotuloMes = (m) => {
  const [a, x] = String(m).split('-').map(Number)
  return `${MES_CURTO[(x || 1) - 1]}/${String(a).slice(2)}`
}
const soma = (l, f = (x) => x) => cent(l.reduce((s, x) => s + num(f(x)), 0))

/* ===== o que vale como venda ===== */

// Pedido cancelado não é venda. Pedido em digitação / checkout parcial ainda não é venda.
export const pedidoVale = (p) => !p.cancelado && !p.rascunho

const itensTotal = (itens) => (itens || []).reduce((s, i) => s + num(i.qtd) * num(i.valor), 0)
const valorOS = (os) =>
  os.valor !== undefined && os.valor !== null && os.valor !== '' ? num(os.valor) : itensTotal(os.itens)

/* ===== custo da mercadoria vendida =====
   O pedido da Bling não traz custo: o custo está no cadastro do produto (precoCusto).
   Então o CMV é reconstruído item a item. Quando um item não tem custo cadastrado, ele
   NÃO vira zero: entra em "itensSemCusto", e a margem sai marcada como parcial. */

export function custoDoPedido(pedido, custoPorId, custoPorCodigo) {
  let custo = 0
  let semCusto = 0
  for (const i of pedido.itens || []) {
    const c = (i.produtoId != null ? custoPorId.get(String(i.produtoId)) : null)
      ?? (i.codigo ? custoPorCodigo.get(String(i.codigo)) : null)
    if (c === null || c === undefined) { semCusto += 1; continue }
    custo += num(c) * num(i.quantidade)
  }
  return { custo: cent(custo), semCusto, itens: (pedido.itens || []).length }
}

// Tudo que o marketplace e o frete comem da venda.
export const taxasDoPedido = (p) => cent(num(p.taxaComissao) + num(p.custoFrete))

/* ===== receita por origem ===== */

export function receitaDosPedidos(pedidos, { de, ate }) {
  const dentro = pedidos.filter((p) => pedidoVale(p) && p.data && p.data >= de && p.data <= ate)
  const porOrigem = { loja: 0, mercadolivre: 0, pendente: 0 }
  for (const p of dentro) porOrigem[p.origem] = cent((porOrigem[p.origem] || 0) + num(p.total))
  return { pedidos: dentro, porOrigem, total: cent(dentro.reduce((s, p) => s + num(p.total), 0)) }
}

// Serviço e instalação: a receita é a OS concluída. É o que a Vigiar faz que não passa
// pela Bling.
export function receitaDosServicos(ordens, { de, ate }) {
  const feitas = ordens.filter((o) => o.status === 'concluida' && o.dataServico && o.dataServico >= de && o.dataServico <= ate)
  return { ordens: feitas, total: soma(feitas, valorOS) }
}

/* ===== contas a receber: as nossas + as da Bling, sem repetir =====
   A conta da Bling que nasceu de um pedido já está representada pelo pedido na receita.
   Para "quanto tenho a receber" ela conta (é dinheiro que ainda não entrou); para
   "faturamento" ela não conta. São perguntas diferentes. */

export function aReceber(receberProprias, blingReceber, hoje = hojeBR()) {
  const linhas = []

  for (const r of receberProprias) {
    for (const p of r.parcelas || []) {
      const st = situacaoParcela(p, hoje)
      linhas.push({
        fonte: 'vigiar', id: `${r.id}#${p.numero}`, origemId: r.id,
        cliente: r.cliente || '', telefone: r.telefone || '',
        descricao: r.descricao || r.servico || '', parcela: p.numero,
        parcelas: (r.parcelas || []).length,
        valor: cent(p.valor), recebido: cent(p.recebido), saldo: saldoParcela(p),
        vencimento: p.vencimento || null, formaPagamento: r.formaPagamento || '',
        situacao: st, orcamentoId: r.orcamentoId || null, ordemId: r.ordemId || null,
        observacoes: p.observacoes || r.observacoes || '',
        comprovantes: (p.comprovantes || []).length,
      })
    }
  }

  for (const c of blingReceber) {
    const quitado = c.situacao === 2
    const parcial = c.situacao === 3
    const cancelado = c.situacao === 5
    const st = cancelado ? 'cancelado'
      : quitado ? 'recebido'
        : parcial ? 'recebido_parcial'
          : !c.vencimento ? 'a_vencer'
            : c.vencimento < hoje ? 'atrasado'
              : c.vencimento === hoje ? 'vence_hoje' : 'a_vencer'
    linhas.push({
      fonte: 'bling', id: c.id, origemId: c.blingId,
      cliente: c.cliente || '', telefone: '',
      descricao: [c.origemTipo, c.origemNumero].filter(Boolean).join(' ') || c.contaContabil || '',
      parcela: 1, parcelas: 1,
      valor: cent(c.valor), recebido: quitado ? cent(c.valor) : 0,
      saldo: quitado || cancelado ? 0 : cent(c.valor),
      vencimento: c.vencimento || null, formaPagamento: c.formaPagamento || '',
      situacao: st, observacoes: '', comprovantes: 0,
      temBoleto: !!c.temBoleto,
    })
  }

  linhas.sort((a, b) => String(a.vencimento || '9999').localeCompare(String(b.vencimento || '9999')))
  return linhas
}

/* ===== contas a pagar: despesas + fornecedores + o que veio da Bling ===== */

export function aPagar(despesas, fornecedores, blingPagar, hoje = hojeBR()) {
  const linhas = []

  for (const d of despesas) {
    if (d.cancelada) continue
    const pago = cent(d.pago ?? (d.situacao === 'pago' ? d.valor : 0))
    const st = d.situacao === 'pago' || pago >= cent(d.valor) - 0.005 ? 'pago'
      : !d.vencimento ? 'a_vencer'
        : d.vencimento < hoje ? 'atrasado'
          : d.vencimento === hoje ? 'vence_hoje' : 'a_vencer'
    linhas.push({
      tipo: 'despesa', fonte: 'vigiar', id: d.id,
      descricao: d.descricao || '', categoria: d.categoria || 'outras',
      fornecedor: '', valor: cent(d.valor), pago, saldo: Math.max(0, cent(d.valor) - pago),
      vencimento: d.vencimento || d.data || null, data: d.data || null,
      formaPagamento: d.formaPagamento || '', situacao: st,
      fixa: !!d.fixa, recorrente: !!d.recorrente, estoque: !!d.estoque,
      lancadoPor: d.lancadoPor || '', comprovantes: (d.comprovantes || []).length,
    })
  }

  for (const f of fornecedores) {
    if (f.cancelada) continue
    for (const p of f.parcelas || []) {
      const pago = cent(p.pago ?? p.recebido ?? 0)
      const st = pago >= cent(p.valor) - 0.005 ? 'pago'
        : !p.vencimento ? 'a_vencer'
          : p.vencimento < hoje ? 'atrasado'
            : p.vencimento === hoje ? 'vence_hoje' : 'a_vencer'
      linhas.push({
        tipo: 'fornecedor', fonte: 'vigiar', id: `${f.id}#${p.numero}`, origemId: f.id,
        descricao: [f.fornecedor, f.documento ? `NF/pedido ${f.documento}` : ''].filter(Boolean).join(' · '),
        categoria: f.categoria || 'mercadoria', fornecedor: f.fornecedor || '',
        valor: cent(p.valor), pago, saldo: Math.max(0, cent(p.valor) - pago),
        vencimento: p.vencimento || null, data: f.dataCompra || null,
        formaPagamento: f.formaPagamento || '', situacao: st,
        parcela: p.numero, parcelas: (f.parcelas || []).length,
        // Compra de mercadoria é aquisição de estoque, não despesa operacional.
        estoque: f.categoria === 'mercadoria' || !!f.estoque,
        lancadoPor: f.lancadoPor || '', comprovantes: (p.comprovantes || []).length,
      })
    }
  }

  for (const c of blingPagar) {
    if (c.situacao === 5) continue
    const pago = c.situacao === 2 ? cent(c.valor) : cent(num(c.valor) - num(c.saldo ?? c.valor))
    const st = c.situacao === 2 ? 'pago'
      : !c.vencimento ? 'a_vencer'
        : c.vencimento < hoje ? 'atrasado'
          : c.vencimento === hoje ? 'vence_hoje' : 'a_vencer'
    linhas.push({
      tipo: 'bling', fonte: 'bling', id: c.id, origemId: c.blingId,
      descricao: c.historico || c.numeroDocumento || `Conta Bling ${c.blingId}`,
      categoria: 'bling', fornecedor: c.fornecedor || '',
      valor: cent(c.valor), pago, saldo: Math.max(0, cent(c.valor) - pago),
      vencimento: c.vencimento || null, data: c.dataEmissao || null,
      formaPagamento: '', situacao: st, estoque: false,
      lancadoPor: 'Bling', comprovantes: 0,
    })
  }

  linhas.sort((a, b) => String(a.vencimento || '9999').localeCompare(String(b.vencimento || '9999')))
  return linhas
}

/* ===== o painel ===== */

export function montarPainel(dados, { hoje = hojeBR(), origem = 'todas', categoria = '', de, ate } = {}) {
  const { despesas, fornecedores, receber, pedidos, produtos, blingReceber, blingPagar, ordens, caixa } = dados
  const mes = mesDe(hoje)
  const ano = hoje.slice(0, 4)

  // Custos por produto, para o CMV.
  const custoPorId = new Map()
  const custoPorCodigo = new Map()
  for (const p of produtos) {
    if (p.precoCusto === null || p.precoCusto === undefined) continue
    custoPorId.set(String(p.blingId), num(p.precoCusto))
    if (p.codigo) custoPorCodigo.set(String(p.codigo), num(p.precoCusto))
  }

  const filtraOrigem = (p) => origem === 'todas' || p.origem === origem

  /* --- faturamento em várias janelas --- */
  const janela = (ini, fim) => {
    const r = receitaDosPedidos(pedidos.filter(filtraOrigem), { de: ini, ate: fim })
    const s = origem === 'mercadolivre' ? { total: 0, ordens: [] } : receitaDosServicos(ordens, { de: ini, ate: fim })
    return cent(r.total + s.total)
  }
  const diasAtras = (n) => new Date(new Date(`${hoje}T12:00:00Z`).getTime() - n * 86400000).toISOString().slice(0, 10)

  const faturamento = {
    hoje: janela(hoje, hoje),
    semana: janela(diasAtras(6), hoje),
    mes: janela(`${mes}-01`, hoje),
    ano: janela(`${ano}-01-01`, hoje),
  }

  /* --- recorte principal: o período que a tela pediu (padrão = mês corrente) --- */
  const ini = de || `${mes}-01`
  const fim = ate || hoje
  const rec = receitaDosPedidos(pedidos.filter(filtraOrigem), { de: ini, ate: fim })
  const serv = origem === 'mercadolivre'
    ? { total: 0, ordens: [] }
    : receitaDosServicos(ordens, { de: ini, ate: fim })

  /* --- CMV e taxas do período --- */
  let cmv = 0
  let itensSemCusto = 0
  let itensTotalPeriodo = 0
  let taxas = 0
  for (const p of rec.pedidos) {
    const c = custoDoPedido(p, custoPorId, custoPorCodigo)
    cmv += c.custo
    itensSemCusto += c.semCusto
    itensTotalPeriodo += c.itens
    taxas += taxasDoPedido(p)
  }
  cmv = cent(cmv)
  taxas = cent(taxas)
  const custoConhecido = itensTotalPeriodo === 0 ? 1 : 1 - itensSemCusto / itensTotalPeriodo

  /* --- contas --- */
  const receberLinhas = aReceber(receber, blingReceber, hoje)
  const pagarLinhas = aPagar(despesas, fornecedores, blingPagar, hoje)
    .filter((l) => !categoria || l.categoria === categoria)

  const abertasReceber = receberLinhas.filter((l) => !['recebido', 'cancelado'].includes(l.situacao))
  const abertasPagar = pagarLinhas.filter((l) => l.situacao !== 'pago')

  const noPeriodo = (l) => l.vencimento && l.vencimento >= ini && l.vencimento <= fim
  const recebidoNoPeriodo = cent(
    receberLinhas.filter((l) => l.situacao === 'recebido' && noPeriodo(l)).reduce((s, l) => s + num(l.valor), 0)
    + receberLinhas.filter((l) => l.situacao === 'recebido_parcial' && noPeriodo(l)).reduce((s, l) => s + num(l.recebido), 0),
  )

  // Despesa do período, separando o que é operacional do que é compra de estoque:
  // mercadoria comprada não é despesa do mês, é troca de dinheiro por estoque.
  const dPeriodo = pagarLinhas.filter((l) => (l.vencimento || l.data || '') >= ini && (l.vencimento || l.data || '') <= fim)
  const despesaOperacional = soma(dPeriodo.filter((l) => !l.estoque), (l) => l.valor)
  const compraEstoque = soma(dPeriodo.filter((l) => l.estoque), (l) => l.valor)
  const despesaPaga = soma(dPeriodo.filter((l) => !l.estoque && l.situacao === 'pago'), (l) => l.valor)

  const faturamentoPeriodo = cent(rec.total + serv.total)
  const lucroBruto = cent(faturamentoPeriodo - cmv - taxas)
  // Líquido só quando dá para afirmar: custo conhecido em pelo menos 70% dos itens.
  const temDadosParaLiquido = custoConhecido >= 0.7 || itensTotalPeriodo === 0
  const lucroLiquido = temDadosParaLiquido ? cent(lucroBruto - despesaOperacional) : null

  /* --- série de 12 meses, para o gráfico e a comparação --- */
  const serie = []
  for (let i = 11; i >= 0; i -= 1) {
    const m = somarMeses(mes, -i)
    const ultimo = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10)
    const r = receitaDosPedidos(pedidos.filter(filtraOrigem), { de: `${m}-01`, ate: ultimo })
    const s = origem === 'mercadolivre' ? { total: 0 } : receitaDosServicos(ordens, { de: `${m}-01`, ate: ultimo })
    const desp = soma(
      pagarLinhas.filter((l) => !l.estoque && mesDe(l.vencimento || l.data) === m),
      (l) => l.valor,
    )
    serie.push({
      mes: m, rotulo: rotuloMes(m),
      loja: r.porOrigem.loja || 0,
      mercadolivre: r.porOrigem.mercadolivre || 0,
      pendente: r.porOrigem.pendente || 0,
      servicos: s.total,
      faturamento: cent(r.total + s.total),
      despesas: desp,
      resultado: cent(r.total + s.total - desp),
    })
  }

  const mesAnterior = serie[serie.length - 2] || null
  const mesAtual = serie[serie.length - 1] || null

  /* --- fluxo de caixa: entrou × saiu, por mês, com o que é confirmado marcado --- */
  const fluxo = serie.map((m) => {
    const ultimo = new Date(Date.UTC(Number(m.mes.slice(0, 4)), Number(m.mes.slice(5, 7)), 0)).toISOString().slice(0, 10)
    const entrou = cent(
      receberLinhas
        .filter((l) => ['recebido', 'recebido_parcial'].includes(l.situacao) && mesDe(l.vencimento) === m.mes)
        .reduce((s, l) => s + num(l.recebido || l.valor), 0),
    )
    const saiu = soma(pagarLinhas.filter((l) => l.situacao === 'pago' && mesDe(l.vencimento || l.data) === m.mes), (l) => l.valor)
    return { mes: m.mes, rotulo: m.rotulo, entrou, saiu, saldo: cent(entrou - saiu), ate: ultimo }
  })

  /* --- caixa lançado à mão: fica como CONFERÊNCIA, nunca somado à receita --- */
  const caixaDoMes = soma(caixa.filter((l) => mesDe(l.data) === mes), (l) => l.valor)
  const lojaDoMes = mesAtual ? mesAtual.loja : 0
  const divergenciaCaixa = caixaDoMes > 0 && lojaDoMes > 0
    ? cent(caixaDoMes - lojaDoMes) : null

  return {
    hoje, mes, periodo: { de: ini, ate: fim }, origem, categoria,
    faturamento,
    periodoAtual: {
      faturamento: faturamentoPeriodo,
      loja: rec.porOrigem.loja || 0,
      mercadolivre: rec.porOrigem.mercadolivre || 0,
      pendente: rec.porOrigem.pendente || 0,
      servicos: serv.total,
      pedidos: rec.pedidos.length,
      servicosFeitos: serv.ordens.length,
      cmv, taxas,
      lucroBruto,
      lucroLiquido,
      margemBruta: faturamentoPeriodo > 0 ? Math.round((lucroBruto / faturamentoPeriodo) * 1000) / 10 : null,
      margemLiquida: lucroLiquido !== null && faturamentoPeriodo > 0
        ? Math.round((lucroLiquido / faturamentoPeriodo) * 1000) / 10 : null,
      despesaOperacional, despesaPaga, compraEstoque,
      recebido: recebidoNoPeriodo,
      // Por que o líquido pode não existir: fica dito, não escondido.
      custoConhecidoPct: Math.round(custoConhecido * 100),
      itensSemCusto,
      liquidoIndisponivel: !temDadosParaLiquido
        ? `Custo cadastrado em apenas ${Math.round(custoConhecido * 100)}% dos itens vendidos. Cadastre o preço de custo na Bling para o lucro líquido aparecer.`
        : '',
    },
    comparacao: mesAtual && mesAnterior ? {
      mesAtual: mesAtual.rotulo, mesAnterior: mesAnterior.rotulo,
      faturamento: cent(mesAtual.faturamento - mesAnterior.faturamento),
      variacaoPct: mesAnterior.faturamento > 0
        ? Math.round(((mesAtual.faturamento - mesAnterior.faturamento) / mesAnterior.faturamento) * 1000) / 10
        : null,
      despesas: cent(mesAtual.despesas - mesAnterior.despesas),
    } : null,
    contas: {
      aReceberTotal: soma(abertasReceber, (l) => l.saldo),
      aReceberVencido: soma(abertasReceber.filter((l) => l.situacao === 'atrasado'), (l) => l.saldo),
      aReceberHoje: soma(abertasReceber.filter((l) => l.situacao === 'vence_hoje'), (l) => l.saldo),
      aPagarTotal: soma(abertasPagar, (l) => l.saldo),
      aPagarVencido: soma(abertasPagar.filter((l) => l.situacao === 'atrasado'), (l) => l.saldo),
      aPagarHoje: soma(abertasPagar.filter((l) => l.situacao === 'vence_hoje'), (l) => l.saldo),
      aPagarMes: soma(abertasPagar.filter((l) => mesDe(l.vencimento) === mes), (l) => l.saldo),
      aPagarProximoMes: soma(abertasPagar.filter((l) => mesDe(l.vencimento) === somarMeses(mes, 1)), (l) => l.saldo),
      inadimplentes: abertasReceber.filter((l) => l.situacao === 'atrasado').length,
    },
    serie, fluxo,
    conferenciaCaixa: { caixaDoMes, lojaDoMes, divergencia: divergenciaCaixa },
  }
}

/* ===== projeção de 12 meses =====
   Separa o que está contratado do que é estimativa. Despesa fixa recorrente é a única
   coisa estimada — e vai marcada como estimativa, nunca como valor confirmado. */

export function projetar(dados, { hoje = hojeBR(), meses = 12 } = {}) {
  const { despesas, fornecedores, receber, blingReceber, blingPagar } = dados
  const receberLinhas = aReceber(receber, blingReceber, hoje)
  const pagarLinhas = aPagar(despesas, fornecedores, blingPagar, hoje)

  // Despesa fixa recorrente ainda não lançada no mês futuro: estimativa pela média dos
  // últimos 3 lançamentos daquela mesma despesa.
  const recorrentes = despesas.filter((d) => d.recorrente && !d.cancelada)
  const mediaRecorrente = (d) => {
    const iguais = despesas
      .filter((x) => !x.cancelada && x.recorrenteDe === d.recorrenteDe && x.valor)
      .slice(-3)
    if (!iguais.length) return cent(d.valor)
    return cent(iguais.reduce((s, x) => s + num(x.valor), 0) / iguais.length)
  }

  const lista = mesesDaqui(meses, hoje).map((m) => {
    const abertoReceber = receberLinhas.filter((l) => mesDe(l.vencimento) === m && !['recebido', 'cancelado'].includes(l.situacao))
    const abertoPagar = pagarLinhas.filter((l) => mesDe(l.vencimento) === m && l.situacao !== 'pago')

    const receitaContratada = soma(abertoReceber, (l) => l.saldo)
    const fixasLancadas = abertoPagar.filter((l) => l.fixa)
    const parcelasFornecedor = soma(abertoPagar.filter((l) => l.tipo === 'fornecedor' || l.fonte === 'bling'), (l) => l.saldo)
    const despesasFixas = soma(fixasLancadas, (l) => l.saldo)
    const variaveis = soma(abertoPagar.filter((l) => !l.fixa && l.tipo === 'despesa'), (l) => l.saldo)

    // Estimativa: fixa recorrente que ainda não tem lançamento neste mês.
    const jaTem = new Set(fixasLancadas.map((l) => l.descricao.toLowerCase()))
    const estimadas = recorrentes
      .filter((d) => !jaTem.has(String(d.descricao || '').toLowerCase()))
      .map((d) => ({ descricao: d.descricao, valor: mediaRecorrente(d), categoria: d.categoria }))
    const totalEstimado = soma(estimadas, (x) => x.valor)

    const aPagarTotal = cent(despesasFixas + variaveis + parcelasFornecedor + totalEstimado)
    return {
      mes: m, rotulo: rotuloMes(m),
      receitasPrevistas: receitaContratada,
      aReceber: receitaContratada,
      vencido: soma(abertoReceber.filter((l) => l.situacao === 'atrasado'), (l) => l.saldo),
      despesasFixas,
      despesasVariaveis: variaveis,
      parcelasFornecedores: parcelasFornecedor,
      estimadas,
      totalEstimado,
      aPagarTotal,
      saldoProjetado: cent(receitaContratada - aPagarTotal),
      // O que é promessa de contrato e o que é chute: dito em cada mês.
      confirmado: { receber: receitaContratada, pagar: cent(aPagarTotal - totalEstimado) },
      estimativa: { receber: 0, pagar: totalEstimado },
    }
  })

  let acumulado = 0
  for (const m of lista) { acumulado = cent(acumulado + m.saldoProjetado); m.saldoAcumulado = acumulado }
  return lista
}

/* ===== alertas ===== */

export function alertas(dados, projecao, { hoje = hojeBR(), cfg } = {}) {
  const a = []
  const c = cfg?.alertas || {}
  const emDias = (n) => new Date(new Date(`${hoje}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10)

  const receberLinhas = aReceber(dados.receber, dados.blingReceber, hoje)
  const pagarLinhas = aPagar(dados.despesas, dados.fornecedores, dados.blingPagar, hoje)

  const limiteR = emDias(num(c.diasAntesVencimentoReceber) || 3)
  const perto = receberLinhas.filter((l) => l.situacao === 'a_vencer' && l.vencimento <= limiteR)
  if (perto.length) {
    a.push({
      tipo: 'receber_vencendo', urgente: false,
      titulo: `${perto.length} conta(s) a receber vencendo`,
      detalhe: `R$ ${soma(perto, (l) => l.saldo).toFixed(2)} até ${limiteR.split('-').reverse().join('/')}`,
      itens: perto.slice(0, 10),
    })
  }

  const atrasadosR = receberLinhas.filter((l) => l.situacao === 'atrasado')
  if (atrasadosR.length) {
    a.push({
      tipo: 'inadimplencia', urgente: true,
      titulo: `${atrasadosR.length} cliente(s) em atraso`,
      detalhe: `R$ ${soma(atrasadosR, (l) => l.saldo).toFixed(2)} vencidos`,
      itens: atrasadosR.slice(0, 10),
    })
  }

  const limiteP = emDias(num(c.diasAntesVencimentoPagar) || 5)
  const pertoP = pagarLinhas.filter((l) => l.situacao === 'a_vencer' && l.vencimento <= limiteP)
  if (pertoP.length) {
    a.push({
      tipo: 'pagar_vencendo', urgente: false,
      titulo: `${pertoP.length} conta(s) a pagar vencendo`,
      detalhe: `R$ ${soma(pertoP, (l) => l.saldo).toFixed(2)} até ${limiteP.split('-').reverse().join('/')}`,
      itens: pertoP.slice(0, 10),
    })
  }

  const atrasadosP = pagarLinhas.filter((l) => l.situacao === 'atrasado')
  if (atrasadosP.length) {
    a.push({
      tipo: 'pagar_atrasado', urgente: true,
      titulo: `${atrasadosP.length} conta(s) atrasada(s)`,
      detalhe: `R$ ${soma(atrasadosP, (l) => l.saldo).toFixed(2)} vencidos`,
      itens: atrasadosP.slice(0, 10),
    })
  }

  const minimo = num(c.estoqueMinimo) || 2
  const baixo = (dados.produtos || []).filter((p) => p.situacao === 'A' && p.tipo === 'P' && p.saldo > 0 && p.saldo <= minimo)
  const zerado = (dados.produtos || []).filter((p) => p.situacao === 'A' && p.tipo === 'P' && p.saldo <= 0)
  if (baixo.length || zerado.length) {
    a.push({
      tipo: 'estoque', urgente: zerado.length > 0,
      titulo: `${zerado.length} produto(s) sem estoque, ${baixo.length} acabando`,
      detalhe: 'Saldo vindo da Bling',
      itens: [...zerado, ...baixo].slice(0, 12).map((p) => ({ nome: p.nome, codigo: p.codigo, saldo: p.saldo })),
    })
  }

  const pendentes = (dados.pedidos || []).filter((p) => p.origem === 'pendente' && pedidoVale(p))
  if (pendentes.length) {
    a.push({
      tipo: 'origem_pendente', urgente: false,
      titulo: `${pendentes.length} pedido(s) sem origem definida`,
      detalhe: 'Classifique o canal de venda para separar loja física de Mercado Livre',
      itens: pendentes.slice(0, 10).map((p) => ({ numero: p.numero, canal: p.canal, total: p.total })),
    })
  }

  if (c.avisarSaldoNegativo !== false) {
    const negativos = (projecao || []).filter((m) => m.saldoProjetado < 0)
    if (negativos.length) {
      a.push({
        tipo: 'saldo_negativo', urgente: negativos[0]?.mes === mesDe(hoje),
        titulo: `Saldo projetado negativo em ${negativos.length} mês(es)`,
        detalhe: negativos.slice(0, 4).map((m) => `${m.rotulo}: R$ ${m.saldoProjetado.toFixed(2)}`).join(' · '),
        itens: negativos.slice(0, 6),
      })
    }
  }

  return a
}

/* ===== estoque ===== */

export function montarEstoque(dados, { cfg } = {}) {
  const produtos = (dados.produtos || []).filter((p) => p.tipo !== 'S')
  const minimo = num(cfg?.alertas?.estoqueMinimo) || 2
  const ativos = produtos.filter((p) => p.situacao === 'A')

  // Saída por produto, dos pedidos válidos dos últimos 90 dias.
  const corte = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10)
  const saida = new Map()
  for (const p of dados.pedidos || []) {
    if (!pedidoVale(p) || !p.data || p.data < corte) continue
    for (const i of p.itens || []) {
      const k = String(i.produtoId ?? i.codigo ?? '')
      if (!k) continue
      saida.set(k, cent((saida.get(k) || 0) + num(i.quantidade)))
    }
  }
  const saidaDe = (p) => saida.get(String(p.blingId)) ?? saida.get(String(p.codigo)) ?? 0

  const lista = ativos.map((p) => ({
    id: p.id, blingId: p.blingId, nome: p.nome, codigo: p.codigo,
    saldo: num(p.saldo), custo: p.precoCusto, preco: num(p.preco),
    valorCusto: p.precoCusto === null ? null : cent(num(p.precoCusto) * num(p.saldo)),
    valorVenda: cent(num(p.preco) * num(p.saldo)),
    saida90: saidaDe(p),
    margem: p.precoCusto ? Math.round(((num(p.preco) - num(p.precoCusto)) / num(p.preco)) * 1000) / 10 : null,
    imagem: p.imagem || '',
  }))

  const comCusto = lista.filter((p) => p.valorCusto !== null)
  return {
    produtos: lista.sort((a, b) => b.valorVenda - a.valorVenda),
    total: lista.length,
    semCusto: lista.length - comCusto.length,
    valorACusto: soma(comCusto, (p) => p.valorCusto),
    valorDeVenda: soma(lista, (p) => p.valorVenda),
    semEstoque: lista.filter((p) => p.saldo <= 0).length,
    estoqueBaixo: lista.filter((p) => p.saldo > 0 && p.saldo <= minimo).length,
    maiorSaida: [...lista].sort((a, b) => b.saida90 - a.saida90).filter((p) => p.saida90 > 0).slice(0, 15),
    paradas: lista.filter((p) => p.saida90 === 0 && p.saldo > 0).sort((a, b) => b.valorCusto - a.valorCusto).slice(0, 15),
    // Divergência com a obra: material pego na loja e ainda não devolvido nem baixado.
    emObra: (dados.ordens || []).flatMap((o) => (Array.isArray(o.materiais) ? o.materiais : [])
      .filter((m) => m.pegoNaLoja && num(m.qtdPega) - num(m.qtdUsada) > 0)
      .map((m) => ({ os: o.numero, cliente: o.cliente, descricao: m.descricao, qtd: num(m.qtdPega) - num(m.qtdUsada), un: m.unidade || 'UN' }))),
  }
}

export { COLECOES }
