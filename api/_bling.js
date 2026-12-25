// BLING — ligação com o ERP da loja. SÓ LEITURA: daqui não sai nada que altere a Bling.
//
// Tudo que está escrito aqui veio da documentação oficial (OpenAPI 3.0 publicada em
// developer.bling.com.br/referencia, "Bling API 3.0"). Nenhum endereço foi inventado:
//   autorizar   https://bling.com.br/Api/v3/oauth/authorize
//   token       https://bling.com.br/Api/v3/oauth/token
//   API         https://api.bling.com.br/Api/v3
//
// Limites oficiais (developer.bling.com.br/limites) — respeitados abaixo:
//   3 requisições por segundo e 120.000 por dia; estourou, vem 429 TOO_MANY_REQUESTS.
//   Filtro de período maior que um ano devolve 400.
//   20 chamadas ao /oauth/token em 60 segundos BLOQUEIAM O IP por 60 minutos.
// Esse último é o perigoso: por isso o token só é renovado quando falta pouco para
// vencer, com trava para não haver duas renovações ao mesmo tempo.

const SB_URL = () => process.env.VITE_SUPABASE_URL
const SB_ANON = () => process.env.VITE_SUPABASE_ANON_KEY

export const BLING_AUTORIZAR = 'https://bling.com.br/Api/v3/oauth/authorize'
export const BLING_TOKEN = 'https://bling.com.br/Api/v3/oauth/token'
export const BLING_API = 'https://api.bling.com.br/Api/v3'

const CLIENT_ID = () => process.env.BLING_CLIENT_ID || ''
const CLIENT_SECRET = () => process.env.BLING_CLIENT_SECRET || ''
// A Bling usa sempre o link cadastrado no aplicativo dela; este aqui é só para montar a
// volta e conferir que bate com o que você cadastrou.
export const REDIRECT = () => process.env.BLING_REDIRECT_URI || ''

export const configurado = () => !!(CLIENT_ID() && CLIENT_SECRET())

/* ===== onde os tokens moram =====
   Em config/bling, dentro de orc_registros. Nunca saem para o navegador: o endereço
   /api/financeiro devolve apenas se está conectado, desde quando e com qual conta. */

const CHAVE = 'bling'

export async function lerEstado(cab) {
  const r = await fetch(
    `${SB_URL()}/rest/v1/orc_registros?colecao=eq.config&id=eq.${CHAVE}&select=dados`,
    { headers: cab },
  )
  if (!r.ok) return {}
  const linhas = await r.json()
  return linhas?.[0]?.dados || {}
}

