-- MIGRACAO 2026-12-21: foto do produto + promocao por quantidade
-- (ex.: Mine Antarctica 3 por R$ 10). Idempotente.
alter table public.produtos add column if not exists foto_url text;
alter table public.produtos add column if not exists promo_qtd integer
    check (promo_qtd is null or promo_qtd > 1);
alter table public.produtos add column if not exists promo_preco numeric(12,2)
    check (promo_preco is null or promo_preco >= 0);

create or replace view public.produtos_garcom as
select
    p.id,
    p.nome,
    p.preco_varejo,
    p.preco_atacado,
    p.un_por_fardo,
    p.estoque_un,
    p.estoque_min_caixas,
    p.foto_url,
    p.promo_qtd,
    p.promo_preco
from public.produtos p
where p.ativo
  and exists (select 1 from public.perfis pf where pf.id = auth.uid() and pf.ativo);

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

    select coalesce(sum(
        case
            when g.tipo = 'varejo' and p.promo_qtd > 1 and p.promo_preco is not null
            then (g.qtd_total / p.promo_qtd) * p.promo_preco
                 + (g.qtd_total % p.promo_qtd) * g.preco_unit
            else g.qtd_total * g.preco_unit
        end), 0) into v_subtotal
    from (
        select produto_id, tipo, preco_unit, sum(qtd)::integer as qtd_total
        from public.comanda_itens
        where mesa_id = p_mesa_id and cancelado_em is null
        group by produto_id, tipo, preco_unit
    ) g
    join public.produtos p on p.id = g.produto_id;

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
