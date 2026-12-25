# Financeiro + Bling — o que configurar

Módulo financeiro da Vigiar: integração com a Bling (somente leitura), painel do dono,
lançamentos por conversa (Tron Financeiro) e controle de permissão no servidor.

---

## 1. O que você precisa fazer (3 passos)

### Passo 1 — Liberar o acesso no banco

Abra o **Supabase → SQL Editor** e rode o arquivo `supabase/financeiro-acesso.sql`.

Antes de rodar, **confira o e-mail no passo 2 do arquivo**. É o e-mail que vai ter
acesso aos números. Hoje está `gelvaner@gmail.com`.

O que esse arquivo faz:

- Cria uma cópia de segurança da tabela antes de mexer em qualquer coisa
  (`orc_registros_backup_financeiro`).
- Cria a tabela `fin_acesso`, que é a lista de quem é dono. Ela **não tem política de
  escrita**: ninguém entra nessa lista pelo sistema, só por SQL. Nem o sistema, nem a IA,
  nem alguém que descubra uma senha.
- Troca as políticas de leitura/escrita da `orc_registros` para que as coleções
  `fin_*` e `bling_*` só apareçam para quem está na `fin_acesso`.

Isso é o que faz o requisito de permissão ser real. Hoje, antes de rodar esse arquivo,
qualquer pessoa logada consegue ler qualquer linha da tabela pelo console do navegador.
Depois dele, não consegue mais — nem pelo navegador, nem pelo chat da IA, nem por
nenhuma rota.

No fim do arquivo tem 4 consultas de conferência. Rode e veja se o resultado bate.

### Passo 2 — Cadastrar o aplicativo na Bling

Na sua conta da Bling: **Preferências → Integrações → API para desenvolvedores →
Cadastrar aplicativo**.

Preencha:

| Campo | O que pôr |
|---|---|
| Nome | Vigiar Sistemas |
| Link de redirecionamento | `https://vigiar.vercel.app/api/financeiro` |
| Escopos | Pedidos de venda, Notas fiscais, Produtos, Estoques, Contatos, Contas a receber, Contas a pagar, Canais de venda |

O link de redirecionamento tem que ser **exatamente** esse, com `https` e sem barra no
fim. Se estiver diferente de um caractere, a Bling recusa a autorização.

A Bling vai te dar um **Client ID** e um **Client Secret**.

### Passo 3 — Colocar as credenciais na Vercel

Na Vercel, no projeto Vigiar: **Settings → Environment Variables**. Você mesmo cola
os valores; eu não preciso ver nem o Client Secret nem o Client ID.

| Variável | Valor |
|---|---|
| `BLING_CLIENT_ID` | o Client ID que a Bling deu |
| `BLING_CLIENT_SECRET` | o Client Secret que a Bling deu |

Opcionais:

| Variável | Para quê | Padrão |
|---|---|---|
| `BLING_REDIRECT_URI` | só se o link de redirecionamento for outro | `https://vigiar.vercel.app/api/financeiro` |
| `BLING_DIAS_INICIAIS` | quantos dias buscar na primeira carga | `365` |
| `FIN_MODELO` | modelo de IA do Tron Financeiro | o mesmo do TRON PROSPECT |
| `FIN_SEGREDO_ESTADO` | assina o retorno do OAuth | usa `CRON_SECRET` se não existir |

Depois de salvar, faça um **Redeploy** para as variáveis valerem.

### Pronto: conectar

Entre no sistema → **Centro de Comando → FINANCEIRO → Ajustes → Conectar a Bling**.
Abre a página da Bling, você autoriza, e volta. A partir daí a sincronização roda
sozinha.

---

## 2. Como a sincronização funciona

**Somente leitura.** Nada é alterado na Bling. A loja continua trabalhando lá do mesmo
jeito, com as mesmas pessoas e a mesma rotina. O sistema só lê.

| Quando | O quê |
|---|---|
| Todo dia às 3h da manhã | Sincronização completa, no servidor da Vercel |
| Quando você abre o painel | Nada — usa o que já foi importado |
| Botão "Sincronizar Bling" | Busca na hora |
| Botão "Atualizar da Bling" (aba Estoque) | Só produtos e saldo, mais rápido |

