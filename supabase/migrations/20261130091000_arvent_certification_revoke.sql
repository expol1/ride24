-- Emergency path that stays available despite trg_preserve_arvent_api_settings:
-- a Ride24 admin can deliberately revoke the Arvent certification. This
-- also turns the API partner off; re-activation is then refused by
-- api-partner-admin until a new certification is recorded. The previous
-- certification evidence is kept and every revocation is appended to an
-- audit list. Ordinary "Wyłącz API" (deactivate) keeps working as before and
-- does not touch the certification.

create or replace function public.admin_revoke_arvent_certification(
  p_partner_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  reason text := btrim(coalesce(p_reason, ''));
  result jsonb;
begin
  if not (coalesce(auth.role(), '') = 'service_role' or public.is_admin()) then
    raise exception 'ADMIN_REQUIRED';
  end if;
  if length(reason) < 5 or length(reason) > 500 then
    raise exception 'REVOCATION_REASON_REQUIRED';
  end if;

  perform set_config('ride24.arvent_settings_override', 'on', true);
  update public.partners
     set api_enabled = false,
         api_status = 'disabled',
         api_settings = coalesce(api_settings, '{}'::jsonb) || jsonb_build_object(
           'arvent_certified', false,
           'status', 'disabled',
           'arvent_certification_revocations',
             coalesce(api_settings->'arvent_certification_revocations', '[]'::jsonb)
             || jsonb_build_array(jsonb_build_object(
                  'revoked_at', now(),
                  'revoked_by', auth.uid(),
                  'reason', reason,
                  'previous_certification', api_settings->'arvent_certification')))
   where id = p_partner_id and api_provider = 'arvent_kolaycar'
   returning jsonb_build_object('partner_id', id, 'api_enabled', api_enabled,
     'arvent_certified', api_settings->'arvent_certified') into result;
  perform set_config('ride24.arvent_settings_override', 'off', true);

  if result is null then
    raise exception 'ARVENT_PARTNER_NOT_FOUND';
  end if;
  return result;
end;
$$;

revoke all on function public.admin_revoke_arvent_certification(uuid, text) from public;
revoke all on function public.admin_revoke_arvent_certification(uuid, text) from anon;
grant execute on function public.admin_revoke_arvent_certification(uuid, text) to authenticated, service_role;
