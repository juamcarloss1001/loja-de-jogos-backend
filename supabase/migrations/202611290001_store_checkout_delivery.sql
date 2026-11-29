create unique index if not exists payments_provider_payment_id_unique
  on public.payments (provider_payment_id)
  where provider_payment_id is not null;

create or replace function public.store_available_stock()
returns table (product_id uuid, available_count bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select g.product_id, count(*)::bigint
  from public.game_keys as g
  join public.products as p on p.id = g.product_id
  where g.status = 'available' and p.is_active = true
  group by g.product_id;
$$;

revoke all on function public.store_available_stock() from public;
grant execute on function public.store_available_stock() to anon, authenticated, service_role;

create or replace function public.create_store_order(
  p_customer_name text,
  p_customer_email text,
  p_customer_phone text,
  p_payment_method text,
  p_lines jsonb,
  p_user_id uuid,
  p_guest_token_hash text,
  p_idempotency_key text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order_id uuid;
  v_line record;
  v_product public.products%rowtype;
  v_key_ids uuid[];
  v_line_total numeric(12,2);
  v_total numeric(12,2) := 0;
  v_customer_name text := trim(coalesce(p_customer_name, ''));
  v_customer_email text := lower(trim(coalesce(p_customer_email, '')));
begin
  if p_idempotency_key is null or length(p_idempotency_key) < 16 or length(p_idempotency_key) > 120 then
    raise exception 'invalid_idempotency_key';
  end if;
  if p_payment_method not in ('pix', 'card') then
    raise exception 'invalid_payment_method';
  end if;
  if length(v_customer_name) < 2 or length(v_customer_name) > 120 or v_customer_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'invalid_customer';
  end if;
  if (p_user_id is null and (p_guest_token_hash is null or length(p_guest_token_hash) <> 64))
    or (p_user_id is not null and p_guest_token_hash is not null) then
    raise exception 'invalid_order_owner';
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 30 then
    raise exception 'invalid_order_lines';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_lines) as x(value)
    where coalesce(x.value->>'product_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or coalesce(x.value->>'quantity', '') !~ '^[0-9]{1,2}$'
  ) then
    raise exception 'invalid_order_lines';
  end if;
  if exists (
    select 1 from (
      select (x.value->>'product_id')::uuid as product_id, sum((x.value->>'quantity')::integer) as quantity
      from jsonb_array_elements(p_lines) as x(value)
      group by (x.value->>'product_id')::uuid
    ) as grouped
    where grouped.quantity < 1 or grouped.quantity > 20
  ) then
    raise exception 'invalid_quantity';
  end if;

  select id into v_order_id from public.orders where idempotency_key = p_idempotency_key;
  if v_order_id is not null then return v_order_id; end if;

  for v_line in
    select (x.value->>'product_id')::uuid as product_id,
           sum((x.value->>'quantity')::integer)::integer as quantity
    from jsonb_array_elements(p_lines) as x(value)
    group by (x.value->>'product_id')::uuid
    order by (x.value->>'product_id')::uuid
  loop
    select * into v_product from public.products where id = v_line.product_id and is_active = true for share;
    if not found then raise exception 'product_unavailable'; end if;
    select coalesce(array_agg(stock.id), array[]::uuid[]) into v_key_ids
    from (
      select g.id from public.game_keys as g
      where g.product_id = v_line.product_id and g.status = 'available'
      order by g.created_at, g.id
      for update skip locked
      limit v_line.quantity
    ) as stock;
    if coalesce(array_length(v_key_ids, 1), 0) < v_line.quantity then
      raise exception 'insufficient_inventory';
    end if;
    v_line_total := round(v_product.price * v_line.quantity, 2);
    v_total := v_total + v_line_total;
  end loop;

  insert into public.orders (
    user_id, guest_token_hash, customer_name, customer_email, customer_phone,
    status, payment_status, payment_method, total_amount, idempotency_key
  ) values (
    p_user_id, p_guest_token_hash, v_customer_name, v_customer_email, nullif(trim(coalesce(p_customer_phone, '')), ''),
    'awaiting_payment', 'pending', p_payment_method, v_total, p_idempotency_key
  ) returning id into v_order_id;

  for v_line in
    select (x.value->>'product_id')::uuid as product_id,
           sum((x.value->>'quantity')::integer)::integer as quantity
    from jsonb_array_elements(p_lines) as x(value)
    group by (x.value->>'product_id')::uuid
    order by (x.value->>'product_id')::uuid
  loop
    select * into v_product from public.products where id = v_line.product_id and is_active = true;
    select coalesce(array_agg(stock.id), array[]::uuid[]) into v_key_ids
    from (
      select g.id from public.game_keys as g
      where g.product_id = v_line.product_id and g.status = 'available'
      order by g.created_at, g.id
      for update skip locked
      limit v_line.quantity
    ) as stock;
    if coalesce(array_length(v_key_ids, 1), 0) < v_line.quantity then
      raise exception 'insufficient_inventory';
    end if;
    v_line_total := round(v_product.price * v_line.quantity, 2);
    insert into public.order_items (order_id, product_id, product_title, platform, quantity, unit_price, line_total)
    values (v_order_id, v_product.id, v_product.title, v_product.platform, v_line.quantity, v_product.price, v_line_total);
    update public.game_keys set status = 'reserved', reserved_order_id = v_order_id
    where id = any(v_key_ids) and status = 'available';
    if not found then raise exception 'inventory_reservation_failed'; end if;
  end loop;

  insert into public.activity_logs (actor_id, action, entity_type, entity_id, details)
  values (p_user_id, 'order_created', 'order', v_order_id, jsonb_build_object('total', v_total, 'payment_method', p_payment_method));
  return v_order_id;
end;
$$;

revoke all on function public.create_store_order(text, text, text, text, jsonb, uuid, text, text) from public, anon, authenticated;
grant execute on function public.create_store_order(text, text, text, text, jsonb, uuid, text, text) to service_role;

create or replace function public.fulfill_store_order(
  p_order_id uuid,
  p_payment_id text,
  p_verified_amount numeric
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  if round(v_order.total_amount, 2) <> round(p_verified_amount, 2) then raise exception 'payment_amount_mismatch'; end if;
  if v_order.payment_status = 'approved' and v_order.status = 'fulfilled' then return 'already_fulfilled'; end if;

  update public.payments set provider_payment_id = p_payment_id, status = 'approved', raw_status = 'approved', updated_at = now()
  where order_id = p_order_id and (provider_payment_id is null or provider_payment_id = p_payment_id);

  if exists (
    select 1 from public.order_items oi
    where oi.order_id = p_order_id
      and (select count(*) from public.game_keys g where g.reserved_order_id = p_order_id and g.product_id = oi.product_id and g.status = 'reserved') < oi.quantity
  ) then
    update public.orders set payment_status = 'approved', status = 'inventory_issue', updated_at = now() where id = p_order_id;
    insert into public.activity_logs (action, entity_type, entity_id, details)
    values ('payment_inventory_attention', 'order', p_order_id, jsonb_build_object('payment_id', p_payment_id));
    return 'inventory_issue';
  end if;

  with matched_keys as (
    select g.id as key_id, oi.id as item_id
    from public.game_keys g
    join public.order_items oi on oi.order_id = p_order_id and oi.product_id = g.product_id
    where g.reserved_order_id = p_order_id and g.status = 'reserved'
  )
  update public.game_keys g
  set status = 'delivered', order_item_id = m.item_id, delivered_at = now()
  from matched_keys m
  where g.id = m.key_id;

  update public.orders set payment_status = 'approved', status = 'fulfilled', updated_at = now() where id = p_order_id;
  insert into public.activity_logs (action, entity_type, entity_id, details)
  values ('payment_confirmed_and_keys_delivered', 'order', p_order_id, jsonb_build_object('payment_id', p_payment_id));
  return 'fulfilled';
end;
$$;

revoke all on function public.fulfill_store_order(uuid, text, numeric) from public, anon, authenticated;
grant execute on function public.fulfill_store_order(uuid, text, numeric) to service_role;
