-- MIGRACAO 2026-12-21: trava de preco zero (nao lanca item sem preco)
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

    if coalesce(v_preco, 0) <= 0 then
        raise exception 'Produto sem preço de % cadastrado. Peça ao dono para cadastrar o preço antes de lançar.', p_tipo;
    end if;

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