export async function gravarEstado(cab, uid, estado) {
  const r = await fetch(`${SB_URL()}/rest/v1/orc_registros?on_conflict=colecao,id`, {
    method: 'POST',
    headers: { ...cab, 'content-type': 'application/json', Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify([{
      ...(uid ? { user_id: uid } : {}),
      colecao: 'config', id: CHAVE, dados: estado,
      excluido: false, atualizado_em: new Date().toISOString(),
    }]),
  })
  if (!r.ok) throw new Error('Não consegui salvar o estado da Bling: ' + (await r.text()))
}

/* ===== o que o painel pode ver (sem token nenhum) ===== */

export function resumoPublico(estado = {}) {
  const expira = estado.expiraEm ? new Date(estado.expiraEm) : null
  return {
    configurado: configurado(),
    conectado: !!estado.refreshToken && !estado.desconectadoEm,
    conectadoEm: estado.conectadoEm || null,
    conectadoPor: estado.conectadoPor || '',
    desconectadoEm: estado.desconectadoEm || null,
    // Quem conectou vê quando a credencial vence, mas nunca o valor dela.
    tokenExpiraEm: expira ? expira.toISOString() : null,
    // O refresh token da Bling vale 30 dias. Se ninguém sincronizar nesse prazo, cai.
    renovaAte: estado.renovaAte || null,
    ultimaSync: estado.ultimaSync || null,
    ultimoErro: estado.ultimoErro || '',
    historico: (estado.historico || []).slice(-10),
  }
}

/* ===== passo 1: mandar o dono autorizar =====
   A documentação diz que redirect_uri e scope são opcionais na chamada de autorização,
   porque a Bling usa sempre o que está cadastrado no aplicativo. O state é nosso: é como
   conferimos, na volta, que o pedido saiu daqui. */

export function urlDeAutorizacao(state) {
  const p = new URLSearchParams({ response_type: 'code', client_id: CLIENT_ID(), state })
  if (REDIRECT()) p.set('redirect_uri', REDIRECT())
  return `${BLING_AUTORIZAR}?${p}`
}

/* ===== passo 2: trocar o código pelo token =====
   O código de autorização vale 30 SEGUNDOS. As credenciais vão no cabeçalho, em Basic
   base64(client_id:client_secret) — a documentação é explícita: "não é permitida a
   inserção destes parâmetros no body". */

const basico = () => 'Basic ' + Buffer.from(`${CLIENT_ID()}:${CLIENT_SECRET()}`).toString('base64')

async function pedirToken(corpo) {
  const r = await fetch(BLING_TOKEN, {
    method: 'POST',
    headers: {
      Authorization: basico(),
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
      '1.0': '1.0',
    },
    body: new URLSearchParams(corpo).toString(),
  })
  const texto = await r.text()
  let dados = {}
  try { dados = JSON.parse(texto) } catch { /* a Bling pode responder texto puro em erro */ }
  if (!r.ok) {
    const e = dados?.error || {}
    throw new Error(
      `Bling recusou o token (${r.status}): ${e.description || e.message || e.type || texto.slice(0, 200)}`,
    )
  }
  if (!dados.access_token) throw new Error('A Bling respondeu sem access_token.')
  return dados
}

// Guarda o que voltou. expires_in vem em segundos; tiro 60s de folga para não usar
// um token que vence no meio da sincronização.
function comToken(estado, dados, extra = {}) {
  const agora = Date.now()
  const vida = Number(dados.expires_in) || 0
  return {
    ...estado,
    accessToken: dados.access_token,
    refreshToken: dados.refresh_token || estado.refreshToken || '',
    tipoToken: dados.token_type || 'Bearer',
    escopos: dados.scope || estado.escopos || '',
    expiraEm: new Date(agora + Math.max(0, vida - 60) * 1000).toISOString(),
    // O refresh token vale 30 dias a partir de agora. Passado isso, é reconectar à mão.
    renovaAte: new Date(agora + 30 * 86400000).toISOString(),
    desconectadoEm: null,
    renovandoEm: null,
    ultimoErro: '',
    ...extra,
  }
}

export async function trocarCodigo({ cab, uid, codigo, quem }) {
  const estado = await lerEstado(cab)
  const dados = await pedirToken({ grant_type: 'authorization_code', code: codigo })
  const novo = comToken(estado, dados, {
    conectadoEm: new Date().toISOString(),
    conectadoPor: quem || '',
    historico: [...(estado.historico || []), { em: new Date().toISOString(), o: 'conectado', por: quem || '' }].slice(-40),
  })
  await gravarEstado(cab, uid, novo)
  return novo
}

export async function desconectar({ cab, uid, quem }) {
  const estado = await lerEstado(cab)
  await gravarEstado(cab, uid, {
    ...estado,
    accessToken: '', refreshToken: '', expiraEm: null, renovaAte: null,
    desconectadoEm: new Date().toISOString(), desconectadoPor: quem || '',
    historico: [...(estado.historico || []), { em: new Date().toISOString(), o: 'desconectado', por: quem || '' }].slice(-40),
  })
}

/* ===== token sempre válido =====
   Renovar demais bloqueia o IP por uma hora (20 chamadas em 60s). Então:
   - só renova se faltar menos de 5 minutos para vencer;
   - uma trava de 2 minutos impede duas renovações simultâneas (cron e painel juntos). */

const FOLGA_MS = 5 * 60 * 1000
const TRAVA_MS = 2 * 60 * 1000

async function tokenValido({ cab, uid, estado }) {
  if (!estado.refreshToken) throw new Error('A Bling não está conectada. Conecte no painel Financeiro.')
  if (estado.renovaAte && new Date(estado.renovaAte) < new Date()) {
    throw new Error(
      'A autorização da Bling passou de 30 dias sem uso e caiu. Reconecte no painel Financeiro.',
    )
  }

  const vencendo = !estado.accessToken || !estado.expiraEm
    || new Date(estado.expiraEm).getTime() - Date.now() < FOLGA_MS
  if (!vencendo) return { estado, token: estado.accessToken }

  // Outra execução já está renovando agora? Espera a vez dela em vez de pedir de novo.
  if (estado.renovandoEm && Date.now() - new Date(estado.renovandoEm).getTime() < TRAVA_MS) {
    await new Promise((r) => setTimeout(r, 2500))
    const fresco = await lerEstado(cab)
    if (fresco.accessToken && fresco.expiraEm && new Date(fresco.expiraEm).getTime() > Date.now()) {
      return { estado: fresco, token: fresco.accessToken }
    }
  }

  await gravarEstado(cab, uid, { ...estado, renovandoEm: new Date().toISOString() })
  try {
    const dados = await pedirToken({ grant_type: 'refresh_token', refresh_token: estado.refreshToken })
    const novo = comToken(estado, dados)
    await gravarEstado(cab, uid, novo)
    return { estado: novo, token: novo.accessToken }
  } catch (e) {
    await gravarEstado(cab, uid, {
      ...estado, renovandoEm: null, ultimoErro: String(e.message || e),
    })
    throw e
  }
}

/* ===== chamada à API, com o freio dos 3 por segundo =====
   O freio é por execução da função (a Vercel não compartilha memória entre execuções),
   que é exatamente onde a rajada acontece: dentro do laço da sincronização. */

const INTERVALO_MS = 360 // 3 por segundo seriam 334ms; 360 dá margem de relógio
let proximaLivre = 0

async function esperarVez() {
  const agora = Date.now()
  const quando = Math.max(agora, proximaLivre)
  proximaLivre = quando + INTERVALO_MS
  if (quando > agora) await new Promise((r) => setTimeout(r, quando - agora))
}

export class ErroBling extends Error {
  constructor(mensagem, { status, tipo, caminho } = {}) {
    super(mensagem)
    this.status = status
    this.tipo = tipo
    this.caminho = caminho
  }
}

// Uma chamada GET à Bling. Trata 429 (espera e repete), 401 (renova uma vez) e
// devolve o corpo já em objeto.
export async function blingGet(sessao, caminho, query = {}, tentativa = 0) {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === '') continue
    if (Array.isArray(v)) { for (const x of v) p.append(k, String(x)) } else p.set(k, String(v))
  }
  const url = `${BLING_API}${caminho}${p.toString() ? `?${p}` : ''}`

  await esperarVez()
  const r = await fetch(url, {
    headers: { Authorization: `Bearer ${sessao.token}`, accept: 'application/json' },
  })

  if (r.status === 429) {
    const corpo = await r.json().catch(() => ({}))
    const porDia = corpo?.error?.period === 'day'
    if (porDia || tentativa >= 3) {
      throw new ErroBling(
        porDia
          ? 'Limite diário de 120.000 requisições da Bling atingido. A sincronização continua amanhã.'
          : 'A Bling recusou por excesso de requisições, mesmo com o freio ligado.',
        { status: 429, tipo: 'TOO_MANY_REQUESTS', caminho },
      )
    }
    // Limite por segundo: espera crescente e tenta de novo.
    await new Promise((res) => setTimeout(res, 1200 * (tentativa + 1)))
    return blingGet(sessao, caminho, query, tentativa + 1)
  }

  if (r.status === 401 && tentativa === 0 && sessao.renovar) {
    // Token caiu antes da hora prevista: renova UMA vez e repete.
    await sessao.renovar()
    return blingGet(sessao, caminho, query, 1)
  }

  const texto = await r.text()
  let dados = {}
  try { dados = texto ? JSON.parse(texto) : {} } catch { /* resposta não-JSON */ }

  if (!r.ok) {
    const e = dados?.error || {}
    throw new ErroBling(
      `${caminho} respondeu ${r.status}: ${e.description || e.message || e.type || texto.slice(0, 180)}`,
      { status: r.status, tipo: e.type, caminho },
    )
  }
  return dados
}

