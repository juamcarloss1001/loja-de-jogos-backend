begin;

alter table public.orders
  drop constraint if exists orders_payment_method_check;
alter table public.orders
  add constraint orders_payment_method_check
  check (payment_method = any (array['pix'::text, 'card'::text, 'simulation'::text]));

alter table public.payments
  drop constraint if exists payments_payment_method_check;
alter table public.payments
  add constraint payments_payment_method_check
  check (payment_method = any (array['pix'::text, 'card'::text, 'simulation'::text]));

alter table public.payments
  alter column provider set default 'simulation';

create or replace function public.create_store_demo_order(
  p_lines jsonb,
  p_user_id uuid,
  p_guest_token_hash text,
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_simulation_key text;
  v_order_id uuid;
  v_order public.orders%rowtype;
  v_payment_id text;
  v_fulfillment text;
begin
  if p_idempotency_key is null or p_idempotency_key !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'invalid_idempotency_key';
  end if;
  if (p_user_id is null and (p_guest_token_hash is null or p_guest_token_hash !~ '^[0-9a-f]{64}$'))
    or (p_user_id is not null and p_guest_token_hash is not null) then
    raise exception 'invalid_order_owner';
  end if;

  v_simulation_key := 'demo-' || p_idempotency_key;
  select * into v_order
  from public.orders
  where idempotency_key = v_simulation_key
  for update;

  if not found then
    v_order_id := public.create_store_order(
      'Compra demonstrativa',
      'simulacao+' || replace(p_idempotency_key, '-', '') || '@demo.invalid',
      null,
      'pix',
      p_lines,
      p_user_id,
      p_guest_token_hash,
      v_simulation_key
    );

    update public.orders
    set payment_method = 'simulation'
    where id = v_order_id;

    update public.activity_logs
    set details = coalesce(details, '{}'::jsonb) || jsonb_build_object('payment_method', 'simulation', 'mode', 'simulation')
    where entity_type = 'order' and entity_id = v_order_id and action = 'order_created';
  else
    if v_order.user_id is distinct from p_user_id or v_order.guest_token_hash is distinct from p_guest_token_hash then
      raise exception 'invalid_order_owner';
    end if;
    if v_order.payment_method <> 'simulation' then
      raise exception 'order_not_simulated';
    end if;
    v_order_id := v_order.id;
  end if;

  select * into v_order
  from public.orders
  where id = v_order_id
  for update;

  if v_order.user_id is distinct from p_user_id or v_order.guest_token_hash is distinct from p_guest_token_hash then
    raise exception 'invalid_order_owner';
  end if;
  if v_order.payment_method <> 'simulation' then
    raise exception 'order_not_simulated';
  end if;

  if v_order.payment_status = 'approved' and v_order.status = 'fulfilled' then
    return jsonb_build_object(
      'orderId', v_order.id,
      'status', v_order.status,
      'paymentStatus', v_order.payment_status,
      'totalAmount', v_order.total_amount,
      'mode', 'simulation'
    );
  end if;
  if v_order.payment_status <> 'pending' or v_order.status <> 'awaiting_payment' then
    raise exception 'order_not_awaiting_confirmation';
  end if;

  v_payment_id := 'simulation:' || v_order.id::text;
  insert into public.payments (
    order_id, provider, provider_payment_id, status, amount, payment_method, raw_status
  ) values (
    v_order.id, 'simulation', v_payment_id, 'pending', v_order.total_amount, 'simulation', 'customer_confirmed'
  );

  v_fulfillment := public.fulfill_store_order(v_order.id, v_payment_id, v_order.total_amount);
  if v_fulfillment <> 'fulfilled' then
    raise exception 'simulation_delivery_failed';
  end if;

  select * into v_order from public.orders where id = v_order.id;
  return jsonb_build_object(
    'orderId', v_order.id,
    'status', v_order.status,
    'paymentStatus', v_order.payment_status,
    'totalAmount', v_order.total_amount,
    'mode', 'simulation'
  );
end;
$$;

revoke all on function public.create_store_demo_order(jsonb, uuid, text, text) from public, anon, authenticated;
grant execute on function public.create_store_demo_order(jsonb, uuid, text, text) to service_role;

create or replace function public.store_admin_metrics()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'total_products', (select count(*) from public.products),
    'active_products', (select count(*) from public.products where is_active = true),
    'total_orders', (select count(*) from public.orders),
    'pending_orders', (select count(*) from public.orders where payment_status = 'pending'),
    'paid_orders', (select count(*) from public.orders where payment_status = 'approved' and payment_method = 'simulation'),
    'completed_orders', (select count(*) from public.orders where status = 'fulfilled'),
    'simulated_volume', coalesce((select sum(total_amount) from public.orders where payment_status = 'approved' and payment_method = 'simulation'), 0),
    'customers', (select count(*) from public.profiles where role = 'customer'),
    'available_keys', coalesce((select sum(stock.available_count) from public.store_available_stock() stock), 0)
  );
$$;

revoke all on function public.store_admin_metrics() from public, anon, authenticated;
grant execute on function public.store_admin_metrics() to service_role;

commit;
