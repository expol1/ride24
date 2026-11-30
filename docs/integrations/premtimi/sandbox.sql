-- Sandbox evidence only. No customer data, booking mutation, payment, or notification.
begin;
create schema if not exists premtimi_sandbox;
revoke all on schema premtimi_sandbox from public, anon, authenticated;
create table if not exists premtimi_sandbox.delivery (
  event_id bigint primary key,
  supplier_reference text not null,
  partner_reference text not null,
  supplier_status text not null,
  changed_at timestamptz not null
);

create or replace function public.premtimi_sandbox_webhook_key() returns text
language sql stable security definer set search_path = '' as $$
 select decrypted_secret from vault.decrypted_secrets where name = 'PREMTIMI_SANDBOX_WEBHOOK_SECRET'
$$;
create or replace function public.premtimi_sandbox_record(
  p_id bigint, p_supplier text, p_partner text, p_status text, p_changed timestamptz)
returns boolean language sql security definer set search_path = '' as $$
 with inserted as (
 insert into premtimi_sandbox.delivery values(p_id,p_supplier,p_partner,p_status,p_changed)
 on conflict (event_id) do nothing returning event_id)
 select exists(select 1 from inserted)
$$;
revoke all on function public.premtimi_sandbox_webhook_key(), public.premtimi_sandbox_record(bigint,text,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.premtimi_sandbox_webhook_key(), public.premtimi_sandbox_record(bigint,text,text,text,timestamptz) to service_role;
select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'PREMTIMI_SANDBOX_WEBHOOK_SECRET')
where not exists(select 1 from vault.secrets where name='PREMTIMI_SANDBOX_WEBHOOK_SECRET');
commit;
