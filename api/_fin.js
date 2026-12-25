// FINANCEIRO — núcleo do módulo. Permissão, coleções, contas e projeção.
//
// REGRA DE OURO DESTE ARQUIVO: o cálculo do financeiro acontece AQUI, no servidor.
// O navegador da funcionária nunca recebe faturamento, lucro, margem, saldo, dívida com
// fornecedor nem conta a receber de outro cliente — não é a tela que esconde, é o
// servidor que não manda. Quem pede sem ser dono recebe 403.

import { lerColecao, gravar, donoDoSistema } from './prospect/_lib.js'

const SB_URL = () => process.env.VITE_SUPABASE_URL
const SB_ANON = () => process.env.VITE_SUPABASE_ANON_KEY
const SB_SERVICE = () => process.env.SUPABASE_SERVICE_ROLE_KEY

/* ===== coleções ===== */

export const COLECOES = {
  despesas: 'fin_despesas',
  fornecedores: 'fin_fornecedores',   // compras parceladas e boletos de fornecedor
  receber: 'fin_receber',             // contas a receber próprias (serviços, instalação)
  pagamentos: 'fin_pagamentos',       // baixas: recebimentos e pagamentos parciais
  auditoria: 'fin_auditoria',
  blingPedidos: 'bling_pedidos',
  blingProdutos: 'bling_produtos',
  blingReceber: 'bling_contas_receber',
  blingPagar: 'bling_contas_pagar',
  blingContatos: 'bling_contatos',
  blingCanais: 'bling_canais',
}

/* ===== quem é quem — conferido no servidor, nunca na tela ===== */

export const PAPEIS = { DONO: 'dono', ESCRITORIO: 'escritorio', TECNICO: 'tecnico' }

const donosDoAmbiente = () => String(process.env.TRON_DONOS || 'acesso@vigiar.app')
  .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)

// Lê a equipe com a chave de serviço: a funcionária não precisa (nem deve) conseguir
// listar quem é dono para que o servidor saiba o papel dela.
async function equipeDoBanco() {
  const servico = SB_SERVICE()
  if (!servico) return []
  const r = await fetch(
    `${SB_URL()}/rest/v1/orc_registros?colecao=eq.config&id=eq.equipe&select=dados`,
    { headers: { apikey: servico, Authorization: `Bearer ${servico}` } },
  )
  if (!r.ok) return []
  const linhas = await r.json()
  return linhas?.[0]?.dados?.membros || []
}

// Identifica quem está chamando a partir do JWT do Supabase e devolve o papel real.
// Devolve null quando o token não vale: aí não é "sem permissão", é "sem login".
export async function identificar(jwt) {
  if (!jwt) return null
  const r = await fetch(`${SB_URL()}/auth/v1/user`, {
    headers: { apikey: SB_ANON(), Authorization: `Bearer ${jwt}` },
  })
  if (!r.ok) return null
  const u = await r.json()
  const email = String(u?.email || '').toLowerCase()
  if (!u?.id || !email) return null

  const equipe = await equipeDoBanco()
  const eu = equipe.find((m) => String(m.email || '').toLowerCase() === email)
  const donosEquipe = equipe.filter((m) => m.papel === 'dono')
    .map((m) => String(m.email || '').toLowerCase())

  // Dono: está marcado como dono na equipe OU na variável do servidor. Se ninguém está
  // marcado na equipe, vale só a variável — nunca "todo mundo".
  const ehDono = donosEquipe.includes(email) || donosDoAmbiente().includes(email)
  const papel = ehDono ? PAPEIS.DONO
    : eu?.papel === 'tecnico' ? PAPEIS.TECNICO
      : PAPEIS.ESCRITORIO

  return { id: u.id, email, nome: eu?.nome || '', papel, ehDono }
}

export class SemPermissao extends Error {
  constructor(mensagem = 'Esta área é só do administrador.') {
    super(mensagem)
    this.status = 403
  }
}

