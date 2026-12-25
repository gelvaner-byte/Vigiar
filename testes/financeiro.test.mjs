// Testes do módulo financeiro e da leitura da Bling. Roda sem rede: nada aqui chama a
// Bling, o Supabase nem a Anthropic.
//   node testes/financeiro.test.mjs
import assert from 'node:assert/strict'

process.env.VITE_SUPABASE_URL = 'https://exemplo.supabase.co'
process.env.VITE_SUPABASE_ANON_KEY = 'anon'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'servico'
process.env.BLING_CLIENT_ID = 'cid'
process.env.BLING_CLIENT_SECRET = 'csecret'

const fin = await import('../api/_fin.js')
const painel = await import('../api/_fin_painel.js')
const sync = await import('../api/_bling_sync.js')
const bling = await import('../api/_bling.js')
const agente = await import('../api/_fin_agente.js')

let passou = 0
const ok = (nome, fn) => {
  try { fn(); passou += 1; console.log(`  ok  ${nome}`) }
  catch (e) { console.error(`FALHOU  ${nome}\n        ${e.message}`); process.exitCode = 1 }
}

const HOJE = '2026-12-25'
const CATS = fin.CATEGORIAS_PADRAO

/* ===================== dinheiro ===================== */

console.log('\nLeitura de valor')
ok('entende 1.234,56 (jeito brasileiro)', () => assert.equal(fin.num('1.234,56'), 1234.56))
ok('entende 1234.56 (jeito do computador)', () => assert.equal(fin.num('1234.56'), 1234.56))
ok('entende R$ 12,00', () => assert.equal(fin.num('R$ 12,00'), 12))
ok('texto sem número vira zero, não NaN', () => assert.equal(fin.num('abc'), 0))
ok('vazio vira zero', () => { assert.equal(fin.num(''), 0); assert.equal(fin.num(null), 0) })
ok('arredonda em centavo', () => assert.equal(fin.cent(10.005 + 0.001), 10.01))

/* ===================== parcelamento ===================== */

console.log('\nParcelamento')
ok('9.000 em 3 boletos de 3.000, janeiro a março', () => {
  const p = fin.montarParcelas({ total: 9000, quantidade: 3, primeiroVencimento: '2027-01-15' })
  assert.equal(p.length, 3)
  assert.deepEqual(p.map((x) => x.valor), [3000, 3000, 3000])
  assert.deepEqual(p.map((x) => x.vencimento), ['2027-01-15', '2027-02-15', '2027-03-15'])
})
ok('a soma das parcelas fecha exato mesmo com dízima', () => {
  const p = fin.montarParcelas({ total: 100, quantidade: 3, primeiroVencimento: '2027-01-10' })
  assert.equal(fin.cent(p.reduce((s, x) => s + x.valor, 0)), 100)
  // O centavo que sobra vai na última, não some nem duplica.
  assert.deepEqual(p.map((x) => x.valor), [33.33, 33.33, 33.34])
})
ok('dia 31 em mês curto cai no último dia, não vira dia 1 do mês seguinte', () => {
  const p = fin.montarParcelas({ total: 300, quantidade: 3, primeiroVencimento: '2027-01-31' })
  assert.deepEqual(p.map((x) => x.vencimento), ['2027-01-31', '2027-02-28', '2027-03-31'])
})
ok('vira o ano corretamente', () => {
  const p = fin.montarParcelas({ total: 200, quantidade: 2, primeiroVencimento: '2026-12-10' })
  assert.deepEqual(p.map((x) => x.vencimento), ['2026-12-10', '2027-01-10'])
})
ok('quinzenal e semanal respeitam o intervalo', () => {
  assert.equal(fin.montarParcelas({ total: 100, quantidade: 2, primeiroVencimento: '2027-01-01', periodicidade: 'quinzenal' })[1].vencimento, '2027-01-16')
  assert.equal(fin.montarParcelas({ total: 100, quantidade: 2, primeiroVencimento: '2027-01-01', periodicidade: 'semanal' })[1].vencimento, '2027-01-08')
})

/* ===================== situação da parcela ===================== */

