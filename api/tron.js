// TRON — cérebro do assistente do Centro de Comando.
// Roda no servidor da Vercel: a chave da Anthropic nunca chega ao navegador.
// Só responde a quem está logado no app E consta na lista de donos.
// O TRON coordena especialistas (ver personas.js): ele pode consultá-los no meio da resposta.

import { PERSONAS, ESPECIALISTAS } from './_personas.js'
import { redigirProposta } from './_proposta.js'
import { classificarConversas } from './_conversas.js'

const MODELO = process.env.TRON_MODELO || 'claude-sonnet-5-5'
const WORKSPACE = process.env.ANTHROPIC_WORKSPACE_ID || ''
const MAX_TOKENS = 1600
const MAX_TOKENS_ESPECIALISTA = 1200
const MAX_CONSULTAS = 3   // teto de consultas por pergunta: consulta custa dinheiro

const FERRAMENTAS = [
  {
    name: 'criar_cliente',
    description: 'Cadastra um cliente novo. Use quando a pessoa ainda não existir na lista de clientes.',
    input_schema: {
      type: 'object',
      properties: {
        nome: { type: 'string' },
        telefone: { type: 'string' },
        endereco: { type: 'string', description: 'Rua e número' },
        bairro: { type: 'string' },
        origem: { type: 'string', description: 'Instagram, Google, Indicação, Placa / carro, Cliente antigo…' },
        observacoes: { type: 'string' },
      },
      required: ['nome'],
    },
  },
  {
    name: 'criar_orcamento',
    description: 'Agenda a visita de orçamento para um cliente já cadastrado.',
    input_schema: {
      type: 'object',
      properties: {
        clienteId: { type: 'string', description: 'id do cliente existente' },
        dataVisita: { type: 'string', description: 'AAAA-MM-DD' },
        horaVisita: { type: 'string', description: 'HH:MM' },
        descricaoServico: { type: 'string', description: 'O que o cliente quer' },
        vendedor: { type: 'string' },
      },
      required: ['clienteId', 'dataVisita'],
    },
  },
  {
    name: 'agendar_servico',
    description: 'Cria a ordem de serviço e agenda a execução. Use horário livre dentro do expediente.',
    input_schema: {
      type: 'object',
      properties: {
        clienteId: { type: 'string' },
        orcamentoId: { type: 'string', description: 'id do orçamento aprovado, quando vier de um' },
        dataServico: { type: 'string', description: 'AAAA-MM-DD' },
        horaServico: { type: 'string', description: 'HH:MM' },
        duracaoHoras: { type: 'number' },
        descricao: { type: 'string' },
        valor: { type: 'number' },
      },
      required: ['clienteId', 'dataServico', 'horaServico'],
    },
  },
  {
    name: 'salvar_memoria',
    description: 'Guarda no Cérebro um conhecimento da empresa que vale usar depois: preço, garantia, fornecedor, procedimento, modelo de mensagem, regra da casa.',
    input_schema: {
      type: 'object',
      properties: {
        titulo: { type: 'string', description: 'Curto e direto. Ex.: Preço da câmera bullet instalada' },
        categoria: {
          type: 'string',
          enum: ['Preços', 'Garantia', 'Fornecedores', 'Procedimentos', 'Mensagens prontas', 'Regras da casa', 'Marketing', 'Outros'],
        },
        conteudo: { type: 'string', description: 'O conhecimento em si, escrito para ser lido depois' },
      },
      required: ['titulo', 'conteudo'],
    },
  },
  {
    name: 'mudar_status_orcamento',
    description: 'Muda a situação de um orçamento: a_enviar, enviado, aprovado ou recusado.',
    input_schema: {
      type: 'object',
      properties: {
        orcamentoId: { type: 'string' },
        status: { type: 'string', enum: ['agendado', 'a_enviar', 'enviado', 'aprovado', 'recusado'] },
        motivo: { type: 'string' },
      },
      required: ['orcamentoId', 'status'],
    },
  },
]

