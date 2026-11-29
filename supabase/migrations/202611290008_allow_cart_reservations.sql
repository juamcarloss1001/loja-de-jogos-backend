begin;

alter table public.game_keys
  drop constraint if exists game_keys_check;

alter table public.game_keys
  add constraint game_keys_check
  check (
    (status = 'available' and reserved_order_id is null and order_item_id is null)
    or (
      status = 'reserved'
      and order_item_id is null
      and (
        (reserved_order_id is not null and reserved_cart_id is null)
        or (reserved_order_id is null and reserved_cart_id is not null)
      )
    )
    or (status = 'delivered' and reserved_order_id is not null and order_item_id is not null and delivered_at is not null)
    or status = 'revoked'
  );

commit;
