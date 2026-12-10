// Importar conversas do WhatsApp para o CRM.
// Aceita dois formatos: o arquivo que o próprio WhatsApp exporta ("Exportar conversa")
// e a lista de conversas lida da tela. O que sai daqui é um rascunho — quem decide
// o que entra no CRM é o Gelvan, na tela de revisão.

export const SITUACOES = {
  fechou: { nome: "Fechou serviço", cor: "#22d39a" },
  negociando: { nome: "Em negociação", cor: "#ffb27a" },
  sem_resposta: { nome: "Não respondeu mais", cor: "#ff8f8f" },
  recusou: { nome: "Não fechou", cor: "#9aa8bd" },
  so_duvida: { nome: "Só tirou dúvida", cor: "#78a8e0" },
  fornecedor: { nome: "Não é cliente", cor: "#6f87a8" },
  indefinido: { nome: "A classificar", cor: "#8ba3c2" },
};

/* ===== leitura do arquivo exportado ===== */

// O WhatsApp exporta em dois jeitos, conforme o aparelho:
//   "[12/03/2026 14:05] Fulano: mensagem"
//   "12/03/2026 14:05 - Fulano: mensagem"
const LINHA = /^\s*\[?(\d{2})\/(\d{2})\/(\d{2,4})[,]?\s+(\d{2}):(\d{2})(?::\d{2})?\]?\s*(?:-\s*)?([^:]{1,60}?):\s?([\s\S]*)$/;

const SISTEMA = /mensagens e liga..es s.o protegidas|criou este grupo|adicionou|saiu do grupo|mudou o assunto|c.digo de seguran.a|esta mensagem foi apagada|miss(ed|ed)? voice call|chamada de voz|chamada de v.deo/i;

export function lerConversaExportada(texto) {
  const linhas = String(texto || "").split(/\r?\n/);
  const msgs = [];
  let atual = null;

  for (const linha of linhas) {
    const m = linha.match(LINHA);
    if (m) {
      const [, d, mes, ano, hh, mm, autor, corpo] = m;
      const a = ano.length === 2 ? `20${ano}` : ano;
      atual = {
        em: `${a}-${mes}-${d}T${hh}:${mm}:00`,
        data: `${a}-${mes}-${d}`,
        autor: autor.trim(),
        texto: corpo.trim(),
      };
      if (!SISTEMA.test(atual.texto) && atual.texto) msgs.push(atual);
      else atual = null;
    } else if (atual && linha.trim()) {
      // continuação de mensagem com várias linhas
      atual.texto += `\n${linha.trim()}`;
    }
  }
  return msgs;
}

// Quem é o cliente: num diálogo de dois, é o autor que não é a empresa.
export function separarAutores(msgs, nomesDaEmpresa = []) {
  const contagem = new Map();
  msgs.forEach((m) => contagem.set(m.autor, (contagem.get(m.autor) || 0) + 1));
  const autores = [...contagem.keys()];
  const empresa = new Set(nomesDaEmpresa.map((n) => String(n).trim().toLowerCase()));
  const cliente = autores.find((a) => !empresa.has(a.toLowerCase())) || autores[0] || "";
  return { autores, cliente, qtdPorAutor: Object.fromEntries(contagem) };
}

/* ===== arquivo do coletor ===== */
// O script que roda no WhatsApp Web baixa um .json neste formato. Ter um formato próprio
// evita depender de exportar conversa por conversa.
export function lerArquivoColetado(texto) {
  let dados;
  try { dados = JSON.parse(texto); } catch { return null; }
  const lista = Array.isArray(dados) ? dados : dados?.conversas;
  if (!Array.isArray(lista)) return null;
  return lista.map((c, i) => ({
    id: c.id || `w${i}`,
    nome: String(c.nome || "").trim(),
    telefone: String(c.telefone || "").trim(),
    mensagens: (c.mensagens || []).map((m) => ({
      data: String(m.data || "").slice(0, 10),
      autor: m.deMim ? "Vigiar" : (c.nome || "Cliente"),
      texto: String(m.texto || "").trim(),
    })).filter((m) => m.texto),
  })).filter((c) => c.mensagens.length);
}