// Mexer no Mercado Livre de verdade. Toda alteração passa pela confirmação do Gelvan na tela,
// e o servidor ainda confere sozinho (prejuízo, variação grande, dono do anúncio).
const FERRAMENTAS_ML = [
  {
    name: 'ml_alterar_preco',
    description: 'Troca o preço de um anúncio do Mercado Livre. Diga sempre o preço atual, o novo e a margem que sobra. Mudança acima de 40% ou preço que dá prejuízo só passa com forcar=true, e só peça isso depois de avisar o Gelvan do risco.',
    input_schema: {
      type: 'object',
      properties: {
        itemId: { type: 'string', description: 'id do anúncio, ex.: MLB1234567890' },
        preco: { type: 'number', description: 'novo preço em reais' },
        motivo: { type: 'string', description: 'por que esse preço' },
        forcar: { type: 'boolean', description: 'só true quando o Gelvan já foi avisado do risco e insistiu' },
      },
      required: ['itemId', 'preco'],
    },
  },
  {
    name: 'ml_alterar_estoque',
    description: 'Ajusta a quantidade disponível de um anúncio do Mercado Livre.',
    input_schema: {
      type: 'object',
      properties: {
        itemId: { type: 'string' },
        estoque: { type: 'number', description: 'quantidade disponível, número inteiro' },
        motivo: { type: 'string' },
      },
      required: ['itemId', 'estoque'],
    },
  },
  {
    name: 'ml_alterar_titulo',
    description: 'Reescreve o título de um anúncio. Máximo 60 caracteres. Use as palavras que o cliente busca, sem repetir e sem promessa falsa.',
    input_schema: {
      type: 'object',
      properties: {
        itemId: { type: 'string' },
        titulo: { type: 'string', description: 'novo título, até 60 caracteres' },
        motivo: { type: 'string' },
      },
      required: ['itemId', 'titulo'],
    },
  },
  {
    name: 'ml_pausar_anuncio',
    description: 'Pausa um anúncio: ele sai do ar e para de vender, mas não é apagado.',
    input_schema: {
      type: 'object',
      properties: { itemId: { type: 'string' }, motivo: { type: 'string' } },
      required: ['itemId'],
    },
  },
  {
    name: 'ml_ativar_anuncio',
    description: 'Reativa um anúncio pausado. Precisa ter estoque.',
    input_schema: {
      type: 'object',
      properties: { itemId: { type: 'string' }, motivo: { type: 'string' } },
      required: ['itemId'],
    },
  },
  {
    name: 'ml_responder_pergunta',
    description: 'Responde uma pergunta de cliente no anúncio. Escreva como a Vigiar escreve: curto, educado e direto, sem telefone nem link, que o Mercado Livre bloqueia.',
    input_schema: {
      type: 'object',
      properties: {
        perguntaId: { type: 'string', description: 'id da pergunta' },
        resposta: { type: 'string' },
      },
      required: ['perguntaId', 'resposta'],
    },
  },
]


// Ferramenta que só o TRON tem: pedir a análise de um especialista.
const CONSULTAR = {
  name: 'consultar_especialista',
  description: 'Pede a análise de um especialista da equipe. Use quando a pergunta exigir conhecimento de dinheiro, marketing, anúncio pago ou Mercado Livre.',
  input_schema: {
    type: 'object',
    properties: {
      especialista: { type: 'string', enum: ESPECIALISTAS },
      pergunta: { type: 'string', description: 'Pergunta específica, já dizendo o que você sabe do sistema' },
    },
    required: ['especialista', 'pergunta'],
  },
}

// Prospecção. Nenhuma destas ferramentas fala com cliente: a de pesquisa procura na web,
// a do funil só anota o que o Gelvan já fez por fora.
const FERRAMENTAS_PROSPECT = [
  {
    name: 'prospect_pesquisar_agora',
    description: 'Dispara uma pesquisa de novos clientes agora, sem esperar a rotina da manhã. Demora cerca de um minuto e consome busca na web, então use quando o Gelvan pedir algo específico que ainda não está na base.',
    input_schema: {
      type: 'object',
      properties: {
        pedido: { type: 'string', description: 'O que procurar, em uma frase. Ex.: administradoras de condomínio em Nova Lima' },
        segmentos: {
          type: 'array',
          items: { type: 'string', enum: ['administradora', 'condominio', 'comercio', 'industria', 'construtora', 'publico', 'residencial'] },
        },
      },
      required: ['pedido'],
    },
  },
  {
    name: 'prospect_pausar',
    description: 'Liga ou desliga a prospecção. Pausada, a rotina da manhã não procura ninguém e não gasta busca. Use quando o Gelvan pedir para parar ou para voltar a procurar clientes.',
    input_schema: {
      type: 'object',
      properties: {
        pausar: { type: 'boolean', description: 'true para parar, false para voltar a procurar' },
        motivo: { type: 'string', description: 'por que, nas palavras dele' },
      },
      required: ['pausar'],
    },
  },
  {
    name: 'prospect_mover_funil',
    description: 'Anota em que pé está um cliente da prospecção. Só registra o que o Gelvan já fez por fora — não entra em contato com ninguém.',
    input_schema: {
      type: 'object',
      properties: {
        leadId: { type: 'string' },
        estagio: {
          type: 'string',
          enum: ['identificado', 'pesquisa_concluida', 'qualificado', 'aguardando_contato', 'contato_realizado',
            'aguardando_resposta', 'interessado', 'visita_agendada', 'orcamento_em_elaboracao', 'proposta_enviada',
            'negociacao', 'contrato_fechado', 'perdido'],
        },
        anotacao: { type: 'string', description: 'O que aconteceu, nas palavras do Gelvan' },
      },
      required: ['leadId'],
    },
  },
]

