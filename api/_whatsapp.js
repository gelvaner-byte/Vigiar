// Ligação com o WhatsApp Business oficial (Cloud API da Meta).
// Só ESCUTA: recebe o webhook, guarda a mensagem e transcreve áudio. Nada aqui manda
// mensagem para cliente nenhum — não existe função de envio neste arquivo, de propósito.
//
// O que a Meta entrega no webhook:
//   messages            → mensagem que o cliente mandou
//   message_echoes      → resposta que a equipe mandou pela API
//   smb_message_echoes  → resposta que a equipe mandou pelo celular (coexistência)
//   statuses            → entregue/lido (ignoramos, não serve para o CRM)
import crypto from 'node:crypto'

const GRAFO = 'https://graph.facebook.com/v23.0'

// Os dois nomes de campo que significam "quem falou foi a Vigiar, não o cliente".
export const CAMPOS_ECO = new Set(['message_echoes', 'smb_message_echoes'])

export const TOKEN = () => process.env.WHATSAPP_TOKEN || ''
export const PHONE_ID = () => process.env.WHATSAPP_PHONE_ID || ''
export const APP_SECRET = () => process.env.META_APP_SECRET || ''
export const VERIFY_TOKEN = () => process.env.WHATSAPP_VERIFY_TOKEN || ''
export const configurado = () => !!(TOKEN() && PHONE_ID() && APP_SECRET())

/* ===== autenticidade ===== */

// A Meta assina o corpo cru com o App Secret. Sem conferir isso, qualquer um na internet
// conseguiria inventar conversas e sujar o CRM.
export function assinaturaConfere(corpoCru, cabecalho) {
  const segredo = APP_SECRET()
  if (!segredo) return false
  const veio = String(cabecalho || '')
  if (!veio.startsWith('sha256=')) return false
  const nosso = 'sha256=' + crypto.createHmac('sha256', segredo).update(corpoCru).digest('hex')
  const a = Buffer.from(veio)
  const b = Buffer.from(nosso)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

// Por que uma entrega foi recusada, sem vazar segredo nenhum. Serve para saber se o
// problema é o App Secret trocado ou se a Meta mandou sem assinar.
export function diagnosticarAssinatura(corpoCru, cabecalho) {
  if (!APP_SECRET()) return 'META_APP_SECRET ausente na Vercel'
  if (!cabecalho) return 'a Meta não mandou o cabeçalho x-hub-signature-256'
  if (!String(cabecalho).startsWith('sha256=')) return 'cabeçalho de assinatura em formato inesperado'
  return `assinatura não confere (${corpoCru?.length || 0} bytes recebidos)`
}

/* ===== histórico da coexistência =====
   Quando o número entra pela coexistência, a Meta manda até 180 dias de conversa no
   campo 'history'. Vem em fases (0, 1, 2) e em pedaços que podem chegar fora de ordem,
   e um único webhook pode descrever milhares de mensagens — por isso aqui só se lê e
   converte, sem rede, sem modelo e sem transcrição. Disparo único: se perder, perdeu.

   Formato (developers.facebook.com → webhooks/reference/history):
     value.metadata.display_phone_number  → o número da Vigiar
     value.history[].metadata             → { phase, chunk_order, progress }
     value.history[].threads[]            → { id, context{wa_id,user_id}, messages[] }
     messages[]                           → { from, from_user_id?, id, timestamp, type, ... } */

export const ehHistorico = (campo) => campo === 'history'

// Quem falou. A Meta não manda um campo de direção: from_user_id só existe quando foi o
// cliente, e senão compara-se 'from' com o número da empresa.
function doisLados(m, numeroDaEmpresa) {
  if (m.from_user_id) return false
  const de = so(m.from)
  return !!de && !!numeroDaEmpresa && de === numeroDaEmpresa
}
const so = (v) => String(v || '').replace(/\D/g, '')

export function lerHistorico(corpo) {
  const mensagens = []
  const erros = []
  let progresso = null

  for (const entrada of corpo?.entry || []) {
    for (const mud of entrada.changes || []) {
      if (!ehHistorico(mud.field)) continue
      const v = mud.value || {}

      for (const e of v.errors || []) {
        erros.push(e.title || e.message || e.details || `erro ${e.code || ''}`.trim())
      }

      const numeroDaEmpresa = so(v.metadata?.display_phone_number)

      for (const bloco of v.history || []) {
        const md = bloco.metadata || {}
        // Fica o pedaço mais adiantado: os chunks podem chegar fora de ordem.
        const atual = { fase: Number(md.phase ?? 0), parte: Number(md.chunk_order ?? 0), porcento: Number(md.progress ?? 0) }
        if (!progresso || atual.porcento > progresso.porcento) progresso = atual

        for (const fio of bloco.threads || []) {
          // Sem telefone não dá para pendurar a conversa em ficha nenhuma.
          const telefone = fio.id || fio.context?.wa_id || ''
          for (const m of fio.messages || []) {
            const daEmpresa = doisLados(m, numeroDaEmpresa)
            const tel = telefone || (daEmpresa ? '' : m.from) || ''
            if (!so(tel)) continue
            const tipo = m.type || 'text'
            mensagens.push({
              id: m.id,
              telefone: tel,
              nomePerfil: '',
              daEmpresa,
              tipo,
              texto: textoDoHistorico(m, tipo),
              midia: null,
              em: new Date(Number(m.timestamp || 0) * 1000 || Date.now()).toISOString(),
              doHistorico: true,
            })
          }
        }
      }
    }
  }
  return { mensagens, progresso, erros }
}

function textoDoHistorico(m, tipo) {
  // Mídia antiga vem como 'media_placeholder' e sem conteúdo nenhum: a Meta só manda o
  // anexo de verdade para o que tem menos de 14 dias, num webhook à parte.
  if (tipo === 'media_placeholder') return '(anexo antigo, não recuperável pela Meta)'
  const direto = (TIPOS_TEXTO[tipo] || (() => ''))(m)
  if (direto) return direto
  if (m[tipo]?.caption) return m[tipo].caption
  return descreverAnexo({ tipo, texto: '' })
}

/* ===== pedir a sincronização (coexistência) =====
   O histórico NÃO vem sozinho ao conectar o número: tem que ser pedido, e a Meta dá 24h
   de janela depois do onboarding. Cada pedido vale uma vez só — refazer exige desconectar
   o número e repetir o cadastro inteiro.
   (developers.facebook.com → embedded-signup/onboarding-business-app-users) */

export async function pedirSincronizacao(tipo) {
  if (!configurado()) return { ok: false, erro: 'Faltam as variáveis do WhatsApp na Vercel.' }
  try {
    const r = await fetch(`${GRAFO}/${PHONE_ID()}/smb_app_data`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', sync_type: tipo }),
    })
    const d = await r.json().catch(() => ({}))
    if (!r.ok) return { ok: false, erro: d?.error?.message || `Meta respondeu ${r.status}` }
    // Guardar o request_id é recomendação da própria Meta, para abrir suporte se sumir.
    return { ok: true, pedido: d.request_id || '' }
  } catch (e) {
    return { ok: false, erro: String(e.message || e) }
  }
}

