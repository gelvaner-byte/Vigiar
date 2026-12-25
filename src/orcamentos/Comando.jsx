import React, { useMemo, useState } from "react";
import {
  ShieldCheck, X, Lock, TrendingUp, FileText, Wrench, Users, Package,
  AlertTriangle, Megaphone, Bot, CircleDollarSign, Activity, Radio, Brain, ShoppingCart, Target, ScrollText, Wallet,
  MessageSquare,
} from "lucide-react";
import { supabase } from "./supabaseOrc";
import TronChat from "./Tron.jsx";
import CerebroPainel from "./Cerebro.jsx";
import { carregarFinanceiro, resumoFinanceiro } from "./financeiro";
import { conferir, montarConfig } from "./senhaComando";
import PainelML, { buscarDadosML, margemDoItem } from "./MercadoLivre.jsx";
import PainelProspect, { buscarProspect, moverProspect, pausarProspect, pesquisarProspect } from "./Prospect.jsx";
import PainelPoliticas from "./Politicas.jsx";
import PainelCaixa, { resumoCaixa } from "./Caixa.jsx";
import PainelMarketing, { buscarMarketing } from "./Marketing.jsx";
import PainelCrm from "./Crm.jsx";
import PainelCrmIA, { buscarCrmIA, sincronizarCrmIA, importarHistoricoCrmIA, conferirRevisao } from "./CrmInteligente.jsx";
import PainelFinanceiro, { buscarFinanceiro } from "./Financeiro.jsx";
import { memoriasDasPoliticas, situacaoDaValidade } from "./politicas.js";

/* ============ Centro de Comando — área restrita do dono ============ */

const brl = (v) => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const curto = (v) => {
  const n = Number(v) || 0;
  if (n >= 1000000) return `R$ ${(n / 1000000).toFixed(1).replace(".", ",")}M`;
  if (n >= 1000) return `R$ ${(n / 1000).toFixed(1).replace(".", ",")}k`;
  return brl(n);
};
const itensTotal = (itens) => (itens || []).reduce((s, i) => s + (Number(i.qtd) || 0) * (Number(i.valor) || 0), 0);
const valorOS = (os) =>
  os.valor !== undefined && os.valor !== null && os.valor !== "" ? Number(os.valor) || 0 : itensTotal(os.itens);
const diasEntre = (isoA, isoB) => Math.round((new Date(isoB) - new Date(isoA)) / 86400000);
const MES_CURTO = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

// Tranca do Centro de Comando. Tem senha própria, separada da senha da conta.
// Se ainda não existir, ele pede para criar. Esqueceu? Entra com a senha da conta e troca.
function Tranca({ email, cfgSenha, onDefinirSenha, onLiberado, onFechar }) {
  const precisaCriar = !cfgSenha || !cfgSenha.hash;
  const [modo, setModo] = useState(precisaCriar ? "criar" : "entrar"); // entrar | criar | recuperar
  const [senha, setSenha] = useState("");
  const [senha2, setSenha2] = useState("");
  const [erro, setErro] = useState("");
  const [indo, setIndo] = useState(false);

  const enviar = async (e) => {
    e.preventDefault();
    setErro("");
    setIndo(true);
    try {
      if (modo === "entrar") {
        if (await conferir(senha, cfgSenha)) onLiberado();
        else setErro("Senha do acesso restrito incorreta.");
      } else if (modo === "criar") {
        if (senha.length < 4) { setErro("Use pelo menos 4 caracteres."); return; }
        if (senha !== senha2) { setErro("As duas senhas não são iguais."); return; }
        await onDefinirSenha(await montarConfig(senha));
        onLiberado();
      } else {
        // Recuperar: confirma a senha da CONTA e deixa criar uma nova senha do painel.
        const { error } = await supabase.auth.signInWithPassword({ email, password: senha });
        if (error) setErro("Senha da conta incorreta.");
        else { setModo("criar"); setSenha(""); setSenha2(""); }
      }
    } finally {
      setIndo(false);
    }
  };

  const titulo = modo === "criar" ? "CRIAR SENHA DO PAINEL" : modo === "recuperar" ? "RECUPERAR ACESSO" : "ÁREA RESTRITA";
  const texto = modo === "criar"
    ? "Escolha uma senha só para o Centro de Comando. Ela é diferente da senha que você usa para entrar no app."
    : modo === "recuperar"
      ? "Digite a senha da sua conta (a mesma do login do app) para cadastrar uma nova senha do painel."
      : "Digite a senha do Centro de Comando.";

  return (
    <div className="cmd-tranca">
      <form onSubmit={enviar}>
        <span className="cmd-cadeado"><Lock size={24} /></span>
        <h2>{titulo}</h2>
        <p>{texto}</p>
        <input type="password" autoFocus value={senha} onChange={(ev) => setSenha(ev.target.value)}
          placeholder={modo === "criar" ? "Nova senha do painel" : modo === "recuperar" ? "Senha da conta" : "Senha do painel"}
          autoComplete={modo === "criar" ? "new-password" : "current-password"} required />
        {modo === "criar" && (
          <input type="password" value={senha2} onChange={(ev) => setSenha2(ev.target.value)}
            placeholder="Repita a nova senha" autoComplete="new-password" required />
        )}
        {erro && <span className="cmd-erro">{erro}</span>}
        <button type="submit" disabled={indo}>
          {indo ? "VERIFICANDO…" : modo === "criar" ? "CRIAR E ENTRAR" : modo === "recuperar" ? "CONFIRMAR" : "DESBLOQUEAR"}
        </button>
        {modo === "entrar" && (
          <button type="button" className="cmd-cancelar" onClick={() => { setModo("recuperar"); setSenha(""); setErro(""); }}>
            Esqueci a senha do painel
          </button>
        )}
        <button type="button" className="cmd-cancelar" onClick={onFechar}>Cancelar</button>
      </form>
    </div>
  );
}

