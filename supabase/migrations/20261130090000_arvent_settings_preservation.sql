-- Arvent only: automated writers (connection test, sync, activation,
-- deactivation, configuration save, failure state) send a small
-- api_settings object such as {"configured":true,"status":"synced"}. For the
-- Arvent partner that used to discard the certification evidence and every
-- manually configured parameter (future extras billing map, additional
-- driver code, one-way, supplier note, launch notes).
--
-- From now on, for a partner whose api_provider is arvent_kolaycar:
--   * only the live state keys "configured" and "status" can take a new value
--     in ordinary writes (a key left out of the write is kept as it was);
--   * every other existing key is kept with its current value (it cannot be
--     removed or overwritten, including arvent_certified true -> false);
--   * new keys may be added (first-time configuration).
-- Deliberate manual change/removal of protected keys requires, in the same
-- transaction: select set_config('ride24.arvent_settings_override','on',true);
-- No other partner is affected.

create or replace function public.preserve_arvent_api_settings()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  old_settings jsonb := case when jsonb_typeof(old.api_settings) = 'object'
                             then old.api_settings else '{}'::jsonb end;
  new_settings jsonb := case when jsonb_typeof(new.api_settings) = 'object'
                             then new.api_settings else '{}'::jsonb end;
  protected jsonb;
begin
  if old.api_provider is distinct from 'arvent_kolaycar' then
    return new;
  end if;
  if coalesce(current_setting('ride24.arvent_settings_override', true), '') = 'on' then
    return new;
  end if;
  if new.api_settings is not distinct from old.api_settings then
    return new;
  end if;

  protected := old_settings - 'configured' - 'status';
  -- Keep every existing key; only configured/status may take a new value.
  new.api_settings := old_settings || new_settings || protected;
  return new;
end;
$$;

revoke all on function public.preserve_arvent_api_settings() from public;
revoke all on function public.preserve_arvent_api_settings() from anon;
revoke all on function public.preserve_arvent_api_settings() from authenticated;

drop trigger if exists trg_preserve_arvent_api_settings on public.partners;
create trigger trg_preserve_arvent_api_settings
before update of api_settings on public.partners
for each row
execute function public.preserve_arvent_api_settings();
