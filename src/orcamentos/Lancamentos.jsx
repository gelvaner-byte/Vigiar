import React, { useEffect, useRef, useState } from "react";
import {
  Bot, Send, Camera, X, Check, AlertTriangle, Loader, Receipt, Truck, HandCoins, Trash2,
} from "lucide-react";
import { supabase } from "./supabaseOrc";
import { deArquivo } from "./imagens";

/* ============ LANÇAMENTOS FINANCEIROS — a aba da funcionária ============
   Aqui se escreve em português o que foi gasto, comprado ou recebido. O agente entende,
   mostra o resumo e só grava depois do "Confirmar".

   O QUE ESTA TELA NÃO MOSTRA, POR CONSTRUÇÃO: faturamento, lucro, margem, saldo de caixa,
   dívida com fornecedor, conta a receber de outro cliente, relatório ou configuração.
   Não é a tela que esconde — o servidor responde 403 para quem não é dono, então esses
   números nem chegam a este navegador. Perguntar no chat também não adianta. */

async function api(caminho, opcoes = {}, segundos = 90) {
  const { data } = await supabase.auth.getSession();
  const jwt = data.session?.access_token;
  if (!jwt) throw new Error("Sessão expirada. Entre de novo.");
  const corte = new AbortController();
  const relogio = setTimeout(() => corte.abort(), segundos * 1000);
  try {
    const r = await fetch(caminho, {
      ...opcoes,
      signal: corte.signal,
      headers: { "content-type": "application/json", Authorization: `Bearer ${jwt}`, ...(opcoes.headers || {}) },
    });
    const corpo = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(corpo.erro === "duplicata" ? "duplicata" : (corpo.erro || `O servidor respondeu ${r.status}`));
      e.status = r.status;
      e.duplicata = corpo.duplicata || null;
      throw e;
    }
    return corpo;
  } catch (e) {
    if (e.name === "AbortError") throw new Error("Demorou demais para responder. Tente de novo.");
    throw e;
  } finally { clearTimeout(relogio); }
}

export const buscarMeusLancamentos = () => api("/api/financeiro?acao=meus", {}, 30);
const interpretarLancamento = (corpo) => api("/api/financeiro?acao=interpretar", { method: "POST", body: JSON.stringify(corpo) }, 120);
const confirmarLancamento = (corpo) => api("/api/financeiro?acao=confirmar", { method: "POST", body: JSON.stringify(corpo) }, 60);

const brl = (v) => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dataBR = (d) => (d ? String(d).slice(0, 10).split("-").reverse().join("/") : "—");

const EXEMPLOS = [
  "Gastei 12 reais no supermercado hoje e paguei no Pix",
  "Compramos 6.000 na Intelbras em três boletos de 2.000, primeiro vencimento dia 15 de janeiro",
  "O cliente João pagou 500 da instalação de câmeras hoje",
  "Paguei 180 de combustível ontem no cartão de débito",
];

/* ============ cartão de confirmação ============ */