console.log('\nSituação da parcela')
const parc = (x) => ({ valor: 100, recebido: 0, ...x })
ok('vencimento no futuro = a vencer', () => assert.equal(fin.situacaoParcela(parc({ vencimento: '2027-01-10' }), HOJE), 'a_vencer'))
ok('vencimento hoje = vence hoje', () => assert.equal(fin.situacaoParcela(parc({ vencimento: HOJE }), HOJE), 'vence_hoje'))
ok('vencimento passado e nada pago = atrasado', () => assert.equal(fin.situacaoParcela(parc({ vencimento: '2026-11-10' }), HOJE), 'atrasado'))
ok('pago tudo = recebido, mesmo vencido', () => assert.equal(fin.situacaoParcela(parc({ vencimento: '2026-11-10', recebido: 100 }), HOJE), 'recebido'))
ok('pago parte, ainda no prazo = recebido parcialmente', () => assert.equal(fin.situacaoParcela(parc({ vencimento: '2027-01-10', recebido: 40 }), HOJE), 'recebido_parcial'))
ok('pago parte e já venceu = atrasado', () => assert.equal(fin.situacaoParcela(parc({ vencimento: '2026-11-10', recebido: 40 }), HOJE), 'atrasado'))
ok('cancelada e renegociada mandam mais que a data', () => {
  assert.equal(fin.situacaoParcela(parc({ vencimento: '2026-11-10', cancelada: true }), HOJE), 'cancelado')
  assert.equal(fin.situacaoParcela(parc({ vencimento: '2026-11-10', renegociada: true }), HOJE), 'renegociado')
})
ok('centavo de diferença não impede a quitação', () => {
  assert.equal(fin.situacaoParcela(parc({ vencimento: HOJE, recebido: 99.997 }), HOJE), 'recebido')
})
ok('saldo nunca fica negativo', () => assert.equal(fin.saldoParcela(parc({ recebido: 150 })), 0))

/* ===================== duplicidade ===================== */

console.log('\nDuplicidade')
const desp = (x) => ({ id: 'a', descricao: 'Supermercado', categoria: 'supermercado', valor: 12, data: HOJE, ...x })
ok('mesmo valor, mesma data, mesma categoria = suspeita', () => {
  assert.ok(fin.possivelDuplicata(desp({ id: 'b' }), [desp()]))
})
ok('valor diferente não é duplicata', () => {
  assert.equal(fin.possivelDuplicata(desp({ id: 'b', valor: 13 }), [desp()]), null)
})
ok('mais de 3 dias de distância não é duplicata', () => {
  assert.equal(fin.possivelDuplicata(desp({ id: 'b', data: '2026-12-15' }), [desp()]), null)
})
ok('categoria diferente não é duplicata', () => {
  assert.equal(fin.possivelDuplicata(desp({ id: 'b', categoria: 'combustivel' }), [desp()]), null)
})
ok('lançamento cancelado não conta como duplicata', () => {
  assert.equal(fin.possivelDuplicata(desp({ id: 'b' }), [desp({ cancelada: true })]), null)
})

/* ===================== Bling: origem do pedido ===================== */

console.log('\nOrigem do pedido (Bling)')
const canais = [
  { id: 11, descricao: 'Mercado Livre', tipo: 'MercadoLivre', agrupador: 3 },
  { id: 22, descricao: 'Loja Shopee', tipo: 'Shopee', agrupador: 3 },
]
const mapa = sync.classificarCanais(canais)

ok('pedido sem canal nenhum é da loja física', () => {
  const r = sync.origemDoPedido({ id: 1 }, mapa)
  assert.equal(r.origem, 'loja')
})
ok('canal do Mercado Livre é identificado pelo nome', () => {
  assert.equal(sync.origemDoPedido({ loja: { id: 11 } }, mapa).origem, 'mercadolivre')
})
ok('canal desconhecido NÃO vira loja física: fica pendente', () => {
  const r = sync.origemDoPedido({ loja: { id: 22 } }, mapa)
  assert.equal(r.origem, 'pendente')
  assert.match(r.motivo, /não classificado/)
})
ok('canal nunca visto também fica pendente', () => {
  assert.equal(sync.origemDoPedido({ loja: { id: 999 } }, mapa).origem, 'pendente')
})
ok('CNPJ do Mercado Livre como intermediador resolve o pendente', () => {
  const r = sync.origemDoPedido({ loja: { id: 22 }, intermediador: { cnpj: '03.361.252/0001-34' } }, mapa)
  assert.equal(r.origem, 'mercadolivre')
  assert.match(r.motivo, /CNPJ/)
})
ok('classificação manual do dono vence a automática', () => {
  const m = sync.classificarCanais(canais, { 22: 'loja' })
  const r = sync.origemDoPedido({ loja: { id: 22 } }, m)
  assert.equal(r.origem, 'loja')
  assert.match(r.motivo, /por você/)
})

/* ===================== Bling: conversão do pedido ===================== */

