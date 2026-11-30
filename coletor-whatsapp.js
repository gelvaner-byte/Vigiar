/* COLETOR DE CONVERSAS — Vigiar Sistemas
   Roda no WhatsApp Web, na sessão que já está aberta, e baixa um arquivo .json com as
   conversas para subir no CRM. Não envia nada para lugar nenhum: só lê a tela e salva
   o arquivo no computador.

   Como usar: abrir web.whatsapp.com já logado, abrir o Console (F12 → Console),
   colar isto e dar Enter. Ele avisa o andamento e baixa o arquivo no fim. */

(async () => {
  const QUANTAS = Number(window.VIGIAR_QUANTAS || 60);   // conversas, da mais recente para trás
  const ROLAGENS = 6;                                     // quanto sobe no histórico de cada uma
  const ESPERA = (ms) => new Promise((r) => setTimeout(r, ms));

  const aviso = document.createElement("div");
  aviso.style.cssText = `position:fixed;z-index:999999;right:16px;bottom:16px;background:#0d1420;
    color:#fff;font:600 13px/1.5 system-ui;padding:14px 18px;border-radius:12px;
    border:1px solid #e2640a;box-shadow:0 10px 40px rgba(0,0,0,.5);max-width:300px`;
  document.body.appendChild(aviso);
  const dizer = (t) => { aviso.textContent = t; console.log("[Vigiar]", t); };

  dizer("Procurando a lista de conversas…");

  const painel = document.querySelector('#pane-side') ||
    document.querySelector('[data-testid="chat-list"]')?.parentElement;
  if (!painel) {
    dizer("Não achei a lista de conversas. Abra o WhatsApp Web e tente de novo.");
    return;
  }

  // Sobe a lista para carregar mais conversas (o WhatsApp carrega sob demanda).
  for (let i = 0; i < Math.ceil(QUANTAS / 10); i++) {
    painel.scrollTop = painel.scrollHeight;
    await ESPERA(400);
  }
  painel.scrollTop = 0;
  await ESPERA(500);

  const itens = () => [...document.querySelectorAll('[role="listitem"]')];
  dizer(`Achei ${itens().length} conversas na lista. Começando…`);

  const DATA_HOJE = new Date();
  const paraISO = (txt) => {
    const t = String(txt || "").trim();
    let m = t.match(/(\d{2})\/(\d{2})\/(\d{2,4})/);
    if (m) {
      const a = m[3].length === 2 ? `20${m[3]}` : m[3];
      return `${a}-${m[2]}-${m[1]}`;
    }
    const d = new Date(DATA_HOJE);
    if (/ontem/i.test(t)) d.setDate(d.getDate() - 1);
    return d.toISOString().slice(0, 10);
  };

  const conversas = [];
  const jaVistos = new Set();

  for (let n = 0; n < QUANTAS; n++) {
    const lista = itens();
    if (n >= lista.length) break;
    const item = lista[n];

    const nome = item.querySelector('[title]')?.getAttribute("title")
      || item.innerText.split("\n")[0] || "";
    if (!nome || jaVistos.has(nome)) continue;
    jaVistos.add(nome);

    dizer(`(${n + 1}/${Math.min(QUANTAS, lista.length)}) ${nome}`);
    item.querySelector('[role="gridcell"], div')?.click();
    item.click();
    await ESPERA(700);

    // Sobe no histórico para pegar o começo da conversa.
    const corpo = document.querySelector('[data-testid="conversation-panel-messages"]')
      || document.querySelector('#main .copyable-area [role="application"]')?.parentElement
      || document.querySelector('#main');
    for (let r = 0; r < ROLAGENS; r++) {
      if (corpo) corpo.scrollTop = 0;
      await ESPERA(350);
    }

    // Telefone: fica no cabeçalho quando o contato não está salvo, ou no título.
    const cabecalho = document.querySelector('#main header')?.innerText || "";
    const telefone = (cabecalho.match(/\+?\d[\d\s()\-]{8,}/) || [""])[0].trim();

    const linhas = [...document.querySelectorAll('#main [data-pre-plain-text]')];
    const mensagens = linhas.map((el) => {
      const pre = el.getAttribute("data-pre-plain-text") || "";   // "[14:05, 12/03/2026] Fulano: "
      const data = paraISO(pre);
      const bolha = el.closest(".message-in, .message-out");
      const deMim = !!bolha?.classList.contains("message-out");
      const texto = (el.querySelector(".selectable-text")?.innerText || el.innerText || "").trim();
      return { data, deMim, texto };
    }).filter((m) => m.texto);

    if (mensagens.length) {
      conversas.push({ id: `w${conversas.length}`, nome, telefone, mensagens: mensagens.slice(-60) });
    }
    await ESPERA(250);
  }

  if (!conversas.length) {
    dizer("Não consegui ler nenhuma conversa. O WhatsApp pode ter mudado a tela.");
    return;
  }

  const blob = new Blob([JSON.stringify({ coletadoEm: new Date().toISOString(), conversas }, null, 1)],
    { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `vigiar-conversas-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);

  dizer(`Pronto: ${conversas.length} conversas no arquivo. Suba ele no CRM → Importar.`);
  setTimeout(() => aviso.remove(), 12000);
})();
