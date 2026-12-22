-- Migracao 2026-12-22: atacado = fardo fechado.
-- preco_atacado passa a ser o preco do FARDO; lancar 1 no atacado
-- baixa un_por_fardo unidades do estoque (ex.: fardo de 12 baixa 12)
-- e o custo do item vira custo_unitario * un_por_fardo.
-- Cancelar item de atacado devolve as unidades do fardo.
-- Rodar no SQL Editor do Supabase. Nao apaga dados.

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
    v_baixa   integer;
    v_custo   numeric(12,2);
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
    -- Atacado = fardo fechado: p_qtd conta FARDOS, preco_atacado e o
    -- preco do fardo e o estoque baixa p_qtd * un_por_fardo unidades.
    v_baixa := case when p_tipo = 'atacado'
                    then p_qtd * greatest(coalesce(v_produto.un_por_fardo, 1), 1)
                    else p_qtd end;
    v_custo := case when p_tipo = 'atacado'
                    then v_produto.custo * greatest(coalesce(v_produto.un_por_fardo, 1), 1)
                    else v_produto.custo end;

    if v_produto.estoque_un < v_baixa then
        raise exception 'Estoque insuficiente: % un disponíveis (precisa de %).', v_produto.estoque_un, v_baixa;
    end if;

    v_preco := case when p_tipo = 'atacado'
                    then v_produto.preco_atacado else v_produto.preco_varejo end;

    if coalesce(v_preco, 0) <= 0 then
        raise exception 'Produto sem preço de % cadastrado. Peça ao dono para cadastrar o preço antes de lançar.', p_tipo;
    end if;

    update public.produtos
    set estoque_un = estoque_un - v_baixa
    where id = p_produto_id;

    insert into public.comanda_itens
        (mesa_id, produto_id, qtd, preco_unit, custo_unit, tipo, criado_por)
    values
        (p_mesa_id, p_produto_id, p_qtd, v_preco, v_custo, p_tipo, auth.uid())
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

    -- Devolve o que baixou: no atacado, qtd conta fardos.
    update public.produtos
    set estoque_un = estoque_un + case when v_item.tipo = 'atacado'
                                       then v_item.qtd * greatest(coalesce(un_por_fardo, 1), 1)
                                       else v_item.qtd end
    where id = v_item.produto_id;

    perform public.registrar_auditoria(
        'cancelar_item', 'comanda_itens', p_item_id::text,
        jsonb_build_object('mesa_id', v_item.mesa_id, 'produto_id', v_item.produto_id,
                           'qtd', v_item.qtd, 'preco_unit', v_item.preco_unit,
                           'lancado_por', v_item.criado_por));
end;
$$;