function Resumo({ r, onConfirmar, onCancelar, confirmando }) {
  const reg = r.registro || {};
  const icone = r.tipo === "despesa" ? <Receipt size={15} /> : r.tipo === "fornecedor" ? <Truck size={15} /> : <HandCoins size={15} />;
  const titulo = r.tipo === "despesa" ? "DESPESA" : r.tipo === "fornecedor" ? "COMPRA DE FORNECEDOR" : "RECEBIMENTO";

  return (
    <div className="lanc-resumo">
      <header>{icone}<span>{titulo}</span></header>

      {r.tipo === "despesa" && (
        <ul>
          <li>O quê<b>{reg.descricao}</b></li>
          <li>Valor<b>{brl(reg.valor)}</b></li>
          <li>Categoria<b>{reg.categoriaNome}</b></li>
          <li>Data<b>{dataBR(reg.data)}</b></li>
          {reg.formaPagamento && <li>Pagamento<b>{reg.formaPagamento}</b></li>}
          <li>Situação<b>{reg.situacao === "pago" ? "Já paga" : `A pagar, vence ${dataBR(reg.vencimento)}`}</b></li>
          {reg.fixa && <li>Tipo<b>Despesa fixa{reg.recorrente ? ", repete todo mês" : ""}</b></li>}
        </ul>
      )}

      {r.tipo === "fornecedor" && (
        <ul>
          <li>Fornecedor<b>{reg.fornecedor}</b></li>
          {reg.documento && <li>Pedido / NF<b>{reg.documento}</b></li>}
          <li>Total<b>{brl(reg.total)}</b></li>
          <li>Data da compra<b>{dataBR(reg.dataCompra)}</b></li>
          <li>Parcelas<b>{(reg.parcelas || []).length}x</b></li>
          {(reg.parcelas || []).map((p) => (
            <li key={p.numero} className="lanc-parcela">
              Parcela {p.numero}<b>{brl(p.valor)} · {dataBR(p.vencimento)}</b>
            </li>
          ))}
        </ul>
      )}

      {r.tipo === "recebimento" && (
        <ul>
          <li>Cliente<b>{reg.cliente}</b></li>
          {reg.descricao && <li>Referente a<b>{reg.descricao}</b></li>}
          <li>Parcela<b>{reg.parcela}, vence {dataBR(reg.vencimento)}</b></li>
          <li>Valor da parcela<b>{brl(reg.valorParcela)}</b></li>
          <li>Recebendo agora<b>{brl(reg.valor)}</b></li>
          {reg.parcial && <li className="lanc-atencao">Fica faltando<b>{brl(Number(reg.saldoAntes) - Number(reg.valor))}</b></li>}
          {reg.formaPagamento && <li>Pagamento<b>{reg.formaPagamento}</b></li>}
        </ul>
      )}

      {r.duplicata && (
        <div className="lanc-aviso">
          <AlertTriangle size={14} />
          <div>
            <b>Confira: isso parece repetido.</b>
            <p>
              Já existe <b>{r.duplicata.descricao}</b> de {brl(r.duplicata.valor)} em {dataBR(r.duplicata.data)}
              {r.duplicata.lancadoPor ? `, lançado por ${r.duplicata.lancadoPor}` : ""}.
            </p>
          </div>
        </div>
      )}

      <div className="lanc-acoes">
        <button className="lanc-nao" onClick={onCancelar} disabled={confirmando}>
          <X size={14} /> Não é isso
        </button>
        <button className="lanc-sim" onClick={onConfirmar} disabled={confirmando}>
          {confirmando ? <Loader size={14} /> : <Check size={14} />}
          {r.duplicata ? "Lançar mesmo assim" : "Confirmar e lançar"}
        </button>
      </div>
    </div>
  );
}

/* ============ a aba ============ */

