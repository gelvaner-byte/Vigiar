// Rotina da madrugada — 06:00 UTC, que é 03:00 em Brasília.
//
// Faz duas coisas, nesta ordem:
//   1) acorda o Supabase (o plano gratuito hiberna o projeto sem uso);
//   2) sincroniza a Bling: pedidos, produtos, estoque, contas a pagar e a receber.
//
// Roda no servidor da Vercel. O computador do Gelvan pode estar desligado, o navegador
// fechado e ninguém logado: a rotina não depende de nada disso.
//
// Por que a sincronização mora aqui e não num agendador próprio: o plano Hobby da Vercel
// só permite dois horários marcados, e os dois já estão em uso (esta rotina e o relatório
// das 8h). Então a Bling entra de carona nesta, de madrugada, quando a loja está fechada.
import { auth, donoDoSistema } from './prospect/_lib.js'
import { sincronizar } from './_bling_sync.js'
import { configurado as blingConfigurado, lerEstado } from './_bling.js'

// Só a Vercel dispara isto. Com CRON_SECRET configurado, exige o segredo.
function autorizado(req) {
  const segredo = process.env.CRON_SECRET
  if (segredo && (req.headers.authorization || '') === `Bearer ${segredo}`) return true
  const daVercel = req.headers['x-vercel-cron'] || /vercel-cron/i.test(req.headers['user-agent'] || '')
  return !segredo && !!daVercel
}

export default async function handler(req, res) {
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_ANON_KEY

  if (!url || !key) {
    res.status(500).json({ ok: false, error: 'Supabase env vars not configured on Vercel' })
    return
  }

  const saida = { ts: new Date().toISOString(), supabase: null, bling: null }

  // 1) acordar o banco
  try {
    const response = await fetch(`${url}/rest/v1/estoque?select=id&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    })
    saida.supabase = { ok: response.ok, status: response.status }
  } catch (error) {
    saida.supabase = { ok: false, error: String(error) }
  }

  // 2) Bling — só quando a rotina veio mesmo da Vercel e a integração está ligada.
  //    Sem essa conferência, qualquer um poderia disparar a sincronização de fora.
  if (!autorizado(req)) {
    return res.status(200).json({ ...saida, bling: { pulado: 'chamada fora do agendador' } })
  }
  if (!blingConfigurado()) {
    return res.status(200).json({ ...saida, bling: { pulado: 'faltam BLING_CLIENT_ID e BLING_CLIENT_SECRET' } })
  }

  try {
    const cab = auth()
    const uid = await donoDoSistema(cab)
    const estado = await lerEstado(cab)
    if (!estado.refreshToken || estado.desconectadoEm) {
      saida.bling = { pulado: 'Bling ainda não conectada no painel Financeiro' }
    } else {
      const r = await sincronizar({ cab, uid, motivo: 'rotina da madrugada' })
      saida.bling = {
        ok: r.ok, pedidos: r.pedidos, produtos: r.produtos,
        contasReceber: r.contasReceber, contasPagar: r.contasPagar,
        pendentesClassificacao: r.pendentesClassificacao,
        incompleta: r.incompleta, requisicoes: r.requisicoes,
        erro: r.erros[0] || null,
      }
    }
  } catch (error) {
    saida.bling = { ok: false, error: String(error.message || error) }
  }

  return res.status(200).json(saida)
}