console.log('\nConversão do pedido')
const pedidoBling = {
  id: 500, numero: 77, data: '2026-12-20', total: 1000, totalProdutos: 950,
  contato: { id: 9, nome: 'Cliente Teste', numeroDocumento: '12345678901' },
  situacao: { id: 1, valor: 1 }, loja: { id: 11 },
  itens: [{ codigo: 'CAM-01', quantidade: 2, valor: 400, desconto: 0, produto: { id: 70 }, descricao: 'Câmera' }],
  parcelas: [{ id: 1, dataVencimento: '2027-01-20', valor: 1000, formaPagamento: { id: 3 } }],
  taxas: { taxaComissao: 130, custoFrete: 40 },
  notaFiscal: { id: 888 },
}
ok('lê número, cliente, total e situação com o nome certo', () => {
  const p = sync.converterPedido(pedidoBling, pedidoBling, mapa)
  assert.equal(p.numero, 77)
  assert.equal(p.cliente, 'Cliente Teste')
  assert.equal(p.total, 1000)
  assert.equal(p.situacaoNome, 'Atendido')
  assert.equal(p.origem, 'mercadolivre')
})
ok('guarda comissão e frete do marketplace', () => {
  const p = sync.converterPedido(pedidoBling, pedidoBling, mapa)
  assert.equal(p.taxaComissao, 130)
  assert.equal(p.custoFrete, 40)
  assert.equal(painel.taxasDoPedido(p), 170)
})
ok('a nota fiscal fica como referência, não como outra venda', () => {
  const p = sync.converterPedido(pedidoBling, pedidoBling, mapa)
  assert.equal(p.notaFiscalId, 888)
  assert.equal(p.total, 1000) // não virou 2000
})
ok('pedido cancelado é marcado como cancelado', () => {
  const p = sync.converterPedido({ ...pedidoBling, situacao: { valor: 2 } }, null, mapa)
  assert.equal(p.cancelado, true)
  assert.equal(painel.pedidoVale(p), false)
})
ok('pedido em digitação não vale como venda', () => {
  const p = sync.converterPedido({ ...pedidoBling, situacao: { valor: 10 } }, null, mapa)
  assert.equal(p.rascunho, true)
  assert.equal(painel.pedidoVale(p), false)
})
ok('desconto por item entra no total do item', () => {
  const p = sync.converterPedido(pedidoBling, {
    ...pedidoBling,
    itens: [{ codigo: 'X', quantidade: 2, valor: 100, desconto: 10, produto: { id: 1 } }],
  }, mapa)
  assert.equal(p.itens[0].total, 180)
})

/* ===================== custo da mercadoria vendida ===================== */

console.log('\nCusto da mercadoria vendida')
const porId = new Map([['70', 150]])
const porCodigo = new Map([['CAM-01', 150]])
ok('calcula o CMV pelo custo cadastrado na Bling', () => {
  const p = sync.converterPedido(pedidoBling, pedidoBling, mapa)
  const c = painel.custoDoPedido(p, porId, porCodigo)
  assert.equal(c.custo, 300) // 2 unidades x 150
  assert.equal(c.semCusto, 0)
})
ok('item sem custo cadastrado NÃO vira custo zero: vira aviso', () => {
  const p = sync.converterPedido(pedidoBling, pedidoBling, mapa)
  const c = painel.custoDoPedido(p, new Map(), new Map())
  assert.equal(c.custo, 0)
  assert.equal(c.semCusto, 1)
})
ok('acha o custo pelo SKU quando não tem id do produto', () => {
  const p = sync.converterPedido(pedidoBling, {
    ...pedidoBling, itens: [{ codigo: 'CAM-01', quantidade: 1, valor: 400, desconto: 0 }],
  }, mapa)
  assert.equal(painel.custoDoPedido(p, new Map(), porCodigo).custo, 150)
})

/* ===================== painel ===================== */