/* ===== sessão: token + renovação, prontos para o laço da sincronização ===== */

export async function abrirSessao({ cab, uid }) {
  if (!configurado()) {
    throw new Error('Faltam BLING_CLIENT_ID e BLING_CLIENT_SECRET na Vercel.')
  }
  let estado = await lerEstado(cab)
  const r = await tokenValido({ cab, uid, estado })
  estado = r.estado

  const sessao = {
    token: r.token,
    get estado() { return estado },
    // Usada pelo blingGet quando a Bling devolve 401 no meio do caminho.
    renovar: async () => {
      const forcado = { ...(await lerEstado(cab)), accessToken: '', expiraEm: null }
      const novo = await tokenValido({ cab, uid, estado: forcado })
      estado = novo.estado
      sessao.token = novo.token
    },
  }
  return sessao
}

/* ===== paginação =====
   Todos os GET de listagem da Bling usam pagina/limite e devolvem { data: [...] }.
   O limite máximo documentado é 100 por página. Páginas curtas encerram o laço. */

export const LIMITE_PAGINA = 100

export async function paginar(sessao, caminho, query = {}, { maxPaginas = 60, aoLote } = {}) {
  const tudo = []
  for (let pagina = 1; pagina <= maxPaginas; pagina += 1) {
    const r = await blingGet(sessao, caminho, { ...query, pagina, limite: LIMITE_PAGINA })
    const lote = Array.isArray(r?.data) ? r.data : []
    if (aoLote) await aoLote(lote, pagina)
    else tudo.push(...lote)
    if (lote.length < LIMITE_PAGINA) break
  }
  return tudo
}