export function exigirDono(quem) {
  if (!quem) { const e = new Error('Entre no sistema.'); e.status = 401; throw e }
  if (quem.papel !== PAPEIS.DONO) throw new SemPermissao()
  return quem
}

// Pode lançar despesa/compra pelo Tron Financeiro: dono e escritório. Técnico não.
export function exigirLancador(quem) {
  if (!quem) { const e = new Error('Entre no sistema.'); e.status = 401; throw e }
  if (quem.papel === PAPEIS.TECNICO) {
    throw new SemPermissao('Lançamento financeiro é do escritório.')
  }
  return quem
}

/* ===== cabeçalhos =====
   A funcionária NÃO tem acesso de leitura às coleções financeiras no banco (ver
   supabase/financeiro-acesso.sql). Por isso o lançamento dela é gravado pelo servidor,
   com a chave de serviço, depois de validado aqui. */

export function cabDeServico() {
  const servico = SB_SERVICE()
  if (!servico) throw new Error('Falta SUPABASE_SERVICE_ROLE_KEY na Vercel.')
  return { apikey: servico, Authorization: `Bearer ${servico}` }
}

export const cabDoDono = (jwt) => ({ apikey: SB_ANON(), Authorization: `Bearer ${jwt}` })

/* ===== categorias ===== */

export const CATEGORIAS_PADRAO = [
  { id: 'aluguel', nome: 'Aluguel', fixa: true },
  { id: 'energia', nome: 'Energia elétrica', fixa: true },
  { id: 'agua', nome: 'Água', fixa: true },
  { id: 'internet', nome: 'Internet', fixa: true },
  { id: 'telefonia', nome: 'Telefonia', fixa: true },
  { id: 'salarios', nome: 'Salários', fixa: true },
  { id: 'comissoes', nome: 'Comissões', fixa: false },
  { id: 'combustivel', nome: 'Combustível', fixa: false },
  { id: 'veiculos', nome: 'Veículos', fixa: false },
  { id: 'supermercado', nome: 'Supermercado', fixa: false },
  { id: 'alimentacao', nome: 'Alimentação', fixa: false },
  { id: 'ferramentas', nome: 'Ferramentas', fixa: false },
  { id: 'escritorio', nome: 'Material de escritório', fixa: false },
  { id: 'marketing', nome: 'Marketing', fixa: false },
  { id: 'impostos', nome: 'Impostos', fixa: true },
  { id: 'contabilidade', nome: 'Contabilidade', fixa: true },
  { id: 'softwares', nome: 'Softwares e assinaturas', fixa: true },
  { id: 'manutencao', nome: 'Manutenção', fixa: false },
  { id: 'mercadoria', nome: 'Compra de mercadoria', fixa: false, estoque: true },
  { id: 'outras', nome: 'Outras despesas', fixa: false },
]

export const CONFIG_PADRAO = {
  categorias: CATEGORIAS_PADRAO,
  alertas: {
    diasAntesVencimentoReceber: 3,
    diasAntesVencimentoPagar: 5,
    estoqueMinimo: 2,
    avisarSaldoNegativo: true,
  },
  canaisManuais: {},
}

export async function lerConfigFin(cab) {
  const r = await fetch(
    `${SB_URL()}/rest/v1/orc_registros?colecao=eq.config&id=eq.financeiro&select=dados`,
    { headers: cab },
  )
  if (!r.ok) return CONFIG_PADRAO
  const linhas = await r.json()
  const g = linhas?.[0]?.dados || {}
  return {
    ...CONFIG_PADRAO, ...g,
    categorias: g.categorias?.length ? g.categorias : CATEGORIAS_PADRAO,
    alertas: { ...CONFIG_PADRAO.alertas, ...(g.alertas || {}) },
  }
}