console.log('\nPainel')
const pedidos = [
  sync.converterPedido({ ...pedidoBling, id: 1, data: '2026-12-10', total: 1000 }, { ...pedidoBling, id: 1 }, mapa),
  // O detalhe manda sobre a listagem (é o mesmo pedido, com mais campos): por isso o
  // total do detalhe também precisa ser 500 aqui.
  sync.converterPedido(
    { ...pedidoBling, id: 2, data: '2026-12-11', total: 500, loja: undefined, taxas: {} },
    { ...pedidoBling, id: 2, data: '2026-12-11', total: 500, loja: undefined, taxas: {}, itens: [{ codigo: 'CAM-01', quantidade: 1, valor: 500, desconto: 0, produto: { id: 70 } }] },
    mapa,
  ),
  sync.converterPedido({ ...pedidoBling, id: 3, data: '2026-12-12', total: 9999, situacao: { valor: 2 } }, null, mapa),
]
const dadosBase = {
  despesas: [], fornecedores: [], receber: [], blingReceber: [], blingPagar: [],
  canais: [], orcamentos: [], clientes: [], caixa: [],
  pedidos,
  produtos: [{ blingId: 70, codigo: 'CAM-01', precoCusto: 150, preco: 400, saldo: 5, tipo: 'P', situacao: 'A', nome: 'Câmera' }],
  ordens: [{ id: 'os1', numero: 1, status: 'concluida', dataServico: '2026-12-15', valor: 800, cliente: 'Zé' }],
  cfg: fin.CONFIG_PADRAO,
}

ok('faturamento do mês soma pedidos válidos + serviços, e ignora cancelado', () => {
  const r = painel.montarPainel(dadosBase, { hoje: HOJE })
  // 1000 (ML) + 500 (loja) + 800 (serviço) = 2300. Os 9999 cancelados ficam de fora.
  assert.equal(r.periodoAtual.faturamento, 2300)
  assert.equal(r.periodoAtual.mercadolivre, 1000)
  assert.equal(r.periodoAtual.loja, 500)
  assert.equal(r.periodoAtual.servicos, 800)
})
ok('separa Mercado Livre de loja física sem misturar', () => {
  const ml = painel.montarPainel(dadosBase, { hoje: HOJE, origem: 'mercadolivre' })
  assert.equal(ml.periodoAtual.loja, 0)
  assert.equal(ml.periodoAtual.servicos, 0) // serviço não é venda de marketplace
  assert.equal(ml.periodoAtual.mercadolivre, 1000)
})
ok('lucro bruto desconta CMV e taxas do marketplace', () => {
  const r = painel.montarPainel(dadosBase, { hoje: HOJE })
  // CMV: 300 (ML, 2x150) + 150 (loja, 1x150) = 450. Taxas: 170 só no ML.
  assert.equal(r.periodoAtual.cmv, 450)
  assert.equal(r.periodoAtual.taxas, 170)
  assert.equal(r.periodoAtual.lucroBruto, 2300 - 450 - 170)
})
ok('lucro líquido fica NULO quando falta custo cadastrado, e diz por quê', () => {
  const semCusto = { ...dadosBase, produtos: [] }
  const r = painel.montarPainel(semCusto, { hoje: HOJE })
  assert.equal(r.periodoAtual.lucroLiquido, null)
  assert.match(r.periodoAtual.liquidoIndisponivel, /custo cadastrado/i)
})
ok('lucro líquido desconta despesa operacional quando há dados', () => {
  const comDespesa = {
    ...dadosBase,
    despesas: [{ id: 'd1', descricao: 'Energia', categoria: 'energia', valor: 300, data: '2026-12-05', vencimento: '2026-12-05', situacao: 'pago', fixa: true }],
  }
  const r = painel.montarPainel(comDespesa, { hoje: HOJE })
  assert.equal(r.periodoAtual.despesaOperacional, 300)
  assert.equal(r.periodoAtual.lucroLiquido, fin.cent(r.periodoAtual.lucroBruto - 300))
})
ok('compra de mercadoria NÃO entra como despesa do mês', () => {
  const comCompra = {
    ...dadosBase,
    fornecedores: [{
      id: 'f1', fornecedor: 'Intelbras', total: 6000, dataCompra: '2026-12-02', categoria: 'mercadoria',
      parcelas: [{ numero: 1, valor: 6000, vencimento: '2026-12-20', pago: 0 }],
    }],
  }
  const r = painel.montarPainel(comCompra, { hoje: HOJE })
  assert.equal(r.periodoAtual.despesaOperacional, 0)
  assert.equal(r.periodoAtual.compraEstoque, 6000)
})
ok('pedido de origem pendente aparece à parte, não somado à loja', () => {
  const comPendente = {
    ...dadosBase,
    pedidos: [...pedidos, sync.converterPedido({ ...pedidoBling, id: 4, data: '2026-12-13', total: 700, loja: { id: 22 }, intermediador: {} }, null, mapa)],
  }
  const r = painel.montarPainel(comPendente, { hoje: HOJE })
  assert.equal(r.periodoAtual.pendente, 700)
  assert.equal(r.periodoAtual.loja, 500)
})
ok('caixa lançado à mão fica como conferência, nunca somado à receita', () => {
  const r = painel.montarPainel({ ...dadosBase, caixa: [{ id: 'c1', data: '2026-12-10', valor: 500, lucro: 100 }] }, { hoje: HOJE })
  assert.equal(r.periodoAtual.faturamento, 2300) // não virou 2800
  assert.equal(r.conferenciaCaixa.caixaDoMes, 500)
  assert.equal(r.conferenciaCaixa.divergencia, 0)
})
ok('a série traz 12 meses e o mês corrente é o último', () => {
  const r = painel.montarPainel(dadosBase, { hoje: HOJE })
  assert.equal(r.serie.length, 12)
  assert.equal(r.serie[11].mes, '2026-12')
})