/* ===== fichas já classificadas ===== */
// Quando a leitura das conversas é feita fora do app, o arquivo já chega pronto:
// { clientes: [...], retornos: [...] }. Aqui não há agente nenhum, só conferência.
export function lerFichasProntas(texto) {
  let dados;
  try { dados = JSON.parse(texto); } catch { return null; }
  if (!dados || !Array.isArray(dados.clientes)) return null;
  const clientes = dados.clientes.filter((c) => c && c.id && c.nome);
  if (!clientes.length) return null;
  return { clientes, retornos: Array.isArray(dados.retornos) ? dados.retornos : [] };
}

const soWhatsApp = (c) => c?.importadoDoWhatsApp === true;
const ehDaImportacao = (id) => /^i-(imp|cli-wa)-/.test(String(id || ""));

// Encaixa as fichas prontas na base de hoje sem duplicar e sem atropelar cliente de verdade.
//  - ficha nova                     -> entra como está
//  - bate com import antigo do zap  -> substitui inteiro, mantendo o id (não quebra vínculos)
//  - bate com cliente de verdade    -> só troca a anotação da conversa, o resto fica intacto
export function aplicarFichasProntas({ fichas = [], retornos = [], clientes = [], retornosAtuais = [] }) {
  const paraSalvar = [];
  const deParaId = new Map();
  let novos = 0, substituidos = 0, mesclados = 0;

  fichas.forEach((f) => {
    const existente = jaExiste(f, clientes);
    if (!existente) {
      paraSalvar.push(f);
      deParaId.set(f.id, f.id);
      novos += 1;
      return;
    }
    deParaId.set(f.id, existente.id);
    if (soWhatsApp(existente)) {
      paraSalvar.push({ ...f, id: existente.id, criadoEm: existente.criadoEm || f.criadoEm });
      substituidos += 1;
      return;
    }
    const interacoes = (existente.interacoes || []).filter((i) => !ehDaImportacao(i.id));
    paraSalvar.push({
      ...existente,
      telefone: existente.telefone || f.telefone,
      observacoes: existente.observacoes || f.observacoes,
      interacoes: [...(f.interacoes || []), ...interacoes],
    });
    mesclados += 1;
  });

  const novosRetornos = retornos.map((r) => ({ ...r, clienteId: deParaId.get(r.clienteId) || r.clienteId }));
  // Os retornos que o agente tinha criado saem de cena — foram refeitos nestas fichas.
  const apagarRetornos = retornosAtuais
    .filter((r) => /^ret-imp-/.test(String(r.id || "")))
    .map((r) => r.id);

  return { clientes: paraSalvar, retornos: novosRetornos, apagarRetornos, resumo: { novos, substituidos, mesclados } };
}

/* ===== o que dá para saber sem ler o conteúdo ===== */