export async function gravarConfigFin(cab, uid, cfg) {
  const r = await fetch(`${SB_URL()}/rest/v1/orc_registros?on_conflict=colecao,id`, {
    method: 'POST',
    headers: { ...cab, 'content-type': 'application/json', Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify([{
      ...(uid ? { user_id: uid } : {}),
      colecao: 'config', id: 'financeiro', dados: cfg,
      excluido: false, atualizado_em: new Date().toISOString(),
    }]),
  })
  if (!r.ok) throw new Error('Não consegui salvar a configuração do financeiro.')
}

/* ===== auditoria — exigência do pedido: histórico de tudo ===== */

export async function auditar(cab, uid, { o, quem, alvo, antes, depois, detalhe }) {
  const linha = {
    id: `aud-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    em: new Date().toISOString(),
    o,                              // criou | alterou | cancelou | baixou | sincronizou
    por: quem?.email || 'servidor',
    papel: quem?.papel || 'servidor',
    alvo: alvo || '',
    detalhe: detalhe || '',
    antes: antes || null,
    depois: depois || null,
  }
  try { await gravar(COLECOES.auditoria, [linha], cab, uid) } catch (e) {
    // Auditoria não pode derrubar a operação; registra no log da função.
    console.error('[fin] auditoria falhou', e)
  }
  return linha
}

/* ===== utilidades de dinheiro e data ===== */

export const num = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  const t = String(v ?? '').trim().replace(/\s|R\$/g, '')
  if (!t) return 0
  // Aceita 1.234,56 e 1234.56
  const normal = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t
  const x = Number(normal)
  return Number.isFinite(x) ? x : 0
}
export const cent = (v) => Math.round(num(v) * 100) / 100
export const mesDe = (d) => String(d || '').slice(0, 7)
export const hojeBR = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())
export const idDe = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

export function somarMeses(mes, n) {
  const [a, m] = String(mes).split('-').map(Number)
  const d = new Date(Date.UTC(a, (m - 1) + n, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

export function mesesDaqui(quantos, de = hojeBR()) {
  const base = mesDe(de)
  return Array.from({ length: quantos }, (_, i) => somarMeses(base, i))
}

/* ===== situação de uma parcela ===== */

export const STATUS_RECEBER = [
  'a_vencer', 'vence_hoje', 'recebido', 'recebido_parcial', 'atrasado', 'renegociado', 'cancelado',
]
export const ROTULO_RECEBER = {
  a_vencer: 'A vencer', vence_hoje: 'Vence hoje', recebido: 'Recebido',
  recebido_parcial: 'Recebido parcialmente', atrasado: 'Atrasado',
  renegociado: 'Renegociado', cancelado: 'Cancelado',
}

// A situação é CALCULADA a partir do que foi recebido e do vencimento. Só "renegociado"
// e "cancelado" são marcados à mão, porque são decisão de pessoa, não de conta.
export function situacaoParcela(p, hoje = hojeBR()) {
  if (p.cancelada) return 'cancelado'
  if (p.renegociada) return 'renegociado'
  const total = cent(p.valor)
  const pago = cent(p.recebido ?? p.pago ?? 0)
  if (pago >= total - 0.005 && total > 0) return 'recebido'
  if (pago > 0) return p.vencimento && p.vencimento < hoje ? 'atrasado' : 'recebido_parcial'
  if (!p.vencimento) return 'a_vencer'
  if (p.vencimento < hoje) return 'atrasado'
  if (p.vencimento === hoje) return 'vence_hoje'
  return 'a_vencer'
}

export const saldoParcela = (p) => Math.max(0, cent(p.valor) - cent(p.recebido ?? p.pago ?? 0))

/* ===== parcelamento =====
   "R$ 9.000 em três boletos de R$ 3.000, vencendo em janeiro, fevereiro e março."
   O centavo que sobra na divisão vai na ÚLTIMA parcela, para a soma fechar exata. */

export function montarParcelas({ total, quantidade, primeiroVencimento, periodicidade = 'mensal', valorParcela }) {
  const q = Math.max(1, Math.floor(Number(quantidade) || 1))
  const t = cent(total)
  const fixo = valorParcela ? cent(valorParcela) : null
  const base = fixo ?? Math.floor((t / q) * 100) / 100
  const parcelas = []
  let acumulado = 0
  for (let i = 0; i < q; i += 1) {
    const ultimo = i === q - 1
    const valor = ultimo ? cent(t - acumulado) : base
    acumulado = cent(acumulado + valor)
    parcelas.push({
      numero: i + 1,
      valor,
      vencimento: avancar(primeiroVencimento, i, periodicidade),
      recebido: 0,
    })
  }
  return parcelas
}

function avancar(dataISO, passos, periodicidade) {
  if (!dataISO) return null
  if (passos === 0) return dataISO
  const [a, m, d] = String(dataISO).split('-').map(Number)
  if (periodicidade === 'semanal') {
    const x = new Date(Date.UTC(a, m - 1, d + 7 * passos))
    return x.toISOString().slice(0, 10)
  }
  if (periodicidade === 'quinzenal') {
    const x = new Date(Date.UTC(a, m - 1, d + 15 * passos))
    return x.toISOString().slice(0, 10)
  }
  // Mensal: dia 31 em mês curto cai no último dia do mês, não vira dia 1 do seguinte.
  const alvo = new Date(Date.UTC(a, (m - 1) + passos, 1))
  const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate()
  alvo.setUTCDate(Math.min(d, ultimo))
  return alvo.toISOString().slice(0, 10)
}

/* ===== duplicidade =====
   Antes de gravar, procura lançamento igual. Mesmo valor + mesma data + mesma
   categoria/fornecedor em até 3 dias é candidato a repetido. */

export function possivelDuplicata(novo, existentes, { diasJanela = 3 } = {}) {
  const v = cent(novo.valor ?? novo.total)
  if (!v) return null
  const dia = novo.data || novo.dataCompra || novo.emitidoEm
  const chave = String(novo.categoria || novo.fornecedor || novo.cliente || '').toLowerCase().trim()
  for (const e of existentes) {
    if (e.cancelada || e.cancelado) continue
    const ve = cent(e.valor ?? e.total)
    if (Math.abs(ve - v) > 0.005) continue
    const de = e.data || e.dataCompra || e.emitidoEm
    if (dia && de) {
      const dif = Math.abs((new Date(dia) - new Date(de)) / 86400000)
      if (dif > diasJanela) continue
    }
    const ce = String(e.categoria || e.fornecedor || e.cliente || '').toLowerCase().trim()
    if (chave && ce && chave !== ce) continue
    return e
  }
  return null
}

/* ===== leitura consolidada =====
   Uma só função lê tudo que o painel precisa, para não ficar indo ao banco de pedaço
   em pedaço. Só o dono chega aqui. */

export async function lerTudo(cab) {
  const [
    despesas, fornecedores, receber, pedidos, produtos, blingReceber, blingPagar, canais,
    orcamentos, ordens, clientes, caixa, cfg,
  ] = await Promise.all([
    lerColecao(COLECOES.despesas, cab, { limite: 6000 }),
    lerColecao(COLECOES.fornecedores, cab, { limite: 4000 }),
    lerColecao(COLECOES.receber, cab, { limite: 6000 }),
    lerColecao(COLECOES.blingPedidos, cab, { limite: 8000 }),
    lerColecao(COLECOES.blingProdutos, cab, { limite: 6000 }),
    lerColecao(COLECOES.blingReceber, cab, { limite: 6000 }),
    lerColecao(COLECOES.blingPagar, cab, { limite: 6000 }),
    lerColecao(COLECOES.blingCanais, cab, { limite: 200 }),
    lerColecao('orcamentos', cab, { limite: 6000 }),
    lerColecao('ordens', cab, { limite: 6000 }),
    lerColecao('clientes', cab, { limite: 6000 }),
    lerColecao('caixa', cab, { limite: 3000 }),
    lerConfigFin(cab),
  ])
  return { despesas, fornecedores, receber, pedidos, produtos, blingReceber, blingPagar, canais, orcamentos, ordens, clientes, caixa, cfg }
}