/* ===================== contas a receber ===================== */

console.log('\nContas a receber')
const contaReceber = {
  id: 'r1', cliente: 'João da Silva', telefone: '31999990000', descricao: 'Instalação de câmeras',
  total: 1500, parcelas: [
    { numero: 1, valor: 500, vencimento: '2026-11-20', pago: 500 },
    { numero: 2, valor: 500, vencimento: '2026-12-20', pago: 0 },
    { numero: 3, valor: 500, vencimento: '2027-01-20', pago: 0 },
  ],
}
ok('uma linha por parcela, com situação própria', () => {
  const l = painel.aReceber([contaReceber], [], HOJE)
  assert.equal(l.length, 3)
  assert.deepEqual(l.map((x) => x.situacao), ['recebido', 'atrasado', 'a_vencer'])
})
ok('conta da Bling entra junto sem virar faturamento', () => {
  const l = painel.aReceber([], [{ id: 'bcr-1', blingId: 1, situacao: 1, vencimento: '2027-02-10', valor: 200, cliente: 'Maria' }], HOJE)
  assert.equal(l.length, 1)
  assert.equal(l[0].fonte, 'bling')
  assert.equal(l[0].saldo, 200)
})
ok('conta quitada na Bling não entra como saldo a receber', () => {
  const l = painel.aReceber([], [{ id: 'b2', blingId: 2, situacao: 2, vencimento: '2026-12-01', valor: 300 }], HOJE)
  assert.equal(l[0].situacao, 'recebido')
  assert.equal(l[0].saldo, 0)
})
ok('o painel conta o vencido certo', () => {
  const r = painel.montarPainel({ ...dadosBase, receber: [contaReceber] }, { hoje: HOJE })
  assert.equal(r.contas.aReceberTotal, 1000)   // parcelas 2 e 3
  assert.equal(r.contas.aReceberVencido, 500)  // só a 2
  assert.equal(r.contas.inadimplentes, 1)
})

/* ===================== contas a pagar ===================== */

console.log('\nContas a pagar')
const compra = {
  id: 'f1', fornecedor: 'Intelbras', documento: 'NF 123', total: 9000, dataCompra: '2026-12-01',
  categoria: 'mercadoria',
  parcelas: [
    { numero: 1, valor: 3000, vencimento: '2027-01-15', pago: 0 },
    { numero: 2, valor: 3000, vencimento: '2027-02-15', pago: 0 },
    { numero: 3, valor: 3000, vencimento: '2027-03-15', pago: 0 },
  ],
}
ok('as três parcelas caem cada uma no seu mês', () => {
  const l = painel.aPagar([], [compra], [], HOJE)
  assert.deepEqual(l.map((x) => x.vencimento), ['2027-01-15', '2027-02-15', '2027-03-15'])
  assert.deepEqual(l.map((x) => x.saldo), [3000, 3000, 3000])
})
ok('quanto tenho a pagar neste mês e no próximo', () => {
  const dados = {
    ...dadosBase,
    despesas: [{ id: 'd1', descricao: 'Aluguel', categoria: 'aluguel', valor: 2000, vencimento: '2026-12-28', data: '2026-12-01', fixa: true, situacao: 'a_pagar' }],
    fornecedores: [compra],
  }
  const r = painel.montarPainel(dados, { hoje: HOJE })
  assert.equal(r.contas.aPagarMes, 2000)          // o aluguel de dezembro
  assert.equal(r.contas.aPagarProximoMes, 3000)   // o primeiro boleto, em janeiro
  assert.equal(r.contas.aPagarTotal, 11000)
})
ok('a mesma compra não vira despesa da loja e dívida de fornecedor ao mesmo tempo', () => {
  const l = painel.aPagar([], [compra], [], HOJE)
  assert.ok(l.every((x) => x.tipo === 'fornecedor'))
  assert.ok(l.every((x) => x.estoque === true))
})
ok('conta cancelada na Bling fica de fora', () => {
  const l = painel.aPagar([], [], [{ id: 'bcp-9', blingId: 9, situacao: 5, valor: 999, vencimento: '2027-01-01' }], HOJE)
  assert.equal(l.length, 0)
})

