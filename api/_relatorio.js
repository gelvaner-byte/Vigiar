// Relatório comercial da manhã. Sai do mesmo cron que já roda às 8h de Brasília.
// É só contagem e leitura do que está gravado: não chama modelo nenhum, não gasta token
// e não depende de o agente ter rodado.
import { lerColecao, gravar } from './prospect/_lib.js'
import { ROTULO_ETAPA, ROTULO_SERVICO } from './_crm_agente.js'

const diasEntre = (iso, hoje) => {
  if (!iso) return null
  const a = new Date(`${String(iso).slice(0, 10)}T12:00:00`)
  const b = new Date(`${hoje}T12:00:00`)
  return Number.isNaN(a.getTime()) ? null : Math.round((b - a) / 86400000)
}

export async function montarRelatorio({ cab, uid, hoje }) {
  const [clientes, revisoes, retornos, conversas] = await Promise.all([
    lerColecao('clientes', cab),
    lerColecao('revisoes', cab),
    lerColecao('retornos', cab),
    lerColecao('wa_conversas', cab),
  ])

  const ontem = new Date(`${hoje}T12:00:00`)
  ontem.setDate(ontem.getDate() - 1)
  const desde = ontem.toISOString().slice(0, 10)
  const doAgente = clientes.filter((c) => c.doWhatsAppOficial)
  const recentes = doAgente.filter((c) => String(c.criadoEm || '') >= desde)

  const linha = (c) => ({
    id: c.id,
    nome: c.nome,
    telefone: c.telefone || '',
    etapa: ROTULO_ETAPA[c.funil] || c.funil || '',
    servicos: (c.servicos || []).map((s) => ROTULO_SERVICO[s] || s).join(', '),
    resumo: c.resumoDoAgente || '',
    proximaAcao: c.proximaAcao || '',
    diasParado: diasEntre(c.ultimoContato, hoje),
  })

  const parado = (c, min) => {
    const d = diasEntre(c.ultimoContato, hoje)
    return d !== null && d >= min
  }

  const relatorio = {
    id: hoje,
    geradoEm: new Date().toISOString(),
    novosClientes: recentes.map(linha),
    solicitacoesDeOrcamento: doAgente
      .filter((c) => ['visita_realizada', 'orcamento_elaboracao'].includes(c.funil)).map(linha),
    emNegociacao: doAgente.filter((c) => c.funil === 'negociacao').map(linha),
    precisamRetorno: doAgente
      .filter((c) => ['orcamento_enviado', 'aguardando_aprovacao'].includes(c.funil) && parado(c, 2))
      .map(linha),
    urgentes: doAgente.filter((c) => c.urgencia === 'urgente' || c.garantia).map(linha),
    visitas: doAgente.filter((c) => ['visita_pendente', 'visita_agendada'].includes(c.funil)).map(linha),
    possiveisPerdas: doAgente
      .filter((c) => ['orcamento_enviado', 'negociacao', 'aguardando_aprovacao'].includes(c.funil) && parado(c, 10))
      .map(linha),
    aguardandoRevisao: revisoes.filter((r) => r.situacao === 'aberta').length,
    retornosDeHoje: retornos.filter((r) => r.situacao === 'aberto' && String(r.data) <= hoje).length,
    filaDoAgente: conversas.filter((c) => c.pendente).length,
  }

  relatorio.recomendacoes = recomendar(relatorio)
  await gravar('relatorios', [relatorio], cab, uid)
  return relatorio
}

/* ===== retenção ===== */

// O texto das mensagens do WhatsApp não precisa ficar guardado para sempre: passado o
// prazo, o que fica é o resumo na ficha do cliente, não a conversa. Exclusão é SOFT
// (excluido = true), igual ao resto do sistema: nada é apagado de verdade do banco.
export async function limparMensagensAntigas({ cab, uid, dias = Number(process.env.WHATSAPP_RETENCAO_DIAS || 180) }) {
  if (!dias || dias < 7) return { apagadas: 0, motivo: 'prazo curto demais, não mexi' }
  const corte = new Date(Date.now() - dias * 86400000).toISOString()
  const msgs = await lerColecao('wa_mensagens', cab, { limite: 5000 })
  const velhas = msgs.filter((m) => m.processada && String(m.em || '') < corte)
  if (!velhas.length) return { apagadas: 0 }
  // Guarda só o rastro: quem, quando e o tipo. O texto sai.
  await gravar('wa_mensagens', velhas.map((m) => ({
    id: m.id, telefone: m.telefone, chave: m.chave, em: m.em, tipo: m.tipo,
    daEmpresa: m.daEmpresa, processada: true, texto: '(texto removido pela política de retenção)',
    expiradoEm: new Date().toISOString(),
  })), cab, uid)
  return { apagadas: velhas.length, corte }
}

// Recomendação é regra de negócio, não palpite de modelo: o que está mais perto de virar
// dinheiro ou de virar problema aparece primeiro.
function recomendar(r) {
  const fora = []
  if (r.urgentes.length) {
    fora.push(`Comece pelos ${r.urgentes.length} caso(s) urgente(s) ou de garantia: ${r.urgentes.slice(0, 3).map((c) => c.nome).join(', ')}.`)
  }
  if (r.possiveisPerdas.length) {
    fora.push(`${r.possiveisPerdas.length} negociação(ões) parada(s) há mais de 10 dias — é o que está mais perto de virar venda perdida.`)
  }
  if (r.precisamRetorno.length) {
    fora.push(`${r.precisamRetorno.length} cliente(s) com orçamento enviado esperando resposta há 2 dias ou mais.`)
  }
  if (r.solicitacoesDeOrcamento.length) {
    fora.push(`${r.solicitacoesDeOrcamento.length} orçamento(s) para montar e enviar.`)
  }
  if (r.aguardandoRevisao) {
    fora.push(`${r.aguardandoRevisao} item(ns) esperando sua conferência no CRM Inteligente.`)
  }
  if (!fora.length) fora.push('Nada atrasado. Dia limpo.')
  return fora
}