// Troca a senha do painel de dentro do Centro de Comando.
function TrocarSenha({ cfgSenha, onDefinirSenha, onPronto, onToast }) {
  const [atual, setAtual] = useState("");
  const [nova, setNova] = useState("");
  const [nova2, setNova2] = useState("");
  const [erro, setErro] = useState("");

  const salvar = async (e) => {
    e.preventDefault();
    setErro("");
    if (!(await conferir(atual, cfgSenha))) { setErro("A senha atual não confere."); return; }
    if (nova.length < 4) { setErro("A nova senha precisa de pelo menos 4 caracteres."); return; }
    if (nova !== nova2) { setErro("As duas senhas novas não são iguais."); return; }
    await onDefinirSenha(await montarConfig(nova));
    onToast && onToast("Senha do painel trocada.");
    onPronto();
  };

  return (
    <div className="cmd-tranca">
      <form onSubmit={salvar}>
        <span className="cmd-cadeado"><Lock size={24} /></span>
        <h2>TROCAR SENHA DO PAINEL</h2>
        <p>Essa senha vale só para abrir o Centro de Comando.</p>
        <input type="password" autoFocus value={atual} onChange={(e2) => setAtual(e2.target.value)} placeholder="Senha atual" required />
        <input type="password" value={nova} onChange={(e2) => setNova(e2.target.value)} placeholder="Nova senha" required />
        <input type="password" value={nova2} onChange={(e2) => setNova2(e2.target.value)} placeholder="Repita a nova senha" required />
        {erro && <span className="cmd-erro">{erro}</span>}
        <button type="submit">SALVAR</button>
        <button type="button" className="cmd-cancelar" onClick={onPronto}>Cancelar</button>
      </form>
    </div>
  );
}

// Gráfico de faturamento dos últimos meses, desenhado na mão (sem biblioteca).
function Grafico({ serie }) {
  const w = 280, h = 64;
  const max = Math.max(...serie.map((s) => s.valor), 1);
  const passo = serie.length > 1 ? w / (serie.length - 1) : w;
  const pontos = serie.map((s, i) => [i * passo, h - (s.valor / max) * (h - 8) - 4]);
  const linha = pontos.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `${linha} L${w},${h} L0,${h} Z`;
  return (
    <div className="cmd-graf">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="cmdfill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#ff8c32" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#ff8c32" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area} fill="url(#cmdfill)" />
        <path d={linha} fill="none" stroke="#ff8c32" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        {pontos.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={i === pontos.length - 1 ? 3.5 : 2} fill="#ff8c32" />)}
      </svg>
      <div className="cmd-graf-eixo">{serie.map((s) => <span key={s.rotulo}>{s.rotulo}</span>)}</div>
    </div>
  );
}

function Painel({ icon, titulo, children, alerta, className = "" }) {
  return (
    <section className={`cmd-painel ${className}${alerta ? " alerta" : ""}`}>
      <header>{icon}<span>{titulo}</span><i className="cmd-led" /></header>
      <div className="cmd-corpo">{children}</div>
    </section>
  );
}

