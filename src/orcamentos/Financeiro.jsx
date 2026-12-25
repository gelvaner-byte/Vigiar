import React, { useMemo, useState } from "react";
import {
  RefreshCw, Plug, Unplug, Plus, X, Check, AlertTriangle, Download, Printer,
  TrendingUp, TrendingDown, Wallet, Receipt, Truck, Boxes, LineChart, Settings2,
  Store, ShoppingCart, HandCoins, Loader, CircleDollarSign, History, Search,
} from "lucide-react";
import { supabase } from "./supabaseOrc";

/* ============ FINANCEIRO — painel do dono ============
   Tudo que aparece aqui vem calculado do servidor. A tela não soma faturamento, não
   calcula margem e não decide permissão: ela desenha. Quem não é dono nem recebe os
   números — o servidor responde 403 antes de montar a resposta. */

async function api(caminho, opcoes = {}, segundos = 45) {
  const { data } = await supabase.auth.getSession();
  const jwt = data.session?.access_token;
  if (!jwt) throw new Error("Sessão expirada. Entre de novo.");
  const corte = new AbortController();
  const relogio = setTimeout(() => corte.abort(), segundos * 1000);
  try {
    const r = await fetch(caminho, {
      ...opcoes,
      signal: corte.signal,
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${jwt}`,
        ...(opcoes.headers || {}),
      },
    });
    const corpo = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(corpo.erro || `O servidor respondeu ${r.status}`);
      e.status = r.status;
      e.duplicata = corpo.duplicata || null;
      throw e;
    }
    return corpo;
  } catch (e) {
    if (e.name === "AbortError") throw new Error("Demorou demais. Tente de novo.");
    throw e;
  } finally {
    clearTimeout(relogio);
  }
}

const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== "" && v != null)).toString();

export const buscarFinanceiro = (f = {}) => api(`/api/financeiro?${qs({ acao: "painel", ...f })}`, {}, 60);
export const buscarEstoqueFin = () => api("/api/financeiro?acao=estoque", {}, 60);
export const buscarListaFin = (tipo, extra = {}) => api(`/api/financeiro?${qs({ acao: "listas", tipo, ...extra })}`, {}, 60);
export const salvarFin = (corpo) => api("/api/financeiro?acao=salvar", { method: "POST", body: JSON.stringify(corpo) });
export const baixarFin = (corpo) => api("/api/financeiro?acao=baixar", { method: "POST", body: JSON.stringify(corpo) });
export const cancelarFin = (corpo) => api("/api/financeiro?acao=cancelar", { method: "POST", body: JSON.stringify(corpo) });
export const sincronizarBling = (soEstoque = false) =>
  api("/api/financeiro?acao=sincronizar", { method: "POST", body: JSON.stringify({ soEstoque }) }, 290);
export const desconectarBling = () => api("/api/financeiro?acao=desconectar", { method: "POST", body: "{}" });
export const ajustarFin = (corpo) => api("/api/financeiro?acao=config", { method: "POST", body: JSON.stringify(corpo) });

// A conexão com a Bling sai do navegador para o site da Bling: precisa do token na URL
// porque é uma navegação de página, não uma chamada de dados.
export async function abrirConexaoBling() {
  const { data } = await supabase.auth.getSession();
  const jwt = data.session?.access_token;
  if (!jwt) throw new Error("Sessão expirada. Entre de novo.");
  window.open(`/api/financeiro?acao=conectar&token=${encodeURIComponent(jwt)}`, "_blank", "noopener");
}

/* ============ formatação ============ */

const brl = (v) => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const curto = (v) => {
  const n = Number(v) || 0;
  const s = n < 0 ? "-" : "";
  const a = Math.abs(n);
  if (a >= 1000000) return `${s}R$ ${(a / 1000000).toFixed(1).replace(".", ",")}M`;
  if (a >= 1000) return `${s}R$ ${(a / 1000).toFixed(1).replace(".", ",")}k`;
  return brl(n);
};
const dataBR = (d) => (d ? String(d).slice(0, 10).split("-").reverse().join("/") : "—");
const pct = (v) => (v === null || v === undefined ? "—" : `${Number(v).toFixed(1).replace(".", ",")}%`);
const hojeStr = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());

const COR_SITUACAO = {
  a_vencer: "", vence_hoje: "aviso", recebido: "ok", recebido_parcial: "aviso",
  atrasado: "perigo", renegociado: "aviso", cancelado: "", pago: "ok", a_pagar: "",
};
const ROTULO = {
  a_vencer: "A vencer", vence_hoje: "Vence hoje", recebido: "Recebido",
  recebido_parcial: "Parcial", atrasado: "Atrasado", renegociado: "Renegociado",
  cancelado: "Cancelado", pago: "Pago", a_pagar: "A pagar",
};

/* ============ exportação ============ */

// "Excel": CSV com BOM e ponto-e-vírgula — é o que o Excel brasileiro abre direto,
// com acento certo e sem pedir importação. Não é .xlsx de verdade, e isso está dito.
function baixarCSV(nome, colunas, linhas) {
  const esc = (v) => {
    const t = v === null || v === undefined ? "" : String(v);
    return /[";\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const corpo = [
    colunas.map((c) => esc(c.titulo)).join(";"),
    ...linhas.map((l) => colunas.map((c) => esc(c.valor(l))).join(";")),
  ].join("\r\n");
  const blob = new Blob(["\uFEFF" + corpo], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${nome}-${hojeStr()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

// PDF: abre uma página pronta para impressão. No celular e no computador o próprio
// navegador oferece "Salvar como PDF".
function imprimirRelatorio(titulo, subtitulo, colunas, linhas, rodape = "") {
  const w = window.open("", "_blank");
  if (!w) { alert("O navegador bloqueou a janela. Libere os pop-ups para gerar o relatório."); return; }
  const linha = (l) => `<tr>${colunas.map((c) => `<td${c.num ? ' class="n"' : ""}>${String(c.valor(l) ?? "").replace(/</g, "&lt;")}</td>`).join("")}</tr>`;
  w.document.write(`<!doctype html><meta charset="utf-8"><title>${titulo}</title>
<style>
  *{box-sizing:border-box}
  body{font:13px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111;margin:26px}
  h1{font-size:18px;margin:0 0 2px}
  .sub{color:#666;font-size:12px;margin-bottom:16px}
  table{width:100%;border-collapse:collapse}
  th{text-align:left;font-size:10.5px;letter-spacing:.5px;text-transform:uppercase;color:#555;
     border-bottom:1.5px solid #222;padding:7px 6px}
  td{padding:6px;border-bottom:1px solid #e3e3e3}
  td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
  tfoot td{font-weight:700;border-top:1.5px solid #222;border-bottom:none}
  .rodape{margin-top:18px;color:#666;font-size:11px;border-top:1px solid #ddd;padding-top:8px}
  @media print{body{margin:12mm}}
</style>
<h1>${titulo}</h1>
<div class="sub">Vigiar Sistemas Eletrônico de Segurança · ${subtitulo}</div>
<table>
<thead><tr>${colunas.map((c) => `<th${c.num ? ' class="n"' : ""}>${c.titulo}</th>`).join("")}</tr></thead>
<tbody>${linhas.map(linha).join("")}</tbody>
</table>
${rodape ? `<div class="rodape">${rodape}</div>` : ""}
<script>window.onload=function(){window.print()}<\/script>`);
  w.document.close();
}

/* ============ peças de tela ============ */

const Chip = ({ rotulo, valor, tom, dica }) => (
  <div className={"cmd-chip" + (tom === "perigo" ? " perigo" : "")} title={dica || ""}>
    <b style={tom === "ok" ? { color: "#22d39a" } : tom === "aviso" ? { color: "#ffb454" } : undefined}>{valor}</b>
    <span>{rotulo}</span>
  </div>
);

const Painel = ({ titulo, icone, alerta, acao, children }) => (
  <section className={"cmd-painel" + (alerta ? " alerta" : "")}>
    <header>{icone}{titulo}{acao || <i className="cmd-led" />}</header>
    <div className="cmd-corpo">{children}</div>
  </section>
);

function Barras({ itens, campo = "valor", rotulo = "rotulo" }) {
  const max = Math.max(1, ...itens.map((i) => Math.abs(Number(i[campo]) || 0)));
  return (
    <ul className="cmd-barras">
      {itens.map((i, n) => (
        <li key={i.id || i[rotulo] || n}>
          <div className="cmd-barra-rot">
            <span>{i[rotulo]}</span>
            <em>{curto(i[campo])}</em>
          </div>
          <span className="cmd-barra"><i style={{ width: `${(Math.abs(Number(i[campo]) || 0) / max) * 100}%` }} /></span>
        </li>
      ))}
    </ul>
  );
}

// Duas linhas no mesmo gráfico: faturamento e despesa, mês a mês.
function GraficoDuplo({ serie }) {
  if (!serie?.length) return <p className="cmd-dim">Sem histórico ainda.</p>;
  const max = Math.max(1, ...serie.map((s) => Math.max(s.faturamento, s.despesas)));
  const L = 300;
  const A = 72;
  const ponto = (v, i) => `${(i / Math.max(1, serie.length - 1)) * L},${A - (v / max) * (A - 6) - 3}`;
  const linha = (campo) => serie.map((s, i) => ponto(s[campo], i)).join(" ");
  return (
    <div className="cmd-graf">
      <svg viewBox={`0 0 ${L} ${A}`} preserveAspectRatio="none" role="img" aria-label="Faturamento e despesas por mês">
        <polyline points={linha("faturamento")} fill="none" stroke="#22d39a" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        <polyline points={linha("despesas")} fill="none" stroke="#ff6b6b" strokeWidth="1.6" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="cmd-graf-eixo">
        <span>{serie[0]?.rotulo}</span>
        <span style={{ color: "#22d39a" }}>— faturamento</span>
        <span style={{ color: "#ff6b6b" }}>-- despesas</span>
        <span>{serie[serie.length - 1]?.rotulo}</span>
      </div>
    </div>
  );
}

const Vazio = ({ texto }) => <p className="cmd-dim" style={{ padding: "18px 2px" }}>{texto}</p>;

function Tabela({ colunas, linhas, vazio = "Nada aqui ainda.", aoClicar }) {
  if (!linhas.length) return <Vazio texto={vazio} />;
  return (
    <div className="fin-tabela-rola">
      <table className="fin-tabela">
        <thead>
          <tr>{colunas.map((c) => <th key={c.titulo} className={c.num ? "n" : ""}>{c.titulo}</th>)}</tr>
        </thead>
        <tbody>
          {linhas.map((l, i) => (
            <tr key={l.id || i} onClick={aoClicar ? () => aoClicar(l) : undefined} className={aoClicar ? "clicavel" : ""}>
              {colunas.map((c) => (
                <td key={c.titulo} className={c.num ? "n" : ""}>{c.celula ? c.celula(l) : c.valor(l)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const Selo = ({ s }) => <span className={"fin-selo " + (COR_SITUACAO[s] || "")}>{ROTULO[s] || s}</span>;

/* ============ formulário de lançamento ============ */

const vazioDespesa = () => ({ descricao: "", categoria: "outras", valor: "", data: hojeStr(), vencimento: hojeStr(), formaPagamento: "", situacao: "a_pagar", fixa: false, recorrente: false, observacoes: "" });
const vazioFornecedor = () => ({ fornecedor: "", documento: "", dataCompra: hojeStr(), total: "", quantidadeParcelas: 1, primeiroVencimento: hojeStr(), periodicidade: "mensal", formaPagamento: "", categoria: "mercadoria", observacoes: "" });
const vazioReceber = () => ({ cliente: "", telefone: "", descricao: "", total: "", quantidadeParcelas: 1, primeiroVencimento: hojeStr(), periodicidade: "mensal", formaPagamento: "", observacoes: "" });

function SheetLancamento({ tipo, inicial, categorias, onSalvar, onFechar, onToast }) {
  const [f, setF] = useState(() => inicial || (tipo === "despesa" ? vazioDespesa() : tipo === "fornecedor" ? vazioFornecedor() : vazioReceber()));
  const [indo, setIndo] = useState(false);
  const [erro, setErro] = useState("");
  const [duplicata, setDuplicata] = useState(null);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));

  const previa = useMemo(() => {
    if (tipo === "despesa") return null;
    const total = Number(String(f.total).replace(/\./g, "").replace(",", ".")) || 0;
    const q = Math.max(1, Number(f.quantidadeParcelas) || 1);
    if (!total || !f.primeiroVencimento) return null;
    const base = Math.floor((total / q) * 100) / 100;
    return Array.from({ length: q }, (_, i) => ({
      numero: i + 1,
      valor: i === q - 1 ? Math.round((total - base * (q - 1)) * 100) / 100 : base,
    }));
  }, [tipo, f.total, f.quantidadeParcelas, f.primeiroVencimento]);

  const enviar = async (aceitarDuplicata = false) => {
    setErro(""); setIndo(true);
    try {
      const n = (v) => Number(String(v).replace(/\./g, "").replace(",", ".")) || 0;
      const registro = tipo === "despesa"
        ? { ...f, valor: n(f.valor) }
        : tipo === "fornecedor"
          ? { ...f, total: n(f.total), quantidadeParcelas: Number(f.quantidadeParcelas) || 1 }
          : { ...f, total: n(f.total), quantidadeParcelas: Number(f.quantidadeParcelas) || 1 };
      await onSalvar({ tipo, registro, aceitarDuplicata });
      onToast && onToast("Lançamento salvo.");
      onFechar();
    } catch (e) {
      if (e.status === 409 && e.duplicata) { setDuplicata(e.duplicata); setErro(""); }
      else setErro(String(e.message || e));
    } finally { setIndo(false); }
  };

  const titulo = tipo === "despesa" ? "DESPESA DA LOJA" : tipo === "fornecedor" ? "COMPRA DE FORNECEDOR" : "CONTA A RECEBER";

  return (
    <div className="fin-sheet" role="dialog" aria-label={titulo}>
      <div className="fin-sheet-caixa">
        <header>
          <span>{titulo}</span>
          <button className="cmd-x" onClick={onFechar} aria-label="Fechar"><X size={18} /></button>
        </header>
        <div className="fin-sheet-corpo">
          {tipo === "despesa" && (<>
            <label>Descrição<input value={f.descricao} onChange={(e) => set("descricao", e.target.value)} placeholder="Energia elétrica de dezembro" autoFocus /></label>
            <div className="fin-dupla">
              <label>Valor<input inputMode="decimal" value={f.valor} onChange={(e) => set("valor", e.target.value)} placeholder="0,00" /></label>
              <label>Categoria
                <select value={f.categoria} onChange={(e) => set("categoria", e.target.value)}>
                  {categorias.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                </select>
              </label>
            </div>
            <div className="fin-dupla">
              <label>Data do gasto<input type="date" value={f.data} onChange={(e) => set("data", e.target.value)} /></label>
              <label>Vencimento<input type="date" value={f.vencimento} onChange={(e) => set("vencimento", e.target.value)} /></label>
            </div>
            <div className="fin-dupla">
              <label>Forma de pagamento<input value={f.formaPagamento} onChange={(e) => set("formaPagamento", e.target.value)} placeholder="Pix, boleto, cartão…" /></label>
              <label>Situação
                <select value={f.situacao} onChange={(e) => set("situacao", e.target.value)}>
                  <option value="a_pagar">A pagar</option>
                  <option value="pago">Já paga</option>
                </select>
              </label>
            </div>
            <div className="fin-checks">
              <label><input type="checkbox" checked={!!f.fixa} onChange={(e) => set("fixa", e.target.checked)} /> Despesa fixa</label>
              <label><input type="checkbox" checked={!!f.recorrente} onChange={(e) => set("recorrente", e.target.checked)} /> Repete todo mês</label>
            </div>
          </>)}

          {tipo === "fornecedor" && (<>
            <label>Fornecedor<input value={f.fornecedor} onChange={(e) => set("fornecedor", e.target.value)} placeholder="Intelbras" autoFocus /></label>
            <div className="fin-dupla">
              <label>Pedido / nota fiscal<input value={f.documento} onChange={(e) => set("documento", e.target.value)} placeholder="NF 1234" /></label>
              <label>Data da compra<input type="date" value={f.dataCompra} onChange={(e) => set("dataCompra", e.target.value)} /></label>
            </div>
            <div className="fin-tripla">
              <label>Valor total<input inputMode="decimal" value={f.total} onChange={(e) => set("total", e.target.value)} placeholder="9.000,00" /></label>
              <label>Parcelas<input type="number" min="1" max="60" value={f.quantidadeParcelas} onChange={(e) => set("quantidadeParcelas", e.target.value)} /></label>
              <label>Periodicidade
                <select value={f.periodicidade} onChange={(e) => set("periodicidade", e.target.value)}>
                  <option value="mensal">Mensal</option>
                  <option value="quinzenal">Quinzenal</option>
                  <option value="semanal">Semanal</option>
                </select>
              </label>
            </div>
            <div className="fin-dupla">
              <label>1º vencimento<input type="date" value={f.primeiroVencimento} onChange={(e) => set("primeiroVencimento", e.target.value)} /></label>
              <label>Forma de pagamento<input value={f.formaPagamento} onChange={(e) => set("formaPagamento", e.target.value)} placeholder="Boleto" /></label>
            </div>
            <label>Categoria
              <select value={f.categoria} onChange={(e) => set("categoria", e.target.value)}>
                {categorias.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
              </select>
            </label>
          </>)}

          {tipo === "receber" && (<>
            <div className="fin-dupla">
              <label>Cliente<input value={f.cliente} onChange={(e) => set("cliente", e.target.value)} placeholder="João da Silva" autoFocus /></label>
              <label>Telefone<input value={f.telefone} onChange={(e) => set("telefone", e.target.value)} placeholder="(31) 9…" /></label>
            </div>
            <label>Serviço / venda<input value={f.descricao} onChange={(e) => set("descricao", e.target.value)} placeholder="Instalação de 4 câmeras" /></label>
            <div className="fin-tripla">
              <label>Valor total<input inputMode="decimal" value={f.total} onChange={(e) => set("total", e.target.value)} placeholder="1.500,00" /></label>
              <label>Parcelas<input type="number" min="1" max="60" value={f.quantidadeParcelas} onChange={(e) => set("quantidadeParcelas", e.target.value)} /></label>
              <label>Periodicidade
                <select value={f.periodicidade} onChange={(e) => set("periodicidade", e.target.value)}>
                  <option value="mensal">Mensal</option>
                  <option value="quinzenal">Quinzenal</option>
                  <option value="semanal">Semanal</option>
                </select>
              </label>
            </div>
            <div className="fin-dupla">
              <label>1º vencimento<input type="date" value={f.primeiroVencimento} onChange={(e) => set("primeiroVencimento", e.target.value)} /></label>
              <label>Forma de pagamento<input value={f.formaPagamento} onChange={(e) => set("formaPagamento", e.target.value)} placeholder="Boleto, Pix…" /></label>
            </div>
          </>)}

          <label>Observações<textarea rows="2" value={f.observacoes} onChange={(e) => set("observacoes", e.target.value)} /></label>

          {previa && previa.length > 1 && (
            <ul className="cmd-lista" style={{ marginTop: 4 }}>
              <li className="cmd-dim">Vai gerar {previa.length} parcelas:</li>
              {previa.slice(0, 4).map((p) => (
                <li key={p.numero}>Parcela {p.numero}<span className="cmd-valor">{brl(p.valor)}</span></li>
              ))}
              {previa.length > 4 && <li className="cmd-dim">…e mais {previa.length - 4}. As datas são calculadas no servidor.</li>}
            </ul>
          )}

          {duplicata && (
            <div className="fin-aviso">
              <AlertTriangle size={15} />
              <div>
                <b>Isso parece repetido.</b>
                <p className="cmd-dim" style={{ margin: "4px 0 0" }}>
                  Já existe <b>{duplicata.descricao}</b> de {brl(duplicata.valor)} em {dataBR(duplicata.data)}
                  {duplicata.lancadoPor ? `, lançado por ${duplicata.lancadoPor}` : ""}.
                </p>
                <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                  <button className="fin-btn" disabled={indo} onClick={() => enviar(true)}>Lançar assim mesmo</button>
                  <button className="cmd-cancelar" onClick={onFechar}>Cancelar</button>
                </div>
              </div>
            </div>
          )}
          {erro && <span className="cmd-erro">{erro}</span>}
        </div>
        <footer>
          <button className="cmd-cancelar" onClick={onFechar}>Cancelar</button>
          <button className="fin-btn" disabled={indo} onClick={() => enviar(false)}>
            {indo ? <Loader size={14} /> : <Check size={14} />} Salvar
          </button>
        </footer>
      </div>
    </div>
  );
}

/* ============ baixa: recebimento e pagamento ============ */

function SheetBaixa({ linha, tipo, onBaixar, onFechar, onToast }) {
  const [valor, setValor] = useState(String(linha.saldo ?? "").replace(".", ","));
  const [data, setData] = useState(hojeStr());
  const [forma, setForma] = useState(linha.formaPagamento || "");
  const [juros, setJuros] = useState("");
  const [desconto, setDesconto] = useState("");
  const [obs, setObs] = useState("");
  const [modo, setModo] = useState("baixa"); // baixa | renegociar
  const [novoVenc, setNovoVenc] = useState(linha.vencimento || hojeStr());
  const [novoValor, setNovoValor] = useState(String(linha.valor ?? "").replace(".", ","));
  const [motivo, setMotivo] = useState("");
  const [indo, setIndo] = useState(false);
  const [erro, setErro] = useState("");

  const n = (v) => Number(String(v).replace(/\./g, "").replace(",", ".")) || 0;
  const [id, parcela] = String(linha.id).split("#");

  const enviar = async () => {
    setErro(""); setIndo(true);
    try {
      const base = { tipo, id: linha.origemId || id, parcela: Number(parcela) || linha.parcela || 1 };
      if (modo === "renegociar") {
        await onBaixar({ ...base, renegociar: { vencimento: novoVenc, valor: n(novoValor), motivo } });
        onToast && onToast("Parcela renegociada. O histórico de como era ficou guardado.");
      } else {
        await onBaixar({ ...base, valor: n(valor), data, formaPagamento: forma, juros: n(juros), desconto: n(desconto), observacoes: obs });
        onToast && onToast(tipo === "receber" ? "Recebimento lançado." : "Pagamento lançado.");
      }
      onFechar();
    } catch (e) { setErro(String(e.message || e)); }
    finally { setIndo(false); }
  };

  return (
    <div className="fin-sheet" role="dialog" aria-label="Baixa">
      <div className="fin-sheet-caixa" style={{ maxWidth: 440 }}>
        <header>
          <span>{tipo === "receber" ? "REGISTRAR RECEBIMENTO" : "REGISTRAR PAGAMENTO"}</span>
          <button className="cmd-x" onClick={onFechar} aria-label="Fechar"><X size={18} /></button>
        </header>
        <div className="fin-sheet-corpo">
          <ul className="cmd-lista" style={{ marginTop: 0 }}>
            <li>{linha.cliente || linha.fornecedor || linha.descricao}</li>
            <li className="cmd-dim">
              {linha.parcelas > 1 ? `Parcela ${linha.parcela} de ${linha.parcelas} · ` : ""}
              vence {dataBR(linha.vencimento)}
            </li>
            <li>Saldo<span className="cmd-valor">{brl(linha.saldo)}</span></li>
          </ul>

          <div className="fin-modos">
            <button className={modo === "baixa" ? "on" : ""} onClick={() => setModo("baixa")}>Dar baixa</button>
            <button className={modo === "renegociar" ? "on" : ""} onClick={() => setModo("renegociar")}>Renegociar</button>
          </div>

          {modo === "baixa" ? (<>
            <div className="fin-dupla">
              <label>Valor recebido<input inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} autoFocus /></label>
              <label>Data<input type="date" value={data} onChange={(e) => setData(e.target.value)} /></label>
            </div>
            <label>Forma<input value={forma} onChange={(e) => setForma(e.target.value)} placeholder="Pix, dinheiro, boleto…" /></label>
            <div className="fin-dupla">
              <label>Juros<input inputMode="decimal" value={juros} onChange={(e) => setJuros(e.target.value)} placeholder="0,00" /></label>
              <label>Desconto<input inputMode="decimal" value={desconto} onChange={(e) => setDesconto(e.target.value)} placeholder="0,00" /></label>
            </div>
            <p className="cmd-dim">
              Juros é dinheiro a mais que entrou. Desconto abate o que falta. Nenhum dos dois muda o
              valor original da parcela — ficam registrados ao lado dela.
            </p>
            <label>Observação<input value={obs} onChange={(e) => setObs(e.target.value)} /></label>
          </>) : (<>
            <div className="fin-dupla">
              <label>Novo vencimento<input type="date" value={novoVenc} onChange={(e) => setNovoVenc(e.target.value)} autoFocus /></label>
              <label>Novo valor<input inputMode="decimal" value={novoValor} onChange={(e) => setNovoValor(e.target.value)} /></label>
            </div>
            <label>Motivo<input value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Cliente pediu prazo" /></label>
          </>)}

          {erro && <span className="cmd-erro">{erro}</span>}
        </div>
        <footer>
          <button className="cmd-cancelar" onClick={onFechar}>Cancelar</button>
          <button className="fin-btn" disabled={indo} onClick={enviar}>
            {indo ? <Loader size={14} /> : <Check size={14} />} Confirmar
          </button>
        </footer>
      </div>
    </div>
  );
}

/* ============ painel principal ============ */

const SUBABAS = [
  { id: "geral", nome: "Visão geral", icone: <CircleDollarSign size={13} /> },
  { id: "loja", nome: "Loja física", icone: <Store size={13} /> },
  { id: "ml", nome: "Mercado Livre", icone: <ShoppingCart size={13} /> },
  { id: "receber", nome: "A receber", icone: <HandCoins size={13} /> },
  { id: "despesas", nome: "Despesas", icone: <Receipt size={13} /> },
  { id: "fornecedores", nome: "Fornecedores", icone: <Truck size={13} /> },
  { id: "estoque", nome: "Estoque", icone: <Boxes size={13} /> },
  { id: "projecao", nome: "Projeção", icone: <LineChart size={13} /> },
  { id: "ajustes", nome: "Ajustes", icone: <Settings2 size={13} /> },
];

export default function PainelFinanceiro({ dados, lendo, erro, onAtualizar, onToast, politicas }) {
  const [aba, setAba] = useState("geral");
  const [sheet, setSheet] = useState(null);     // {tipo, inicial}
  const [baixa, setBaixa] = useState(null);     // {linha, tipo}
  const [listas, setListas] = useState({});     // cache das listas pesadas
  const [estoque, setEstoque] = useState(null);
  const [sincronizando, setSincronizando] = useState(false);
  const [filtro, setFiltro] = useState({ origem: "todas", de: "", ate: "", situacao: "", busca: "" });

  const d = dados;
  const cats = d?.cfg?.categorias || [];

  const carregarLista = async (tipo, extra = {}) => {
    try {
      const r = await buscarListaFin(tipo, extra);
      setListas((x) => ({ ...x, [tipo]: r }));
      return r;
    } catch (e) { onToast && onToast("Não consegui ler: " + String(e.message || e)); return null; }
  };

  const irPara = async (nova) => {
    setAba(nova);
    if (nova === "estoque" && !estoque) setEstoque(await buscarEstoqueFin().catch(() => null));
    if (nova === "receber" && !listas.receber) carregarLista("receber");
    if ((nova === "despesas" || nova === "fornecedores") && !listas.pagar) carregarLista("pagar");
    if ((nova === "loja" || nova === "ml") && !listas.pedidos) carregarLista("pedidos");
    if (nova === "ajustes" && !listas.auditoria) carregarLista("auditoria");
  };

  const sincronizar = async (soEstoque = false) => {
    setSincronizando(true);
    try {
      const r = await sincronizarBling(soEstoque);
      const x = r.relatorio;
      onToast && onToast(x.ok
        ? `Bling sincronizada: ${x.pedidos} pedidos, ${x.produtos} produtos${x.incompleta ? " (ficou o resto para a próxima rodada)" : ""}.`
        : `A sincronização falhou: ${x.erros[0] || "motivo não informado"}`);
      setListas({}); setEstoque(null);
      onAtualizar && onAtualizar();
    } catch (e) { onToast && onToast("Sincronizar: " + String(e.message || e)); }
    finally { setSincronizando(false); }
  };

  const salvar = async (corpo) => {
    const r = await salvarFin(corpo);
    setListas({});
    onAtualizar && onAtualizar();
    return r;
  };
  const baixar = async (corpo) => {
    const r = await baixarFin(corpo);
    setListas({});
    onAtualizar && onAtualizar();
    return r;
  };

  if (erro) {
    return (
      <div className="cmd-grade">
        <Painel titulo="FINANCEIRO" icone={<AlertTriangle size={14} />} alerta acao={<span />}>
          <p className="cmd-erro">{erro}</p>
          <button className="fin-btn" style={{ marginTop: 10 }} onClick={onAtualizar}><RefreshCw size={13} /> Tentar de novo</button>
        </Painel>
      </div>
    );
  }
  if (!d) {
    return (
      <div className="cmd-grade">
        <Painel titulo="FINANCEIRO" icone={<Wallet size={14} />} acao={<span />}>
          <p className="cmd-dim">{lendo ? "Lendo os números…" : "Toque em atualizar para carregar."}</p>
        </Painel>
      </div>
    );
  }

  const p = d.periodoAtual;
  const c = d.contas;

  return (
    <>
      <EstiloFin />

      <nav className="fin-subabas" role="tablist">
        {SUBABAS.map((s) => (
          <button key={s.id} role="tab" aria-selected={aba === s.id}
            className={aba === s.id ? "on" : ""} onClick={() => irPara(s.id)}>
            {s.icone}<span>{s.nome}</span>
            {s.id === "geral" && d.alertas?.some((a) => a.urgente) ? <i className="fin-ponto" /> : null}
          </button>
        ))}
        <button className="fin-atualizar" disabled={lendo || sincronizando} onClick={() => sincronizar(false)}
          title="Buscar agora na Bling">
          {sincronizando ? <Loader size={13} /> : <RefreshCw size={13} />}
          <span>{sincronizando ? "Sincronizando…" : "Sincronizar Bling"}</span>
        </button>
      </nav>

      {/* ===================== VISÃO GERAL ===================== */}
      {aba === "geral" && (<>
        <div className="cmd-faixa">
          <Chip rotulo="FATURAMENTO DO MÊS" valor={curto(d.faturamento.mes)} tom="ok" />
          <Chip rotulo="HOJE" valor={curto(d.faturamento.hoje)} />
          <Chip rotulo="NO ANO" valor={curto(d.faturamento.ano)} />
          <Chip rotulo="A RECEBER" valor={curto(c.aReceberTotal)} tom={c.aReceberVencido > 0 ? "aviso" : undefined} />
          <Chip rotulo="A PAGAR" valor={curto(c.aPagarTotal)} tom={c.aPagarVencido > 0 ? "perigo" : undefined} />
          <Chip rotulo="MARGEM BRUTA" valor={pct(p.margemBruta)} />
        </div>

        <div className="cmd-grade">
          <Painel titulo="RESULTADO DO MÊS" icone={<TrendingUp size={14} />}>
            <ul className="cmd-lista" style={{ marginTop: 0 }}>
              <li>Faturamento<span className="cmd-valor">{brl(p.faturamento)}</span></li>
              <li className="cmd-dim" style={{ paddingLeft: 10 }}>Loja física<span className="cmd-valor" style={{ color: "#b9cbe4" }}>{brl(p.loja)}</span></li>
              <li className="cmd-dim" style={{ paddingLeft: 10 }}>Mercado Livre<span className="cmd-valor" style={{ color: "#b9cbe4" }}>{brl(p.mercadolivre)}</span></li>
              <li className="cmd-dim" style={{ paddingLeft: 10 }}>Serviços e instalações<span className="cmd-valor" style={{ color: "#b9cbe4" }}>{brl(p.servicos)}</span></li>
              {p.pendente > 0 && (
                <li className="cmd-dim" style={{ paddingLeft: 10, color: "#ffb454" }}>
                  Origem a classificar<span className="cmd-valor" style={{ color: "#ffb454" }}>{brl(p.pendente)}</span>
                </li>
              )}
              <li>Custo da mercadoria<span className="cmd-valor" style={{ color: "#ff8f8f" }}>−{brl(p.cmv)}</span></li>
              {p.taxas > 0 && <li>Taxas e frete do marketplace<span className="cmd-valor" style={{ color: "#ff8f8f" }}>−{brl(p.taxas)}</span></li>}
              <li><b>Lucro bruto</b><span className="cmd-valor">{brl(p.lucroBruto)}</span></li>
              <li>Despesas operacionais<span className="cmd-valor" style={{ color: "#ff8f8f" }}>−{brl(p.despesaOperacional)}</span></li>
              <li>
                <b>Lucro líquido</b>
                <span className="cmd-valor" style={{ color: p.lucroLiquido === null ? "#6f87a8" : p.lucroLiquido >= 0 ? "#22d39a" : "#ff6b6b" }}>
                  {p.lucroLiquido === null ? "sem dados" : brl(p.lucroLiquido)}
                </span>
              </li>
              {p.liquidoIndisponivel && <li className="cmd-dim">{p.liquidoIndisponivel}</li>}
              <li className="cmd-dim">
                Dinheiro que entrou de verdade no período<span className="cmd-valor" style={{ color: "#b9cbe4" }}>{brl(p.recebido)}</span>
              </li>
              {p.compraEstoque > 0 && (
                <li className="cmd-dim">
                  Compra de mercadoria (vira estoque, não despesa)
                  <span className="cmd-valor" style={{ color: "#b9cbe4" }}>{brl(p.compraEstoque)}</span>
                </li>
              )}
            </ul>
          </Painel>

          <Painel titulo="12 MESES" icone={<LineChart size={14} />}>
            <GraficoDuplo serie={d.serie} />
            {d.comparacao && (
              <ul className="cmd-lista">
                <li>
                  {d.comparacao.mesAtual} contra {d.comparacao.mesAnterior}
                  <span className="cmd-valor" style={{ color: d.comparacao.faturamento >= 0 ? "#22d39a" : "#ff6b6b" }}>
                    {d.comparacao.faturamento >= 0 ? "+" : ""}{curto(d.comparacao.faturamento)}
                    {d.comparacao.variacaoPct !== null ? ` (${d.comparacao.variacaoPct > 0 ? "+" : ""}${pct(d.comparacao.variacaoPct)})` : ""}
                  </span>
                </li>
              </ul>
            )}
          </Painel>

          <Painel titulo="FLUXO DE CAIXA" icone={<Wallet size={14} />}>
            <ul className="cmd-lista" style={{ marginTop: 0 }}>
              {d.fluxo.slice(-6).map((m) => (
                <li key={m.mes}>
                  {m.rotulo}
                  <span className="cmd-dim" style={{ marginLeft: "auto", marginRight: 8 }}>
                    entrou {curto(m.entrou)} · saiu {curto(m.saiu)}
                  </span>
                  <span className="cmd-valor" style={{ color: m.saldo >= 0 ? "#22d39a" : "#ff6b6b", marginLeft: 0 }}>{curto(m.saldo)}</span>
                </li>
              ))}
            </ul>
            <p className="cmd-dim" style={{ marginTop: 10 }}>
              Só dinheiro com baixa confirmada. Nota emitida e boleto em aberto não entram aqui.
            </p>
          </Painel>

          <Painel titulo="CONTAS" icone={<HandCoins size={14} />} alerta={c.aPagarVencido > 0 || c.aReceberVencido > 0}>
            <ul className="cmd-lista" style={{ marginTop: 0 }}>
              <li>A receber em aberto<span className="cmd-valor">{brl(c.aReceberTotal)}</span></li>
              {c.aReceberVencido > 0 && <li style={{ color: "#ff8f8f" }}>Vencido de cliente<span className="cmd-valor" style={{ color: "#ff6b6b" }}>{brl(c.aReceberVencido)}</span></li>}
              {c.aReceberHoje > 0 && <li>Vence hoje<span className="cmd-valor" style={{ color: "#ffb454" }}>{brl(c.aReceberHoje)}</span></li>}
              <li>A pagar neste mês<span className="cmd-valor" style={{ color: "#ff8f8f" }}>{brl(c.aPagarMes)}</span></li>
              <li>A pagar no próximo mês<span className="cmd-valor" style={{ color: "#ff8f8f" }}>{brl(c.aPagarProximoMes)}</span></li>
              {c.aPagarVencido > 0 && <li style={{ color: "#ff8f8f" }}>Atrasado<span className="cmd-valor" style={{ color: "#ff6b6b" }}>{brl(c.aPagarVencido)}</span></li>}
              <li>Total a pagar<span className="cmd-valor" style={{ color: "#ff8f8f" }}>{brl(c.aPagarTotal)}</span></li>
            </ul>
          </Painel>

          {d.alertas?.length > 0 && (
            <Painel titulo="AVISOS" icone={<AlertTriangle size={14} />} alerta={d.alertas.some((a) => a.urgente)}>
              <ul className="cmd-lista" style={{ marginTop: 0 }}>
                {d.alertas.map((a) => (
                  <li key={a.tipo} style={a.urgente ? { color: "#ff8f8f" } : undefined}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <b style={a.urgente ? { color: "#ff8f8f" } : undefined}>{a.titulo}</b>
                      <p className="cmd-dim" style={{ margin: "2px 0 0" }}>{a.detalhe}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </Painel>
          )}

          <Painel titulo="POR MÊS" icone={<TrendingDown size={14} />}>
            <Barras itens={d.serie.slice(-6).map((s) => ({ rotulo: s.rotulo, valor: s.faturamento, id: s.mes }))} />
          </Painel>

          {d.conferenciaCaixa?.caixaDoMes > 0 && (
            <Painel titulo="CONFERÊNCIA DO CAIXA" icone={<Check size={14} />}
              alerta={Math.abs(d.conferenciaCaixa.divergencia || 0) > 1}>
              <ul className="cmd-lista" style={{ marginTop: 0 }}>
                <li>Lançado à mão na aba Caixa<span className="cmd-valor">{brl(d.conferenciaCaixa.caixaDoMes)}</span></li>
                <li>Vindo da Bling (loja física)<span className="cmd-valor">{brl(d.conferenciaCaixa.lojaDoMes)}</span></li>
                <li>
                  <b>Diferença</b>
                  <span className="cmd-valor" style={{ color: Math.abs(d.conferenciaCaixa.divergencia || 0) > 1 ? "#ffb454" : "#22d39a" }}>
                    {brl(d.conferenciaCaixa.divergencia)}
                  </span>
                </li>
              </ul>
              <p className="cmd-dim" style={{ marginTop: 10 }}>
                Os dois NÃO são somados: o faturamento do mês usa a Bling. Isto aqui é só para você ver
                se o que foi lançado à mão bate com o que a Bling registrou.
              </p>
            </Painel>
          )}
        </div>
      </>)}

      {/* ===================== VENDAS (loja e ML) ===================== */}
      {(aba === "loja" || aba === "ml") && (
        <Vendas
          aba={aba}
          pedidos={listas.pedidos?.pedidos || []}
          carregando={!listas.pedidos}
          canais={d.canais || []}
          onClassificar={async (idCanal, origem) => {
            try {
              await ajustarFin({ canaisManuais: { [idCanal]: origem } });
              onToast && onToast("Canal classificado. Sincronize para reclassificar os pedidos antigos.");
              onAtualizar && onAtualizar();
            } catch (e) { onToast && onToast(String(e.message || e)); }
          }}
          onRecarregar={() => carregarLista("pedidos")}
        />
      )}

      {/* ===================== A RECEBER ===================== */}
      {aba === "receber" && (
        <Contas
          titulo="CONTAS A RECEBER"
          icone={<HandCoins size={14} />}
          tipo="receber"
          linhas={listas.receber?.linhas || []}
          carregando={!listas.receber}
          filtro={filtro} setFiltro={setFiltro}
          onNovo={() => setSheet({ tipo: "receber" })}
          onBaixar={(l) => setBaixa({ linha: l, tipo: "receber" })}
          onCobranca={(l) => {
            // O texto é montado aqui e NÃO é enviado: vai para a sua mão, no WhatsApp.
            const texto = `Olá${l.cliente ? `, ${String(l.cliente).split(" ")[0]}` : ""}! Aqui é da Vigiar Sistemas.\n\n`
              + `Passando para lembrar da parcela ${l.parcela}${l.parcelas > 1 ? `/${l.parcelas}` : ""}`
              + `${l.descricao ? ` referente a ${l.descricao}` : ""}, no valor de ${brl(l.saldo)}, `
              + `com vencimento em ${dataBR(l.vencimento)}.\n\nQualquer dúvida é só chamar. Obrigado!`;
            const tel = String(l.telefone || "").replace(/\D/g, "");
            const url = tel
              ? `https://wa.me/55${tel.length > 11 ? tel.slice(-11) : tel}?text=${encodeURIComponent(texto)}`
              : null;
            if (url) window.open(url, "_blank", "noopener");
            else {
              navigator.clipboard?.writeText(texto);
              onToast && onToast("Sem telefone nesta conta. Copiei o texto da cobrança.");
            }
          }}
        />
      )}

      {/* ===================== DESPESAS ===================== */}
      {aba === "despesas" && (
        <Contas
          titulo="DESPESAS DA LOJA"
          icone={<Receipt size={14} />}
          tipo="despesa"
          linhas={(listas.pagar?.linhas || []).filter((l) => l.tipo === "despesa")}
          carregando={!listas.pagar}
          categorias={cats}
          filtro={filtro} setFiltro={setFiltro}
          onNovo={() => setSheet({ tipo: "despesa" })}
          onBaixar={(l) => setBaixa({ linha: l, tipo: "despesa" })}
          onEditar={(l) => {
            const reg = (listas.pagar?.despesas || []).find((x) => x.id === l.id);
            if (reg) setSheet({ tipo: "despesa", inicial: { ...reg, valor: String(reg.valor).replace(".", ",") } });
          }}
        />
      )}

      {/* ===================== FORNECEDORES ===================== */}
      {aba === "fornecedores" && (
        <Fornecedores
          linhas={(listas.pagar?.linhas || []).filter((l) => l.tipo === "fornecedor" || l.fonte === "bling")}
          compras={listas.pagar?.fornecedores || []}
          carregando={!listas.pagar}
          filtro={filtro} setFiltro={setFiltro}
          onNovo={() => setSheet({ tipo: "fornecedor" })}
          onBaixar={(l) => setBaixa({ linha: l, tipo: "fornecedor" })}
        />
      )}

      {/* ===================== ESTOQUE ===================== */}
      {aba === "estoque" && <Estoque e={estoque} bling={d.bling} onSincronizar={() => sincronizar(true)} sincronizando={sincronizando} />}

      {/* ===================== PROJEÇÃO ===================== */}
      {aba === "projecao" && <Projecao meses={d.projecao || []} />}

      {/* ===================== AJUSTES ===================== */}
      {aba === "ajustes" && (
        <Ajustes
          d={d}
          auditoria={listas.auditoria?.linhas || []}
          onToast={onToast}
          onAtualizar={onAtualizar}
          onSincronizar={() => sincronizar(false)}
          sincronizando={sincronizando}
        />
      )}

      {sheet && (
        <SheetLancamento
          tipo={sheet.tipo} inicial={sheet.inicial} categorias={cats}
          onSalvar={salvar} onToast={onToast} onFechar={() => setSheet(null)}
        />
      )}
      {baixa && (
        <SheetBaixa
          linha={baixa.linha} tipo={baixa.tipo}
          onBaixar={baixar} onToast={onToast} onFechar={() => setBaixa(null)}
        />
      )}
    </>
  );
}

/* ============ vendas ============ */

function Vendas({ aba, pedidos, carregando, canais, onClassificar, onRecarregar }) {
  const [busca, setBusca] = useState("");
  const origem = aba === "ml" ? "mercadolivre" : "loja";
  const lista = useMemo(() => {
    const chave = busca.trim().toLowerCase();
    return pedidos
      .filter((p) => p.origem === origem)
      .filter((p) => !chave || `${p.numero} ${p.cliente} ${p.numeroLoja}`.toLowerCase().includes(chave));
  }, [pedidos, origem, busca]);

  const pendentes = pedidos.filter((p) => p.origem === "pendente" && !p.cancelado && !p.rascunho);
  const canaisPendentes = [...new Map(pendentes.map((p) => [String(p.idLoja), { id: p.idLoja, nome: p.canal, quantos: 0 }])).values()]
    .map((c) => ({ ...c, quantos: pendentes.filter((p) => String(p.idLoja) === String(c.id)).length }));

  const ml = origem === "mercadolivre";
  const colunas = [
    { titulo: "Pedido", valor: (p) => p.numero || p.blingId },
    ...(ml ? [{ titulo: "Nº na loja", valor: (p) => p.numeroLoja || "—" }] : []),
    { titulo: "Data", valor: (p) => dataBR(p.data) },
    { titulo: "Cliente", valor: (p) => p.cliente || "—" },
    { titulo: "Produtos", valor: (p) => (p.itens || []).map((i) => `${i.quantidade}x ${i.descricao || i.codigo}`).join(", ") || (p.detalhado ? "—" : "aguardando detalhe") },
    { titulo: "Bruto", num: true, valor: (p) => brl(p.total), celula: (p) => brl(p.total) },
    ...(ml ? [
      { titulo: "Comissão", num: true, valor: (p) => (p.taxaComissao === null ? "—" : brl(p.taxaComissao)) },
      { titulo: "Frete", num: true, valor: (p) => (p.custoFrete === null ? "—" : brl(p.custoFrete)) },
      {
        titulo: "Líquido", num: true,
        valor: (p) => brl(Number(p.total) - Number(p.taxaComissao || 0) - Number(p.custoFrete || 0)),
      },
    ] : [
      { titulo: "Pagamento", valor: (p) => (p.parcelas?.length > 1 ? `${p.parcelas.length}x` : "à vista") },
    ]),
    { titulo: "Situação", valor: (p) => p.situacaoNome || "—" },
  ];

  const total = lista.reduce((s, p) => s + (p.cancelado ? 0 : Number(p.total) || 0), 0);

  return (
    <div className="cmd-grade" style={{ gridTemplateColumns: "1fr" }}>
      {canaisPendentes.length > 0 && (
        <Painel titulo="CANAIS A CLASSIFICAR" icone={<AlertTriangle size={14} />} alerta>
          <p className="cmd-dim">
            Estes pedidos vieram de um canal de venda que eu não consigo afirmar o que é. Eles NÃO entram
            como loja física por conta própria — diga o que cada canal é e eles vão para o lugar certo.
          </p>
          <ul className="cmd-lista">
            {canaisPendentes.map((c) => (
              <li key={c.id}>
                <b>{c.nome}</b> · {c.quantos} pedido(s)
                <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
                  <button className="fin-btn fin-btn-min" onClick={() => onClassificar(c.id, "loja")}>É loja física</button>
                  <button className="fin-btn fin-btn-min" onClick={() => onClassificar(c.id, "mercadolivre")}>É Mercado Livre</button>
                </span>
              </li>
            ))}
          </ul>
        </Painel>
      )}

      <Painel
        titulo={ml ? "VENDAS DO MERCADO LIVRE" : "VENDAS DA LOJA FÍSICA"}
        icone={ml ? <ShoppingCart size={14} /> : <Store size={14} />}
        acao={
          <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
            <button className="fin-btn fin-btn-min" onClick={() => baixarCSV(ml ? "vendas-mercado-livre" : "vendas-loja", colunas, lista)}>
              <Download size={12} /> Excel
            </button>
            <button className="fin-btn fin-btn-min" onClick={() => imprimirRelatorio(
              ml ? "Vendas do Mercado Livre" : "Vendas da loja física",
              `${lista.length} pedidos · total ${brl(total)}`, colunas, lista,
              ml ? "Comissão e frete vêm do campo de taxas do pedido na Bling. Onde aparece “—”, a Bling não informou o valor." : "",
            )}>
              <Printer size={12} /> PDF
            </button>
            <button className="fin-btn fin-btn-min" onClick={onRecarregar}><RefreshCw size={12} /></button>
          </span>
        }
      >
        <div className="fin-filtros">
          <label className="fin-busca">
            <Search size={13} />
            <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Pedido, cliente, número na loja…" />
          </label>
          <span className="cmd-dim">{lista.length} pedido(s) · {brl(total)}</span>
        </div>
        {carregando ? <Vazio texto="Lendo os pedidos…" /> : (
          <Tabela colunas={colunas} linhas={lista.slice(0, 300)}
            vazio={ml ? "Nenhuma venda do Mercado Livre importada ainda." : "Nenhuma venda da loja importada ainda."} />
        )}
        {ml && (
          <p className="cmd-dim" style={{ marginTop: 12 }}>
            O que a Bling entrega por pedido: valor bruto, comissão, custo do frete, itens e situação.
            Devolução e valor a liberar não vêm nesses campos — quando precisar desse detalhe, é na
            integração direta com o Mercado Livre, que já está montada na aba Mercado Livre do Comando.
          </p>
        )}
      </Painel>
    </div>
  );
}

/* ============ lista de contas (receber e despesas) ============ */

function Contas({ titulo, icone, tipo, linhas, carregando, categorias, filtro, setFiltro, onNovo, onBaixar, onCobranca, onEditar }) {
  const [situacao, setSituacao] = useState("");
  const [busca, setBusca] = useState("");
  const [mes, setMes] = useState("");

  const lista = useMemo(() => {
    const chave = busca.trim().toLowerCase();
    return linhas
      .filter((l) => !situacao || l.situacao === situacao)
      .filter((l) => !mes || String(l.vencimento || "").startsWith(mes))
      .filter((l) => !chave || `${l.cliente || ""} ${l.descricao || ""} ${l.categoria || ""}`.toLowerCase().includes(chave));
  }, [linhas, situacao, busca, mes]);

  const porMes = useMemo(() => {
    const m = {};
    for (const l of linhas) {
      if (["recebido", "cancelado", "pago"].includes(l.situacao)) continue;
      const k = String(l.vencimento || "").slice(0, 7);
      if (!k) continue;
      m[k] = (m[k] || 0) + Number(l.saldo || 0);
    }
    return Object.entries(m).sort().slice(0, 14).map(([k, v]) => ({ id: k, rotulo: k.split("-").reverse().join("/"), valor: v }));
  }, [linhas]);

  const receber = tipo === "receber";
  const colunas = receber ? [
    { titulo: "Vencimento", valor: (l) => dataBR(l.vencimento) },
    { titulo: "Cliente", valor: (l) => l.cliente || "—" },
    { titulo: "Referente a", valor: (l) => l.descricao || "—" },
    { titulo: "Parcela", valor: (l) => (l.parcelas > 1 ? `${l.parcela}/${l.parcelas}` : "única") },
    { titulo: "Valor", num: true, valor: (l) => brl(l.valor) },
    { titulo: "Recebido", num: true, valor: (l) => brl(l.recebido) },
    { titulo: "Saldo", num: true, valor: (l) => brl(l.saldo) },
    { titulo: "Forma", valor: (l) => l.formaPagamento || "—" },
    { titulo: "Situação", valor: (l) => ROTULO[l.situacao] || l.situacao, celula: (l) => <Selo s={l.situacao} /> },
  ] : [
    { titulo: "Vencimento", valor: (l) => dataBR(l.vencimento) },
    { titulo: "Descrição", valor: (l) => l.descricao || "—" },
    { titulo: "Categoria", valor: (l) => (categorias?.find((c) => c.id === l.categoria)?.nome) || l.categoria },
    { titulo: "Valor", num: true, valor: (l) => brl(l.valor) },
    { titulo: "Pago", num: true, valor: (l) => brl(l.pago) },
    { titulo: "Forma", valor: (l) => l.formaPagamento || "—" },
    { titulo: "Tipo", valor: (l) => (l.fixa ? "Fixa" : "Variável") },
    { titulo: "Lançou", valor: (l) => l.lancadoPor || "—" },
    { titulo: "Situação", valor: (l) => ROTULO[l.situacao] || l.situacao, celula: (l) => <Selo s={l.situacao} /> },
  ];

  const aberto = lista.filter((l) => !["recebido", "pago", "cancelado"].includes(l.situacao));
  const totalAberto = aberto.reduce((s, l) => s + Number(l.saldo || 0), 0);

  return (
    <div className="cmd-grade" style={{ gridTemplateColumns: "1fr" }}>
      {porMes.length > 0 && (
        <Painel titulo={receber ? "A RECEBER POR MÊS" : "A PAGAR POR MÊS"} icone={<LineChart size={14} />}>
          <Barras itens={porMes} />
          <p className="cmd-dim" style={{ marginTop: 10 }}>Inclui os meses futuros. Toque num mês na lista abaixo para filtrar.</p>
        </Painel>
      )}

      <Painel titulo={titulo} icone={icone}
        acao={
          <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
            <button className="fin-btn fin-btn-min" onClick={() => baixarCSV(titulo.toLowerCase().replace(/\s/g, "-"), colunas, lista)}><Download size={12} /> Excel</button>
            <button className="fin-btn fin-btn-min" onClick={() => imprimirRelatorio(titulo, `${lista.length} lançamento(s) · em aberto ${brl(totalAberto)}`, colunas, lista)}><Printer size={12} /> PDF</button>
            <button className="fin-btn fin-btn-min" onClick={onNovo}><Plus size={12} /> Novo</button>
          </span>
        }>
        <div className="fin-filtros">
          <label className="fin-busca">
            <Search size={13} />
            <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Cliente, descrição…" />
          </label>
          <select value={situacao} onChange={(e) => setSituacao(e.target.value)}>
            <option value="">Toda situação</option>
            {(receber ? ["a_vencer", "vence_hoje", "recebido_parcial", "atrasado", "recebido", "renegociado", "cancelado"] : ["a_vencer", "vence_hoje", "atrasado", "pago"])
              .map((s) => <option key={s} value={s}>{ROTULO[s]}</option>)}
          </select>
          <input type="month" value={mes} onChange={(e) => setMes(e.target.value)} />
          {(situacao || mes || busca) && <button className="cmd-cancelar" onClick={() => { setSituacao(""); setMes(""); setBusca(""); }}>Limpar</button>}
          <span className="cmd-dim" style={{ marginLeft: "auto" }}>{aberto.length} em aberto · {brl(totalAberto)}</span>
        </div>

        {carregando ? <Vazio texto="Lendo…" /> : (
          <Tabela
            colunas={[...colunas, {
              titulo: "",
              valor: () => "",
              celula: (l) => (
                <span style={{ display: "flex", gap: 5, justifyContent: "flex-end" }}>
                  {!["recebido", "pago", "cancelado"].includes(l.situacao) && l.fonte !== "bling" && (
                    <button className="fin-btn fin-btn-min" onClick={(e) => { e.stopPropagation(); onBaixar(l); }}>
                      {receber ? "Recebi" : "Paguei"}
                    </button>
                  )}
                  {receber && onCobranca && !["recebido", "cancelado"].includes(l.situacao) && (
                    <button className="fin-btn fin-btn-min" onClick={(e) => { e.stopPropagation(); onCobranca(l); }}>Cobrar</button>
                  )}
                  {onEditar && l.fonte !== "bling" && (
                    <button className="fin-btn fin-btn-min" onClick={(e) => { e.stopPropagation(); onEditar(l); }}>Editar</button>
                  )}
                </span>
              ),
            }]}
            linhas={lista.slice(0, 400)}
            vazio="Nada lançado ainda."
          />
        )}
        {receber && (
          <p className="cmd-dim" style={{ marginTop: 12 }}>
            O botão <b>Cobrar</b> monta o texto e abre o WhatsApp com a mensagem pronta. Nada é enviado
            sem você apertar enviar.
          </p>
        )}
      </Painel>
    </div>
  );
}

/* ============ fornecedores ============ */

function Fornecedores({ linhas, compras, carregando, onNovo, onBaixar }) {
  const [busca, setBusca] = useState("");
  const lista = useMemo(() => {
    const k = busca.trim().toLowerCase();
    return linhas.filter((l) => !k || `${l.fornecedor} ${l.descricao}`.toLowerCase().includes(k));
  }, [linhas, busca]);

  const porFornecedor = useMemo(() => {
    const m = {};
    for (const l of linhas) {
      if (l.situacao === "pago") continue;
      const k = l.fornecedor || "Sem fornecedor";
      m[k] = (m[k] || 0) + Number(l.saldo || 0);
    }
    return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 10)
      .map(([k, v]) => ({ id: k, rotulo: k, valor: v }));
  }, [linhas]);

  const colunas = [
    { titulo: "Vencimento", valor: (l) => dataBR(l.vencimento) },
    { titulo: "Fornecedor", valor: (l) => l.fornecedor || "—" },
    { titulo: "Pedido / NF", valor: (l) => l.descricao || "—" },
    { titulo: "Parcela", valor: (l) => (l.parcelas > 1 ? `${l.parcela}/${l.parcelas}` : "única") },
    { titulo: "Valor", num: true, valor: (l) => brl(l.valor) },
    { titulo: "Pago", num: true, valor: (l) => brl(l.pago) },
    { titulo: "Saldo", num: true, valor: (l) => brl(l.saldo) },
    { titulo: "Origem", valor: (l) => (l.fonte === "bling" ? "Bling" : "Lançada aqui") },
    { titulo: "Situação", valor: (l) => ROTULO[l.situacao] || l.situacao, celula: (l) => <Selo s={l.situacao} /> },
  ];

  const aberto = lista.filter((l) => l.situacao !== "pago");
  const vencendo = aberto.filter((l) => ["vence_hoje", "atrasado"].includes(l.situacao));

  return (
    <div className="cmd-grade" style={{ gridTemplateColumns: "1fr" }}>
      <div className="cmd-faixa">
        <Chip rotulo="TOTAL EM ABERTO" valor={curto(aberto.reduce((s, l) => s + Number(l.saldo || 0), 0))} tom="perigo" />
        <Chip rotulo="VENCENDO / ATRASADO" valor={curto(vencendo.reduce((s, l) => s + Number(l.saldo || 0), 0))} tom={vencendo.length ? "perigo" : undefined} />
        <Chip rotulo="BOLETOS EM ABERTO" valor={String(aberto.length)} />
        <Chip rotulo="FORNECEDORES" valor={String(porFornecedor.length)} />
      </div>

      {porFornecedor.length > 0 && (
        <Painel titulo="DÍVIDA POR FORNECEDOR" icone={<Truck size={14} />}>
          <Barras itens={porFornecedor} />
        </Painel>
      )}

      <Painel titulo="COMPRAS E BOLETOS" icone={<Truck size={14} />}
        acao={
          <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
            <button className="fin-btn fin-btn-min" onClick={() => baixarCSV("fornecedores", colunas, lista)}><Download size={12} /> Excel</button>
            <button className="fin-btn fin-btn-min" onClick={() => imprimirRelatorio("Contas a pagar — fornecedores", `${aberto.length} boleto(s) em aberto`, colunas, lista)}><Printer size={12} /> PDF</button>
            <button className="fin-btn fin-btn-min" onClick={onNovo}><Plus size={12} /> Nova compra</button>
          </span>
        }>
        <div className="fin-filtros">
          <label className="fin-busca">
            <Search size={13} />
            <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Fornecedor, nota…" />
          </label>
          <span className="cmd-dim" style={{ marginLeft: "auto" }}>{compras.length} compra(s) lançada(s) aqui</span>
        </div>
        {carregando ? <Vazio texto="Lendo…" /> : (
          <Tabela
            colunas={[...colunas, {
              titulo: "", valor: () => "",
              celula: (l) => (l.situacao !== "pago" && l.fonte !== "bling"
                ? <button className="fin-btn fin-btn-min" onClick={(e) => { e.stopPropagation(); onBaixar(l); }}>Paguei</button>
                : null),
            }]}
            linhas={lista.slice(0, 400)}
            vazio="Nenhuma compra de fornecedor lançada."
          />
        )}
        <p className="cmd-dim" style={{ marginTop: 12 }}>
          Compra de mercadoria é <b>aquisição de estoque</b>: entra como saída de dinheiro e como
          dívida com o fornecedor, mas não como despesa do mês. O custo da mercadoria só vira custo
          quando o produto é vendido.
        </p>
      </Painel>
    </div>
  );
}

/* ============ estoque ============ */

function Estoque({ e, bling, onSincronizar, sincronizando }) {
  const [busca, setBusca] = useState("");
  if (!e) return <div className="cmd-grade"><Painel titulo="ESTOQUE" icone={<Boxes size={14} />}><Vazio texto="Lendo o estoque da Bling…" /></Painel></div>;

  const lista = e.produtos.filter((p) => {
    const k = busca.trim().toLowerCase();
    return !k || `${p.nome} ${p.codigo}`.toLowerCase().includes(k);
  });
  const colunas = [
    { titulo: "Produto", valor: (p) => p.nome },
    { titulo: "SKU", valor: (p) => p.codigo || "—" },
    { titulo: "Saldo", num: true, valor: (p) => p.saldo },
    { titulo: "Custo un.", num: true, valor: (p) => (p.custo === null ? "—" : brl(p.custo)) },
    { titulo: "Preço", num: true, valor: (p) => brl(p.preco) },
    { titulo: "Margem", num: true, valor: (p) => pct(p.margem) },
    { titulo: "Em estoque (custo)", num: true, valor: (p) => (p.valorCusto === null ? "—" : brl(p.valorCusto)) },
    { titulo: "Saída 90 dias", num: true, valor: (p) => p.saida90 },
  ];

  return (
    <div className="cmd-grade" style={{ gridTemplateColumns: "1fr" }}>
      <div className="cmd-faixa">
        <Chip rotulo="PRODUTOS" valor={String(e.total)} />
        <Chip rotulo="VALOR A CUSTO" valor={curto(e.valorACusto)} />
        <Chip rotulo="POTENCIAL DE VENDA" valor={curto(e.valorDeVenda)} tom="ok" />
        <Chip rotulo="SEM ESTOQUE" valor={String(e.semEstoque)} tom={e.semEstoque ? "perigo" : undefined} />
        <Chip rotulo="ACABANDO" valor={String(e.estoqueBaixo)} tom={e.estoqueBaixo ? "aviso" : undefined} />
        <Chip rotulo="SEM CUSTO CADASTRADO" valor={String(e.semCusto)} tom={e.semCusto ? "aviso" : undefined} />
      </div>

      <div className="cmd-grade">
        <Painel titulo="MAIOR SAÍDA (90 DIAS)" icone={<TrendingUp size={14} />}>
          {e.maiorSaida.length
            ? <Barras itens={e.maiorSaida.slice(0, 8).map((p) => ({ id: p.id, rotulo: p.nome, valor: p.saida90 }))} />
            : <Vazio texto="Sem venda registrada nos últimos 90 dias." />}
        </Painel>
        <Painel titulo="PARADO NA PRATELEIRA" icone={<TrendingDown size={14} />}>
          {e.paradas.length ? (
            <ul className="cmd-lista" style={{ marginTop: 0 }}>
              {e.paradas.slice(0, 8).map((p) => (
                <li key={p.id}>{p.nome}<span className="cmd-valor">{p.saldo} un.</span></li>
              ))}
            </ul>
          ) : <Vazio texto="Tudo teve saída." />}
        </Painel>
        {e.emObra.length > 0 && (
          <Painel titulo="DIVERGÊNCIA COM A OBRA" icone={<AlertTriangle size={14} />} alerta>
            <p className="cmd-dim">Material pego na loja e ainda não devolvido nem baixado na OS:</p>
            <ul className="cmd-lista cmd-rola">
              {e.emObra.map((m, i) => (
                <li key={i}>OS {m.os} · {m.cliente} · {m.descricao}<span className="cmd-valor">{m.qtd} {m.un}</span></li>
              ))}
            </ul>
          </Painel>
        )}
      </div>

      <Painel titulo="PRODUTOS" icone={<Boxes size={14} />}
        acao={
          <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
            <button className="fin-btn fin-btn-min" onClick={() => baixarCSV("estoque", colunas, lista)}><Download size={12} /> Excel</button>
            <button className="fin-btn fin-btn-min" onClick={() => imprimirRelatorio("Estoque", `${lista.length} produtos · a custo ${brl(e.valorACusto)} · venda ${brl(e.valorDeVenda)}`, colunas, lista, "Saldo e custo vêm da Bling, que é a fonte principal do estoque da loja.")}><Printer size={12} /> PDF</button>
            <button className="fin-btn fin-btn-min" disabled={sincronizando} onClick={onSincronizar}>
              {sincronizando ? <Loader size={12} /> : <RefreshCw size={12} />} Atualizar da Bling
            </button>
          </span>
        }>
        <div className="fin-filtros">
          <label className="fin-busca">
            <Search size={13} />
            <input value={busca} onChange={(e2) => setBusca(e2.target.value)} placeholder="Produto ou SKU…" />
          </label>
          <span className="cmd-dim" style={{ marginLeft: "auto" }}>
            {bling?.ultimaSync ? `Última sincronização: ${new Date(bling.ultimaSync).toLocaleString("pt-BR")}` : "Ainda não sincronizado"}
          </span>
        </div>
        <Tabela colunas={colunas} linhas={lista.slice(0, 400)} vazio="Nenhum produto importado da Bling ainda." />
        <p className="cmd-dim" style={{ marginTop: 12 }}>
          A Bling é a fonte do saldo. Loja física e Mercado Livre dividem o mesmo estoque lá, então a
          baixa não é contada duas vezes aqui. A retirada de material para obra continua na OS, e o que
          não voltou aparece como divergência acima.
        </p>
      </Painel>
    </div>
  );
}

/* ============ projeção ============ */

function Projecao({ meses }) {
  const colunas = [
    { titulo: "Mês", valor: (m) => m.rotulo },
    { titulo: "A receber", num: true, valor: (m) => brl(m.receitasPrevistas) },
    { titulo: "Vencido", num: true, valor: (m) => brl(m.vencido) },
    { titulo: "Despesas fixas", num: true, valor: (m) => brl(m.despesasFixas) },
    { titulo: "Variáveis", num: true, valor: (m) => brl(m.despesasVariaveis) },
    { titulo: "Fornecedores", num: true, valor: (m) => brl(m.parcelasFornecedores) },
    { titulo: "Estimado", num: true, valor: (m) => brl(m.totalEstimado) },
    { titulo: "Total a pagar", num: true, valor: (m) => brl(m.aPagarTotal) },
    { titulo: "Saldo do mês", num: true, valor: (m) => brl(m.saldoProjetado) },
    { titulo: "Acumulado", num: true, valor: (m) => brl(m.saldoAcumulado) },
  ];
  const negativos = meses.filter((m) => m.saldoProjetado < 0);

  return (
    <div className="cmd-grade" style={{ gridTemplateColumns: "1fr" }}>
      <Painel titulo="PRÓXIMOS 12 MESES" icone={<LineChart size={14} />} alerta={negativos.length > 0}
        acao={
          <span style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
            <button className="fin-btn fin-btn-min" onClick={() => baixarCSV("projecao", colunas, meses)}><Download size={12} /> Excel</button>
            <button className="fin-btn fin-btn-min" onClick={() => imprimirRelatorio("Projeção financeira — 12 meses", "Confirmado = parcela lançada. Estimado = despesa fixa recorrente ainda sem lançamento no mês.", colunas, meses, "A projeção não adivinha venda futura: só mostra o que já está contratado a receber e a pagar, mais a estimativa das despesas que se repetem todo mês.")}><Printer size={12} /> PDF</button>
          </span>
        }>
        <p className="cmd-dim">
          <b>Isto não é previsão de venda.</b> São os compromissos que já existem: o que está contratado
          a receber e a pagar. A única coisa estimada é a despesa fixa que se repete todo mês e ainda não
          foi lançada — e ela vai na coluna <b>Estimado</b>, separada do resto.
        </p>
        <Tabela colunas={colunas} linhas={meses} vazio="Sem compromissos lançados." />
      </Painel>

      <Painel titulo="SALDO MÊS A MÊS" icone={<Wallet size={14} />}>
        <Barras itens={meses.map((m) => ({ id: m.mes, rotulo: m.rotulo, valor: m.saldoProjetado }))} />
        {negativos.length > 0 && (
          <p className="cmd-erro" style={{ marginTop: 12 }}>
            Saldo negativo previsto em: {negativos.map((m) => m.rotulo).join(", ")}.
          </p>
        )}
      </Painel>
    </div>
  );
}

/* ============ ajustes ============ */

function Ajustes({ d, auditoria, onToast, onAtualizar, onSincronizar, sincronizando }) {
  const b = d.bling || {};
  const [alertas, setAlertas] = useState(d.cfg?.alertas || {});
  const [cats, setCats] = useState(d.cfg?.categorias || []);
  const [nova, setNova] = useState("");
  const [salvando, setSalvando] = useState(false);

  const guardar = async (corpo, recado) => {
    setSalvando(true);
    try { await ajustarFin(corpo); onToast && onToast(recado); onAtualizar && onAtualizar(); }
    catch (e) { onToast && onToast(String(e.message || e)); }
    finally { setSalvando(false); }
  };

  const desconectar = async () => {
    if (!window.confirm("Desconectar a Bling?\n\nOs dados já importados continuam aqui. Para voltar a importar, é preciso autorizar de novo.")) return;
    try { await desconectarBling(); onToast && onToast("Bling desconectada."); onAtualizar && onAtualizar(); }
    catch (e) { onToast && onToast(String(e.message || e)); }
  };

  const custo = d.cfg?.custoIA || {};
  const mesesCusto = Object.entries(custo).sort((a, b2) => b2[0].localeCompare(a[0])).slice(0, 6);

  return (
    <div className="cmd-grade">
      <Painel titulo="INTEGRAÇÃO BLING" icone={<Plug size={14} />} alerta={!b.conectado || !!b.ultimoErro}>
        {!b.configurado ? (
          <>
            <p className="cmd-erro">Faltam as credenciais no servidor.</p>
            <p className="cmd-dim" style={{ marginTop: 8 }}>
              Cadastre o aplicativo na Bling (Preferências → Integrações → API para desenvolvedores) e
              coloque <b>BLING_CLIENT_ID</b> e <b>BLING_CLIENT_SECRET</b> nas variáveis da Vercel. O link de
              redirecionamento do aplicativo tem que ser exatamente:
            </p>
            <code className="fin-code">https://vigiar.vercel.app/api/financeiro</code>
          </>
        ) : (<>
          <ul className="cmd-lista" style={{ marginTop: 0 }}>
            <li>
              Situação
              <span className="cmd-valor" style={{ color: b.conectado ? "#22d39a" : "#ff6b6b" }}>
                {b.conectado ? "Conectada" : "Desconectada"}
              </span>
            </li>
            {b.conectadoEm && <li className="cmd-dim">Autorizada em {new Date(b.conectadoEm).toLocaleString("pt-BR")}{b.conectadoPor ? ` por ${b.conectadoPor}` : ""}</li>}
            {b.ultimaSync && <li className="cmd-dim">Última sincronização: {new Date(b.ultimaSync).toLocaleString("pt-BR")}</li>}
            {b.renovaAte && b.conectado && (
              <li className="cmd-dim">
                A autorização cai em {new Date(b.renovaAte).toLocaleDateString("pt-BR")} se ficar 30 dias
                sem sincronizar. A rotina das 3h da manhã renova sozinha.
              </li>
            )}
            {b.ultimoErro && <li className="cmd-erro">{b.ultimoErro}</li>}
          </ul>
          <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
            {!b.conectado
              ? <button className="fin-btn" onClick={() => abrirConexaoBling().catch((e) => onToast && onToast(String(e.message || e)))}><Plug size={13} /> Conectar a Bling</button>
              : <>
                <button className="fin-btn" disabled={sincronizando} onClick={onSincronizar}>
                  {sincronizando ? <Loader size={13} /> : <RefreshCw size={13} />} Sincronizar agora
                </button>
                <button className="cmd-cancelar" onClick={desconectar}><Unplug size={13} /> Desconectar</button>
              </>}
          </div>
          <p className="cmd-dim" style={{ marginTop: 12 }}>
            A integração é <b>somente leitura</b>: nada é alterado na Bling. A loja continua trabalhando
            lá do mesmo jeito. A sincronização automática roda às 3h da manhã, no servidor — não depende
            do seu computador ligado.
          </p>
        </>)}
      </Painel>

      <Painel titulo="AVISOS" icone={<AlertTriangle size={14} />}>
        <label className="fin-ajuste">
          Avisar conta a receber com quantos dias de antecedência
          <input type="number" min="0" max="60" value={alertas.diasAntesVencimentoReceber ?? 3}
            onChange={(e) => setAlertas({ ...alertas, diasAntesVencimentoReceber: Number(e.target.value) })} />
        </label>
        <label className="fin-ajuste">
          Avisar boleto de fornecedor com quantos dias
          <input type="number" min="0" max="60" value={alertas.diasAntesVencimentoPagar ?? 5}
            onChange={(e) => setAlertas({ ...alertas, diasAntesVencimentoPagar: Number(e.target.value) })} />
        </label>
        <label className="fin-ajuste">
          Considerar estoque baixo a partir de
          <input type="number" min="0" max="999" value={alertas.estoqueMinimo ?? 2}
            onChange={(e) => setAlertas({ ...alertas, estoqueMinimo: Number(e.target.value) })} />
        </label>
        <label className="fin-ajuste" style={{ gridTemplateColumns: "1fr auto" }}>
          Avisar quando a projeção ficar negativa
          <input type="checkbox" checked={alertas.avisarSaldoNegativo !== false}
            onChange={(e) => setAlertas({ ...alertas, avisarSaldoNegativo: e.target.checked })} />
        </label>
        <button className="fin-btn" style={{ marginTop: 10 }} disabled={salvando}
          onClick={() => guardar({ alertas }, "Avisos ajustados.")}>
          <Check size={13} /> Salvar avisos
        </button>
      </Painel>

      <Painel titulo="CATEGORIAS" icone={<Receipt size={14} />}>
        <ul className="cmd-lista cmd-rola" style={{ marginTop: 0, maxHeight: 200 }}>
          {cats.map((c) => (
            <li key={c.id}>
              {c.nome}
              <span style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
                <label className="fin-mini"><input type="checkbox" checked={!!c.fixa}
                  onChange={(e) => setCats(cats.map((x) => (x.id === c.id ? { ...x, fixa: e.target.checked } : x)))} /> fixa</label>
                <button className="cmd-cancelar" onClick={() => setCats(cats.filter((x) => x.id !== c.id))}>remover</button>
              </span>
            </li>
          ))}
        </ul>
        <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
          <input value={nova} onChange={(e) => setNova(e.target.value)} placeholder="Nova categoria" className="fin-input" />
          <button className="fin-btn fin-btn-min" onClick={() => {
            const nome = nova.trim();
            if (!nome) return;
            const id = nome.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "").slice(0, 40);
            if (!id || cats.some((c) => c.id === id)) { onToast && onToast("Essa categoria já existe."); return; }
            setCats([...cats, { id, nome, fixa: false }]);
            setNova("");
          }}><Plus size={12} /></button>
        </div>
        <button className="fin-btn" style={{ marginTop: 10 }} disabled={salvando}
          onClick={() => guardar({ categorias: cats }, "Categorias salvas.")}>
          <Check size={13} /> Salvar categorias
        </button>
        <p className="cmd-dim" style={{ marginTop: 10 }}>
          Remover categoria aqui não apaga lançamento nenhum: os antigos continuam com o nome que tinham.
        </p>
      </Painel>

      <Painel titulo="CUSTO DA INTELIGÊNCIA ARTIFICIAL" icone={<CircleDollarSign size={14} />}>
        {mesesCusto.length ? (
          <ul className="cmd-lista" style={{ marginTop: 0 }}>
            {mesesCusto.map(([mes, u]) => (
              <li key={mes}>
                {mes.split("-").reverse().join("/")}
                <span className="cmd-dim" style={{ marginLeft: "auto", marginRight: 8 }}>
                  {u.chamadas} lançamento(s)
                </span>
                <span className="cmd-valor" style={{ marginLeft: 0 }}>
                  {((u.entrada + u.saida) / 1000).toFixed(1)}k tokens
                </span>
              </li>
            ))}
            <li className="cmd-dim">Modelo em uso: <b>{mesesCusto[0][1].modelo || "padrão"}</b></li>
          </ul>
        ) : <Vazio texto="Nenhum lançamento pelo Tron Financeiro ainda." />}
        <p className="cmd-dim" style={{ marginTop: 10 }}>
          Para trocar o modelo ou o provedor, mude a variável <b>FIN_MODELO</b> na Vercel. O consumo é
          contado por mês e guardado por 13 meses.
        </p>
      </Painel>

      <Painel titulo="HISTÓRICO DE AUDITORIA" icone={<History size={14} />}>
        {auditoria.length ? (
          <ul className="cmd-lista cmd-rola" style={{ marginTop: 0, maxHeight: 280 }}>
            {auditoria.slice(0, 60).map((a) => (
              <li key={a.id}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <b>{a.o}</b> {a.alvo}
                  <p className="cmd-dim" style={{ margin: "2px 0 0" }}>
                    {new Date(a.em).toLocaleString("pt-BR")} · {a.por}{a.detalhe ? ` · ${a.detalhe}` : ""}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        ) : <Vazio texto="Sem movimentação registrada ainda." />}
        <p className="cmd-dim" style={{ marginTop: 10 }}>
          Todo lançamento, alteração, baixa, cancelamento e sincronização fica aqui, com quem fez e
          quando. Nada é apagado de verdade: cancelar marca como cancelado e guarda o motivo.
        </p>
      </Painel>
    </div>
  );
}

/* ============ estilo ============ */

const EstiloFin = () => (
  <style>{`
.fin-subabas{display:flex;gap:6px;overflow-x:auto;padding-bottom:10px;margin-bottom:14px;
  scrollbar-width:none;-ms-overflow-style:none}
.fin-subabas::-webkit-scrollbar{display:none}
.fin-subabas button{display:flex;align-items:center;gap:6px;flex-shrink:0;cursor:pointer;white-space:nowrap;
  background:rgba(10,18,32,.7);border:1px solid rgba(120,180,255,.16);color:#8fa6c4;
  font-size:11.5px;font-weight:700;letter-spacing:.4px;padding:8px 12px;border-radius:8px;
  position:relative;transition:all .14s ease}
.fin-subabas button:hover{color:#dce7f5;border-color:rgba(120,180,255,.3)}
.fin-subabas button.on{color:#fff;background:rgba(255,140,50,.16);border-color:rgba(255,140,50,.45)}
.fin-subabas button.on svg{color:#ff9a45}
.fin-subabas .fin-atualizar{margin-left:auto;color:#ff9a45;border-color:rgba(255,140,50,.3)}
.fin-subabas .fin-atualizar:disabled{opacity:.5;cursor:default}
.fin-ponto{position:absolute;top:5px;right:5px;width:6px;height:6px;border-radius:50%;background:#ff6b6b}

.fin-btn{display:inline-flex;align-items:center;gap:6px;cursor:pointer;
  background:rgba(255,140,50,.16);border:1px solid rgba(255,140,50,.45);color:#fff;
  font-size:12px;font-weight:700;letter-spacing:.4px;padding:8px 13px;border-radius:7px;
  transition:all .14s ease}
.fin-btn:hover{background:rgba(255,140,50,.26)}
.fin-btn:disabled{opacity:.5;cursor:default}
.fin-btn-min{font-size:10.5px;padding:5px 9px;font-weight:600}

.fin-filtros{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}
.fin-filtros select,.fin-filtros input[type=month],.fin-input{background:rgba(6,12,22,.9);
  border:1px solid rgba(120,180,255,.2);color:#dce7f5;font-size:12px;padding:7px 9px;border-radius:6px;
  font-family:inherit}
.fin-busca{display:flex;align-items:center;gap:6px;background:rgba(6,12,22,.9);
  border:1px solid rgba(120,180,255,.2);border-radius:6px;padding:0 9px;color:#6f87a8;min-width:180px;flex:1;max-width:320px}
.fin-busca input{background:none;border:none;outline:none;color:#dce7f5;font-size:12px;padding:7px 0;width:100%;font-family:inherit}

.fin-tabela-rola{overflow-x:auto;margin:0 -14px;padding:0 14px}
.fin-tabela{width:100%;border-collapse:collapse;font-size:12px}
.fin-tabela th{text-align:left;font-size:9.5px;letter-spacing:.8px;text-transform:uppercase;color:#6f87a8;
  padding:7px 8px;border-bottom:1px solid rgba(120,180,255,.2);white-space:nowrap;
  font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace}
.fin-tabela td{padding:8px;border-bottom:1px solid rgba(120,180,255,.08);color:#b9cbe4;
  max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fin-tabela th.n,.fin-tabela td.n{text-align:right;font-variant-numeric:tabular-nums;
  font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace}
.fin-tabela tr:hover td{background:rgba(120,180,255,.05)}
.fin-tabela tr.clicavel{cursor:pointer}

.fin-selo{display:inline-block;font-size:9.5px;font-weight:800;letter-spacing:.5px;text-transform:uppercase;
  padding:3px 7px;border-radius:99px;background:rgba(120,180,255,.14);color:#8fa6c4;white-space:nowrap}
.fin-selo.ok{background:rgba(34,211,154,.16);color:#22d39a}
.fin-selo.aviso{background:rgba(255,180,84,.16);color:#ffb454}
.fin-selo.perigo{background:rgba(255,107,107,.18);color:#ff6b6b}

.fin-sheet{position:fixed;inset:0;z-index:60;background:rgba(3,7,14,.82);backdrop-filter:blur(4px);
  display:flex;align-items:flex-end;justify-content:center;padding:0}
@media (min-width:700px){.fin-sheet{align-items:center;padding:20px}}
.fin-sheet-caixa{background:#0b1320;border:1px solid rgba(120,180,255,.2);width:100%;max-width:620px;
  max-height:94vh;display:flex;flex-direction:column;border-radius:14px 14px 0 0}
@media (min-width:700px){.fin-sheet-caixa{border-radius:14px}}
.fin-sheet-caixa header{display:flex;align-items:center;gap:10px;padding:14px 16px;
  border-bottom:1px solid rgba(120,180,255,.14);font-size:11px;font-weight:800;letter-spacing:2px;
  color:#ff9a45;font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace}
.fin-sheet-caixa header button{margin-left:auto}
.fin-sheet-corpo{padding:16px;overflow-y:auto;display:flex;flex-direction:column;gap:12px}
.fin-sheet-caixa footer{display:flex;gap:10px;justify-content:flex-end;padding:13px 16px;
  border-top:1px solid rgba(120,180,255,.14)}
.fin-sheet-corpo label{display:flex;flex-direction:column;gap:5px;font-size:11px;font-weight:700;
  letter-spacing:.5px;color:#8fa6c4;text-transform:uppercase}
.fin-sheet-corpo input,.fin-sheet-corpo select,.fin-sheet-corpo textarea{
  background:rgba(6,12,22,.9);border:1px solid rgba(120,180,255,.2);color:#e6eef8;font-size:14px;
  padding:10px 11px;border-radius:7px;font-family:inherit;outline:none;width:100%}
.fin-sheet-corpo input:focus,.fin-sheet-corpo select:focus,.fin-sheet-corpo textarea:focus{
  border-color:rgba(255,140,50,.5)}
.fin-dupla{display:grid;grid-template-columns:1fr;gap:12px}
.fin-tripla{display:grid;grid-template-columns:1fr;gap:12px}
@media (min-width:560px){.fin-dupla{grid-template-columns:1fr 1fr}.fin-tripla{grid-template-columns:1.4fr .8fr 1fr}}
.fin-checks{display:flex;gap:16px;flex-wrap:wrap}
.fin-checks label{flex-direction:row;align-items:center;gap:7px;text-transform:none;font-size:12.5px}
.fin-checks input{width:auto}
.fin-modos{display:flex;gap:6px}
.fin-modos button{flex:1;cursor:pointer;background:rgba(10,18,32,.8);border:1px solid rgba(120,180,255,.18);
  color:#8fa6c4;font-size:11.5px;font-weight:700;padding:8px;border-radius:6px}
.fin-modos button.on{color:#fff;background:rgba(255,140,50,.16);border-color:rgba(255,140,50,.45)}

.fin-aviso{display:flex;gap:10px;align-items:flex-start;background:rgba(255,180,84,.1);
  border:1px solid rgba(255,180,84,.35);padding:12px;border-radius:8px;color:#ffb454;font-size:12.5px}
.fin-aviso b{color:#ffd79a}
.fin-code{display:block;margin-top:8px;background:rgba(6,12,22,.95);border:1px solid rgba(120,180,255,.2);
  padding:9px 11px;border-radius:6px;font-size:12px;color:#ffc178;word-break:break-all;
  font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace}
.fin-ajuste{display:grid;grid-template-columns:1fr 90px;gap:10px;align-items:center;font-size:12.5px;
  color:#b9cbe4;padding:8px 0;border-bottom:1px solid rgba(120,180,255,.1)}
.fin-ajuste input{background:rgba(6,12,22,.9);border:1px solid rgba(120,180,255,.2);color:#e6eef8;
  font-size:13px;padding:7px 9px;border-radius:6px;font-family:inherit;width:100%}
.fin-ajuste input[type=checkbox]{width:auto;justify-self:end}
.fin-mini{font-size:10.5px;color:#6f87a8;display:flex;align-items:center;gap:4px}
`}</style>
);
