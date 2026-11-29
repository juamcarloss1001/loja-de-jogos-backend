begin;

grant execute on function public.is_store_admin() to anon, authenticated;

commit;