export default function Comando({ orcamentos, ordens, clientes, cerebro = [], onSalvarMemoria, onExcluirMemoria, custosML = [], onSalvarCustoML, metaMargem = 35, vendedoras = [], acoesTron, cfgSenha, onDefinirSenha, politicas, onSalvarPoliticas, caixa = [], fechamentos = [], conversas = {}, onGuardarConversa, propostas = [], retornos = [], onSalvarCliente, onSalvarRetorno, onAbrirOrcamento, onAbrirOrdem, onLancarCaixa, onApagarCaixa, onFecharMes, onReabrirMes, onToast, email, onFechar }) {
  const [liberado, setLiberado] = useState(false);
  const [trocando, setTrocando] = useState(false);
  const [aba, setAba] = useState("geral");      // geral | tron | ml | cerebro | agentes
  const [financeiro, setFinanceiro] = useState(null); // dados do app de gestão financeira
  const [ml, setMl] = useState(null);                 // dados reais da conta do Mercado Livre
  const [lendoMl, setLendoMl] = useState(false);
  const [prospect, setProspect] = useState(null);     // base de prospecção do TRON PROSPECT
  const [lendoProspect, setLendoProspect] = useState(false);

  const atualizarMl = async () => {
    setLendoMl(true);
    try { setMl(await buscarDadosML()); }
    catch (e) { setMl({ conectado: false, configurado: true, erro: String(e.message || e) }); }
    finally { setLendoMl(false); }
  };

  const [marketing, setMarketing] = useState(null);
  const [lendoMk, setLendoMk] = useState(false);
  const atualizarMarketing = async () => {
    setLendoMk(true);
    try { setMarketing(await buscarMarketing()); }
    catch (e) { onToast && onToast("Marketing: " + String(e.message || e)); }
    finally { setLendoMk(false); }
  };

  const atualizarProspect = async () => {
    setLendoProspect(true);
    try { setProspect(await buscarProspect()); }
    catch (e) { onToast && onToast("Prospecção: " + String(e.message || e)); }
    finally { setLendoProspect(false); }
  };

  // CRM Inteligente: o painel lê o estado real do servidor, não um indicador de enfeite.
  const [crmIA, setCrmIA] = useState(null);
  const [lendoCrmIA, setLendoCrmIA] = useState(false);
  const atualizarCrmIA = async () => {
    setLendoCrmIA(true);
    try { setCrmIA(await buscarCrmIA()); }
    catch (e) {
      setCrmIA(null);
      onToast && onToast("CRM Inteligente: " + String(e.message || e));
    } finally { setLendoCrmIA(false); }
  };
  const sincronizarAgora = async () => {
    setLendoCrmIA(true);
    try {
      const r = await sincronizarCrmIA();
      onToast && onToast(`${r.analisadas} conversa(s) lida(s): ${r.novos} cliente(s) novo(s), ${r.atualizados} atualizado(s).`);
      setCrmIA(await buscarCrmIA());
    } catch (e) { onToast && onToast("Sincronizar: " + String(e.message || e)); }
    finally { setLendoCrmIA(false); }
  };

  // Financeiro: o servidor confere o papel antes de montar qualquer número. Se a resposta
  // vier 403, é porque quem está na tela não é dono — e aí nem o número chega aqui.
  const [painelFin, setPainelFin] = useState(null);
  const [lendoFin, setLendoFin] = useState(false);
  const [erroFin, setErroFin] = useState("");
  const atualizarFinanceiro = async () => {
    setLendoFin(true);
    setErroFin("");
    try { setPainelFin(await buscarFinanceiro()); }
    catch (e) {
      setPainelFin(null);
      setErroFin(String(e.message || e));
    } finally { setLendoFin(false); }
  };

  // Tiro único: a Meta só aceita esse pedido uma vez. Confirma antes de gastar a chance.
  const [importandoHistorico, setImportandoHistorico] = useState(false);
  const importarHistorico = async () => {
    const certeza = window.confirm(
      "Trazer as conversas antigas do WhatsApp?\n\n"
      + "A Meta libera isso UMA ÚNICA VEZ, e só até 24h depois de o número ser conectado.\n"
      + "Se der errado agora, para tentar de novo é preciso desconectar o número e refazer "
      + "o cadastro inteiro.\n\nConfirma?",
    );
    if (!certeza) return;
    setImportandoHistorico(true);
    try {
      const r = await importarHistoricoCrmIA();
      const falhou = [!r.agenda?.ok && "agenda", !r.historico?.ok && "histórico"].filter(Boolean);
      onToast && onToast(falhou.length
        ? `Pedido recusado (${falhou.join(" e ")}): ${r.historico?.erro || r.agenda?.erro}`
        : "Pedido feito. As conversas antigas chegam em lotes, acompanhe aqui no painel.");
      setCrmIA(await buscarCrmIA());
    } catch (e) { onToast && onToast("Importar histórico: " + String(e.message || e)); }
    finally { setImportandoHistorico(false); }
  };

  const hoje = new Date().toISOString().slice(0, 10);
  const mes = hoje.slice(0, 7);

  const d = useMemo(() => {
    const concluidas = ordens.filter((o) => o.status === "concluida");
    const osMes = concluidas.filter((o) => (o.dataServico || "").startsWith(mes));
    // Dinheiro vem do CAIXA, não do serviço fechado: só conta o que o Gelvan lançou.
    const cx = resumoCaixa(caixa, fechamentos, hoje);
    const faturadoMes = cx.vendasDoMes;
    const ticket = osMes.length ? faturadoMes / osMes.length : 0;
    const serie = cx.serie.map((s) => ({ rotulo: s.rotulo, valor: s.valor }));

    const enviados = orcamentos.filter((o) => o.status === "enviado");
    // Orçamento enviado perde a validade: antes de vencer, ainda dá para correr atrás.
    const validades = enviados.map((o) => ({ ...o, v: situacaoDaValidade(o, politicas, hoje) }));
    const vencendo = validades.filter((o) => o.v.estado === "vencendo").sort((a, b) => a.v.dias - b.v.dias);
    const vencidos = validades.filter((o) => o.v.estado === "vencido");
    const parados = enviados
      .map((o) => ({ ...o, dias: o.dataEnvio ? diasEntre(o.dataEnvio, hoje) : null }))
      .filter((o) => o.dias != null && o.dias >= 3)
      .sort((a, b) => b.dias - a.dias);
    const decididos = orcamentos.filter((o) => ["aprovado", "recusado"].includes(o.status));
    const aprovados = orcamentos.filter((o) => o.status === "aprovado");
    const taxa = decididos.length ? Math.round((aprovados.length / decididos.length) * 100) : 0;

    const aEnviar = orcamentos.filter((o) => o.status === "a_enviar");
    const atrasadosEnvio = aEnviar.filter((o) => o.prazoEnvio && o.prazoEnvio < hoje);
    const visitasAtrasadas = orcamentos.filter((o) => o.status === "agendado" && o.dataVisita && o.dataVisita < hoje);
    const osAtrasadas = ordens.filter((o) => o.status === "agendada" && o.dataServico && o.dataServico < hoje);
    const osSemana = ordens.filter((o) => o.status === "agendada" && o.dataServico >= hoje && diasEntre(hoje, o.dataServico) <= 7);
    const emAberto = orcamentos.filter((o) => ["agendado", "a_enviar", "enviado"].includes(o.status));
    const valorEmJogo = enviados.reduce((s, o) => s + itensTotal(o.itens), 0);

    const devolver = ordens.flatMap((o) =>
      (Array.isArray(o.materiais) ? o.materiais : [])
        .filter((m) => m.pegoNaLoja && (Number(m.qtdPega) || 0) - (Number(m.qtdUsada) || 0) > 0)
        .map((m) => ({ os: o.numero, cliente: o.cliente, descricao: m.descricao, qtd: (Number(m.qtdPega) || 0) - (Number(m.qtdUsada) || 0), un: m.unidade || "UN" })),
    );

    const porVendedora = Object.values(orcamentos.reduce((m, o) => {
      const n = (o.vendedor || "").trim() || "Sem vendedor";
      m[n] = m[n] || { nome: n, total: 0, aprovados: 0, valor: 0 };
      m[n].total += 1;
      if (o.status === "aprovado") { m[n].aprovados += 1; m[n].valor += itensTotal(o.itens); }
      return m;
    }, {})).sort((a, b) => b.valor - a.valor);

    const mapaCli = new Map(clientes.map((c) => [c.id, c]));
    const porOrigem = Object.values(ordens.reduce((m, os) => {
      if (os.status === "cancelada") return m;
      const c = mapaCli.get(os.clienteId);
      const k = (c && String(c.origem || "").trim()) || "Sem origem";
      m[k] = m[k] || { nome: k, valor: 0, servicos: 0 };
      m[k].valor += valorOS(os);
      m[k].servicos += 1;
      return m;
    }, {})).sort((a, b) => b.valor - a.valor);

    return {
      faturadoMes, ticket, osMes: osMes.length, serie, enviados, parados, taxa, aprovados: aprovados.length, vencendo, vencidos, cx,
      aEnviar, atrasadosEnvio, visitasAtrasadas, osAtrasadas, osSemana, devolver, porVendedora, porOrigem,
      emAberto: emAberto.length, valorEmJogo,
      novosClientes: clientes.filter((c) => (c.criadoEm || "").startsWith(mes)).length,
    };
  }, [orcamentos, ordens, clientes, hoje, mes, politicas, caixa, fechamentos]);

  const alertas = d.atrasadosEnvio.length + d.visitasAtrasadas.length + d.osAtrasadas.length + d.parados.length + d.vencendo.length + d.vencidos.length;

  const ABAS = [
    { id: "geral", nome: "VISÃO GERAL", icon: <Activity size={14} />, badge: alertas || null, urgente: alertas > 0 },
    { id: "crm", nome: "CRM / CLIENTES", icon: <Users size={14} />,
      badge: (() => {
        const n = retornos.filter((r) => (!r.situacao || r.situacao === "aberto") && r.data && r.data <= hoje).length;
        return n || null;
      })(), urgente: retornos.some((r) => (!r.situacao || r.situacao === "aberto") && r.data && r.data < hoje) },
    { id: "crmia", nome: "CRM INTELIGENTE", icon: <MessageSquare size={14} />,
      badge: (crmIA?.revisoes?.length || 0) + (crmIA?.fila || 0) || null,
      urgente: !!(crmIA?.revisoes?.length || crmIA?.urgentes) },
    { id: "financeiro", nome: "FINANCEIRO", icon: <CircleDollarSign size={14} />,
      badge: (painelFin?.alertas || []).length || null,
      urgente: !!(painelFin?.alertas || []).some((a) => a.urgente) },
    { id: "tron", nome: "TRON", icon: <Bot size={14} /> },
    { id: "ml", nome: "MERCADO LIVRE", icon: <ShoppingCart size={14} />, badge: ml?.anuncios?.ativos || null },
    { id: "prospect", nome: "PROSPECÇÃO", icon: <Target size={14} />,
      badge: (prospect?.leads || []).filter((l) => ["pesquisa_concluida", "qualificado", "aguardando_contato"].includes(l.estagio)).length || null },
    { id: "cerebro", nome: "CÉREBRO", icon: <Brain size={14} />, badge: cerebro.length + memoriasDasPoliticas(politicas).length },
    { id: "agentes", nome: "AGENTES", icon: <Radio size={14} /> },
    { id: "marketing", nome: "MARKETING", icon: <Megaphone size={14} />,
      badge: (marketing?.entregas || []).some((e) => e.data === marketing?.hoje && e.ok && !e.publicadoEm) ? 1 : null },
    { id: "caixa", nome: "CAIXA", icon: <Wallet size={14} /> },
    { id: "politicas", nome: "POLÍTICAS", icon: <ScrollText size={14} /> },
  ];

  const AGENTES = [
    { nome: "VENDAS", icon: <TrendingUp size={16} />, faz: "cobra orçamento parado" },
    { nome: "TRÁFEGO", icon: <Megaphone size={16} />, faz: "onde investir e o que cortar" },
    { nome: "FINANCEIRO", icon: <CircleDollarSign size={16} />, faz: "caixa, margem e inadimplência" },
    { nome: "TÉCNICO", icon: <Wrench size={16} />, faz: "rota do dia e material" },
    { nome: "CLIENTES", icon: <Users size={16} />, faz: "pós-venda e manutenção" },
    { nome: "ESTOQUE", icon: <Package size={16} />, faz: "o que falta comprar" },
  ];

  return (
    <div className="cmd-tela">
      <Estilo />
      <div className="cmd-grid-bg" aria-hidden="true" />

      <header className="cmd-topo">
        <div className="cmd-marca">
          <span className="cmd-logo"><ShieldCheck size={20} /></span>
          <div>
            <h1>VIGIAR <em>COMMAND CENTER</em></h1>
            <p>ÁREA RESTRITA · {new Date().toLocaleDateString("pt-BR")}</p>
          </div>
        </div>
        <div className="cmd-topo-btns">
          {liberado && !trocando && (
            <button className="cmd-x" onClick={() => setTrocando(true)} title="Trocar a senha do painel" aria-label="Trocar a senha do painel">
              <Lock size={17} />
            </button>
          )}
          <button className="cmd-x" onClick={onFechar} aria-label="Fechar"><X size={20} /></button>
        </div>
      </header>

      {trocando ? (
        <TrocarSenha cfgSenha={cfgSenha} onDefinirSenha={onDefinirSenha} onToast={onToast} onPronto={() => setTrocando(false)} />
      ) : !liberado ? (
        <Tranca email={email} cfgSenha={cfgSenha} onDefinirSenha={onDefinirSenha} onLiberado={async () => {
          setLiberado(true);
          // Só busca financeiro, Mercado Livre e prospecção depois da senha conferida.
          try { setFinanceiro(resumoFinanceiro(await carregarFinanceiro(), hoje)); }
          catch (e) { console.error(e); }
          atualizarMl();
          atualizarProspect();
          atualizarMarketing();
          atualizarCrmIA();
        }} onFechar={onFechar} />
      ) : (
        <>
        <div className="cmd-corpo-geral">
        <nav className="cmd-abas" role="tablist">
          {ABAS.map((a) => (
            <button key={a.id} role="tab" aria-selected={aba === a.id} title={a.nome}
              className={"cmd-aba" + (aba === a.id ? " ativa" : "")}
              onClick={() => {
                setAba(a.id);
                // O financeiro lê muita coisa: só busca quando a aba é aberta.
                if (a.id === "financeiro" && !painelFin && !lendoFin) atualizarFinanceiro();
              }}>
              <span className="cmd-aba-ico">
                {a.icon}
                {a.badge ? <i className={"cmd-aba-ponto" + (a.urgente ? " urgente" : "")} /> : null}
              </span>
              <span className="cmd-aba-nome">{a.nome}</span>
              {a.badge ? <i className={"cmd-aba-n" + (a.urgente ? " urgente" : "")}>{a.badge}</i> : null}
            </button>
          ))}
        </nav>

        <div className="cmd-sala">
        {aba === "geral" && (<>
          {/* ===== núcleo ===== */}
          <div className="cmd-nucleo">
            <div className="cmd-anel a1" />
            <div className="cmd-anel a2" />
            <div className="cmd-anel a3" />
            <div className="cmd-centro">
              <span className="cmd-centro-rot">CAIXA DE {MES_CURTO[new Date().getMonth()].toUpperCase()}</span>
              <strong>{curto(d.faturadoMes)}</strong>
              <span className="cmd-centro-sub">
                {d.cx.diasLancados ? `${d.cx.diasLancados} dia(s) lançado(s)` : "nada lançado ainda"}
              </span>
            </div>
          </div>

          <div className="cmd-faixa">
            <div className="cmd-chip"><b>{d.emAberto}</b><span>orçamentos abertos</span></div>
            <div className="cmd-chip"><b>{curto(d.valorEmJogo)}</b><span>em jogo</span></div>
            <div className="cmd-chip"><b>{d.taxa}%</b><span>fechamento</span></div>
            <div className="cmd-chip"><b>{curto(d.ticket)}</b><span>ticket médio</span></div>
            <div className="cmd-chip"><b>{d.osSemana.length}</b><span>serviços em 7 dias</span></div>
            <div className={"cmd-chip" + (alertas ? " perigo" : "")}><b>{alertas}</b><span>pendências</span></div>
          </div>

          <div className="cmd-grade">
            <Painel icon={<Activity size={14} />} titulo="Caixa · 6 meses">
              <Grafico serie={d.serie} />
              {d.cx.fechamentoDoMes ? (
                <p className="cmd-dim">
                  Mês fechado: lucro de {brl(d.cx.fechamentoDoMes.lucro)} e{" "}
                  {brl(d.cx.fechamentoDoMes.mercadoria)} em mercadoria e custos
                  ({d.cx.fechamentoDoMes.margem.toFixed(1)}% de margem).
                </p>
              ) : (
                <p className="cmd-dim">
                  {d.cx.lucroLancado > 0
                    ? `Até agora: ${brl(d.cx.lucroLancado)} de lucro marcado e ${brl(d.cx.mercadoriaParcial)} em mercadoria e custos (${d.cx.margemParcial.toFixed(1)}%). O mês ainda não foi fechado.`
                    : "Vem do que você lança na aba CAIXA. Serviço concluído no app não entra aqui sozinho."}
                </p>
              )}
            </Painel>

            <Painel icon={<AlertTriangle size={14} />} titulo={`Precisa de você · ${alertas}`} alerta={alertas > 0}>
              {alertas === 0 ? <p className="cmd-ok">▸ Nada atrasado. Tudo em dia.</p> : (
                <ul className="cmd-lista">
                  {d.atrasadosEnvio.length > 0 && <li><b>{d.atrasadosEnvio.length}</b> orçamento(s) com prazo de envio vencido</li>}
                  {d.visitasAtrasadas.length > 0 && <li><b>{d.visitasAtrasadas.length}</b> visita(s) de orçamento atrasada(s)</li>}
                  {d.osAtrasadas.length > 0 && <li><b>{d.osAtrasadas.length}</b> serviço(s) que passaram da data</li>}
                  {d.parados.length > 0 && <li><b>{d.parados.length}</b> orçamento(s) enviados sem resposta há 3+ dias</li>}
                  {d.vencendo.length > 0 && <li><b>{d.vencendo.length}</b> orçamento(s) perdendo a validade em até 3 dias</li>}
                  {d.vencidos.length > 0 && <li><b>{d.vencidos.length}</b> orçamento(s) com a validade já vencida</li>}
                </ul>
              )}
            </Painel>

            <Painel icon={<FileText size={14} />} titulo="Funil de orçamentos">
              <div className="cmd-funil">
                <div><b>{d.aEnviar.length}</b><span>montar / enviar</span></div>
                <div><b>{d.enviados.length}</b><span>aguardando cliente</span></div>
                <div><b>{d.aprovados}</b><span>aprovados</span></div>
              </div>
              {d.parados.length > 0 && (
                <ul className="cmd-lista cmd-rola">
                  {d.parados.slice(0, 6).map((o) => (
                    <li key={o.id}><b>{o.dias}d</b> parado · Nº {o.numero} · {o.cliente}<span className="cmd-valor">{curto(itensTotal(o.itens))}</span></li>
                  ))}
                </ul>
              )}
            </Painel>

            <Painel icon={<Megaphone size={14} />} titulo="De onde vem o dinheiro">
              {d.porOrigem.length === 0 ? <p className="cmd-dim">Cadastre a origem dos clientes para ver isto.</p> : (
                <ul className="cmd-barras">
                  {d.porOrigem.slice(0, 5).map((o, i) => {
                    const topo = d.porOrigem[0].valor || 1;
                    return (
                      <li key={o.nome}>
                        <span className="cmd-barra-rot">{o.nome}<em>{curto(o.valor)}</em></span>
                        <span className="cmd-barra"><i style={{ width: `${Math.max((o.valor / topo) * 100, 4)}%`, opacity: 1 - i * 0.14 }} /></span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Painel>

            <Painel icon={<Users size={14} />} titulo="Vendedoras">
              {d.porVendedora.length === 0 ? <p className="cmd-dim">Sem orçamentos ainda.</p> : (
                <ul className="cmd-lista">
                  {d.porVendedora.slice(0, 5).map((v) => (
                    <li key={v.nome}><b>{v.nome}</b> · {v.aprovados}/{v.total} fechados<span className="cmd-valor">{curto(v.valor)}</span></li>
                  ))}
                </ul>
              )}
            </Painel>

            <Painel icon={<Wrench size={14} />} titulo="Operação">
              <div className="cmd-funil">
                <div><b>{d.osSemana.length}</b><span>próximos 7 dias</span></div>
                <div><b className={d.osAtrasadas.length ? "ruim" : ""}>{d.osAtrasadas.length}</b><span>atrasados</span></div>
                <div><b>{d.devolver.length}</b><span>a devolver</span></div>
              </div>
              {d.devolver.length > 0 && (
                <ul className="cmd-lista cmd-rola">
                  {d.devolver.slice(0, 6).map((m, i) => (
                    <li key={i}>OS {m.os} · <b>{m.qtd} {m.un}</b> de {m.descricao}</li>
                  ))}
                </ul>
              )}
            </Painel>

            <Painel icon={<Radio size={14} />} titulo="Status do sistema" className="cmd-status">
              <ul className="cmd-sis">
                <li><i className="on" /> Banco de dados <em>conectado</em></li>
                <li><i className="on" /> Sincronização em tempo real <em>ativa</em></li>
                <li><i className="on" /> Clientes cadastrados <em>{clientes.length}</em></li>
                <li><i className="on" /> Novos clientes no mês <em>{d.novosClientes}</em></li>
                <li><i className="off" /> Backup automático no Drive <em>a configurar</em></li>
              </ul>
            </Painel>
          </div>
        </>)}

        {aba === "tron" && (
          <Painel icon={<Bot size={14} />} titulo="TRON · seu braço direito" className="cmd-cheio">
            <TronChat
              clientes={clientes}
              orcamentos={orcamentos}
              ordens={ordens}
              cerebro={cerebro}
              financeiro={financeiro}
              mercadoLivre={ml}
              prospect={prospect}
              politicas={politicas}
              caixa={d.cx}
              conversas={conversas}
              onGuardarConversa={onGuardarConversa}
              custosML={custosML}
              metaMargem={metaMargem}
              vendedoras={vendedoras}
              acoes={acoesTron}
              onToast={onToast}
            />
          </Painel>
        )}

        {aba === "ml" && (
          <Painel icon={<ShoppingCart size={14} />} titulo="Mercado Livre" className="cmd-cheio">
            <PainelML
              dados={ml}
              carregando={lendoMl}
              onAtualizar={atualizarMl}
              custos={custosML}
              onSalvarCusto={onSalvarCustoML}
              metaMargem={metaMargem}
              onToast={onToast}
            />
          </Painel>
        )}

        {aba === "prospect" && (
          <Painel icon={<Target size={14} />} titulo="TRON PROSPECT · central de prospecção" className="cmd-cheio">
            <PainelProspect
              dados={prospect}
              carregando={lendoProspect}
              onAtualizar={atualizarProspect}
              onPesquisar={async (pedido) => {
                const r = await pesquisarProspect(pedido);
                await atualizarProspect();
                return r;
              }}
              onMover={async (leadId, estagio, anotacao) => {
                await moverProspect(leadId, estagio, anotacao);
                await atualizarProspect();
              }}
              onPausar={async (pausar) => {
                const r = await pausarProspect(pausar);
                onToast && onToast(r.mensagem);
                await atualizarProspect();
              }}
              onToast={onToast}
            />
          </Painel>
        )}

        {aba === "cerebro" && (
          <Painel icon={<Brain size={14} />} titulo={`Cérebro · ${cerebro.length + memoriasDasPoliticas(politicas).length} memórias`} className="cmd-cheio">
            <CerebroPainel
              memorias={cerebro}
              politicas={politicas}
              onSalvar={onSalvarMemoria}
              onExcluir={onExcluirMemoria}
              onToast={onToast}
            />
          </Painel>
        )}

        {aba === "crm" && (
          <Painel icon={<Users size={14} />} titulo="CRM — clientes, atendimentos e retornos" className="cmd-cheio">
            <PainelCrm
              clientes={clientes}
              orcamentos={orcamentos}
              ordens={ordens}
              propostas={propostas}
              retornos={retornos}
              quemSou={email}
              onSalvarCliente={onSalvarCliente}
              onSalvarRetorno={onSalvarRetorno}
              onAbrirOrc={onAbrirOrcamento}
              onAbrirOs={onAbrirOrdem}
              onToast={onToast}
            />
          </Painel>
        )}

        {aba === "crmia" && (
          <div className="cmd-cheio">
            <PainelCrmIA dados={crmIA} lendo={lendoCrmIA}
              onAtualizar={atualizarCrmIA} onSincronizar={sincronizarAgora}
              onImportar={importarHistorico} importando={importandoHistorico}
              onResolverRevisao={async (r) => {
                try {
                  await conferirRevisao(r);
                  setCrmIA((a) => (a ? { ...a, revisoes: a.revisoes.filter((x) => x.id !== r.id) } : a));
                } catch (e) { onToast && onToast("Não deu para marcar: " + String(e.message || e)); }
              }} />
          </div>
        )}

        {aba === "financeiro" && (
          <PainelFinanceiro
            dados={painelFin} lendo={lendoFin} erro={erroFin}
            politicas={politicas ? `Orçamento vale ${politicas.validadeDias || 15} dias. Garantia: ${politicas.garantiaComProdutoMeses || 12} meses com produto, ${politicas.garantiaMaoDeObraDias || 90} dias só mão de obra.` : ""}
            onAtualizar={atualizarFinanceiro} onToast={onToast}
          />
        )}

        {aba === "marketing" && (
          <Painel icon={<Megaphone size={14} />} titulo="Marketing — Instagram da Vigiar" className="cmd-cheio">
            <PainelMarketing dados={marketing} carregando={lendoMk}
              onAtualizar={atualizarMarketing} onToast={onToast} />
          </Painel>
        )}

        {aba === "caixa" && (
          <Painel icon={<Wallet size={14} />} titulo="Caixa — o que entrou de verdade">
            <PainelCaixa caixa={caixa} fechamentos={fechamentos} onLancar={onLancarCaixa}
              onApagar={onApagarCaixa} onFecharMes={onFecharMes} onReabrirMes={onReabrirMes} />
          </Painel>
        )}

        {aba === "politicas" && (
          <Painel icon={<ScrollText size={14} />} titulo="Políticas comerciais da Vigiar">
            <PainelPoliticas politicas={politicas} onSalvar={onSalvarPoliticas} onToast={onToast} />
          </Painel>
        )}

        {aba === "agentes" && (
          <Painel icon={<Bot size={14} />} titulo="Outros agentes">
            <p className="cmd-dim">O TRON já está ativo. Estes são os próximos — cada um entra quando você quiser.</p>
            <ul className="cmd-nos">
              {AGENTES.map((a) => (
                <li key={a.nome}>
                  <span className="cmd-no-ico">{a.icon}</span>
                  <b>{a.nome}</b>
                  <em>{a.faz}</em>
                  <span className="cmd-no-tag">a ativar</span>
                </li>
              ))}
            </ul>
          </Painel>
        )}
        </div>
        </div>
        </>
      )}
    </div>
  );
}

function Estilo() {
  return (
    <style>{`
.cmd-tela{position:fixed;inset:0;z-index:70;overflow-y:auto;background:#05080f;color:#e8f0fb;
  font-family:"Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
.cmd-grid-bg{position:fixed;inset:0;pointer-events:none;
  background-image:linear-gradient(rgba(120,180,255,.06) 1px,transparent 1px),linear-gradient(90deg,rgba(120,180,255,.06) 1px,transparent 1px);
  background-size:42px 42px;
  -webkit-mask-image:radial-gradient(120% 90% at 50% 0%,#000 25%,transparent 85%);
  mask-image:radial-gradient(120% 90% at 50% 0%,#000 25%,transparent 85%)}
.cmd-tela::before{content:"";position:fixed;inset:0;pointer-events:none;
  background:radial-gradient(70% 45% at 50% 0%,rgba(255,140,50,.25),transparent 70%),
             radial-gradient(45% 40% at 100% 100%,rgba(60,140,255,.14),transparent 70%)}

.cmd-topo{position:sticky;top:0;z-index:3;display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:13px 18px;background:rgba(5,8,15,.86);border-bottom:1px solid rgba(120,180,255,.16);backdrop-filter:blur(8px)}
.cmd-marca{display:flex;align-items:center;gap:12px}
.cmd-logo{width:40px;height:40px;display:grid;place-items:center;color:#fff;background:#e2640a;
  box-shadow:0 0 26px rgba(255,140,50,.6);clip-path:polygon(22% 0,100% 0,100% 78%,78% 100%,0 100%,0 22%)}
.cmd-topo h1{margin:0;font-size:14px;letter-spacing:3px;font-weight:800;font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace}
.cmd-topo h1 em{font-style:normal;color:#ff9a45}
.cmd-topo p{margin:3px 0 0;font-size:10px;color:#6f87a8;letter-spacing:2px;font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace}
.cmd-topo-btns{display:flex;gap:8px}
.cmd-x{width:38px;height:38px;border-radius:10px;border:1px solid rgba(120,180,255,.22);background:rgba(120,180,255,.08);
  color:#e8f0fb;display:grid;place-items:center;cursor:pointer}

/* tranca */
.cmd-tranca{position:relative;display:flex;align-items:center;justify-content:center;padding:44px 20px}
.cmd-tranca form{width:100%;max-width:350px;display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center;
  background:rgba(10,18,32,.8);border:1px solid rgba(120,180,255,.2);padding:30px 24px;
  clip-path:polygon(16px 0,100% 0,100% calc(100% - 16px),calc(100% - 16px) 100%,0 100%,0 16px)}
.cmd-cadeado{width:54px;height:54px;border-radius:50%;display:grid;place-items:center;color:#ff9a45;
  background:rgba(255,140,50,.12);border:1px solid rgba(255,140,50,.45);box-shadow:0 0 30px rgba(255,140,50,.25)}
.cmd-tranca h2{margin:6px 0 0;font-size:15px;letter-spacing:3px;font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace}
.cmd-tranca p{margin:0 0 6px;font-size:13px;color:#7e94b4;line-height:1.5}
.cmd-tranca input{width:100%;box-sizing:border-box;border-radius:9px;padding:12px;font-size:16px;font-family:inherit;
  background:rgba(120,180,255,.07);border:1px solid rgba(120,180,255,.25);color:#fff;outline:none}
.cmd-tranca input:focus{border-color:#ff8c32;box-shadow:0 0 0 3px rgba(255,140,50,.18)}
.cmd-tranca button{width:100%;border:none;border-radius:9px;padding:12px;font-size:13px;font-weight:800;letter-spacing:2px;
  font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace;background:#e2640a;color:#fff;cursor:pointer}
.cmd-tranca button:disabled{opacity:.6}
.cmd-cancelar{background:transparent!important;color:#6f87a8!important;letter-spacing:1px!important;font-weight:600!important}
.cmd-erro{color:#ff6b6b;font-size:13px;font-weight:600}

/* menu lateral: fica estreito e abre quando o mouse encosta */
.cmd-corpo-geral{display:flex;align-items:flex-start}
.cmd-abas{position:sticky;top:64px;z-index:4;flex-shrink:0;display:flex;flex-direction:column;gap:5px;
  width:62px;padding:12px 9px;height:calc(100vh - 64px);overflow-y:auto;overflow-x:hidden;
  background:rgba(5,8,15,.92);border-right:1px solid rgba(120,180,255,.14);backdrop-filter:blur(8px);
  transition:width .18s ease;scrollbar-width:none}
.cmd-abas::-webkit-scrollbar{display:none}
.cmd-abas:hover,.cmd-abas:focus-within{width:216px;box-shadow:18px 0 40px rgba(0,0,0,.45)}
.cmd-aba{display:flex;align-items:center;gap:11px;flex-shrink:0;cursor:pointer;white-space:nowrap;
  width:100%;padding:10px 10px;border-radius:11px;font-size:10.5px;font-weight:800;letter-spacing:1.4px;
  font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace;
  color:#7e94b4;background:transparent;border:1px solid transparent;text-align:left}
.cmd-aba:hover{color:#dce7f5;background:rgba(120,180,255,.08)}
.cmd-aba.ativa{color:#fff;background:rgba(255,140,50,.16);border-color:rgba(255,140,50,.45)}
.cmd-aba.ativa svg{color:#ff9a45}
.cmd-aba-ico{position:relative;flex-shrink:0;width:22px;display:grid;place-items:center}
/* fechado só cabe o ícone, então o aviso vira um ponto em cima dele */
.cmd-aba-ponto{position:absolute;top:-3px;right:-3px;width:7px;height:7px;border-radius:50%;
  background:#78a8e0;border:1.5px solid #05080f}
.cmd-aba-ponto.urgente{background:#ff6b6b}
.cmd-aba-nome,.cmd-aba-n{opacity:0;transition:opacity .14s ease}
.cmd-abas:hover .cmd-aba-nome,.cmd-abas:focus-within .cmd-aba-nome,
.cmd-abas:hover .cmd-aba-n,.cmd-abas:focus-within .cmd-aba-n{opacity:1}
.cmd-abas:hover .cmd-aba-ponto,.cmd-abas:focus-within .cmd-aba-ponto{opacity:0}
.cmd-aba-nome{flex:1;min-width:0;overflow:hidden}
.cmd-aba-n{font-style:normal;font-size:9.5px;min-width:17px;text-align:center;border-radius:99px;padding:2px 5px;
  background:rgba(120,180,255,.16);color:#b9cbe4;flex-shrink:0}
.cmd-aba.ativa .cmd-aba-n{background:rgba(255,140,50,.3);color:#fff}
.cmd-aba-n.urgente{background:rgba(255,107,107,.25);color:#ff8f8f}

/* Dedo não tem "passar por cima": no celular o menu volta a ser uma faixa que desliza. */
@media (max-width:820px),(hover:none){
  .cmd-corpo-geral{display:block}
  .cmd-abas{flex-direction:row;width:auto;height:auto;padding:10px 14px;overflow-x:auto;
    border-right:none;border-bottom:1px solid rgba(120,180,255,.14)}
  .cmd-abas:hover,.cmd-abas:focus-within{width:auto;box-shadow:none}
  .cmd-aba{width:auto;padding:9px 13px}
  .cmd-aba-nome,.cmd-aba-n{opacity:1}
  .cmd-aba-ponto{display:none}
}

/* núcleo */
.cmd-sala{position:relative;flex:1;min-width:0;max-width:1340px;margin:0 auto;padding:22px 16px 40px}
.cmd-cheio{min-height:calc(100vh - 190px);display:flex;flex-direction:column}
.cmd-cheio .cmd-corpo{flex:1;min-height:0}
.cmd-nucleo{position:relative;height:216px;display:grid;place-items:center;margin:6px 0 10px}
.cmd-anel{position:absolute;border-radius:50%;border:1px solid rgba(255,140,50,.35)}
.cmd-anel.a1{width:196px;height:196px;border-style:dashed;animation:cmdgira 26s linear infinite}
.cmd-anel.a2{width:152px;height:152px;border-color:rgba(120,180,255,.3);animation:cmdgira 16s linear infinite reverse}
.cmd-anel.a3{width:244px;height:244px;border-color:rgba(255,140,50,.14);animation:cmdpulso 3.4s ease-in-out infinite}
@keyframes cmdgira{to{transform:rotate(360deg)}}
@keyframes cmdpulso{0%,100%{transform:scale(1);opacity:.5}50%{transform:scale(1.06);opacity:1}}
.cmd-centro{position:relative;width:150px;height:150px;border-radius:50%;display:flex;flex-direction:column;
  align-items:center;justify-content:center;gap:3px;text-align:center;padding:10px;
  background:radial-gradient(circle at 50% 35%,rgba(255,140,50,.3),rgba(5,8,15,.95) 70%);
  box-shadow:0 0 60px rgba(255,140,50,.35),inset 0 0 30px rgba(255,140,50,.18);border:1px solid rgba(255,140,50,.5)}
.cmd-centro strong{font-size:24px;font-weight:800;line-height:1;font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace;color:#fff}
.cmd-centro-rot{font-size:8.5px;letter-spacing:1.6px;color:#ff9a45;font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace}
.cmd-centro-sub{font-size:10px;color:#7e94b4;line-height:1.3}

/* faixa de números */
.cmd-faixa{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-bottom:14px}
@media (min-width:700px){.cmd-faixa{grid-template-columns:repeat(6,1fr)}}
.cmd-chip{background:rgba(10,18,32,.75);border:1px solid rgba(120,180,255,.16);padding:10px 12px;
  clip-path:polygon(9px 0,100% 0,100% calc(100% - 9px),calc(100% - 9px) 100%,0 100%,0 9px)}
.cmd-chip b{display:block;font-size:19px;font-weight:800;font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace;color:#fff}
.cmd-chip span{display:block;font-size:10px;color:#6f87a8;margin-top:3px;letter-spacing:.4px}
.cmd-chip.perigo{border-color:rgba(255,107,107,.5)}
.cmd-chip.perigo b{color:#ff6b6b}

/* painéis */
.cmd-grade{display:grid;grid-template-columns:1fr;gap:12px}
@media (min-width:760px){.cmd-grade{grid-template-columns:repeat(2,1fr)}}
@media (min-width:1120px){.cmd-grade{grid-template-columns:repeat(3,1fr)}}
.cmd-painel{background:rgba(10,18,32,.72);border:1px solid rgba(120,180,255,.16);backdrop-filter:blur(3px);
  clip-path:polygon(14px 0,100% 0,100% calc(100% - 14px),calc(100% - 14px) 100%,0 100%,0 14px)}
.cmd-painel.alerta{border-color:rgba(255,107,107,.45)}
.cmd-painel header{display:flex;align-items:center;gap:8px;padding:11px 14px;font-size:10.5px;font-weight:800;
  letter-spacing:2px;text-transform:uppercase;color:#ff9a45;border-bottom:1px solid rgba(120,180,255,.14);
  font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace}
.cmd-led{margin-left:auto;width:7px;height:7px;border-radius:50%;background:#22d39a;box-shadow:0 0 10px #22d39a;animation:cmdled 2.2s ease-in-out infinite}
.cmd-painel.alerta .cmd-led{background:#ff6b6b;box-shadow:0 0 10px #ff6b6b}
@keyframes cmdled{0%,100%{opacity:1}50%{opacity:.25}}
.cmd-corpo{padding:14px}

.cmd-funil{display:flex;gap:12px}
.cmd-funil div{flex:1}
.cmd-funil b{display:block;font-size:21px;font-weight:800;font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace;color:#fff}
.cmd-funil b.ruim{color:#ff6b6b}
.cmd-funil span{display:block;font-size:10px;color:#6f87a8;margin-top:2px}

.cmd-lista{list-style:none;margin:12px 0 0;padding:0;display:flex;flex-direction:column;gap:8px}
.cmd-lista li{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12.5px;color:#b9cbe4;
  padding-bottom:8px;border-bottom:1px solid rgba(120,180,255,.1)}
.cmd-lista li:last-child{border-bottom:none;padding-bottom:0}
.cmd-lista b{color:#fff}
.cmd-rola{max-height:150px;overflow-y:auto}
.cmd-valor{margin-left:auto;font-weight:800;color:#22d39a;font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace}
.cmd-dim{color:#6f87a8;font-size:12.5px;margin:0;line-height:1.5}
.cmd-ok{color:#22d39a;font-size:13px;font-weight:700;margin:0;font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace}

.cmd-graf{display:flex;flex-direction:column;gap:6px}
.cmd-graf svg{width:100%;height:72px;display:block}
.cmd-graf-eixo{display:flex;justify-content:space-between;font-size:10px;color:#6f87a8;font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace}

.cmd-barras{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:11px}
.cmd-barra-rot{display:flex;justify-content:space-between;font-size:12px;color:#b9cbe4;margin-bottom:5px}
.cmd-barra-rot em{font-style:normal;color:#22d39a;font-weight:800;font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace}
.cmd-barra{display:block;height:7px;background:rgba(120,180,255,.12);border-radius:99px;overflow:hidden}
.cmd-barra i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#ff8c32,#ffc178)}

.cmd-sis{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:9px;font-size:12.5px;color:#b9cbe4}
.cmd-sis li{display:flex;align-items:center;gap:9px}
.cmd-sis i{width:7px;height:7px;border-radius:50%;flex-shrink:0}
.cmd-sis i.on{background:#22d39a;box-shadow:0 0 9px #22d39a}
.cmd-sis i.off{background:#6f87a8}
.cmd-sis em{margin-left:auto;font-style:normal;font-size:11px;color:#6f87a8;font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace;text-transform:uppercase;letter-spacing:.6px}

.cmd-nos{list-style:none;margin:12px 0 0;padding:0;display:grid;grid-template-columns:1fr;gap:9px}
@media (min-width:560px){.cmd-nos{grid-template-columns:repeat(2,1fr)}}
@media (min-width:1120px){.cmd-nos{grid-template-columns:repeat(3,1fr)}}
.cmd-nos li{display:flex;align-items:center;gap:9px;flex-wrap:wrap;background:rgba(120,180,255,.05);
  border:1px solid rgba(120,180,255,.16);padding:10px;
  clip-path:polygon(9px 0,100% 0,100% calc(100% - 9px),calc(100% - 9px) 100%,0 100%,0 9px)}
.cmd-no-ico{width:30px;height:30px;display:grid;place-items:center;flex-shrink:0;color:#ff9a45;
  background:rgba(255,140,50,.14);border:1px solid rgba(255,140,50,.3);border-radius:8px}
.cmd-nos b{font-size:12px;letter-spacing:1.4px;font-family:"JetBrains Mono",ui-monospace,"Courier New",monospace}
.cmd-nos em{width:100%;font-style:normal;font-size:10.5px;color:#6f87a8;padding-left:39px;margin-top:-4px}
.cmd-no-tag{margin-left:auto;font-size:9px;font-weight:800;letter-spacing:.8px;text-transform:uppercase;color:#6f87a8;
  border:1px solid rgba(120,180,255,.22);border-radius:99px;padding:3px 8px;white-space:nowrap}
    `}</style>
  );
}
