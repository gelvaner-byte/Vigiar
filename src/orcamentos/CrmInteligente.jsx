import React, { useState } from "react";
import {
  MessageSquare, RefreshCw, Check, AlertTriangle, Clock, FileText, Eye, Loader,
} from "lucide-react";
import { supabase } from "./supabaseOrc";
import { salvarRegistros } from "./storage";
import { situacaoDoAgente } from "./funil.js";

async function api(caminho, opcoes = {}, segundos = 120) {
  const { data } = await supabase.auth.getSession();
  const corte = new AbortController();
  const relogio = setTimeout(() => corte.abort(), segundos * 1000);
  try {
    const r = await fetch(caminho, {
      ...opcoes,
      signal: corte.signal,
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${data.session?.access_token}`,
        ...(opcoes.headers || {}),
      },
    });
    const corpo = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(corpo.erro || `falhou (${r.status})`);
    return corpo;
  } catch (e) {
    if (e.name === "AbortError") throw new Error("demorou demais e foi interrompido");
    throw e;
  } finally {
    clearTimeout(relogio);
  }
}

export const buscarCrmIA = () => api("/api/whatsapp?acao=painel");
export const sincronizarCrmIA = () => api("/api/whatsapp?acao=processar", { method: "POST", body: "{}" }, 290);

// Pede à Meta os 180 dias de conversa e a agenda do celular. Vale UMA vez só, e a Meta
// fecha a janela 24h depois de o número ser conectado.
export const importarHistoricoCrmIA = () => api("/api/whatsapp?acao=importar", { method: "POST", body: "{}" }, 60);

// Conferir não apaga nada: fecha o item e guarda quem fechou e quando.
export const conferirRevisao = (r) =>
  salvarRegistros("revisoes", [{ ...r, situacao: "conferida", conferidaEm: new Date().toISOString() }]);

const quando = (iso) => {
  if (!iso) return "nunca";
  const min = Math.round((Date.now() - new Date(iso)) / 60000);
  if (min < 1) return "agora";
  if (min < 60) return `há ${min} min`;
  if (min < 1440) return `há ${Math.round(min / 60)} h`;
  return `há ${Math.round(min / 1440)} dia(s)`;
};

const situacao = (d) => {
  const s = situacaoDoAgente(d);
  if (s.cor !== "bom") return s;
  return {
    ...s,
    ajuda: `Última mensagem ${quando(d.agente.ultimoWebhookEm)}. Última leitura do agente ${quando(d.agente.ultimaAnaliseEm)}.`,
  };
};

function Caixa({ icon, titulo, children, alerta }) {
  return (
    <section className={"cmd-painel" + (alerta ? " alerta" : "")}>
      <header>{icon}<span>{titulo}</span><i className="cmd-led" /></header>
      <div className="cmd-corpo">{children}</div>
    </section>
  );
}

const MOTIVO = {
  etapa_critica: "Mudança de etapa que mexe em dinheiro ou agenda",
  confianca_baixa: "O agente não teve certeza",
  alerta: "Algo na conversa pede atenção",
  reclamacao: "Reclamação",
  garantia: "Pedido de garantia",
};

export default function CrmInteligente({ dados, lendo, onAtualizar, onSincronizar, onImportar, importando, onResolverRevisao, onAbrirCliente }) {
  const [relatorioAberto, setRelatorioAberto] = useState(false);
  const d = dados;
  const s = situacao(d);
  const rel = d?.relatorios?.[0];

  if (!d) {
    return (
      <Caixa icon={<MessageSquare size={14} />} titulo="CRM INTELIGENTE">
        <p className="cmd-dim">{lendo ? "Lendo o servidor…" : "Não foi possível ler o painel."}</p>
        {!lendo && <button className="cmd-cancelar" onClick={onAtualizar}>Tentar de novo</button>}
      </Caixa>
    );
  }

  return (
    <>
      <div className="cmd-faixa">
        <div className="cmd-chip"><b>{d.agente.recebidas}</b><span>mensagens recebidas</span></div>
        <div className="cmd-chip"><b>{d.agente.criados}</b><span>clientes criados</span></div>
        <div className="cmd-chip"><b>{d.agente.atualizados}</b><span>fichas atualizadas</span></div>
        <div className={"cmd-chip" + (d.urgentes ? " perigo" : "")}><b>{d.urgentes}</b><span>urgentes</span></div>
        <div className="cmd-chip"><b>{d.emNegociacao}</b><span>em negociação</span></div>
        <div className={"cmd-chip" + (d.revisoes.length ? " perigo" : "")}><b>{d.revisoes.length}</b><span>para você conferir</span></div>
      </div>

      <div className="cmd-grade">
        <Caixa
          icon={<MessageSquare size={14} />}
          titulo={`WHATSAPP — ${s.txt.toUpperCase()}`}
          alerta={s.cor === "ruim" || s.cor === "parado"}
        >
          <p className={s.cor === "bom" ? "cmd-ok" : "cmd-dim"}>{s.txt}</p>
          <p className="cmd-dim">{s.ajuda}</p>
          {d.conexao.numero && (
            <p className="cmd-dim">
              Número ligado: <b>{d.conexao.numero}</b>
              {d.conexao.nome ? ` · ${d.conexao.nome}` : ""}
              {d.conexao.qualidade ? ` · qualidade ${d.conexao.qualidade}` : ""}
            </p>
          )}
          <ul className="cmd-lista">
            <li>Último webhook: <b>{quando(d.agente.ultimoWebhookEm)}</b></li>
            <li>Última leitura do agente: <b>{quando(d.agente.ultimaAnaliseEm)}</b></li>
            <li>Conversas na fila: <b>{d.fila}</b></li>
            <li>Conversas analisadas: <b>{d.agente.analisadas}</b></li>
            {!!d.agente.falhas && <li>Falhas na última rodada: <b>{d.agente.falhas}</b></li>}
          </ul>

          {/* Tiro único: a Meta só aceita o pedido uma vez, até 24h depois de conectar. */}
          {d.conexao.ok && !d.historico?.pedidaEm && (
            <div className="cmd-lista" style={{ marginTop: 10 }}>
              <p className="cmd-dim">
                Trazer as conversas antigas do celular: até 180 dias e a agenda de contatos.
                A Meta aceita esse pedido <b>uma única vez</b>, e só até 24h depois de o número
                ser conectado.
              </p>
              <button
                className="cmd-cancelar"
                style={{ marginTop: 8 }}
                disabled={lendo || importando}
                onClick={onImportar}
              >
                {importando ? <Loader size={13} /> : <RefreshCw size={13} />} Trazer conversas antigas
              </button>
            </div>
          )}

          {/* Só aparece durante e depois da importação do histórico da coexistência. */}
          {(!!d.historico?.em || !!d.historico?.pedidaEm) && (
            <ul className="cmd-lista" style={{ marginTop: 10 }}>
              {d.historico.erro ? (
                <li className="cmd-dim">
                  Histórico antigo não veio: <b>{d.historico.erro}</b>
                </li>
              ) : !d.historico.em ? (
                <li className="cmd-dim">
                  Conversas antigas pedidas à Meta. Elas chegam em lotes, pode levar alguns
                  minutos.
                </li>
              ) : (
                <>
                  <li>
                    Histórico antigo:{" "}
                    <b className={d.historico.porcento >= 100 ? "cmd-ok" : undefined}>
                      {d.historico.porcento}%</b>
                    {d.historico.porcento < 100 ? " — ainda chegando" : " — completo"}
                  </li>
                  <li>Conversas antigas guardadas: <b>{d.historico.mensagens}</b></li>
                </>
              )}
            </ul>
          )}
          <div className="cmd-topo-btns" style={{ marginTop: 12 }}>
            <button className="cmd-cancelar" onClick={onAtualizar} disabled={lendo}>
              {lendo ? <Loader size={13} /> : <RefreshCw size={13} />} Atualizar
            </button>
            {!!d.fila && (
              <button className="cmd-cancelar" onClick={onSincronizar} disabled={lendo}>
                <RefreshCw size={13} /> Ler as {d.fila} agora
              </button>
            )}
          </div>
        </Caixa>

        <Caixa icon={<Eye size={14} />} titulo="ESPERANDO SUA CONFERÊNCIA" alerta={!!d.revisoes.length}>
          {!d.revisoes.length && <p className="cmd-ok">Nada pendente.</p>}
          {!!d.revisoes.length && (
            <>
              <p className="cmd-dim">
                O agente não move etapa que envolve dinheiro, agenda ou conclusão de serviço.
                Ele deixa a sugestão aqui com o trecho da conversa que a justifica.
              </p>
              <ul className="cmd-lista cmd-rola">
                {d.revisoes.map((r) => (
                  <li key={r.id}>
                    <b>{r.cliente}</b>
                    <span className="cmd-dim"> · {MOTIVO[r.motivo] || r.motivo}</span>
                    <span className="cmd-dim" style={{ width: "100%" }}>{r.detalhe}</span>
                    {r.prova && (
                      <span className="cmd-dim" style={{ width: "100%", fontStyle: "italic" }}>“{r.prova}”</span>
                    )}
                    <span style={{ display: "flex", gap: 8, width: "100%" }}>
                      {onAbrirCliente && (
                        <button className="cmd-cancelar" onClick={() => onAbrirCliente(r.clienteId)}>Abrir ficha</button>
                      )}
                      <button className="cmd-cancelar" onClick={() => onResolverRevisao(r)}>
                        <Check size={13} /> Conferi
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Caixa>

        <Caixa icon={<Clock size={14} />} titulo="O QUE ESTÁ PARADO" alerta={!!d.aguardandoResposta}>
          <ul className="cmd-lista">
            <li>Orçamento enviado, sem resposta: <b>{d.aguardandoResposta}</b></li>
            <li>Orçamento para montar: <b>{d.orcamentoPendente}</b></li>
            <li>Em negociação: <b>{d.emNegociacao}</b></li>
            <li>Urgentes ou garantia: <b>{d.urgentes}</b></li>
          </ul>
          <p className="cmd-dim" style={{ marginTop: 10 }}>
            Os nomes aparecem na aba CRM / CLIENTES, com a etapa que o agente marcou.
          </p>
        </Caixa>

        <Caixa icon={<FileText size={14} />} titulo="RELATÓRIO DA MANHÃ (8H)">
          {!rel && <p className="cmd-dim">O primeiro relatório sai amanhã às 8h.</p>}
          {rel && (
            <>
              <p className="cmd-dim">Gerado em <b>{rel.id}</b>.</p>
              <ul className="cmd-lista">
                {(rel.recomendacoes || []).map((t, i) => <li key={i}>{t}</li>)}
              </ul>
              <button className="cmd-cancelar" style={{ marginTop: 10 }} onClick={() => setRelatorioAberto((v) => !v)}>
                {relatorioAberto ? "Fechar detalhe" : "Ver o relatório inteiro"}
              </button>
              {relatorioAberto && (
                <ul className="cmd-lista cmd-rola" style={{ marginTop: 10 }}>
                  {[
                    ["Novos clientes", rel.novosClientes],
                    ["Pedidos de orçamento", rel.solicitacoesDeOrcamento],
                    ["Precisam de retorno", rel.precisamRetorno],
                    ["Urgentes / garantia", rel.urgentes],
                    ["Visitas", rel.visitas],
                    ["Risco de perder", rel.possiveisPerdas],
                  ].map(([titulo, lista]) => (
                    <li key={titulo} style={{ display: "block" }}>
                      <b>{titulo}: {(lista || []).length}</b>
                      {(lista || []).slice(0, 8).map((c) => (
                        <span key={c.id} className="cmd-dim" style={{ display: "block" }}>
                          {c.nome} — {c.etapa}
                          {c.diasParado !== null && c.diasParado >= 2 ? ` · ${c.diasParado} dia(s) parado` : ""}
                        </span>
                      ))}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </Caixa>

        <Caixa icon={<AlertTriangle size={14} />} titulo="O QUE O AGENTE NÃO FAZ">
          <ul className="cmd-lista">
            <li>Não manda mensagem para cliente. Nunca. Não existe envio no código.</li>
            <li>Não aprova orçamento, não mexe em valor, não dá desconto.</li>
            <li>Não confirma pagamento e não lança nada no caixa.</li>
            <li>Não apaga conversa nem cliente.</li>
            <li>Não inventa: campo sem informação na conversa fica vazio.</li>
            <li>Etapa que mexe em dinheiro ou agenda vira sugestão, não mudança.</li>
          </ul>
          <p className="cmd-dim" style={{ marginTop: 10 }}>
            Cada ficha guarda o histórico do que o agente mudou e o trecho da conversa que
            justificou — em <b>Alterações do agente</b>, dentro do cliente.
          </p>
        </Caixa>
      </div>
    </>
  );
}