/* ===================== projeção ===================== */

console.log('\nProjeção de 12 meses')
ok('as parcelas do fornecedor aparecem nos meses certos', () => {
  const p = painel.projetar({ despesas: [], fornecedores: [compra], receber: [], blingReceber: [], blingPagar: [] }, { hoje: HOJE })
  assert.equal(p.length, 12)
  const jan = p.find((m) => m.mes === '2027-01')
  const fev = p.find((m) => m.mes === '2027-02')
  assert.equal(jan.parcelasFornecedores, 3000)
  assert.equal(fev.parcelasFornecedores, 3000)
})
ok('separa valor confirmado de estimativa', () => {
  const dados = {
    despesas: [{ id: 'd1', descricao: 'Internet', categoria: 'internet', valor: 200, vencimento: '2026-12-10', data: '2026-12-01', fixa: true, recorrente: true, recorrenteDe: 'internet:internet', situacao: 'a_pagar' }],
    fornecedores: [], receber: [contaReceber], blingReceber: [], blingPagar: [],
  }
  const p = painel.projetar(dados, { hoje: HOJE })
  const futuro = p.find((m) => m.mes === '2027-03')
  // Em março não existe lançamento de internet ainda: entra como ESTIMATIVA, marcada.
  assert.ok(futuro.totalEstimado > 0)
  assert.equal(futuro.estimativa.pagar, futuro.totalEstimado)
  assert.equal(futuro.confirmado.pagar, fin.cent(futuro.aPagarTotal - futuro.totalEstimado))
})
ok('saldo projetado = a receber menos a pagar, e acumula', () => {
  const p = painel.projetar({ despesas: [], fornecedores: [compra], receber: [contaReceber], blingReceber: [], blingPagar: [] }, { hoje: HOJE })
  const jan = p.find((m) => m.mes === '2027-01')
  assert.equal(jan.saldoProjetado, fin.cent(jan.receitasPrevistas - jan.aPagarTotal))
  assert.equal(typeof p[11].saldoAcumulado, 'number')
})

/* ===================== alertas ===================== */

console.log('\nAlertas')
ok('avisa inadimplência e conta atrasada', () => {
  const dados = { ...dadosBase, receber: [contaReceber] }
  const a = painel.alertas(dados, [], { hoje: HOJE, cfg: fin.CONFIG_PADRAO })
  assert.ok(a.find((x) => x.tipo === 'inadimplencia' && x.urgente))
})
ok('avisa estoque baixo e zerado', () => {
  const dados = {
    ...dadosBase,
    produtos: [
      { blingId: 1, nome: 'Zerado', codigo: 'Z', saldo: 0, tipo: 'P', situacao: 'A' },
      { blingId: 2, nome: 'Acabando', codigo: 'A', saldo: 1, tipo: 'P', situacao: 'A' },
    ],
  }
  const a = painel.alertas(dados, [], { hoje: HOJE, cfg: fin.CONFIG_PADRAO })
  const e = a.find((x) => x.tipo === 'estoque')
  assert.ok(e && e.urgente)
})
ok('avisa pedido sem origem definida', () => {
  const dados = { ...dadosBase, pedidos: [sync.converterPedido({ ...pedidoBling, loja: { id: 22 }, intermediador: {} }, null, mapa)] }
  const a = painel.alertas(dados, [], { hoje: HOJE, cfg: fin.CONFIG_PADRAO })
  assert.ok(a.find((x) => x.tipo === 'origem_pendente'))
})
ok('avisa saldo projetado negativo', () => {
  const proj = [{ mes: '2027-01', rotulo: 'jan/27', saldoProjetado: -1200 }]
  const a = painel.alertas(dadosBase, proj, { hoje: HOJE, cfg: fin.CONFIG_PADRAO })
  assert.ok(a.find((x) => x.tipo === 'saldo_negativo'))
})
ok('sem nada pendente, não inventa alerta', () => {
  const a = painel.alertas({ ...dadosBase, produtos: [] }, [], { hoje: HOJE, cfg: fin.CONFIG_PADRAO })
  assert.equal(a.length, 0)
})

/* ===================== estoque ===================== */