/* ===== tabelas da própria Bling (valores documentados, não inventados) ===== */

// situacao.valor do pedido de venda
export const SITUACAO_VENDA = {
  0: 'Em aberto', 1: 'Atendido', 2: 'Cancelado', 3: 'Em andamento',
  5: 'Faturado parcialmente', 6: 'Atendido parcialmente', 7: 'Aguardando pagamento',
  8: 'Pagamento confirmado', 10: 'Em digitação', 11: 'Verificado', 12: 'Checkout parcial',
}
// Pedido que não vale como venda realizada.
export const VENDA_CANCELADA = 2
export const VENDA_RASCUNHO = [10, 12]

// situacao de conta a receber / a pagar
export const SITUACAO_CONTA = {
  1: 'Em aberto', 2: 'Quitado', 3: 'Parcial', 4: 'Devolvido', 5: 'Cancelado', 6: 'Protestado',
}

// formaPagamento.codigoFiscal
export const FORMA_PAGAMENTO = {
  1: 'Dinheiro', 2: 'Cheque', 3: 'Cartão de crédito', 4: 'Cartão de débito',
  5: 'Crédito na loja', 10: 'Vale alimentação', 11: 'Vale refeição', 12: 'Vale presente',
  13: 'Vale combustível', 14: 'Duplicata mercantil', 15: 'Boleto bancário',
  16: 'Depósito bancário', 17: 'PIX', 18: 'Transferência bancária', 19: 'Cartão virtual',
  20: 'PIX estático', 21: 'Crédito em loja', 90: 'Sem pagamento', 99: 'Outros',
}

// agrupador do canal de venda
export const AGRUPADOR_CANAL = { 1: 'Loja virtual', 2: 'Hub', 3: 'Marketplace', 4: 'API' }

/* ===== datas =====
   A Bling recusa com 400 qualquer filtro de período maior que um ano. */

export const DIA = (d) => new Date(d).toISOString().slice(0, 10)

export function limitarAUmAno(inicial, final) {
  const fim = new Date(`${final}T00:00:00Z`)
  const ini = new Date(`${inicial}T00:00:00Z`)
  const umAnoAntes = new Date(fim.getTime() - 364 * 86400000)
  return { inicial: DIA(ini < umAnoAntes ? umAnoAntes : ini), final: DIA(fim) }
}

export const hojeBR = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())

export const authAnon = (jwt) => ({ apikey: SB_ANON(), Authorization: `Bearer ${jwt}` })