/* ===== agenda de contatos (coexistência) =====
   O histórico vem só com telefones. Os nomes chegam neste outro campo, na mesma hora,
   e depois a cada contato adicionado, editado ou removido no celular.
   (developers.facebook.com → webhooks/reference/smb_app_state_sync) */

export const ehAgenda = (campo) => campo === 'smb_app_state_sync'

export function lerAgenda(corpo) {
  const contatos = []
  for (const entrada of corpo?.entry || []) {
    for (const mud of entrada.changes || []) {
      if (!ehAgenda(mud.field)) continue
      for (const item of mud.value?.state_sync || []) {
        if (item.type !== 'contact') continue
        const c = item.contact || {}
        if (!so(c.phone_number)) continue
        contatos.push({
          telefone: c.phone_number,
          // Em remoção a Meta omite os nomes, então nome vem vazio de propósito.
          nome: c.full_name || c.first_name || '',
          removido: item.action === 'remove',
        })
      }
    }
  }
  return contatos
}

/* ===== telefone ===== */

// A Meta manda 553188887777. O CRM guarda (31) 98888-7777.
export function formatarTelefone(bruto) {
  let d = String(bruto || '').replace(/\D/g, '')
  if (d.startsWith('55') && d.length > 10) d = d.slice(2)
  // Celular de BH antigo vem sem o 9.
  if (d.length === 10 && /^[6-9]/.test(d.slice(2))) d = d.slice(0, 2) + '9' + d.slice(2)
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`
  return bruto ? `+${String(bruto).replace(/\D/g, '')}` : ''
}
export const chaveTelefone = (bruto) => String(bruto || '').replace(/\D/g, '').slice(-8)

/* ===== leitura do webhook ===== */

const TIPOS_TEXTO = {
  text: (m) => m.text?.body || '',
  button: (m) => m.button?.text || '',
  interactive: (m) => m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || '',
  location: (m) => {
    const l = m.location || {}
    return [l.name, l.address, l.latitude && `${l.latitude},${l.longitude}`].filter(Boolean).join(' · ')
  },
  contacts: (m) => (m.contacts || []).map((c) => c.name?.formatted_name).filter(Boolean).join(', '),
  order: () => '(pedido do catálogo)',
  system: () => '',
  unsupported: () => '',
}

// Transforma o pacote da Meta numa lista simples de mensagens.
export function lerWebhook(corpo) {
  const saida = []
  for (const entrada of corpo?.entry || []) {
    for (const mud of entrada.changes || []) {
      const v = mud.value || {}
      const nomes = new Map((v.contacts || []).map((c) => [c.wa_id, c.profile?.name || '']))
      // 'message_echoes'     → a equipe respondeu pela API
      // 'smb_message_echoes' → a equipe respondeu pelo celular (coexistência)
      // Nos dois casos a Meta entrega a lista dentro de value.message_echoes.
      const campo = CAMPOS_ECO.has(mud.field) ? 'echo' : 'cliente'
      const lista = campo === 'echo' ? (v.message_echoes || []) : (v.messages || [])

      for (const m of lista) {
        // No echo o cliente é o destinatário; na mensagem recebida é quem mandou.
        const telefone = campo === 'echo' ? (m.to || m.recipient_id || '') : (m.from || '')
        if (!telefone) continue
        const tipo = m.type || 'text'
        const midia = m[tipo] && m[tipo].id ? { id: m[tipo].id, mime: m[tipo].mime_type || '' } : null
        saida.push({
          id: m.id,
          telefone,
          nomePerfil: nomes.get(m.from) || '',
          daEmpresa: campo === 'echo',
          tipo,
          texto: (TIPOS_TEXTO[tipo] || (() => ''))(m) || m[tipo]?.caption || '',
          midia,
          em: new Date(Number(m.timestamp || 0) * 1000 || Date.now()).toISOString(),
        })
      }
    }
  }
  return saida
}

/* ===== mídia e transcrição ===== */

async function baixarMidia(idMidia) {
  const r1 = await fetch(`${GRAFO}/${idMidia}`, { headers: { Authorization: `Bearer ${TOKEN()}` } })
  if (!r1.ok) throw new Error(`mídia ${idMidia}: ${r1.status}`)
  const { url, mime_type: mime } = await r1.json()
  const r2 = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN()}` } })
  if (!r2.ok) throw new Error(`download da mídia: ${r2.status}`)
  return { bytes: Buffer.from(await r2.arrayBuffer()), mime: mime || 'application/octet-stream' }
}

