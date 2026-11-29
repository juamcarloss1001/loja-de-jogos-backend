begin;

create or replace function public.touch_product_after_key_inventory_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if tg_op = 'DELETE' then
    update public.products
    set updated_at = pg_catalog.now()
    where id = old.product_id;
    return old;
  end if;

  update public.products
  set updated_at = pg_catalog.now()
  where id = new.product_id;

  if tg_op = 'UPDATE' and old.product_id is distinct from new.product_id then
    update public.products
    set updated_at = pg_catalog.now()
    where id = old.product_id;
  end if;

  return new;
end;
$function$;

revoke all on function public.touch_product_after_key_inventory_change() from public, anon, authenticated;

drop trigger if exists game_keys_touch_product_inventory on public.game_keys;
create trigger game_keys_touch_product_inventory
after insert or update of product_id, status, reserved_order_id, reserved_cart_id, reservation_expires_at, order_item_id, delivered_at or delete
on public.game_keys
for each row
execute function public.touch_product_after_key_inventory_change();

do $publication$
declare
  target_table text;
begin
  foreach target_table in array array[
    'products',
    'categories',
    'orders',
    'order_items',
    'payments',
    'profiles',
    'activity_logs'
  ] loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = target_table
    ) then
      execute format('alter publication supabase_realtime add table public.%I', target_table);
    end if;
  end loop;
end;
$publication$;

commit;