console.log('\nEstoque')
ok('soma o valor a custo e o potencial de venda', () => {
  const e = painel.montarEstoque(dadosBase, { cfg: fin.CONFIG_PADRAO })
  assert.equal(e.valorACusto, 750)   // 5 x 150
  assert.equal(e.valorDeVenda, 2000) // 5 x 400
  assert.equal(e.total, 1)
})
ok('produto sem custo não entra no valor a custo: entra na contagem de "sem custo"', () => {
  const e = painel.montarEstoque({
    ...dadosBase,
    produtos: [{ blingId: 9, nome: 'X', codigo: 'X', preco: 100, precoCusto: null, saldo: 3, tipo: 'P', situacao: 'A' }],
  }, { cfg: fin.CONFIG_PADRAO })
  assert.equal(e.semCusto, 1)
  assert.equal(e.valorACusto, 0)
  assert.equal(e.valorDeVenda, 300)
})
ok('conta a saída dos últimos 90 dias por produto', () => {
  const e = painel.montarEstoque(dadosBase, { cfg: fin.CONFIG_PADRAO })
  // Pedido 1 (ML, 2 un) + pedido 2 (loja, 1 un). O cancelado não conta.
  assert.equal(e.produtos[0].saida90, 3)
})
ok('material pego na loja e não devolvido aparece como divergência', () => {
  const e = painel.montarEstoque({
    ...dadosBase,
    ordens: [{ numero: 5, cliente: 'Ana', materiais: [{ descricao: 'Cabo', pegoNaLoja: true, qtdPega: 10, qtdUsada: 4, unidade: 'M' }] }],
  }, { cfg: fin.CONFIG_PADRAO })
  assert.equal(e.emObra.length, 1)
  assert.equal(e.emObra[0].qtd, 6)
})
ok('serviço não entra no estoque', () => {
  const e = painel.montarEstoque({ ...dadosBase, produtos: [{ blingId: 1, nome: 'Instalação', tipo: 'S', situacao: 'A', saldo: 0, preco: 100 }] }, { cfg: fin.CONFIG_PADRAO })
  assert.equal(e.total, 0)
})

/* ===================== validação do agente ===================== */

console.log('\nTron Financeiro — validação no servidor')
const ctx = { hoje: HOJE, quem: { email: 'ana@vigiar.app', nome: 'Ana', papel: 'escritorio' }, categorias: CATS }

ok('"Gastei 12 reais no supermercado hoje, paguei no Pix"', () => {
  const p = agente.montarDespesa({
    descricao: 'Supermercado', valor: 12, categoria: 'supermercado',
    data: HOJE, formaPagamento: 'Pix', pago: true,
  }, ctx)
  assert.deepEqual(p.erros, [])
  assert.equal(p.registro.valor, 12)
  assert.equal(p.registro.situacao, 'pago')
  assert.equal(p.registro.categoriaNome, 'Supermercado')
  assert.equal(p.registro.lancadoPor, 'ana@vigiar.app')
})
ok('recusa valor zero ou negativo', () => {
  assert.ok(agente.montarDespesa({ descricao: 'x', valor: 0, categoria: 'outras', data: HOJE }, ctx).erros.length)
  assert.ok(agente.montarDespesa({ descricao: 'x', valor: -5, categoria: 'outras', data: HOJE }, ctx).erros.length)
})
ok('recusa gasto com data no futuro', () => {
  const p = agente.montarDespesa({ descricao: 'x', valor: 10, categoria: 'outras', data: '2027-06-01' }, ctx)
  assert.ok(p.erros.some((e) => /futura/.test(e)))
})
ok('recusa categoria que não existe', () => {
  assert.ok(agente.montarDespesa({ descricao: 'x', valor: 10, categoria: 'cripto', data: HOJE }, ctx).erros.length)
})
ok('recusa valor absurdo (zero a mais)', () => {
  assert.ok(agente.montarDespesa({ descricao: 'x', valor: 90000000, categoria: 'outras', data: HOJE }, ctx).erros.length)
})

