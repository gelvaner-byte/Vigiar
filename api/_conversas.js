// Lê conversas de WhatsApp e diz, de cada uma, o que aconteceu com aquele cliente.
// Classifica em lote para não gastar uma chamada por conversa.

const MODELO = process.env.CONVERSAS_MODELO || 'claude-sonnet-5-5'
const WORKSPACE = process.env.ANTHROPIC_WORKSPACE_ID || ''

const SISTEMA = `Você lê conversas de WhatsApp da VIGIAR SISTEMAS e diz em que pé ficou cada
cliente. A Vigiar é de Belo Horizonte e faz segurança eletrônica e elétrica: câmeras, alarme,
cerca elétrica, interfone, fechadura, automação de portão, controle de acesso e serviço
elétrico. Não faz monitoramento 24 horas.

CLASSIFIQUE CADA CONVERSA EM UMA DESTAS:
- "fechou": contratou e o serviço foi feito, ou está marcado para ser feito.
- "negociando": pediu orçamento ou preço e a conversa parou no meio, sem sim nem não.
- "sem_resposta": a Vigiar mandou a última mensagem e o cliente nunca respondeu.
- "recusou": disse não, achou caro, foi com outro, desistiu.
- "so_duvida": só perguntou uma coisa, tirou dúvida, nunca chegou a pedir orçamento.
- "fornecedor": não é cliente — é fornecedor, entregador, banco, propaganda, pessoal,
  grupo, ou alguém da própria equipe.

COMO DECIDIR ENTRE "negociando" E "sem_resposta":
Olhe quem falou por último. Se foi a Vigiar e ficou no vácuo, é "sem_resposta". Se a conversa
parou com os dois tendo falado, é "negociando".

O QUE ESCREVER NO RESUMO
Uma ou duas frases, do jeito que o Gelvan contaria para a vendedora. Diga o que a pessoa
queria e o que aconteceu. Exemplos do tom certo:
- "Pediu orçamento de 4 câmeras para a casa, mandamos o valor e não respondeu mais."
- "Fechou a instalação do portão em março, serviço feito e pago."
- "Perguntou se fazemos manutenção de interfone de prédio, respondemos que sim, parou aí."
Não invente o que não está escrito. Se a conversa for curta demais para saber, diga isso.

NÃO INVENTE valor, data nem serviço que não aparece na conversa.

DEVOLVA SÓ UM JSON, uma entrada por conversa, na mesma ordem que recebeu:
{"conversas":[
  {"id":"o id que veio",
   "nome":"nome da pessoa ou empresa, como aparece na conversa (se só houver número, deixe vazio)",
   "tipo":"pf" | "empresa" | "condominio",
   "situacao":"fechou|negociando|sem_resposta|recusou|so_duvida|fornecedor",
   "servico":"o que ela queria, em poucas palavras (ou vazio)",
   "valorFalado":"o valor que apareceu na conversa, se apareceu (ou vazio)",
   "resumo":"uma ou duas frases",
   "proximoPasso":"o que fazer com esse contato agora (ou vazio se não houver)"}
]}`

export async function classificarConversas(conversas = []) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('Falta a chave da Anthropic na Vercel.')
  if (!conversas.length) return []

  const texto = conversas.map((c, i) => {
    const msgs = (c.mensagens || []).slice(-40)   // o fim da conversa é o que conta
    return `### CONVERSA ${i + 1} — id=${c.id}
Contato salvo como: ${c.nome || '(só o número)'}
Telefone: ${c.telefone || '—'}
Mensagens (as últimas ${msgs.length}):
${msgs.map((m) => `[${m.data}] ${m.autor}: ${m.texto}`).join('\n')}`
  }).join('\n\n')

  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      ...(WORKSPACE ? { 'anthropic-workspace-id': WORKSPACE } : {}),
    },
    body: JSON.stringify({
      model: MODELO,
      max_tokens: 400 * Math.max(1, conversas.length),
      output_config: { effort: 'low' },
      system: SISTEMA,
      messages: [{ role: 'user', content: [{ type: 'text', text: `${texto}\n\nClassifique as ${conversas.length} conversas. Devolva só o JSON.` }] }],
    }),
  })
  const dados = await r.json()
  if (!r.ok) throw new Error(dados?.error?.message || `Anthropic respondeu ${r.status}`)

  const saida = (dados.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n')
  const limpo = saida.replace(/```json?/gi, '').replace(/```/g, '')
  const i = limpo.indexOf('{')
  const j = limpo.lastIndexOf('}')
  if (i < 0 || j <= i) throw new Error('o agente não devolveu a classificação esperada')
  const p = JSON.parse(limpo.slice(i, j + 1))
  const lista = Array.isArray(p.conversas) ? p.conversas : []

  // Casa pelo id; se o modelo trocou a ordem, o id resolve.
  return conversas.map((c, idx) => {
    const a = lista.find((x) => String(x.id) === String(c.id)) || lista[idx] || {}
    return {
      id: c.id,
      nome: String(a.nome || c.nome || '').trim(),
      tipo: ['pf', 'empresa', 'condominio'].includes(a.tipo) ? a.tipo : 'pf',
      situacao: ['fechou', 'negociando', 'sem_resposta', 'recusou', 'so_duvida', 'fornecedor']
        .includes(a.situacao) ? a.situacao : 'indefinido',
      servico: String(a.servico || '').trim(),
      valorFalado: String(a.valorFalado || '').trim(),
      resumo: String(a.resumo || '').trim(),
      proximoPasso: String(a.proximoPasso || '').trim(),
    }
  })
}