export default function PainelLancamentos({ quemSou, politicas, onToast }) {
  const [conversa, setConversa] = useState([]);
  const [texto, setTexto] = useState("");
  const [fotos, setFotos] = useState([]);
  const [pensando, setPensando] = useState(false);
  const [proposta, setProposta] = useState(null);
  const [confirmando, setConfirmando] = useState(false);
  const [meus, setMeus] = useState(null);
  const fim = useRef(null);
  const arquivo = useRef(null);

  const recarregarMeus = async () => {
    try { setMeus(await buscarMeusLancamentos()); } catch { /* sem drama: a lista é secundária */ }
  };
  useEffect(() => { recarregarMeus(); }, []);
  useEffect(() => { fim.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [conversa, proposta, pensando]);

  const anexar = async (lista) => {
    const novas = [];
    for (const f of Array.from(lista).slice(0, 3 - fotos.length)) {
      try {
        const img = await deArquivo(f);
        novas.push({ nome: img.nome, src: img.src });
      } catch (e) { onToast && onToast(String(e.message || e)); }
    }
    if (novas.length) setFotos((x) => [...x, ...novas].slice(0, 3));
  };

  const enviar = async () => {
    const msg = texto.trim();
    if (!msg && !fotos.length) return;
    const minhas = [...conversa, { de: "pessoa", texto: msg || "(comprovante anexado)", fotos: fotos.map((f) => f.src) }];
    setConversa(minhas);
    setTexto("");
    const anexos = fotos;
    setFotos([]);
    setProposta(null);
    setPensando(true);

    try {
      const r = await interpretarLancamento({
        texto: msg,
        imagens: anexos.map((f) => ({
          tipo: "image/jpeg",
          base64: String(f.src).replace(/^data:image\/[a-z]+;base64,/, ""),
        })),
        historico: minhas.slice(-6).map((m) => ({ de: m.de, texto: m.texto })),
        politicas,
      });

      if (r.acao === "confirmar") {
        setProposta(r);
        setConversa([...minhas, { de: "agente", texto: r.fala || "Confere se está certo:" }]);
      } else if (r.acao === "corrigir") {
        setConversa([...minhas, {
          de: "agente",
          texto: `Não dá para lançar assim:\n• ${(r.erros || []).join("\n• ")}`,
          erro: true,
        }]);
      } else {
        setConversa([...minhas, {
          de: "agente",
          texto: r.pergunta || "Não entendi. Pode escrever de novo?",
          opcoes: r.opcoes || null,
        }]);
      }
    } catch (e) {
      setConversa([...minhas, { de: "agente", texto: String(e.message || e), erro: true }]);
    } finally { setPensando(false); }
  };

  const confirmar = async () => {
    if (!proposta) return;
    setConfirmando(true);
    try {
      const r = await confirmarLancamento({
        tipo: proposta.tipo,
        registro: proposta.registro,
        aceitarDuplicata: !!proposta.duplicata,
      });
      setConversa((c) => [...c, { de: "agente", texto: r.mensagem || "Lançado.", ok: true }]);
      setProposta(null);
      recarregarMeus();
      onToast && onToast("Lançamento registrado.");
    } catch (e) {
      if (e.message === "duplicata" && e.duplicata) {
        setProposta({ ...proposta, duplicata: e.duplicata });
        setConversa((c) => [...c, { de: "agente", texto: "Espera: achei um lançamento muito parecido. Confira antes de confirmar.", erro: true }]);
      } else {
        setConversa((c) => [...c, { de: "agente", texto: String(e.message || e), erro: true }]);
      }
    } finally { setConfirmando(false); }
  };

  return (
    <div className="vg-page lanc-pagina">
      <EstiloLanc />
      <span className="vg-eyebrow">Financeiro</span>
      <h1 className="vg-h1">Lançamentos financeiros</h1>
      <p className="lanc-intro">
        Escreva do seu jeito o que foi gasto, comprado ou recebido. Pode mandar foto do comprovante,
        da nota ou do boleto. Eu monto o lançamento e mostro para você conferir antes de gravar.
      </p>

      <div className="lanc-conversa">
        {conversa.length === 0 && (
          <div className="lanc-exemplos">
            <p>Por exemplo:</p>
            {EXEMPLOS.map((e) => (
              <button key={e} onClick={() => setTexto(e)}>&ldquo;{e}&rdquo;</button>
            ))}
          </div>
        )}

        {conversa.map((m, i) => (
          <div key={i} className={`lanc-msg ${m.de}${m.erro ? " erro" : ""}${m.ok ? " ok" : ""}`}>
            {m.de === "agente" && <span className="lanc-ico"><Bot size={14} /></span>}
            <div className="lanc-balao">
              {m.fotos?.length > 0 && (
                <div className="lanc-fotos">
                  {m.fotos.map((f, n) => <img key={n} src={f} alt="comprovante" />)}
                </div>
              )}
              {String(m.texto).split("\n").map((l, n) => <p key={n}>{l}</p>)}
              {m.opcoes?.length > 0 && (
                <ul className="lanc-opcoes">
                  {m.opcoes.map((o, n) => (
                    <li key={n}>
                      <button onClick={() => setTexto(`É a parcela ${o.parcela}, que vence em ${dataBR(o.vencimento)}, de ${brl(o.saldo)}`)}>
                        Parcela {o.parcela} · vence {dataBR(o.vencimento)} · falta {brl(o.saldo)}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ))}

        {proposta && (
          <Resumo r={proposta} confirmando={confirmando} onConfirmar={confirmar}
            onCancelar={() => {
              setProposta(null);
              setConversa((c) => [...c, { de: "agente", texto: "Sem problema. Escreva de outro jeito e eu monto de novo." }]);
            }} />
        )}

        {pensando && (
          <div className="lanc-msg agente">
            <span className="lanc-ico"><Bot size={14} /></span>
            <div className="lanc-balao"><p className="lanc-pensando">entendendo…</p></div>
          </div>
        )}
        <div ref={fim} />
      </div>

      {fotos.length > 0 && (
        <div className="lanc-anexos">
          {fotos.map((f, i) => (
            <div key={i} className="lanc-anexo">
              <img src={f.src} alt={f.nome} />
              <button onClick={() => setFotos(fotos.filter((_, n) => n !== i))} aria-label="Tirar foto"><X size={12} /></button>
            </div>
          ))}
        </div>
      )}

      <div className="lanc-escrever">
        <button className="lanc-foto" onClick={() => arquivo.current?.click()} disabled={fotos.length >= 3}
          title="Anexar comprovante">
          <Camera size={18} />
        </button>
        <input ref={arquivo} type="file" accept="image/*" multiple hidden
          onChange={(e) => { anexar(e.target.files); e.target.value = ""; }} />
        <textarea
          rows="1"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); enviar(); } }}
          placeholder="Gastei 45 reais de almoço hoje, paguei no Pix…"
          disabled={pensando}
        />
        <button className="lanc-enviar" onClick={enviar} disabled={pensando || (!texto.trim() && !fotos.length)}>
          {pensando ? <Loader size={17} /> : <Send size={17} />}
        </button>
      </div>

      {meus?.lancamentos?.length > 0 && (
        <section className="lanc-meus">
          <h2>O que você lançou</h2>
          {meus.meuDia > 0 && <p className="lanc-dia">Hoje: <b>{brl(meus.meuDia)}</b> em {meus.lancamentos.filter((l) => l.data === new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date())).length} lançamento(s)</p>}
          <ul>
            {meus.lancamentos.slice(0, 20).map((l) => (
              <li key={l.id} className={l.cancelada ? "cancelada" : ""}>
                <span className="lanc-tipo">{l.tipo === "despesa" ? <Receipt size={13} /> : <Truck size={13} />}</span>
                <div>
                  <b>{l.descricao}</b>
                  <em>{dataBR(l.data)}{l.categoriaNome ? ` · ${l.categoriaNome}` : ""}{l.parcelas > 1 ? ` · ${l.parcelas}x` : ""}{l.cancelada ? " · cancelado" : ""}</em>
                </div>
                <strong>{brl(l.valor)}</strong>
              </li>
            ))}
          </ul>
          <p className="lanc-rodape">
            Aqui aparece só o que <b>você</b> lançou. Para corrigir ou cancelar um lançamento, fale com o
            administrador — quem lança não apaga.
          </p>
        </section>
      )}
    </div>
  );
}

const EstiloLanc = () => (
  <style>{`
.lanc-pagina{display:flex;flex-direction:column;gap:0;padding-bottom:16px}
.lanc-intro{color:#64748b;font-size:14px;line-height:1.55;margin:4px 0 16px;max-width:620px}

.lanc-conversa{display:flex;flex-direction:column;gap:12px;min-height:180px;max-height:52vh;
  overflow-y:auto;padding:4px 2px 8px}

.lanc-exemplos{color:#94a3b8;font-size:13px}
.lanc-exemplos p{margin:0 0 8px;font-weight:600}
.lanc-exemplos button{display:block;width:100%;text-align:left;background:#f1f5f9;border:1px solid #e2e8f0;
  color:#475569;font-size:13px;padding:10px 12px;border-radius:10px;margin-bottom:7px;cursor:pointer;
  font-family:inherit;line-height:1.4}
.lanc-exemplos button:hover{background:#e2e8f0;color:#1e293b}

.lanc-msg{display:flex;gap:8px;align-items:flex-start}
.lanc-msg.pessoa{justify-content:flex-end}
.lanc-ico{flex-shrink:0;width:26px;height:26px;border-radius:50%;background:#1e293b;color:#fb923c;
  display:grid;place-items:center;margin-top:2px}
.lanc-balao{background:#f1f5f9;border-radius:14px;padding:10px 13px;max-width:min(560px,86%);
  font-size:14px;line-height:1.5;color:#1e293b}
.lanc-msg.pessoa .lanc-balao{background:#1e293b;color:#f1f5f9}
.lanc-msg.erro .lanc-balao{background:#fef2f2;color:#b91c1c;border:1px solid #fecaca}
.lanc-msg.ok .lanc-balao{background:#f0fdf4;color:#15803d;border:1px solid #bbf7d0}
.lanc-balao p{margin:0}
.lanc-balao p+p{margin-top:5px}
.lanc-pensando{color:#94a3b8;font-style:italic}

.lanc-fotos{display:flex;gap:6px;margin-bottom:8px;flex-wrap:wrap}
.lanc-fotos img{width:84px;height:84px;object-fit:cover;border-radius:8px}

.lanc-opcoes{list-style:none;margin:10px 0 0;padding:0;display:flex;flex-direction:column;gap:6px}
.lanc-opcoes button{width:100%;text-align:left;background:#fff;border:1px solid #cbd5e1;color:#1e293b;
  font-size:12.5px;padding:8px 11px;border-radius:8px;cursor:pointer;font-family:inherit}
.lanc-opcoes button:hover{border-color:#fb923c;background:#fff7ed}

.lanc-resumo{border:1.5px solid #fb923c;background:#fff7ed;border-radius:14px;overflow:hidden;
  align-self:flex-start;max-width:min(560px,96%);width:100%}
.lanc-resumo header{display:flex;align-items:center;gap:8px;padding:10px 14px;background:#fb923c;
  color:#fff;font-size:11px;font-weight:800;letter-spacing:1.5px}
.lanc-resumo ul{list-style:none;margin:0;padding:12px 14px;display:flex;flex-direction:column;gap:8px}
.lanc-resumo li{display:flex;align-items:baseline;gap:10px;font-size:13px;color:#78716c}
.lanc-resumo li b{margin-left:auto;text-align:right;color:#1c1917;font-weight:700}
.lanc-resumo li.lanc-parcela{font-size:12px;color:#a8a29e;padding-left:10px}
.lanc-resumo li.lanc-atencao{color:#b45309}
.lanc-resumo li.lanc-atencao b{color:#b45309}

.lanc-aviso{display:flex;gap:9px;align-items:flex-start;margin:0 14px 12px;padding:10px 12px;
  background:#fef3c7;border:1px solid #fcd34d;border-radius:9px;color:#92400e;font-size:12.5px}
.lanc-aviso p{margin:3px 0 0;line-height:1.45}

.lanc-acoes{display:flex;gap:8px;padding:0 14px 14px}
.lanc-acoes button{flex:1;display:inline-flex;align-items:center;justify-content:center;gap:7px;
  font-size:13.5px;font-weight:700;padding:11px;border-radius:10px;cursor:pointer;font-family:inherit;
  border:1px solid transparent}
.lanc-acoes button:disabled{opacity:.55;cursor:default}
.lanc-nao{background:#fff;border-color:#d6d3d1!important;color:#78716c}
.lanc-sim{background:#16a34a;color:#fff}
.lanc-sim:hover:not(:disabled){background:#15803d}

.lanc-anexos{display:flex;gap:7px;padding:8px 2px 0;flex-wrap:wrap}
.lanc-anexo{position:relative}
.lanc-anexo img{width:58px;height:58px;object-fit:cover;border-radius:8px;border:1px solid #e2e8f0}
.lanc-anexo button{position:absolute;top:-6px;right:-6px;width:20px;height:20px;border-radius:50%;
  background:#1e293b;color:#fff;border:none;display:grid;place-items:center;cursor:pointer}

.lanc-escrever{display:flex;align-items:flex-end;gap:8px;margin-top:10px;background:#fff;
  border:1.5px solid #e2e8f0;border-radius:14px;padding:7px 8px}
.lanc-escrever:focus-within{border-color:#fb923c}
.lanc-escrever textarea{flex:1;border:none;outline:none;resize:none;font-size:15px;font-family:inherit;
  line-height:1.45;padding:9px 4px;max-height:130px;color:#1e293b;background:none}
.lanc-foto,.lanc-enviar{flex-shrink:0;width:40px;height:40px;border-radius:11px;border:none;cursor:pointer;
  display:grid;place-items:center}
.lanc-foto{background:#f1f5f9;color:#64748b}
.lanc-foto:disabled{opacity:.4;cursor:default}
.lanc-enviar{background:#fb923c;color:#fff}
.lanc-enviar:disabled{background:#e2e8f0;color:#94a3b8;cursor:default}

.lanc-meus{margin-top:26px;border-top:1px solid #e2e8f0;padding-top:18px}
.lanc-meus h2{font-size:13px;font-weight:800;letter-spacing:1px;text-transform:uppercase;color:#94a3b8;margin:0 0 4px}
.lanc-dia{font-size:13px;color:#475569;margin:0 0 12px}
.lanc-meus ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.lanc-meus li{display:flex;align-items:center;gap:11px;padding:10px 2px;border-bottom:1px solid #f1f5f9}
.lanc-meus li.cancelada{opacity:.45;text-decoration:line-through}
.lanc-meus li>div{flex:1;min-width:0}
.lanc-meus li b{display:block;font-size:13.5px;color:#1e293b;font-weight:600;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lanc-meus li em{display:block;font-style:normal;font-size:11.5px;color:#94a3b8;margin-top:2px}
.lanc-meus li strong{font-size:14px;color:#0f172a;font-variant-numeric:tabular-nums}
.lanc-tipo{flex-shrink:0;width:30px;height:30px;border-radius:9px;background:#f1f5f9;color:#64748b;
  display:grid;place-items:center}
.lanc-rodape{font-size:12px;color:#94a3b8;line-height:1.5;margin:14px 0 0}
`}</style>
);
