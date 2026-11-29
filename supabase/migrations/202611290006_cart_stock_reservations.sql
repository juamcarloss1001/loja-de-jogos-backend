begin;

alter table public.game_keys
  add column if not exists reserved_cart_id uuid;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'game_keys_reserved_cart_id_fkey'
      and conrelid = 'public.game_keys'::regclass
  ) then
    alter table public.game_keys
      add constraint game_keys_reserved_cart_id_fkey
      foreign key (reserved_cart_id) references public.carts(id) on delete set null;
  end if;
end;
$$;

create index if not exists game_keys_reserved_cart_product_expiry_idx
  on public.game_keys (reserved_cart_id, product_id, reservation_expires_at)
  where status = 'reserved' and reserved_cart_id is not null;

create or replace function public.release_expired_store_reservations()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_released integer;
begin
  update public.game_keys as g
  set status = 'available',
      reserved_order_id = null,
      reserved_cart_id = null,
      order_item_id = null,
      reservation_expires_at = null
  where g.status = 'reserved'
    and g.reservation_expires_at is not null
    and g.reservation_expires_at <= now()
    and (
      g.reserved_cart_id is not null
      or (g.reserved_order_id is null and g.order_item_id is null)
      or exists (
        select 1
        from public.orders as o
        where o.id = g.reserved_order_id and o.payment_status = 'pending'
      )
    );

  get diagnostics v_released = row_count;
  return v_released;
end;
$$;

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
  where p.is_active = true
    and (
      g.status = 'available'
      or (
        g.status = 'reserved'
        and g.reservation_expires_at <= now()
        and (
          g.reserved_cart_id is not null
          or (g.reserved_order_id is null and g.order_item_id is null)
          or exists (
            select 1
            from public.orders as o
            where o.id = g.reserved_order_id and o.payment_status = 'pending'
          )
        )
      )
    )
  group by g.product_id;
$$;