const EXT = { 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'mp4', 'audio/amr': 'amr', 'audio/aac': 'aac' }

// Claude não ouve áudio: a transcrição é feita por um serviço de fala e só o texto
// resultante é que vai para o agente.
export async function transcrever(idMidia) {
  const chave = process.env.OPENAI_API_KEY
  if (!chave) return { texto: '', erro: 'sem OPENAI_API_KEY para transcrever áudio' }
  try {
    const { bytes, mime } = await baixarMidia(idMidia)
    if (bytes.length > 24 * 1024 * 1024) return { texto: '', erro: 'áudio grande demais' }
    const form = new FormData()
    form.append('file', new Blob([bytes], { type: mime }), `audio.${EXT[mime.split(';')[0]] || 'ogg'}`)
    form.append('model', process.env.TRANSCRICAO_MODELO || 'whisper-1')
    form.append('language', 'pt')
    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST', headers: { Authorization: `Bearer ${chave}` }, body: form,
    })
    const d = await r.json()
    if (!r.ok) return { texto: '', erro: d?.error?.message || `transcrição falhou (${r.status})` }
    return { texto: String(d.text || '').trim(), erro: '' }
  } catch (e) {
    return { texto: '', erro: String(e.message || e) }
  }
}

// Imagem e documento: guardamos a descrição, não o arquivo.
export function descreverAnexo(m) {
  if (m.tipo === 'image') return m.texto ? `(imagem: ${m.texto})` : '(imagem enviada)'
  if (m.tipo === 'document') return m.texto ? `(documento: ${m.texto})` : '(documento enviado)'
  if (m.tipo === 'video') return '(vídeo enviado)'
  if (m.tipo === 'sticker') return '(figurinha)'
  return m.texto || ''
}

/* ===== saúde da ligação ===== */

export async function checarNumero() {
  if (!configurado()) return { ok: false, erro: 'Faltam as variáveis do WhatsApp na Vercel.' }
  try {
    const r = await fetch(`${GRAFO}/${PHONE_ID()}?fields=display_phone_number,verified_name,quality_rating`, {
      headers: { Authorization: `Bearer ${TOKEN()}` },
    })
    const d = await r.json()
    if (!r.ok) return { ok: false, erro: d?.error?.message || `Meta respondeu ${r.status}` }
    return { ok: true, numero: d.display_phone_number, nome: d.verified_name, qualidade: d.quality_rating }
  } catch (e) {
    return { ok: false, erro: String(e.message || e) }
  }
}
