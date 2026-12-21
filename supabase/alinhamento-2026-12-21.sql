-- ALINHAMENTO 2026-12-21: banco era variante; derruba views/funcoes/triggers
-- conflitantes e reaplica o schema oficial (dados preservados).
drop view if exists public.produtos_garcom cascade;
drop view if exists public.comanda_itens_garcom cascade;
drop function if exists public.adicionar_item(uuid, uuid, integer, text) cascade;
drop function if exists public.cancelar_item(uuid) cascade;
drop function if exists public.fechar_conta(uuid, text, boolean, numeric) cascade;
drop function if exists public.fechar_conta(uuid, boolean, numeric, text) cascade;
drop function if exists public.registrar_auditoria(text, text, text, jsonb) cascade;
drop function if exists public.eh_dono() cascade;
drop function if exists public.eh_equipe() cascade;
drop function if exists public.papel_atual() cascade;
drop function if exists public.abrir_mesa(uuid, text) cascade;
drop function if exists public.ajustar_estoque(uuid, integer, text) cascade;
drop function if exists public.transferir_mesa(uuid, uuid) cascade;
drop trigger if exists produtos_atualizado_em on public.produtos;
drop trigger if exists mesas_atualizado_em on public.mesas;
drop trigger if exists fechamentos_atualizado_em on public.fechamentos;
drop trigger if exists comanda_itens_toca_mesa on public.comanda_itens;
drop trigger if exists ao_criar_usuario on auth.users;

-- ============================================================
-- BOTECO DO BAIRRO — backend Supabase (schema + segurança)
-- ------------------------------------------------------------
-- Como aplicar: Supabase Dashboard > SQL Editor > cole tudo > Run.
-- Seguro rodar de novo: tabelas com IF NOT EXISTS, policies e
-- funções recriadas, seeds com ON CONFLICT / WHERE NOT EXISTS.
--
-- Papéis:
--   dono   -> acesso total (custo, margem, lucro, despesas, caixa,
--             histórico, fechamento, desconto, cancelamento, usuários)
--   garcom -> mesas/comandas: vê mesas e itens, adiciona item via RPC,
--             vê produtos SEM custo (view produtos_garcom).
--             NÃO fecha conta, NÃO cancela, NÃO dá desconto e NÃO tem
--             acesso a vendas/despesas/caixa/fechamentos/auditoria.
--
-- A proteção é no servidor (RLS + RPC security definer), não na tela:
-- mesmo chamando a API direto, o garçom não lê custo nem financeiro.
-- ============================================================

create extension if not exists pgcrypto;

-- ============================================================
-- 1. TABELAS
-- ============================================================

create table if not exists public.perfis (
    id         uuid primary key references auth.users (id) on delete cascade,
    nome       text not null default '',
    papel      text not null default 'garcom' check (papel in ('dono', 'garcom')),
    ativo      boolean not null default true,
    criado_em  timestamptz not null default now()
);

create table if not exists public.produtos (
    id                 uuid primary key default gen_random_uuid(),
    nome               text not null check (length(trim(nome)) > 0),
    custo              numeric(12,2) not null default 0 check (custo >= 0),
    preco_varejo       numeric(12,2) not null default 0 check (preco_varejo >= 0),
    preco_atacado      numeric(12,2) not null default 0 check (preco_atacado >= 0),
    un_por_fardo       integer not null default 1 check (un_por_fardo >= 1),
    estoque_un         integer not null default 0 check (estoque_un >= 0),
    estoque_min_caixas integer not null default 2 check (estoque_min_caixas >= 0),
    ativo              boolean not null default true,
    criado_em          timestamptz not null default now(),
    atualizado_em      timestamptz not null default now()
);
create unique index if not exists produtos_nome_unico
    on public.produtos (lower(trim(nome))) where ativo;

create table if not exists public.mesas (
    id            uuid primary key default gen_random_uuid(),
    numero        integer not null unique check (numero >= 1),
    cliente       text not null default '',
    status        text not null default 'livre' check (status in ('livre', 'ocupada')),
    aberta_em     timestamptz,
    atualizado_em timestamptz not null default now()
);