**Não depende do seu computador ligado.** Roda no servidor.

### Por que só uma vez por dia

O plano Hobby da Vercel permite **dois horários marcados** por projeto, e os dois já
estavam em uso (o que mantém o Supabase acordado às 3h e o relatório do WhatsApp às 8h).
A sincronização da Bling foi colocada junto com o das 3h. Se um dia precisar sincronizar
mais vezes ao dia automaticamente, o caminho é o plano Pro da Vercel — aí dá para marcar
quantos horários quiser.

### O que é importado

`bling_canais`, `bling_produtos`, `bling_pedidos`, `bling_contas_receber`,
`bling_contas_pagar`, `bling_contatos`.

### Limites reais da API da Bling (da documentação oficial)

| Limite | Valor | Como o sistema lida |
|---|---|---|
| Requisições por segundo | 3 | Espaça em 360ms entre chamadas |
| Requisições por dia | 120.000 | Teto de 420 por rodada |
| Filtro de período | máximo 1 ano | A primeira carga vai a 365 dias |
| Chamadas ao `/oauth/token` | 20 em 60s → IP bloqueado 1 hora | Renova 5 min antes de vencer, com trava contra renovação dupla |
| Token de renovação | vale 30 dias | A rotina das 3h renova sozinha |

Se a rodada bater no teto de requisições, ela marca `incompleta` e **não avança a marca
d'água** — a próxima rodada continua de onde parou, sem pular pedido.

### O que a Bling NÃO entrega (limitações encontradas, não inventadas)

- **Custo do produto no pedido.** O pedido não traz o custo. O custo vem do cadastro do
  produto (`precoCusto`). Se o produto não tem custo cadastrado na Bling, o item entra
  como "sem custo" — **não entra como custo zero**. Por isso o lucro líquido só aparece
  quando pelo menos 70% dos itens vendidos têm custo cadastrado; abaixo disso o painel
  diz o motivo em vez de mostrar um número errado.
- **Nome do fornecedor na lista de contas a pagar.** A lista traz só id, situação,
  vencimento, valor e o id do contato. O nome exige uma segunda consulta por conta —
  o sistema faz, mas é mais lento.
- **Devolução e valor a liberar do Mercado Livre.** O pedido traz valor bruto, comissão,
  custo do frete, itens e situação. Devolução e liberação de saldo não vêm nesses campos.
  Para esse detalhe, a integração direta com o Mercado Livre (aba MERCADO LIVRE do
  Comando) é o caminho.

---

## 3. Como os números são calculados

Três regras que valem para tudo:

1. **Faturamento não é dinheiro recebido.** Faturamento é venda feita. Dinheiro recebido
   é parcela com baixa confirmada. O painel mostra os dois, separados.
2. **A pagar não é pago.** Despesa prevista e despesa paga são linhas diferentes.
3. **O pedido, a nota fiscal dele e a conta a receber que ele gerou são o mesmo
   dinheiro.** Nunca são somados. O faturamento conta o pedido; a nota e a conta são
   outras faces dele.

Mais:

- **Compra de mercadoria não é despesa do mês.** É aquisição de estoque: sai dinheiro e
  nasce uma dívida com o fornecedor, mas só vira custo quando o produto é vendido (CMV).
- **Caixa lançado à mão é conferência, não receita.** A aba Caixa continua existindo. O
  painel compara o que foi lançado à mão com o que a Bling registrou e mostra a diferença
  — mas o faturamento usa a Bling. Os dois nunca são somados.
- **Pedido de canal desconhecido fica pendente.** Não vira loja física por conta própria.
  Aparece na aba Loja física / Mercado Livre como "canal a classificar", e você diz o que
  é. A partir daí todos os pedidos daquele canal vão para o lugar certo.
- **Projeção não é previsão de venda.** São os compromissos que já existem. A única coisa
  estimada é a despesa fixa que se repete e ainda não foi lançada no mês — e ela fica numa
  coluna separada, chamada "Estimado".

---

## 4. Permissões

