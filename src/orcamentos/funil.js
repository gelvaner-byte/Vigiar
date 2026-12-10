// Vocabulário do funil e dos serviços, lado da tela.
//
// A mesma lista existe em api/_crm_agente.js, de propósito: a pasta api é empacotada
// separada da pasta src pela Vercel, e um import cruzado entre as duas arrisca a build
// de um sistema que está no ar. O teste funil.test.mjs compara as duas listas e quebra
// se alguém mexer numa e esquecer a outra.

export const ETAPAS = [
  'novo', 'aguardando_atendimento', 'em_atendimento', 'visita_pendente', 'visita_agendada',
  'visita_realizada', 'orcamento_elaboracao', 'orcamento_enviado', 'negociacao',
  'aguardando_aprovacao', 'orcamento_aprovado', 'servico_agendado', 'servico_execucao',
  'servico_concluido', 'pos_venda', 'garantia', 'perdido',
];

export const ROTULO_ETAPA = {
  novo: 'Novo cliente', aguardando_atendimento: 'Aguardando atendimento', em_atendimento: 'Em atendimento',
  visita_pendente: 'Visita técnica pendente', visita_agendada: 'Visita agendada', visita_realizada: 'Visita realizada',
  orcamento_elaboracao: 'Orçamento em elaboração', orcamento_enviado: 'Orçamento enviado',
  negociacao: 'Em negociação', aguardando_aprovacao: 'Aguardando aprovação',
  orcamento_aprovado: 'Orçamento aprovado', servico_agendado: 'Serviço agendado',
  servico_execucao: 'Serviço em execução', servico_concluido: 'Serviço concluído',
  pos_venda: 'Pós-venda', garantia: 'Garantia', perdido: 'Venda perdida',
};

// Etapas que o agente só sugere — mexem em dinheiro, agenda ou conclusão de serviço.
export const ETAPAS_CRITICAS = [
  'orcamento_aprovado', 'servico_agendado', 'servico_execucao', 'servico_concluido',
];

export const SERVICOS = [
  'seguranca_eletronica', 'cameras', 'cftv', 'interfonia', 'controle_acesso', 'facial',
  'portao', 'fechadura', 'cerca_eletrica', 'alarme', 'eletrica', 'fibra', 'redes',
  'manutencao_preventiva', 'manutencao_corretiva', 'energia_solar', 'outros',
];

export const ROTULO_SERVICO = {
  seguranca_eletronica: 'Segurança eletrônica', cameras: 'Instalação de câmeras', cftv: 'CFTV',
  interfonia: 'Interfonia', controle_acesso: 'Controle de acesso', facial: 'Reconhecimento facial',
  portao: 'Automatização de portões', fechadura: 'Fechaduras eletrônicas', cerca_eletrica: 'Cerca elétrica',
  alarme: 'Alarmes', eletrica: 'Instalações elétricas', fibra: 'Fibra óptica', redes: 'Redes e Wi-Fi',
  manutencao_preventiva: 'Manutenção preventiva', manutencao_corretiva: 'Manutenção corretiva',
  energia_solar: 'Energia solar', outros: 'Outros serviços',
};

export const ROTULO_URGENCIA = { baixa: 'Baixa', normal: 'Normal', alta: 'Alta', urgente: 'Urgente' };
export const ROTULO_INTERESSE = { frio: 'Frio', morno: 'Morno', quente: 'Quente', fechado: 'Fechado', perdido: 'Perdido' };

// Situação real do agente, só a partir do que o servidor respondeu. Não existe caminho
// aqui que acenda o verde sem o servidor ter confirmado o número na Meta E o webhook ter
// dado sinal — é isso que separa um indicador de verdade de uma luzinha de enfeite.
export function situacaoDoAgente(d, relogio = Date.now()) {
  if (!d?.conexao?.configurado) {
    return { cor: 'parado', txt: 'Não configurado', ajuda: 'Faltam as credenciais do WhatsApp na Vercel.' };
  }
  if (!d.conexao.ok) {
    return { cor: 'ruim', txt: 'Erro na conexão', ajuda: d.conexao.erro || 'A Meta não respondeu.' };
  }
  const ultimo = d.agente?.ultimoWebhookEm;
  if (!ultimo) {
    return { cor: 'espera', txt: 'Ligado, sem mensagem ainda', ajuda: 'O número respondeu, mas nenhuma mensagem chegou no webhook.' };
  }
  if ((relogio - new Date(ultimo)) / 3600000 > 48) {
    return { cor: 'espera', txt: 'Sem mensagem há mais de 2 dias', ajuda: 'Pode ser movimento baixo — ou o webhook desassinou na Meta.' };
  }
  if (d.agente.ultimoErro) {
    return { cor: 'ruim', txt: 'Rodando com falha', ajuda: d.agente.ultimoErro };
  }
  return { cor: 'bom', txt: 'Funcionando', ajuda: '' };
}
