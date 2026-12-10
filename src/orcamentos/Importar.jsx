import React, { useMemo, useState } from "react";
import { Upload, Check, X, AlertTriangle, Loader, MessageCircle, Users } from "lucide-react";
import { supabase } from "./supabaseOrc";
import {
  SITUACOES, jaExiste, lerArquivoColetado, lerConversaExportada, lerFichasProntas,
  montarRascunho, rascunhoParaCliente, resumoDaImportacao, retornoSugerido, separarAutores,
} from "./importar.js";

const LOTE = 10;   // conversas por chamada ao agente

/* Divide o colado em conversas. Aceita o arquivo exportado pelo WhatsApp (uma conversa) e
   o formato em lote que o Claude monta ao ler a tela (várias, separadas por ===). */
export function separarConversas(texto, nomesDaEmpresa) {
  const bruto = String(texto || "").trim();
  if (!bruto) return [];
  // Arquivo do coletor: já vem separado e sabendo quem falou.
  const doColetor = lerArquivoColetado(bruto);
  if (doColetor) return doColetor;
  const blocos = bruto.includes("=== ")
    ? bruto.split(/^===\s*/m).filter((b) => b.trim())
    : [bruto];

  return blocos.map((bloco, i) => {
    const primeiraLinha = bloco.split("\n")[0] || "";
    const cabecalho = bloco.includes("=== ") || /^[^[\d]/.test(primeiraLinha) ? primeiraLinha : "";
    const corpo = cabecalho ? bloco.slice(cabecalho.length) : bloco;
    const mensagens = lerConversaExportada(corpo);
    if (!mensagens.length) return null;
    const { cliente } = separarAutores(mensagens, nomesDaEmpresa);
    const tel = (cabecalho.match(/(\+?\d[\d\s()-]{8,})/) || [])[1] || "";
    const nome = cabecalho.replace(/\s*\|.*$/, "").replace(/(\+?\d[\d\s()-]{8,})/, "").trim() || cliente;
    return { id: `c${i}`, nome, telefone: tel, mensagens };
  }).filter(Boolean);
}

export default function Importar({ clientes, quemSou, onImportar, onImportarProntas, onToast, onFechar }) {
  const hoje = new Date().toISOString().slice(0, 10);
  const [texto, setTexto] = useState("");
  const [nomesEmpresa, setNomesEmpresa] = useState("Vigiar, Gelvan");
  const [rascunhos, setRascunhos] = useState([]);
  const [prontas, setProntas] = useState(null);
  const [lendo, setLendo] = useState(false);
  const [progresso, setProgresso] = useState("");
  const [erro, setErro] = useState("");

  const resumo = useMemo(() => resumoDaImportacao(rascunhos, clientes), [rascunhos, clientes]);

  const analisar = async () => {
    setErro("");
    const conversas = separarConversas(texto, nomesEmpresa.split(",").map((s) => s.trim()));
    if (!conversas.length) {
      setErro("Não encontrei conversa nenhuma nesse texto. Cole o arquivo que o WhatsApp exporta, ou o texto das conversas.");
      return;
    }
    setLendo(true);
    const saida = [];
    try {
      const { data } = await supabase.auth.getSession();
      for (let i = 0; i < conversas.length; i += LOTE) {
        const fatia = conversas.slice(i, i + LOTE);
        setProgresso(`Lendo ${Math.min(i + LOTE, conversas.length)} de ${conversas.length}…`);
        const r = await fetch("/api/tron", {
          method: "POST",
          headers: { "content-type": "application/json", Authorization: `Bearer ${data.session?.access_token}` },
          body: JSON.stringify({ tarefa: "conversas", conversas: fatia }),
        });
        const corpo = await r.json();
        if (!r.ok) throw new Error(corpo.erro || "o agente não respondeu");
        fatia.forEach((c) => {
          const a = (corpo.analise || []).find((x) => x.id === c.id) || null;
          saida.push(montarRascunho({ nome: a?.nome || c.nome, telefone: c.telefone, mensagens: c.mensagens, analise: a, hoje }));
        });
        setRascunhos([...saida]);
      }
      onToast(`${saida.length} conversa(s) lidas. Confira antes de cadastrar.`);
    } catch (e) {
      setErro(String(e.message || e));
    } finally {
      setLendo(false);
      setProgresso("");
    }
  };

  const mudar = (id, campos) =>
    setRascunhos((lista) => lista.map((r) => (r.id === id ? { ...r, ...campos } : r)));

  const cadastrar = () => {
    const escolhidos = rascunhos.filter((r) => r.importar);
    if (!escolhidos.length) { onToast("Nenhum contato marcado."); return; }
    const novosClientes = [];
    const novosRetornos = [];
    escolhidos.forEach((r) => {
      const existente = jaExiste(r, clientes);
      if (existente) {
        // Já é cliente: não duplica, só registra o que a conversa contou.
        novosClientes.push({
          ...existente,
          interacoes: [{
            id: `i-${r.id}`, em: r.ultimoContato ? `${r.ultimoContato}T12:00:00` : new Date().toISOString(),
            meio: "whatsapp", por: quemSou || "",
            texto: `${SITUACOES[r.situacao]?.nome || ""} — ${r.resumo}`.trim(),
          }, ...(existente.interacoes || [])],
        });
        const ret = retornoSugerido(r, existente.id, hoje, quemSou);
        if (ret) novosRetornos.push(ret);
      } else {
        const c = rascunhoParaCliente(r, quemSou);
        novosClientes.push(c);
        const ret = retornoSugerido(r, c.id, hoje, quemSou);
        if (ret) novosRetornos.push(ret);
      }
    });
    onImportar(novosClientes, novosRetornos);
    setRascunhos([]);
    setTexto("");
  };

  return (
    <div className="crm-sheet larga">
      <Estilo />
      <header>
        <b><Upload size={16} /> Importar conversas do WhatsApp</b>
        <button onClick={onFechar} aria-label="Fechar"><X size={18} /></button>
      </header>

      <div className="crm-sheet-corpo">
        {prontas ? (
          <FichasProntas
            pacote={prontas}
            clientes={clientes}
            onCancelar={() => setProntas(null)}
            onConfirmar={() => onImportarProntas(prontas)}
          />
        ) : rascunhos.length === 0 ? (
          <>
            <div className="imp-como">
              <h4>Como trazer as conversas</h4>
              <ol>
                <li>No WhatsApp, abra a conversa → menu (⋮) → <b>Mais</b> → <b>Exportar conversa</b> → <b>Sem mídia</b>.</li>
                <li>Mande para você mesmo ou salve o arquivo .txt.</li>
                <li>Abra o arquivo, copie tudo e cole aqui embaixo.</li>
              </ol>
              <p className="crm-dim">
                Dá para colar várias de uma vez: separe cada conversa com uma linha começando
                por <b>===</b> seguida do nome e do telefone.
              </p>
            </div>

            <label><span>Nomes que são da Vigiar nas conversas</span>
              <input value={nomesEmpresa} onChange={(e) => setNomesEmpresa(e.target.value)}
                placeholder="Vigiar, Gelvan, Pietra" />
              <span className="crm-dim">Serve para saber quem é o cliente e quem é a empresa.</span></label>

            <label className="imp-arquivo">
              <span>Subir o arquivo do coletor ou a conversa exportada</span>
              <input type="file" accept=".json,.txt,text/plain,application/json"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  setErro("");
                  try {
                    const conteudo = await f.text();
                    // Arquivo já classificado fora do app: não passa pelo agente.
                    const jaPronto = onImportarProntas ? lerFichasProntas(conteudo) : null;
                    if (jaPronto) { setProntas(jaPronto); onToast(`${jaPronto.clientes.length} fichas já classificadas.`); return; }
                    setTexto(conteudo); onToast(`${f.name} carregado.`);
                  } catch { setErro("Não consegui ler esse arquivo."); }
                }} />
            </label>

            <label><span>Ou cole as conversas aqui</span>
              <textarea rows={12} value={texto} onChange={(e) => setTexto(e.target.value)}
                placeholder={"=== Maria Silva | +55 31 98888-1111\n[12/03/2026 14:05] Maria Silva: Bom dia, vocês instalam câmera?\n[12/03/2026 14:30] Vigiar: Bom dia! Instalamos sim..."} /></label>

            {erro && <div className="imp-erro"><AlertTriangle size={14} /> {erro}</div>}

            <div className="imp-privacidade">
              <AlertTriangle size={14} />
              <span>
                As conversas vão para o agente só para ser classificadas, e o que fica guardado
                é o resumo — não o texto das mensagens. Só o que você marcar entra no CRM.
              </span>
            </div>

            <button className="crm-btn" onClick={analisar} disabled={lendo || !texto.trim()}>
              {lendo ? <><Loader size={15} /> {progresso}</> : <><MessageCircle size={15} /> Ler e classificar</>}
            </button>
          </>
        ) : (
          <>
            <div className="imp-resumo">
              <div><b>{resumo.total}</b><span>conversas lidas</span></div>
              <div><b>{resumo.marcados}</b><span>marcadas</span></div>
              <div><b className={resumo.repetidos ? "aviso" : ""}>{resumo.repetidos}</b><span>já são clientes</span></div>
            </div>
            <p className="crm-dim">
              Confira a classificação e desmarque quem não deve entrar. Quem já é cliente não
              duplica — a conversa entra como anotação na ficha dele.
            </p>

            <ul className="imp-lista">
              {rascunhos.map((r) => {
                const existente = jaExiste(r, clientes);
                return (
                  <li key={r.id} className={r.importar ? "" : "fora"}>
                    <label className="imp-marca">
                      <input type="checkbox" checked={r.importar}
                        onChange={(e) => mudar(r.id, { importar: e.target.checked })} />
                    </label>
                    <div className="imp-dados">
                      <div className="imp-linha1">
                        <input className="imp-nome" value={r.nome} onChange={(e) => mudar(r.id, { nome: e.target.value })} />
                        <select value={r.situacao} onChange={(e) => mudar(r.id, { situacao: e.target.value })}
                          style={{ color: SITUACOES[r.situacao]?.cor }}>
                          {Object.entries(SITUACOES).map(([id, s]) => <option key={id} value={id}>{s.nome}</option>)}
                        </select>
                      </div>
                      <p className="imp-resumo-txt">{r.resumo || "sem resumo"}</p>
                      <div className="imp-meta">
                        <span>{r.telefone || "sem telefone"}</span>
                        <span>{r.mensagens} mensagens</span>
                        <span>última: {r.ultimoContato ? new Date(`${r.ultimoContato}T12:00`).toLocaleDateString("pt-BR") : "—"}</span>
                        <span className={"imp-temp " + r.temperatura.id}>{r.temperatura.nome}</span>
                        {r.servico && <span className="imp-serv">{r.servico}</span>}
                        {existente && <span className="imp-ja">já cadastrado: {existente.nome}</span>}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className="imp-acoes">
              <button className="crm-btn fantasma" onClick={() => { setRascunhos([]); setTexto(""); }}>
                Começar de novo
              </button>
              <button className="crm-btn" onClick={cadastrar} disabled={!resumo.marcados}>
                <Check size={15} /> Cadastrar {resumo.marcados} no CRM
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/* Fichas que já vêm classificadas: aqui só se confere e grava. */
function FichasProntas({ pacote, clientes, onCancelar, onConfirmar }) {
  const { novas, corrigidas, juntadas, porSituacao } = useMemo(() => {
    const conta = { novas: 0, corrigidas: 0, juntadas: 0, porSituacao: {} };
    pacote.clientes.forEach((f) => {
      const achou = jaExiste(f, clientes);
      if (!achou) conta.novas += 1;
      else if (achou.importadoDoWhatsApp) conta.corrigidas += 1;
      else conta.juntadas += 1;
      const s = f.situacaoWhatsApp || "indefinido";
      conta.porSituacao[s] = (conta.porSituacao[s] || 0) + 1;
    });
    return conta;
  }, [pacote, clientes]);

  return (
    <>
      <div className="imp-resumo">
        <div><b>{novas}</b><span>fichas novas</span></div>
        <div><b>{corrigidas}</b><span>corrigem a importação antiga</span></div>
        <div><b>{juntadas}</b><span>entram em cliente que já existe</span></div>
      </div>
      <p className="crm-dim">
        Estas fichas já vieram classificadas — não passam por agente nenhum. Quem já é cliente
        de verdade mantém a ficha dele e recebe só a anotação da conversa.
        {pacote.retornos.length ? ` ${pacote.retornos.length} retornos serão agendados.` : ""}
      </p>

      <ul className="imp-lista">
        {pacote.clientes.map((f) => {
          const achou = jaExiste(f, clientes);
          const sit = SITUACOES[f.situacaoWhatsApp] || SITUACOES.indefinido;
          return (
            <li key={f.id}>
              <div className="imp-dados">
                <div className="imp-linha1">
                  <span className="imp-nome">{f.nome}</span>
                  <span className="imp-meta"><span style={{ color: sit.cor }}>{sit.nome}</span></span>
                </div>
                <p className="imp-resumo-txt">{(f.interacoes?.[0]?.texto || "").split("\n").slice(-1)[0]}</p>
                <div className="imp-meta">
                  <span>{f.telefone || "sem telefone"}</span>
                  {f.conversaMensagens ? <span>{f.conversaMensagens} mensagens</span> : null}
                  {f.ultimoContato ? <span>última: {f.ultimoContato.split("-").reverse().join("/")}</span> : null}
                  {f.observacoes ? <span className="imp-serv">{f.observacoes.replace(/^Próximo passo:\s*/, "")}</span> : null}
                  {achou ? <span className="imp-ja">{achou.importadoDoWhatsApp ? "corrige ficha importada" : `junta com ${achou.nome}`}</span> : null}
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="imp-acoes">
        <button className="crm-btn" onClick={onCancelar}><X size={15} /> Cancelar</button>
        <button className="crm-btn" onClick={onConfirmar}>
          <Users size={15} /> Gravar {pacote.clientes.length} fichas no CRM
        </button>
      </div>
      <p className="crm-dim">
        {Object.entries(porSituacao).map(([k, n]) => `${SITUACOES[k]?.nome || k}: ${n}`).join(" · ")}
      </p>
    </>
  );
}

function Estilo() {
  return (
    <style>{`
.imp-como{border-radius:11px;padding:13px 15px;background:rgba(120,180,255,.05);border:1px solid rgba(120,180,255,.16)}
.imp-como h4{margin:0 0 8px}
.imp-como ol{margin:0;padding-left:18px;font-size:12.5px;line-height:1.7;color:#b9cbe4}
.imp-como b{color:#fff}
.imp-como p{margin:8px 0 0}
.imp-erro{display:flex;align-items:center;gap:8px;border-radius:9px;padding:10px 12px;font-size:12.5px;
  color:#ff8f8f;background:rgba(255,107,107,.08);border:1px solid rgba(255,107,107,.3)}
.imp-privacidade{display:flex;align-items:flex-start;gap:8px;border-radius:9px;padding:10px 12px;
  font-size:11.5px;line-height:1.5;color:#8ba3c2;background:rgba(120,180,255,.05);
  border:1px solid rgba(120,180,255,.14)}
.imp-resumo{display:grid;grid-template-columns:repeat(3,1fr);gap:9px}
.imp-resumo div{padding:10px 12px;border-radius:10px;background:rgba(120,180,255,.05);border:1px solid rgba(120,180,255,.14)}
.imp-resumo b{display:block;font-size:19px;font-family:"JetBrains Mono",ui-monospace,monospace;color:#fff}
.imp-resumo b.aviso{color:#ffb27a}
.imp-resumo span{display:block;font-size:10px;color:#6f87a8;margin-top:2px}
.imp-lista{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.imp-lista li{display:flex;gap:10px;padding:11px 12px;border-radius:11px;
  background:rgba(120,180,255,.05);border:1px solid rgba(120,180,255,.14)}
.imp-lista li.fora{opacity:.45}
.imp-marca input{width:18px;height:18px;accent-color:#e2640a;margin-top:3px}
.imp-dados{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}
.imp-linha1{display:flex;gap:8px;flex-wrap:wrap}
.imp-nome{flex:1;min-width:150px;font-weight:700}
.imp-resumo-txt{margin:0;font-size:12.5px;line-height:1.5;color:#b9cbe4}
.imp-meta{display:flex;gap:8px;flex-wrap:wrap;font-size:10.5px;color:#6f87a8}
.imp-meta span{border-radius:99px;padding:3px 8px;background:rgba(120,180,255,.08)}
.imp-temp.quente{background:rgba(34,211,154,.16);color:#22d39a}
.imp-temp.morno{background:rgba(255,140,50,.16);color:#ffb27a}
.imp-temp.frio,.imp-temp.gelado{background:rgba(255,107,107,.14);color:#ff8f8f}
.imp-serv{background:rgba(255,140,50,.12);color:#ffb27a}
.imp-ja{background:rgba(255,140,50,.18);color:#ffb27a}
.imp-acoes{display:flex;gap:9px}
.imp-acoes .crm-btn{flex:1}
    `}</style>
  );
}