create or replace function public.store_cart_available_stock(p_cart_id uuid)
returns table (product_id uuid, available_count bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select g.product_id, count(*)::bigint
  from public.game_keys as g
  join public.products as p on p.id = g.product_id
  where p.is_active = true
    and (
      g.status = 'available'
      or (
        g.status = 'reserved'
        and g.reservation_expires_at <= now()
        and (
          g.reserved_cart_id is not null
          or (g.reserved_order_id is null and g.order_item_id is null)
          or exists (
            select 1
            from public.orders as o
            where o.id = g.reserved_order_id and o.payment_status = 'pending'
          )
        )
      )
      or (
        g.status = 'reserved'
        and g.reserved_cart_id = p_cart_id
        and g.reservation_expires_at > now()
      )
    )
  group by g.product_id;
$$;

create or replace function public.store_update_cart_item(
  p_cart_id uuid,
  p_product_id uuid,
  p_quantity integer,
  p_operation text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cart_status text;
  v_product_id uuid;
  v_current integer := 0;
  v_desired integer;
  v_held_ids uuid[] := array[]::uuid[];
  v_keep_ids uuid[] := array[]::uuid[];
  v_release_ids uuid[] := array[]::uuid[];
  v_new_ids uuid[] := array[]::uuid[];
  v_held_count integer := 0;
  v_needed integer := 0;
  v_updated integer := 0;
begin
  if p_operation not in ('add', 'set', 'remove') then
    raise exception 'invalid_cart_operation';
  end if;
  if p_operation in ('add', 'set') and (p_quantity is null or p_quantity < 1 or p_quantity > 20) then
    raise exception 'invalid_quantity';
  end if;

  select c.status into v_cart_status
  from public.carts as c
  where c.id = p_cart_id
  for update;
  if not found or v_cart_status <> 'active' then
    raise exception 'cart_unavailable';
  end if;

  perform public.release_expired_store_reservations();

  select p.id into v_product_id
  from public.products as p
  where p.id = p_product_id and p.is_active = true
  for share;
  if not found then
    raise exception 'product_unavailable';
  end if;

  select ci.quantity into v_current
  from public.cart_items as ci
  where ci.cart_id = p_cart_id and ci.product_id = p_product_id
  for update;
  if not found then
    v_current := 0;
  end if;

  if p_operation = 'remove' then
    v_desired := 0;
  elsif p_operation = 'add' then
    v_desired := v_current + p_quantity;
  else
    v_desired := p_quantity;
  end if;
  if v_desired > 20 then
    raise exception 'invalid_quantity';
  end if;

  select coalesce(array_agg(held.id order by held.created_at, held.id), array[]::uuid[])
  into v_held_ids
  from (
    select g.id, g.created_at
    from public.game_keys as g
    where g.product_id = p_product_id
      and g.status = 'reserved'
      and g.reserved_cart_id = p_cart_id
      and g.reservation_expires_at > now()
    order by g.created_at, g.id
    for update
  ) as held;
  v_held_count := coalesce(array_length(v_held_ids, 1), 0);

  if v_desired <= v_held_count then
    if v_desired > 0 then
      v_keep_ids := v_held_ids[1:v_desired];
      update public.game_keys
      set reservation_expires_at = now() + interval '30 minutes'
      where id = any(v_keep_ids)
        and status = 'reserved'
        and reserved_cart_id = p_cart_id;
    end if;
    if v_held_count > v_desired then
      v_release_ids := v_held_ids[(v_desired + 1):v_held_count];
      update public.game_keys
      set status = 'available',
          reserved_order_id = null,
          reserved_cart_id = null,
          order_item_id = null,
          reservation_expires_at = null
      where id = any(v_release_ids)
        and status = 'reserved'
        and reserved_cart_id = p_cart_id;
    end if;
  else
    v_needed := v_desired - v_held_count;
    select coalesce(array_agg(candidate.id order by candidate.created_at, candidate.id), array[]::uuid[])
    into v_new_ids
    from (
      select g.id, g.created_at
      from public.game_keys as g
      where g.product_id = p_product_id and g.status = 'available'
      order by g.created_at, g.id
      for update skip locked
      limit v_needed
    ) as candidate;
    if coalesce(array_length(v_new_ids, 1), 0) < v_needed then
      raise exception 'insufficient_inventory';
    end if;

    if v_held_count > 0 then
      update public.game_keys
      set reservation_expires_at = now() + interval '30 minutes'
      where id = any(v_held_ids)
        and status = 'reserved'
        and reserved_cart_id = p_cart_id;
    end if;
    update public.game_keys
    set status = 'reserved',
        reserved_order_id = null,
        reserved_cart_id = p_cart_id,
        order_item_id = null,
        reservation_expires_at = now() + interval '30 minutes'
    where id = any(v_new_ids) and status = 'available';
    get diagnostics v_updated = row_count;
    if v_updated < v_needed then
      raise exception 'insufficient_inventory';
    end if;
  end if;

  if v_desired = 0 then
    delete from public.cart_items
    where cart_id = p_cart_id and product_id = p_product_id;
  elsif v_current > 0 then
    update public.cart_items
    set quantity = v_desired, updated_at = now()
    where cart_id = p_cart_id and product_id = p_product_id;
  else
    insert into public.cart_items (cart_id, product_id, quantity)
    values (p_cart_id, p_product_id, v_desired);
  end if;

  update public.carts set updated_at = now() where id = p_cart_id;
  return v_desired;
end;
$$;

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
  v_cart_id uuid;
  v_order_item_id uuid;
  v_reserved integer;
  v_line record;
  v_product public.products%rowtype;
  v_key_ids uuid[];
  v_line_total numeric(12,2);
  v_total numeric(12,2) := 0;
  v_customer_name text := trim(coalesce(p_customer_name, ''));
  v_customer_email text := lower(trim(coalesce(p_customer_email, '')));
begin
  if p_idempotency_key is null or length(p_idempotency_key) < 16 or length(p_idempotency_key) > 120 then raise exception 'invalid_idempotency_key'; end if;
  if p_payment_method not in ('pix', 'card') then raise exception 'invalid_payment_method'; end if;
  if length(v_customer_name) < 2 or length(v_customer_name) > 120 or v_customer_email !~ '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$' then raise exception 'invalid_customer'; end if;
  if (p_user_id is null and (p_guest_token_hash is null or length(p_guest_token_hash) <> 64)) or (p_user_id is not null and p_guest_token_hash is not null) then raise exception 'invalid_order_owner'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 30 then raise exception 'invalid_order_lines'; end if;
  if exists (
    select 1 from jsonb_array_elements(p_lines) as x(value)
    where coalesce(x.value->>'product_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or coalesce(x.value->>'quantity', '') !~ '^[0-9]{1,2}$'
  ) then raise exception 'invalid_order_lines'; end if;
  if exists (
    select 1 from (
      select (x.value->>'product_id')::uuid as product_id, sum((x.value->>'quantity')::integer) as quantity
      from jsonb_array_elements(p_lines) as x(value)
      group by (x.value->>'product_id')::uuid
    ) as grouped where grouped.quantity < 1 or grouped.quantity > 20
  ) then raise exception 'invalid_quantity'; end if;

  select id into v_order_id from public.orders where idempotency_key = p_idempotency_key;
  if v_order_id is not null then return v_order_id; end if;

  perform public.release_expired_store_reservations();
  select c.id into v_cart_id
  from public.carts as c
  where c.status = 'active'
    and (
      (p_user_id is not null and c.user_id = p_user_id)
      or (p_user_id is null and c.guest_token_hash = p_guest_token_hash)
    )
  order by c.updated_at desc, c.created_at desc
  limit 1
  for update;

  for v_line in
    select (x.value->>'product_id')::uuid as product_id, sum((x.value->>'quantity')::integer)::integer as quantity
    from jsonb_array_elements(p_lines) as x(value)
    group by (x.value->>'product_id')::uuid
    order by (x.value->>'product_id')::uuid
  loop
    select * into v_product from public.products where id = v_line.product_id and is_active = true for share;
    if not found then raise exception 'product_unavailable'; end if;
    select coalesce(array_agg(stock.id), array[]::uuid[]) into v_key_ids
    from (
      select g.id
      from public.game_keys as g
      where g.product_id = v_line.product_id
        and (
          g.status = 'available'
          or (
            v_cart_id is not null
            and g.status = 'reserved'
            and g.reserved_cart_id = v_cart_id
            and g.reservation_expires_at > now()
          )
        )
      order by case when v_cart_id is not null and g.reserved_cart_id = v_cart_id then 0 else 1 end, g.created_at, g.id
      for update skip locked
      limit v_line.quantity
    ) as stock;
    if coalesce(array_length(v_key_ids, 1), 0) < v_line.quantity then raise exception 'insufficient_inventory'; end if;
    v_total := v_total + round(v_product.price * v_line.quantity, 2);
  end loop;

  insert into public.orders (user_id, guest_token_hash, customer_name, customer_email, customer_phone, status, payment_status, payment_method, total_amount, idempotency_key)
  values (p_user_id, p_guest_token_hash, v_customer_name, v_customer_email, nullif(trim(coalesce(p_customer_phone, '')), ''), 'awaiting_payment', 'pending', p_payment_method, v_total, p_idempotency_key)
  returning id into v_order_id;

  for v_line in
    select (x.value->>'product_id')::uuid as product_id, sum((x.value->>'quantity')::integer)::integer as quantity
    from jsonb_array_elements(p_lines) as x(value)
    group by (x.value->>'product_id')::uuid
    order by (x.value->>'product_id')::uuid
  loop
    select * into v_product from public.products where id = v_line.product_id and is_active = true;
    select coalesce(array_agg(stock.id), array[]::uuid[]) into v_key_ids
    from (
      select g.id
      from public.game_keys as g
      where g.product_id = v_line.product_id
        and (
          g.status = 'available'
          or (
            v_cart_id is not null
            and g.status = 'reserved'
            and g.reserved_cart_id = v_cart_id
            and g.reservation_expires_at > now()
          )
        )
      order by case when v_cart_id is not null and g.reserved_cart_id = v_cart_id then 0 else 1 end, g.created_at, g.id
      for update skip locked
      limit v_line.quantity
    ) as stock;
    if coalesce(array_length(v_key_ids, 1), 0) < v_line.quantity then raise exception 'insufficient_inventory'; end if;
    v_line_total := round(v_product.price * v_line.quantity, 2);
    insert into public.order_items (order_id, product_id, product_title, platform, quantity, unit_price, line_total)
    values (v_order_id, v_product.id, v_product.title, v_product.platform, v_line.quantity, v_product.price, v_line_total)
    returning id into v_order_item_id;
    update public.game_keys
    set status = 'reserved',
        reserved_order_id = v_order_id,
        reserved_cart_id = null,
        order_item_id = null,
        reservation_expires_at = now() + interval '15 minutes'
    where id = any(v_key_ids)
      and (
        status = 'available'
        or (status = 'reserved' and reserved_cart_id = v_cart_id and reservation_expires_at > now())
      );
    get diagnostics v_reserved = row_count;
    if v_reserved < v_line.quantity then raise exception 'inventory_reservation_failed'; end if;
  end loop;

  insert into public.activity_logs (actor_id, action, entity_type, entity_id, details)
  values (p_user_id, 'order_created', 'order', v_order_id, jsonb_build_object('total', v_total, 'payment_method', p_payment_method));
  return v_order_id;
end;
$$;

revoke all on function public.release_expired_store_reservations() from public, anon, authenticated;
grant execute on function public.release_expired_store_reservations() to service_role;
revoke all on function public.store_available_stock() from public, anon, authenticated;
grant execute on function public.store_available_stock() to anon, authenticated, service_role;
revoke all on function public.store_cart_available_stock(uuid) from public, anon, authenticated;
grant execute on function public.store_cart_available_stock(uuid) to service_role;
revoke all on function public.store_update_cart_item(uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.store_update_cart_item(uuid, uuid, integer, text) to service_role;
revoke all on function public.create_store_order(text, text, text, text, jsonb, uuid, text, text) from public, anon, authenticated;
grant execute on function public.create_store_order(text, text, text, text, jsonb, uuid, text, text) to service_role;

commit;