// O TRON tem tudo. O especialista de Mercado Livre executa na loja dele, mas não mexe no app.
// Os outros especialistas só analisam (e podem guardar o que aprenderam no Cérebro).
const ferramentasDe = (agente) => {
  if (agente === 'tron') return [...FERRAMENTAS, ...FERRAMENTAS_ML, ...FERRAMENTAS_PROSPECT, CONSULTAR]
  const memoria = FERRAMENTAS.filter((f) => f.name === 'salvar_memoria')
  if (agente === 'mercadolivre') return [...FERRAMENTAS_ML, ...memoria]
  if (agente === 'prospect') return [...FERRAMENTAS_PROSPECT, ...memoria]
  return memoria
}

// Confere se quem chamou está logado no app e é dono.
async function donoAutenticado(req) {
  const auth = req.headers.authorization || ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  if (!token) return null
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_ANON_KEY
  if (!url || !key) return null
  const r = await fetch(`${url}/auth/v1/user`, { headers: { apikey: key, Authorization: `Bearer ${token}` } })
  if (!r.ok) return null
  const user = await r.json()
  const email = String(user?.email || '').toLowerCase()
  const donos = String(process.env.TRON_DONOS || 'acesso@vigiar.app')
    .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)
  return donos.includes(email) ? email : null
}

async function chamarModelo({ perfil, retrato, mensagens, ferramentas, maxTokens }) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      // Chave com escopo de organização precisa dizer em qual workspace gastar.
      ...(WORKSPACE ? { 'anthropic-workspace-id': WORKSPACE } : {}),
    },
    body: JSON.stringify({
      model: MODELO,
      max_tokens: maxTokens,
      // Sem "pensar antes de responder": é conversa em cima de dados prontos, e assim responde rápido.
      thinking: { type: 'between_tools' },
      output_config: { effort: 'low' },
      system: [{ type: 'text', text: perfil }, { type: 'text', text: retrato }],
      ...(ferramentas && ferramentas.length ? { tools: ferramentas } : {}),
      messages: mensagens,
    }),
  })
  const dados = await r.json()
  if (!r.ok) {
    console.error('anthropic', r.status, dados)
    throw new Error(dados?.error?.message || `erro ${r.status}`)
  }
  return dados
}