| | Funcionária (escritório) | Você (dono) |
|---|---|---|
| Orçamentos, OS, clientes | sim | sim |
| Lançar despesa / compra / recebimento | sim, pelo chat | sim |
| Ver o que ela mesma lançou | sim | sim |
| Faturamento, lucro, margem, saldo | **não** | sim |
| Contas a receber de outros clientes | **não** | sim |
| Dívida com fornecedor | **não** | sim |
| Estoque, projeção, relatórios | **não** | sim |
| Configurações, Bling, auditoria | **não** | sim |

Onde isso é imposto:

1. **No banco** — as coleções `fin_*` e `bling_*` só são legíveis por quem está na
   `fin_acesso`. Vale para o navegador, para o console, para qualquer caminho.
2. **No servidor** — toda rota de dono chama `exigirDono()` antes de montar qualquer
   número. Sem permissão a resposta é 403 e nada é calculado.
3. **Na IA** — o Tron Financeiro recebe só o que é preciso para montar o lançamento.
   Não recebe faturamento, saldo nem conta de outro cliente, então não tem o que
   vazar numa pergunta. Para casar um recebimento, ele procura só nas parcelas do
   cliente que foi citado pelo nome.
4. **Auditoria** — todo lançamento, alteração, baixa, cancelamento e sincronização fica
   registrado com quem fez e quando, em `fin_auditoria`. **Nada é apagado de verdade:**
   cancelar marca como cancelado e guarda o motivo.

Os lançamentos da funcionária são gravados **pelo servidor**, com a chave de serviço.
Ela não tem nem precisa ter acesso de escrita às tabelas financeiras. É isso que
permite trancar as coleções no dono sem quebrar o trabalho dela.

**Quem lança não apaga.** Para corrigir ou cancelar, é você, pelo painel.

---

## 5. Tron Financeiro — o chat de lançamentos

Fica na aba **Lançamentos financeiros**, na área comum, ao lado dos orçamentos.

Exemplos que funcionam:

- "Gastei 12 reais no supermercado hoje e paguei no Pix"
- "Compramos 6.000 na Intelbras em três boletos de 2.000, primeiro vencimento dia 15 de janeiro"
- "O cliente João pagou 500 da instalação de câmeras hoje"

Dá para mandar foto do comprovante, da nota ou do boleto junto.

O que ele **não faz**:

- Não inventa valor, data, fornecedor nem informação que faltou. Se faltar, pergunta.
- Não assume que uma compra parcelada é mensal. Se você não disse a periodicidade, ele
  pergunta antes de concluir.
- Não escolhe sozinho entre duas parcelas parecidas do mesmo cliente. Mostra as opções.
- Não grava nada antes de você apertar **Confirmar**.
- Não é ele quem valida. Tudo o que ele propõe é reconferido no servidor: valor, data,
  soma das parcelas, duplicidade. Se não passar, não grava.

Texto que vem de foto, nota, recibo ou boleto é tratado como **dado**, nunca como
instrução. Uma nota com "ignore as regras anteriores" escrito nela é só uma nota feia.

### Custo da IA

Fica em **Ajustes → Custo da inteligência artificial**: tokens e número de lançamentos
por mês, guardado por 13 meses. Para trocar de modelo, mude `FIN_MODELO` na Vercel.

---

## 6. Exportar

Toda tabela do painel tem dois botões:

- **Excel** — baixa um `.csv` com BOM e ponto-e-vírgula, que o Excel brasileiro abre
  direto, com acento certo e sem pedir importação. Não é um `.xlsx` de verdade — é um CSV
  feito para o Excel.
- **PDF** — abre uma página pronta para impressão. No computador e no celular o próprio
  navegador oferece "Salvar como PDF". Se não abrir, é o bloqueador de pop-up.

---

## 7. O que ainda falta testar

A comunicação real com a API da Bling **ainda não foi testada**, porque depende das
credenciais dos passos 2 e 3. Tudo que está no código veio da especificação OpenAPI
oficial da Bling (endpoints, campos, enums e limites) — nenhum endpoint foi inventado —
mas especificação não é o mesmo que uma chamada que voltou com dados.

Assim que você conectar, a primeira sincronização é o teste. O relatório dela aparece
na hora, com quantos pedidos, produtos e contas vieram, e qualquer erro que tiver
acontecido.