create table if not exists public.comanda_itens (
    id            uuid primary key default gen_random_uuid(),
    mesa_id       uuid not null references public.mesas (id) on delete cascade,
    produto_id    uuid not null references public.produtos (id) on delete restrict,
    qtd           integer not null check (qtd >= 1),
    preco_unit    numeric(12,2) not null check (preco_unit >= 0),
    custo_unit    numeric(12,2) not null default 0 check (custo_unit >= 0),
    tipo          text not null default 'varejo' check (tipo in ('varejo', 'atacado')),
    criado_por    uuid references auth.users (id),
    criado_em     timestamptz not null default now(),
    cancelado_em  timestamptz,
    cancelado_por uuid references auth.users (id)
);
create index if not exists comanda_itens_mesa_idx
    on public.comanda_itens (mesa_id) where cancelado_em is null;

create table if not exists public.vendas (
    id           uuid primary key default gen_random_uuid(),
    mesa_numero  integer not null,
    cliente      text not null default '',
    subtotal     numeric(12,2) not null check (subtotal >= 0),
    taxa         numeric(12,2) not null default 0 check (taxa >= 0),
    desconto     numeric(12,2) not null default 0 check (desconto >= 0),
    total        numeric(12,2) not null check (total >= 0),
    pagamento    text not null check (pagamento in
                     ('Dinheiro', 'Pix', 'Cartão de crédito', 'Cartão de débito', 'Fiado')),
    fechada_por  uuid references auth.users (id),
    criado_em    timestamptz not null default now()
);
create index if not exists vendas_criado_em_idx on public.vendas (criado_em desc);

create table if not exists public.venda_itens (
    id         uuid primary key default gen_random_uuid(),
    venda_id   uuid not null references public.vendas (id) on delete cascade,
    produto_id uuid references public.produtos (id) on delete set null,
    nome       text not null,
    qtd        integer not null check (qtd >= 1),
    preco_unit numeric(12,2) not null check (preco_unit >= 0),
    custo_unit numeric(12,2) not null default 0 check (custo_unit >= 0),
    tipo       text not null default 'varejo' check (tipo in ('varejo', 'atacado'))
);
create index if not exists venda_itens_venda_idx on public.venda_itens (venda_id);

create table if not exists public.despesas (
    id         uuid primary key default gen_random_uuid(),
    data       date not null default current_date,
    descricao  text not null check (length(trim(descricao)) > 0),
    categoria  text not null default 'Outros' check (categoria in
                   ('Aluguel', 'Funcionário', 'Fornecedor', 'Luz/Água', 'Outros')),
    valor      numeric(12,2) not null check (valor > 0),
    criado_por uuid references auth.users (id),
    criado_em  timestamptz not null default now()
);
create index if not exists despesas_data_idx on public.despesas (data desc);

create table if not exists public.caixa_movimentos (
    id         uuid primary key default gen_random_uuid(),
    data       date not null default current_date,
    tipo       text not null check (tipo in
                   ('suprimento', 'sangria', 'retirada', 'outra_entrada', 'outra_saida')),
    descricao  text not null default '',
    valor      numeric(12,2) not null check (valor > 0),
    criado_por uuid references auth.users (id),
    criado_em  timestamptz not null default now()
);
create index if not exists caixa_movimentos_data_idx on public.caixa_movimentos (data desc);

create table if not exists public.fechamentos (
    id                uuid primary key default gen_random_uuid(),
    data              date not null unique,
    esperado_dinheiro numeric(12,2) not null default 0,
    contado           numeric(12,2) not null default 0 check (contado >= 0),
    diferenca         numeric(12,2) not null default 0,
    por_pagamento     jsonb not null default '{}'::jsonb,
    foto_estoque      jsonb not null default '[]'::jsonb,
    fechado_por       uuid references auth.users (id),
    criado_em         timestamptz not null default now(),
    atualizado_em     timestamptz not null default now()
);

create table if not exists public.auditoria (
    id          bigint generated always as identity primary key,
    usuario_id  uuid references auth.users (id),
    acao        text not null,
    entidade    text not null,
    entidade_id text,
    detalhes    jsonb not null default '{}'::jsonb,
    criado_em   timestamptz not null default now()
);
create index if not exists auditoria_criado_em_idx on public.auditoria (criado_em desc);

-- ============================================================
-- 2. FUNÇÕES DE APOIO (papel do usuário logado)
-- security definer: leem perfis sem cair na RLS da própria tabela.
-- ============================================================

create or replace function public.meu_papel()
returns text
language sql
stable
security definer
set search_path = public
as $$
    select papel from public.perfis
    where id = auth.uid() and ativo
$$;