const soTexto = (content) => (content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim()

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ erro: 'Use POST.' })

  // Classificar conversas de WhatsApp em lote, para a importação do CRM.
  if (req.body?.tarefa === 'conversas') {
    const quem = await donoAutenticado(req)
    if (!quem) return res.status(401).json({ erro: 'Entre com a conta do dono.' })
    try {
      const conversas = Array.isArray(req.body.conversas) ? req.body.conversas.slice(0, 15) : []
      const analise = await classificarConversas(conversas)
      return res.status(200).json({ ok: true, analise })
    } catch (e) {
      console.error('conversas', e)
      return res.status(502).json({ erro: String(e.message || e) })
    }
  }

  // Redigir proposta entra por aqui para não gastar uma função a mais do plano.
  // Quem pede é a tela do orçamento, e só quem está logado como dono.
  if (req.body?.tarefa === 'proposta') {
    const quem = await donoAutenticado(req)
    if (!quem) return res.status(401).json({ erro: 'Entre com a conta do dono.' })
    try {
      const texto = await redigirProposta(req.body.dados || {})
      return res.status(200).json({ ok: true, texto })
    } catch (e) {
      console.error('proposta', e)
      // Falhou a IA: a tela monta a proposta pelo texto padrão e ele edita à mão.
      return res.status(502).json({ erro: String(e.message || e), usarPadrao: true })
    }
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(503).json({ erro: 'TRON ainda não está configurado: falta a chave ANTHROPIC_API_KEY na Vercel.' })
  }

  const email = await donoAutenticado(req)
  if (!email) return res.status(401).json({ erro: 'Entre no app com a conta do dono para falar com o TRON.' })

  const { mensagens = [], contexto = {}, agente = 'tron' } = req.body || {}
  if (!Array.isArray(mensagens) || mensagens.length === 0) return res.status(400).json({ erro: 'Sem mensagem.' })

  const persona = PERSONAS[agente] || PERSONAS.tron
  // As políticas vêm antes de tudo e em texto: são a regra oficial da casa, e nenhum agente
  // pode responder diferente do que está aqui.
  const pol = contexto.politicasDaEmpresa
  const regras = pol
    ? `POLÍTICAS OFICIAIS DA VIGIAR — valem para você e para qualquer resposta sua.
Não invente outro prazo, não arredonde e não improvise condição de garantia.
Se o Gelvan pedir algo fora disto, diga que foge da política e pergunte se ele quer abrir exceção.

- Validade do orçamento: ${pol.validadeDoOrcamento}
- Garantia quando a Vigiar fornece o produto e instala: ${pol.garantiaComProduto}
- Garantia quando é só mão de obra: ${pol.garantiaSoMaoDeObra}
- A cobertura inclui: ${(pol.oQueACoberturaInclui || []).join(' | ')}
- Não está coberto: ${(pol.oQueNaoEstaCoberto || []).join(' | ')}
- ${pol.observacaoLegal}
- ${pol.regraDeOuro}\n`
    : ''
  // Dinheiro tem uma regra própria aqui, e errar isso faz o agente dizer um faturamento que não existe.
  const caixa = contexto.caixa
    ? `COMO O DINHEIRO É CONTADO NESTA EMPRESA
O faturamento NÃO sai do serviço concluído no app. Quem diz quanto entrou é o Gelvan, lançando
dia a dia na aba CAIXA — serviço e mercadoria juntos, mão de obra incluída. No fim do mês ele
informa quanto sobrou de lucro, e a diferença é mercadoria e custos.
Ao falar de faturamento, use o bloco "caixa" do retrato, nunca a soma das ordens de serviço.
Se o mês tem poucos dias lançados, diga que o número está incompleto em vez de tratá-lo como
o resultado fechado do mês. Mês sem fechamento não tem lucro conhecido: não estime.\n`
    : ''
  const retrato = `${regras}${caixa}\nRETRATO DO SISTEMA (dados reais, agora)\nHoje: ${contexto.hoje}\n\n${JSON.stringify(contexto, null, 1)}`

  try {
    let conversa = mensagens
    const consultas = []   // o que cada especialista respondeu, para mostrar na tela
    let resposta

    // O TRON pode consultar especialistas antes de responder. Cada consulta roda aqui no
    // servidor e volta para ele — o Gelvan só vê o resultado final mais os pareceres.
    for (let volta = 0; volta <= MAX_CONSULTAS; volta++) {
      resposta = await chamarModelo({
        perfil: persona.texto, retrato, mensagens: conversa,
        ferramentas: ferramentasDe(agente), maxTokens: MAX_TOKENS,
      })

      const pedidos = (resposta.content || []).filter(
        (b) => b.type === 'tool_use' && b.name === 'consultar_especialista',
      )
      const outrasAcoes = (resposta.content || []).some(
        (b) => b.type === 'tool_use' && b.name !== 'consultar_especialista',
      )
      // Ação que mexe no sistema volta para o dono confirmar: para o laço aqui.
      if (!pedidos.length || outrasAcoes || volta === MAX_CONSULTAS) break

      const resultados = []
      for (const pedido of pedidos) {
        const quem = pedido.input?.especialista
        const pergunta = String(pedido.input?.pergunta || '').trim()
        const esp = PERSONAS[quem]
        if (!esp || !ESPECIALISTAS.includes(quem)) {
          resultados.push({ type: 'tool_result', tool_use_id: pedido.id, content: 'Especialista desconhecido.' })
          continue
        }
        const parecer = await chamarModelo({
          perfil: esp.texto, retrato,
          mensagens: [{ role: 'user', content: [{ type: 'text', text: pergunta }] }],
          ferramentas: [], maxTokens: MAX_TOKENS_ESPECIALISTA,
        })
        const texto = soTexto(parecer.content) || 'Sem resposta.'
        consultas.push({ especialista: quem, nome: esp.nome, pergunta, resposta: texto })
        resultados.push({ type: 'tool_result', tool_use_id: pedido.id, content: texto })
      }

      conversa = [
        ...conversa,
        { role: 'assistant', content: resposta.content },
        { role: 'user', content: resultados },
      ]
    }

    return res.status(200).json({
      content: resposta.content,
      stop_reason: resposta.stop_reason,
      consultas,
      uso: resposta.usage,
    })
  } catch (e) {
    console.error(e)
    return res.status(500).json({ erro: 'Falha ao falar com o TRON: ' + String(e.message || e) })
  }
}