ok('"6.000 na Intelbras em 3 boletos de 2.000, primeiro em 15 de janeiro"', () => {
  const p = agente.montarCompra({
    fornecedor: 'Intelbras', total: 6000, dataCompra: HOJE,
    quantidadeParcelas: 3, valorParcela: 2000, primeiroVencimento: '2027-01-15',
    periodicidade: 'mensal', categoria: 'mercadoria',
  }, ctx)
  assert.deepEqual(p.erros, [])
  assert.deepEqual(p.registro.parcelas.map((x) => x.valor), [2000, 2000, 2000])
  assert.deepEqual(p.registro.parcelas.map((x) => x.vencimento), ['2027-01-15', '2027-02-15', '2027-03-15'])
})
ok('parcelada sem a data do primeiro vencimento é recusada, não chutada', () => {
  const p = agente.montarCompra({ fornecedor: 'X', total: 6000, dataCompra: HOJE, quantidadeParcelas: 3, periodicidade: 'mensal' }, ctx)
  assert.ok(p.erros.some((e) => /primeiro vencimento/i.test(e)))
})
ok('parcelada sem dizer a periodicidade é recusada, não vira mensal por conta própria', () => {
  const p = agente.montarCompra({ fornecedor: 'X', total: 6000, dataCompra: HOJE, quantidadeParcelas: 3, primeiroVencimento: '2027-01-15' }, ctx)
  assert.ok(p.erros.some((e) => /mensais/i.test(e)))
})
ok('conta que não fecha é recusada: 3 x 2.500 não dá 6.000', () => {
  const p = agente.montarCompra({
    fornecedor: 'X', total: 6000, dataCompra: HOJE, quantidadeParcelas: 3,
    valorParcela: 2500, primeiroVencimento: '2027-01-15', periodicidade: 'mensal',
  }, ctx)
  assert.ok(p.erros.some((e) => /7500|não R\$ 6000/i.test(e.replace(/\./g, ''))))
})
ok('compra sem fornecedor é recusada', () => {
  assert.ok(agente.montarCompra({ fornecedor: '', total: 100, dataCompra: HOJE }, ctx).erros.length)
})

/* ===================== limites da Bling ===================== */

console.log('\nLimites da Bling')
ok('período maior que um ano é cortado antes de virar 400', () => {
  const j = bling.limitarAUmAno('2020-01-01', '2026-12-25')
  assert.ok(j.inicial >= '2025-12-26', `inicial veio ${j.inicial}`)
  assert.equal(j.final, '2026-12-25')
})
ok('período curto passa intacto', () => {
  const j = bling.limitarAUmAno('2026-12-01', '2026-12-25')
  assert.equal(j.inicial, '2026-12-01')
})
ok('as tabelas da Bling têm os valores documentados', () => {
  assert.equal(bling.SITUACAO_VENDA[1], 'Atendido')
  assert.equal(bling.SITUACAO_VENDA[2], 'Cancelado')
  assert.equal(bling.SITUACAO_CONTA[2], 'Quitado')
  assert.equal(bling.FORMA_PAGAMENTO[17], 'PIX')
  assert.equal(bling.FORMA_PAGAMENTO[15], 'Boleto bancário')
})
ok('a URL de autorização é a oficial, com client_id e state', () => {
  const u = new URL(bling.urlDeAutorizacao('abc'))
  assert.equal(u.origin + u.pathname, 'https://bling.com.br/Api/v3/oauth/authorize')
  assert.equal(u.searchParams.get('response_type'), 'code')
  assert.equal(u.searchParams.get('client_id'), 'cid')
  assert.equal(u.searchParams.get('state'), 'abc')
})
ok('o resumo público nunca devolve token nenhum', () => {
  const r = bling.resumoPublico({ accessToken: 'SEGREDO', refreshToken: 'TAMBEM-SEGREDO', conectadoEm: '2026-12-01T00:00:00Z' })
  assert.equal(JSON.stringify(r).includes('SEGREDO'), false)
  assert.equal(r.conectado, true)
})

/* ===================== permissões ===================== */

console.log('\nPermissões')
ok('técnico não lança nada', () => {
  assert.throws(() => fin.exigirLancador({ papel: 'tecnico' }), /escritório/i)
})
ok('escritório lança mas não entra no painel', () => {
  assert.doesNotThrow(() => fin.exigirLancador({ papel: 'escritorio' }))
  assert.throws(() => fin.exigirDono({ papel: 'escritorio' }), /administrador/i)
})
ok('dono passa nos dois', () => {
  assert.doesNotThrow(() => fin.exigirDono({ papel: 'dono' }))
  assert.doesNotThrow(() => fin.exigirLancador({ papel: 'dono' }))
})
ok('sem login é 401, não 403', () => {
  try { fin.exigirDono(null) } catch (e) { assert.equal(e.status, 401) }
  try { fin.exigirDono({ papel: 'escritorio' }) } catch (e) { assert.equal(e.status, 403) }
})

console.log(`\n${passou} teste(s) passaram.\n`)