create or replace function public.eh_dono()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select coalesce(public.meu_papel() = 'dono', false)
$$;

create or replace function public.usuario_ativo()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select exists (select 1 from public.perfis where id = auth.uid() and ativo)
$$;

-- Auditoria: só as RPCs (security definer) escrevem; usuário comum
-- não tem EXECUTE, então não consegue forjar registro.
create or replace function public.registrar_auditoria(
    p_acao text, p_entidade text, p_entidade_id text, p_detalhes jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = public
as $$
    insert into public.auditoria (usuario_id, acao, entidade, entidade_id, detalhes)
    values (auth.uid(), p_acao, p_entidade, p_entidade_id, coalesce(p_detalhes, '{}'::jsonb))
$$;
revoke all on function public.registrar_auditoria(text, text, text, jsonb) from public, anon, authenticated;

-- atualizado_em automático
create or replace function public.tocar_atualizado_em()
returns trigger
language plpgsql
as $$
begin
    new.atualizado_em := now();
    return new;
end;
$$;

drop trigger if exists produtos_atualizado_em on public.produtos;
create trigger produtos_atualizado_em before update on public.produtos
    for each row execute function public.tocar_atualizado_em();

drop trigger if exists mesas_atualizado_em on public.mesas;
create trigger mesas_atualizado_em before update on public.mesas
    for each row execute function public.tocar_atualizado_em();

drop trigger if exists fechamentos_atualizado_em on public.fechamentos;
create trigger fechamentos_atualizado_em before update on public.fechamentos
    for each row execute function public.tocar_atualizado_em();

-- Perfil automático ao criar usuário no Auth: nasce GARÇOM.
-- Dono promove depois (ver README). Nunca nasce dono sozinho.
create or replace function public.criar_perfil_novo_usuario()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    insert into public.perfis (id, nome, papel)
    values (
        new.id,
        coalesce(new.raw_user_meta_data ->> 'nome', split_part(new.email, '@', 1), ''),
        'garcom'
    )
    on conflict (id) do nothing;
    return new;
end;
$$;

drop trigger if exists ao_criar_usuario on auth.users;
create trigger ao_criar_usuario
    after insert on auth.users
    for each row execute function public.criar_perfil_novo_usuario();

-- ============================================================
-- 3. VIEW DO GARÇOM (produtos SEM custo/margem)
-- O garçom NÃO tem SELECT na tabela produtos (ver RLS abaixo);
-- ele lê só esta view. A view roda com direito do dono da view
-- (security_invoker = false, padrão) e filtra usuário ativo.
-- ============================================================

create or replace view public.produtos_garcom as
select
    p.id,
    p.nome,
    p.preco_varejo,
    p.preco_atacado,
    p.un_por_fardo,
    p.estoque_un,
    p.estoque_min_caixas
from public.produtos p
where p.ativo
  and exists (select 1 from public.perfis pf where pf.id = auth.uid() and pf.ativo);

-- ============================================================
-- 4. RLS — ativar em tudo e definir policies
-- ============================================================

alter table public.perfis           enable row level security;
alter table public.produtos         enable row level security;
alter table public.mesas            enable row level security;
alter table public.comanda_itens    enable row level security;
alter table public.vendas           enable row level security;
alter table public.venda_itens      enable row level security;
alter table public.despesas         enable row level security;
alter table public.caixa_movimentos enable row level security;
alter table public.fechamentos      enable row level security;
alter table public.auditoria        enable row level security;

-- Grants base: quem decide é a RLS. anon (sem login) não acessa nada.
revoke all on all tables in schema public from anon;
grant select, insert, update, delete on
    public.perfis, public.produtos, public.mesas, public.comanda_itens,
    public.vendas, public.venda_itens, public.despesas,
    public.caixa_movimentos, public.fechamentos
to authenticated;
grant select on public.auditoria to authenticated;
revoke all on public.produtos_garcom from public, anon;
grant select on public.produtos_garcom to authenticated;

-- ---- perfis: cada um vê o próprio; dono vê e gerencia todos ----
drop policy if exists perfis_select on public.perfis;
create policy perfis_select on public.perfis for select to authenticated
    using (id = auth.uid() or public.eh_dono());

drop policy if exists perfis_update_dono on public.perfis;
create policy perfis_update_dono on public.perfis for update to authenticated
    using (public.eh_dono()) with check (public.eh_dono());
-- sem policy de insert/delete: perfil nasce pelo trigger; desativar = ativo=false.

-- ---- produtos: SÓ DONO lê a tabela (tem custo). Garçom usa a view. ----
drop policy if exists produtos_dono_tudo on public.produtos;
create policy produtos_dono_tudo on public.produtos for all to authenticated
    using (public.eh_dono()) with check (public.eh_dono());

-- ---- mesas: usuário ativo lê; dono gerencia; garçom muda cliente via RPC ----
drop policy if exists mesas_select on public.mesas;
create policy mesas_select on public.mesas for select to authenticated
    using (public.usuario_ativo());

drop policy if exists mesas_dono_tudo on public.mesas;
create policy mesas_dono_tudo on public.mesas for all to authenticated
    using (public.eh_dono()) with check (public.eh_dono());

-- ---- comanda_itens: tabela SÓ DONO (tem custo_unit).
-- Garçom lê a view comanda_itens_garcom (sem custo) e escreve via RPC. ----
drop policy if exists comanda_itens_select on public.comanda_itens;
drop policy if exists comanda_itens_dono_tudo on public.comanda_itens;
create policy comanda_itens_dono_tudo on public.comanda_itens for all to authenticated
    using (public.eh_dono()) with check (public.eh_dono());

create or replace view public.comanda_itens_garcom as
select
    i.id, i.mesa_id, i.produto_id, i.qtd, i.preco_unit, i.tipo,
    i.criado_por, i.criado_em, i.cancelado_em
from public.comanda_itens i
where exists (select 1 from public.perfis pf where pf.id = auth.uid() and pf.ativo);

revoke all on public.comanda_itens_garcom from public, anon;
grant select on public.comanda_itens_garcom to authenticated;

-- Sinal de realtime pro garçom: qualquer mudança em item "toca" a mesa,
-- e o app do garçom (que assina mesas) recarrega itens/produtos das views.
create or replace function public.tocar_mesa_do_item()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
    update public.mesas set atualizado_em = now()
    where id = coalesce(new.mesa_id, old.mesa_id);
    return coalesce(new, old);
end;
$$;

drop trigger if exists comanda_itens_toca_mesa on public.comanda_itens;
create trigger comanda_itens_toca_mesa
    after insert or update or delete on public.comanda_itens
    for each row execute function public.tocar_mesa_do_item();

-- ---- financeiro e histórico: SÓ DONO, sem exceção ----
drop policy if exists vendas_dono_tudo on public.vendas;
create policy vendas_dono_tudo on public.vendas for all to authenticated
    using (public.eh_dono()) with check (public.eh_dono());

drop policy if exists venda_itens_dono_tudo on public.venda_itens;
create policy venda_itens_dono_tudo on public.venda_itens for all to authenticated
    using (public.eh_dono()) with check (public.eh_dono());

drop policy if exists despesas_dono_tudo on public.despesas;
create policy despesas_dono_tudo on public.despesas for all to authenticated
    using (public.eh_dono()) with check (public.eh_dono());

drop policy if exists caixa_dono_tudo on public.caixa_movimentos;
create policy caixa_dono_tudo on public.caixa_movimentos for all to authenticated
    using (public.eh_dono()) with check (public.eh_dono());

drop policy if exists fechamentos_dono_tudo on public.fechamentos;
create policy fechamentos_dono_tudo on public.fechamentos for all to authenticated
    using (public.eh_dono()) with check (public.eh_dono());

-- ---- auditoria: dono só lê; ninguém edita/apaga pela API ----
drop policy if exists auditoria_select_dono on public.auditoria;
create policy auditoria_select_dono on public.auditoria for select to authenticated
    using (public.eh_dono());

-- ============================================================
-- 5. RPCs (security definer) — operações com regra de negócio
-- O app chama via supabase.rpc('adicionar_item', {...}) etc.
-- ============================================================

-- Garçom ou dono: definir nome do cliente / abrir mesa.
create or replace function public.definir_cliente_mesa(p_mesa_id uuid, p_cliente text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    v_cliente text := trim(coalesce(p_cliente, ''));
begin
    if not public.usuario_ativo() then
        raise exception 'Usuário sem acesso ativo.';
    end if;

    update public.mesas m
    set cliente = v_cliente,
        status = case
            when v_cliente <> '' or exists (
                select 1 from public.comanda_itens i
                where i.mesa_id = m.id and i.cancelado_em is null
            ) then 'ocupada' else 'livre' end,
        aberta_em = case
            when v_cliente <> '' then coalesce(m.aberta_em, now())
            else m.aberta_em end
    where m.id = p_mesa_id;

    if not found then
        raise exception 'Mesa não encontrada.';
    end if;

    perform public.registrar_auditoria(
        'definir_cliente', 'mesas', p_mesa_id::text,
        jsonb_build_object('cliente', v_cliente));
end;
$$;

-- Garçom ou dono: adicionar item baixando estoque atomicamente.
-- Preço e custo vêm do cadastro do produto (nunca do app).
create or replace function public.adicionar_item(
    p_mesa_id uuid, p_produto_id uuid, p_qtd integer, p_tipo text default 'varejo'
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
    v_produto public.produtos%rowtype;
    v_preco   numeric(12,2);
    v_item_id uuid;
begin
    if not public.usuario_ativo() then
        raise exception 'Usuário sem acesso ativo.';
    end if;
    if p_qtd is null or p_qtd < 1 then
        raise exception 'Quantidade inválida.';
    end if;
    if p_tipo not in ('varejo', 'atacado') then
        raise exception 'Tipo inválido: use varejo ou atacado.';
    end if;
    if not exists (select 1 from public.mesas where id = p_mesa_id) then
        raise exception 'Mesa não encontrada.';
    end if;

    -- trava a linha do produto: dois garçons ao mesmo tempo não furam o estoque
    select * into v_produto from public.produtos
    where id = p_produto_id and ativo
    for update;

    if not found then
        raise exception 'Produto não encontrado ou inativo.';
    end if;
    if v_produto.estoque_un < p_qtd then
        raise exception 'Estoque insuficiente: % un disponíveis.', v_produto.estoque_un;
    end if;

    v_preco := case when p_tipo = 'atacado'
                    then v_produto.preco_atacado else v_produto.preco_varejo end;

    update public.produtos
    set estoque_un = estoque_un - p_qtd
    where id = p_produto_id;

    insert into public.comanda_itens
        (mesa_id, produto_id, qtd, preco_unit, custo_unit, tipo, criado_por)
    values
        (p_mesa_id, p_produto_id, p_qtd, v_preco, v_produto.custo, p_tipo, auth.uid())
    returning id into v_item_id;

    update public.mesas
    set status = 'ocupada', aberta_em = coalesce(aberta_em, now())
    where id = p_mesa_id;

    perform public.registrar_auditoria(
        'adicionar_item', 'comanda_itens', v_item_id::text,
        jsonb_build_object('mesa_id', p_mesa_id, 'produto', v_produto.nome,
                           'qtd', p_qtd, 'tipo', p_tipo, 'preco_unit', v_preco));

    return v_item_id;
end;
$$;

-- SÓ DONO: cancelar item devolvendo ao estoque (fica registrado, não apaga).
create or replace function public.cancelar_item(p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    v_item public.comanda_itens%rowtype;
begin
    if not public.eh_dono() then
        raise exception 'Só o dono pode cancelar item.';
    end if;

    select * into v_item from public.comanda_itens
    where id = p_item_id
    for update;

    if not found then
        raise exception 'Item não encontrado.';
    end if;
    if v_item.cancelado_em is not null then
        raise exception 'Item já cancelado.';
    end if;

    update public.comanda_itens
    set cancelado_em = now(), cancelado_por = auth.uid()
    where id = p_item_id;

    update public.produtos
    set estoque_un = estoque_un + v_item.qtd
    where id = v_item.produto_id;

    perform public.registrar_auditoria(
        'cancelar_item', 'comanda_itens', p_item_id::text,
        jsonb_build_object('mesa_id', v_item.mesa_id, 'produto_id', v_item.produto_id,
                           'qtd', v_item.qtd, 'preco_unit', v_item.preco_unit,
                           'lancado_por', v_item.criado_por));
end;
$$;

-- SÓ DONO (v1): fechar conta. Gera venda + snapshot dos itens,
-- limpa a comanda e libera a mesa. Desconto só aqui, só dono.
create or replace function public.fechar_conta(
    p_mesa_id   uuid,
    p_taxa      boolean default false,
    p_desconto  numeric default 0,
    p_pagamento text default 'Dinheiro'
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
    v_mesa     public.mesas%rowtype;
    v_subtotal numeric(12,2);
    v_taxa     numeric(12,2) := 0;
    v_total    numeric(12,2);
    v_venda_id uuid;
begin
    if not public.eh_dono() then
        raise exception 'Só o dono pode fechar conta nesta versão.';
    end if;
    if p_pagamento not in ('Dinheiro', 'Pix', 'Cartão de crédito', 'Cartão de débito', 'Fiado') then
        raise exception 'Forma de pagamento inválida.';
    end if;
    if coalesce(p_desconto, 0) < 0 then
        raise exception 'Desconto inválido.';
    end if;

    select * into v_mesa from public.mesas where id = p_mesa_id for update;
    if not found then
        raise exception 'Mesa não encontrada.';
    end if;

    select coalesce(sum(qtd * preco_unit), 0) into v_subtotal
    from public.comanda_itens
    where mesa_id = p_mesa_id and cancelado_em is null;

    if not exists (select 1 from public.comanda_itens
                   where mesa_id = p_mesa_id and cancelado_em is null) then
        raise exception 'Mesa sem consumo para fechar.';
    end if;

    if p_taxa then
        v_taxa := round(v_subtotal * 0.10, 2);
    end if;
    if coalesce(p_desconto, 0) > v_subtotal + v_taxa then
        raise exception 'Desconto maior que o total da conta.';
    end if;
    v_total := v_subtotal + v_taxa - coalesce(p_desconto, 0);

    insert into public.vendas
        (mesa_numero, cliente, subtotal, taxa, desconto, total, pagamento, fechada_por)
    values
        (v_mesa.numero, v_mesa.cliente, v_subtotal, v_taxa,
         coalesce(p_desconto, 0), v_total, p_pagamento, auth.uid())
    returning id into v_venda_id;

    insert into public.venda_itens (venda_id, produto_id, nome, qtd, preco_unit, custo_unit, tipo)
    select v_venda_id, i.produto_id, p.nome, i.qtd, i.preco_unit, i.custo_unit, i.tipo
    from public.comanda_itens i
    join public.produtos p on p.id = i.produto_id
    where i.mesa_id = p_mesa_id and i.cancelado_em is null;

    delete from public.comanda_itens where mesa_id = p_mesa_id;

    update public.mesas
    set cliente = '', status = 'livre', aberta_em = null
    where id = p_mesa_id;

    perform public.registrar_auditoria(
        'fechar_conta', 'vendas', v_venda_id::text,
        jsonb_build_object('mesa', v_mesa.numero, 'cliente', v_mesa.cliente,
                           'subtotal', v_subtotal, 'taxa', v_taxa,
                           'desconto', coalesce(p_desconto, 0),
                           'total', v_total, 'pagamento', p_pagamento));

    return v_venda_id;
end;
$$;

-- SÓ DONO: entrada de estoque por fardo.
create or replace function public.entrada_fardos(p_produto_id uuid, p_fardos integer)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
    v_novo_estoque integer;
    v_nome text;
begin
    if not public.eh_dono() then
        raise exception 'Só o dono pode dar entrada de estoque.';
    end if;
    if p_fardos is null or p_fardos < 1 then
        raise exception 'Quantidade de fardos inválida.';
    end if;

    update public.produtos
    set estoque_un = estoque_un + (p_fardos * un_por_fardo)
    where id = p_produto_id and ativo
    returning estoque_un, nome into v_novo_estoque, v_nome;

    if not found then
        raise exception 'Produto não encontrado ou inativo.';
    end if;

    perform public.registrar_auditoria(
        'entrada_fardos', 'produtos', p_produto_id::text,
        jsonb_build_object('produto', v_nome, 'fardos', p_fardos,
                           'estoque_un', v_novo_estoque));

    return v_novo_estoque;
end;
$$;

-- SÓ DONO: fechamento do dia (refazer substitui, com auditoria).
-- Esperado em dinheiro = vendas em Dinheiro + entradas manuais - saídas manuais.
-- Despesas do dia NÃO abatem o esperado (mesma regra do app atual).
create or replace function public.fechar_dia(p_data date, p_contado numeric)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
    v_por_pagamento jsonb;
    v_esperado      numeric(12,2);
    v_foto          jsonb;
    v_id            uuid;
begin
    if not public.eh_dono() then
        raise exception 'Só o dono pode fechar o dia.';
    end if;
    if p_contado is null or p_contado < 0 then
        raise exception 'Valor contado inválido.';
    end if;

    select coalesce(jsonb_object_agg(pagamento, total), '{}'::jsonb)
    into v_por_pagamento
    from (
        select pagamento, sum(total) as total
        from public.vendas
        where (criado_em at time zone 'America/Sao_Paulo')::date = p_data
        group by pagamento
    ) s;

    select
        coalesce((select sum(total) from public.vendas
                  where (criado_em at time zone 'America/Sao_Paulo')::date = p_data
                    and pagamento = 'Dinheiro'), 0)
        + coalesce((select sum(valor) from public.caixa_movimentos
                    where data = p_data
                      and tipo in ('suprimento', 'outra_entrada')), 0)
        - coalesce((select sum(valor) from public.caixa_movimentos
                    where data = p_data
                      and tipo in ('sangria', 'retirada', 'outra_saida')), 0)
    into v_esperado;

    select coalesce(jsonb_agg(jsonb_build_object(
               'produto_id', id, 'nome', nome,
               'estoque_un', estoque_un, 'un_por_fardo', un_por_fardo)
               order by nome), '[]'::jsonb)
    into v_foto
    from public.produtos where ativo;

    insert into public.fechamentos
        (data, esperado_dinheiro, contado, diferenca, por_pagamento, foto_estoque, fechado_por)
    values
        (p_data, v_esperado, p_contado, p_contado - v_esperado,
         v_por_pagamento, v_foto, auth.uid())
    on conflict (data) do update
        set esperado_dinheiro = excluded.esperado_dinheiro,
            contado           = excluded.contado,
            diferenca         = excluded.diferenca,
            por_pagamento     = excluded.por_pagamento,
            foto_estoque      = excluded.foto_estoque,
            fechado_por       = excluded.fechado_por
    returning id into v_id;

    perform public.registrar_auditoria(
        'fechar_dia', 'fechamentos', v_id::text,
        jsonb_build_object('data', p_data, 'esperado', v_esperado,
                           'contado', p_contado,
                           'diferenca', p_contado - v_esperado));

    return v_id;
end;
$$;

-- Quem pode chamar cada RPC (a função ainda confere papel por dentro).
revoke all on function public.definir_cliente_mesa(uuid, text) from public, anon;
revoke all on function public.adicionar_item(uuid, uuid, integer, text) from public, anon;
revoke all on function public.cancelar_item(uuid) from public, anon;
revoke all on function public.fechar_conta(uuid, boolean, numeric, text) from public, anon;
revoke all on function public.entrada_fardos(uuid, integer) from public, anon;
revoke all on function public.fechar_dia(date, numeric) from public, anon;

grant execute on function public.definir_cliente_mesa(uuid, text) to authenticated;
grant execute on function public.adicionar_item(uuid, uuid, integer, text) to authenticated;
grant execute on function public.cancelar_item(uuid) to authenticated;
grant execute on function public.fechar_conta(uuid, boolean, numeric, text) to authenticated;
grant execute on function public.entrada_fardos(uuid, integer) to authenticated;
grant execute on function public.fechar_dia(date, numeric) to authenticated;

-- ============================================================
-- 6. REALTIME (mesas, itens e produtos sincronizam entre celulares)
-- RLS continua valendo: garçom recebe eventos de mesas (que ele lê)
-- e recarrega as views; dono recebe também itens/produtos.
-- ============================================================

do $$
declare
    t text;
begin
    foreach t in array array['mesas', 'comanda_itens', 'produtos']
    loop
        if not exists (
            select 1 from pg_publication_tables
            where pubname = 'supabase_realtime'
              and schemaname = 'public'
              and tablename = t
        ) then
            execute format('alter publication supabase_realtime add table public.%I', t);
        end if;
    end loop;
end;
$$;

-- ============================================================
-- 7. SEEDS (8 mesas + 3 produtos de exemplo do app atual)
-- ============================================================

insert into public.mesas (numero)
select generate_series(1, 8)
on conflict (numero) do nothing;

insert into public.produtos (nome, custo, preco_varejo, preco_atacado, un_por_fardo, estoque_un, estoque_min_caixas)
select v.nome, 0, v.preco, v.preco, 1, v.qtd, 2
from (values
    ('Cerveja Heineken 600ml', 16.00, 50),
    ('Porção de Batata Frita', 28.00, 20),
    ('Refrigerante Lata',       6.00, 40)
) as v(nome, preco, qtd)
where not exists (
    select 1 from public.produtos p where lower(trim(p.nome)) = lower(v.nome)
);
