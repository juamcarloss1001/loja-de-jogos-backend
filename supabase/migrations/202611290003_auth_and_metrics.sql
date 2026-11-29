create unique index if not exists orders_idempotency_key_unique
  on public.orders (idempotency_key);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, full_name, role)
  values (new.id, nullif(trim(coalesce(new.raw_user_meta_data->>'full_name', '')), ''), 'customer')
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'nexus_auth_user_profile' and tgrelid = 'auth.users'::regclass and not tgisinternal) then
    create trigger nexus_auth_user_profile
      after insert on auth.users
      for each row execute function public.handle_new_user();
  end if;
end;
$$;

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
    'paid_orders', (select count(*) from public.orders where payment_status = 'approved'),
    'completed_orders', (select count(*) from public.orders where status = 'fulfilled'),
    'revenue', coalesce((select sum(total_amount) from public.orders where payment_status = 'approved'), 0),
    'customers', (select count(*) from public.profiles where role = 'customer'),
    'available_keys', (select count(*) from public.game_keys where status = 'available')
  );
$$;

revoke all on function public.store_admin_metrics() from public, anon, authenticated;
grant execute on function public.store_admin_metrics() to service_role;