export const diasDesde = (iso, hoje) => {
  if (!iso) return null;
  const a = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
  const b = new Date(`${String(hoje).slice(0, 10)}T12:00:00`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return null;
  return Math.round((b - a) / 86400000);
};

export function temperatura(ultimaData, hoje) {
  const d = diasDesde(ultimaData, hoje);
  if (d === null) return { id: "sem_data", nome: "sem data", dias: null };
  if (d <= 30) return { id: "quente", nome: "falou esse mês", dias: d };
  if (d <= 90) return { id: "morno", nome: "até 3 meses", dias: d };
  if (d <= 365) return { id: "frio", nome: "esse ano, mas faz tempo", dias: d };
  return { id: "gelado", nome: "mais de um ano", dias: d };
}

// Telefone no formato do WhatsApp ("+55 31 98888-1111") vira só dígitos.
export const telefoneLimpo = (t) => {
  const d = String(t || "").replace(/\D/g, "");
  if (!d) return "";
  return d.startsWith("55") && d.length > 11 ? d.slice(2) : d;
};

export const formatarTelefone = (t) => {
  const d = telefoneLimpo(t);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return t || "";
};

/* ===== não cadastrar duas vezes ===== */

export function jaExiste(candidato, clientes = []) {
  const tel = telefoneLimpo(candidato.telefone);
  const nome = String(candidato.nome || "").trim().toLowerCase();
  if (!tel && !nome) return null;
  return clientes.find((c) => {
    const tels = [c.telefone, c.telefone2, ...(Array.isArray(c.contatos) ? c.contatos.map((k) => k.telefone) : [])]
      .map(telefoneLimpo).filter(Boolean);
    if (tel && tels.some((t) => t.slice(-8) === tel.slice(-8))) return true;
    return !!nome && String(c.nome || "").trim().toLowerCase() === nome;
  }) || null;
}

/* ===== o rascunho que vira cliente ===== */

export function montarRascunho({ nome, telefone, mensagens = [], analise = null, hoje }) {
  const ultima = mensagens.length ? mensagens[mensagens.length - 1] : null;
  const primeira = mensagens.length ? mensagens[0] : null;
  const temp = temperatura(ultima?.data, hoje);
  return {
    id: `imp-${telefoneLimpo(telefone) || Math.random().toString(36).slice(2, 8)}`,
    nome: String(nome || "").trim() || formatarTelefone(telefone),
    telefone: formatarTelefone(telefone),
    primeiroContato: primeira?.data || "",
    ultimoContato: ultima?.data || "",
    mensagens: mensagens.length,
    temperatura: temp,
    situacao: analise?.situacao || "indefinido",
    resumo: analise?.resumo || "",
    servico: analise?.servico || "",
    proximoPasso: analise?.proximoPasso || "",
    valorFalado: analise?.valorFalado || "",
    tipo: analise?.tipo || "pf",
    importar: analise?.situacao !== "fornecedor",
  };
}

// Vira cliente de verdade, com a conversa registrada como interação.
export function rascunhoParaCliente(r, quemSou) {
  const agora = new Date().toISOString();
  const nota = [
    SITUACOES[r.situacao]?.nome,
    r.resumo,
    r.servico ? `Serviço: ${r.servico}` : "",
    r.valorFalado ? `Valor falado: ${r.valorFalado}` : "",
  ].filter(Boolean).join(" — ");
  return {
    id: `cli-${r.id}`,
    tipo: r.tipo || "pf",
    nome: r.nome,
    telefone: r.telefone,
    telefone2: "", email: "", endereco: "", bairro: "", documento: "",
    origem: "WhatsApp",
    observacoes: r.proximoPasso ? `Próximo passo: ${r.proximoPasso}` : "",
    contatos: [{ id: `k-${r.id}`, nome: r.nome, funcao: "", telefone: r.telefone, email: "", principal: true }],
    interacoes: [{
      id: `i-${r.id}`, em: r.ultimoContato ? `${r.ultimoContato}T12:00:00` : agora,
      meio: "whatsapp", por: quemSou || "",
      texto: nota || `Conversa no WhatsApp com ${r.mensagens} mensagem(ns).`,
    }],
    anotacoes: [],
    importadoDoWhatsApp: true,
    criadoEm: r.primeiroContato || agora.slice(0, 10),
  };
}

// Quem merece um retorno agendado: quem estava negociando e sumiu.
export function retornoSugerido(r, clienteId, hoje, quemSou) {
  if (!["negociando", "sem_resposta"].includes(r.situacao)) return null;
  const d = new Date(`${hoje}T12:00:00`);
  d.setDate(d.getDate() + 1);
  return {
    id: `ret-${r.id}`,
    clienteId,
    cliente: r.nome,
    data: d.toISOString().slice(0, 10),
    motivo: r.situacao === "negociando" ? "Cobrar resposta do orçamento" : "Retomar contato",
    detalhe: r.proximoPasso || r.resumo || "Veio da importação do WhatsApp",
    responsavel: quemSou || "",
    situacao: "aberto",
    criadoEm: new Date().toISOString(),
  };
}

/* ===== resumo da importação ===== */

export function resumoDaImportacao(rascunhos = [], clientes = []) {
  const porSituacao = {};
  let repetidos = 0;
  rascunhos.forEach((r) => {
    porSituacao[r.situacao] = (porSituacao[r.situacao] || 0) + 1;
    if (jaExiste(r, clientes)) repetidos += 1;
  });
  return {
    total: rascunhos.length,
    marcados: rascunhos.filter((r) => r.importar).length,
    repetidos,
    porSituacao,
  };
}
