create or replace function public.store_sales_rank()
returns table (product_id uuid, sold_count bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select oi.product_id, sum(oi.quantity)::bigint
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  join public.products p on p.id = oi.product_id
  where o.status = 'fulfilled' and o.payment_status = 'approved' and p.is_active = true
  group by oi.product_id;
$$;

revoke all on function public.store_sales_rank() from public;
grant execute on function public.store_sales_rank() to anon, authenticated, service_role;

create or replace function public.release_expired_store_reservations()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_released integer;
begin
  update public.game_keys g
  set status = 'available', reserved_order_id = null, reservation_expires_at = null
  where g.status = 'reserved'
    and g.reservation_expires_at is not null
    and g.reservation_expires_at <= now()
    and exists (
      select 1 from public.orders o
      where o.id = g.reserved_order_id and o.payment_status = 'pending'
    );
  get diagnostics v_released = row_count;
  return v_released;
end;
$$;

revoke all on function public.release_expired_store_reservations() from public, anon, authenticated;
grant execute on function public.release_expired_store_reservations() to service_role;

create or replace function public.cancel_store_order(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
begin
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then return false; end if;
  if v_order.payment_status <> 'pending' or v_order.status in ('fulfilled', 'cancelled') then return false; end if;

  update public.orders set status = 'cancelled', payment_status = 'cancelled', updated_at = now() where id = p_order_id;
  update public.game_keys set status = 'available', reserved_order_id = null, reservation_expires_at = null
    where reserved_order_id = p_order_id and status = 'reserved';
  update public.payments set status = 'cancelled', raw_status = 'cancelled', updated_at = now() where order_id = p_order_id;
  insert into public.activity_logs (actor_id, action, entity_type, entity_id, details)
  values (v_order.user_id, 'order_cancelled', 'order', p_order_id, '{}'::jsonb);
  return true;
end;
$$;

revoke all on function public.cancel_store_order(uuid) from public, anon, authenticated;
grant execute on function public.cancel_store_order(uuid) to service_role;

insert into storage.buckets (id, name, public)
values ('game-covers', 'game-covers', true)
on conflict (id) do update set public = excluded.public;
