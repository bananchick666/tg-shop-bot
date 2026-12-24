-- Replace the placeholder with the hex SHA-256 digest of SHOP_KEY (never the key).
-- Payloads are encrypted on the Render server. Only a single version may win a write.
create table public.shop_state (
  id smallint primary key check (id=1), version bigint not null default 0,
  payload text not null, updated_at timestamptz not null default now()
);
create table public.shop_media (
  id uuid primary key, payload text not null,
  created_at timestamptz not null default now()
);
revoke all on public.shop_state, public.shop_media from public, anon, authenticated;
grant select,insert,update on public.shop_state to anon;
grant select,insert,delete on public.shop_media to anon;
alter table public.shop_state enable row level security;
alter table public.shop_media enable row level security;
do $$
declare tab text;
begin
  foreach tab in array array['shop_state','shop_media'] loop
    execute format($policy$
      create policy render_only on public.%I for all to anon
      using ((select encode(sha256(convert_to(current_setting('request.headers',true)::json->>'x-shop-key','UTF8')), 'hex')) = '__KEY_HASH__')
      with check ((select encode(sha256(convert_to(current_setting('request.headers',true)::json->>'x-shop-key','UTF8')), 'hex')) = '__KEY_HASH__')
    $policy$,tab);
  end loop;
end $$;
