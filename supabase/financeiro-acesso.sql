-- Vigiar — acesso ao módulo financeiro (controle REAL no banco, não só na tela)
-- Rode em: Supabase Dashboard > SQL Editor > New query > Run
-- Pode rodar mais de uma vez. NÃO apaga nada.
--
-- POR QUE ISTO EXISTE
-- A regra atual de orc_registros é "qualquer login da empresa vê tudo"
-- (auth.uid() is not null). Isso é o que faz o técnico receber a agenda — e está certo
-- para orçamento, OS e cliente. Mas significa que QUALQUER funcionária logada consegue
-- ler qualquer linha da tabela, inclusive direto do navegador, sem passar pela tela.
-- Para o financeiro isso não serve: faturamento, lucro, margem, dívida com fornecedor e
-- contas a receber dos outros clientes não podem ficar ao alcance de quem não é dono.
--
-- O QUE MUDA
-- 1) Nasce a tabela fin_acesso: diz, no banco, quem é dono.
-- 2) As coleções financeiras (fin_*, bling_*) passam a ser legíveis e graváveis SÓ por
--    quem está em fin_acesso como dono.
-- 3) Todo o resto de orc_registros continua exatamente como está hoje.
--
-- A funcionária continua lançando despesa pelo Tron Financeiro: o lançamento dela não
-- passa pelo navegador dela, passa pelo servidor, que grava com a chave de serviço.

-- ---------------------------------------------------------------------------
-- 0) cópia de segurança antes de mexer em regra de acesso
-- ---------------------------------------------------------------------------
create table if not exists orc_registros_backup_financeiro as
  select * from orc_registros;

-- O backup é uma cópia de TUDO. Sem RLS ele ficaria legível pela chave pública do app —
-- o contrário do que este arquivo existe para fazer. Com RLS ligada e nenhuma política,
-- só o SQL Editor e o servidor (chave de serviço) alcançam. É o que um backup deve ser.
alter table orc_registros_backup_financeiro enable row level security;

-- ---------------------------------------------------------------------------
-- 1) quem é dono — a fonte da verdade fica no banco
-- ---------------------------------------------------------------------------
create table if not exists fin_acesso (
  user_id uuid primary key references auth.users(id) on delete cascade,
  papel text not null default 'dono' check (papel in ('dono')),
  criado_em timestamptz not null default now()
);

alter table fin_acesso enable row level security;

-- Cada um só enxerga a própria linha: ninguém descobre quem mais é dono.
drop policy if exists "select proprio - fin_acesso" on fin_acesso;
create policy "select proprio - fin_acesso" on fin_acesso
  for select using (auth.uid() = user_id);
-- Sem insert/update/delete pelo app: entrar nesta tabela é ato manual seu, aqui no SQL.

-- Função de apoio. SECURITY DEFINER para a política conseguir ler fin_acesso
-- sem esbarrar na própria RLS dela.
create or replace function public.fin_eh_dono()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.fin_acesso
    where user_id = auth.uid() and papel = 'dono'
  );
$$;

revoke all on function public.fin_eh_dono() from public;
grant execute on function public.fin_eh_dono() to authenticated;

-- Quais coleções são financeiras. Centralizado aqui para a regra não repetir texto.
create or replace function public.fin_colecao_restrita(colecao text)
returns boolean
language sql
immutable
as $$
  select colecao like 'fin\_%' or colecao like 'bling\_%'
      or colecao in ('config_financeiro', 'fin_auditoria');
$$;

-- ---------------------------------------------------------------------------
-- 2) ADICIONE VOCÊ MESMO O SEU USUÁRIO COMO DONO
-- ---------------------------------------------------------------------------
-- Este é o e-mail com que você entra no app. É o mesmo que o código já trata como dono
-- (TRON_DONOS e o ehDono do App.jsx caem nele quando não há dono em config/equipe).
-- Se o e-mail estiver errado, nada acontece (0 linhas) e o financeiro fica vazio.
insert into fin_acesso (user_id, papel)
select id, 'dono' from auth.users
where lower(email) = lower('acesso@vigiar.app')
on conflict (user_id) do nothing;

-- ---------------------------------------------------------------------------
-- 3) as regras de orc_registros, agora com a exceção do financeiro
-- ---------------------------------------------------------------------------
drop policy if exists "select equipe - orc_registros" on orc_registros;
drop policy if exists "insert equipe - orc_registros" on orc_registros;
drop policy if exists "update equipe - orc_registros" on orc_registros;

create policy "select equipe - orc_registros" on orc_registros
  for select using (
    auth.uid() is not null
    and (not public.fin_colecao_restrita(colecao) or public.fin_eh_dono())
  );

create policy "insert equipe - orc_registros" on orc_registros
  for insert with check (
    auth.uid() is not null
    and (not public.fin_colecao_restrita(colecao) or public.fin_eh_dono())
  );

create policy "update equipe - orc_registros" on orc_registros
  for update using (
    auth.uid() is not null
    and (not public.fin_colecao_restrita(colecao) or public.fin_eh_dono())
  ) with check (
    auth.uid() is not null
    and (not public.fin_colecao_restrita(colecao) or public.fin_eh_dono())
  );

-- Continua sem política de DELETE: ninguém apaga linha de verdade, nem por engano.

-- ---------------------------------------------------------------------------
-- 4) conferência
-- ---------------------------------------------------------------------------
-- (a) deve listar 3 políticas
select policyname, cmd from pg_policies where tablename = 'orc_registros' order by cmd;

-- (b) deve mostrar 1 linha com o seu e-mail — se vier vazio, o e-mail do passo 2 está errado
select u.email, a.papel, a.criado_em
from fin_acesso a join auth.users u on u.id = a.user_id;

-- (c) deve responder true quando VOCÊ roda, logado como dono
select public.fin_eh_dono() as sou_dono;

-- (d) quantas linhas o backup guardou
select (select count(*) from orc_registros_backup_financeiro) as linhas_no_backup,
       (select count(*) from orc_registros) as linhas_agora;
