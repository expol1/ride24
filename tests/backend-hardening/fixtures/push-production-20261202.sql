-- Production definitions (read from zwyerdeuvyzgkgwglowr on 2026-12-02) of the
-- push queueing/registration functions and triggers that this change does NOT
-- modify. Used by the isolated E2E so the new dispatch/ledger is exercised
-- against the real upstream behaviour. Minimal table shapes; bookings.status
-- is text here (production: enum, every function casts ::text).

create or replace function public.ride24_partner_app_queue_booking_notification()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare
    v_type text;
    v_is_local boolean := false;
begin
    if new.partner_id is null then
        return new;
    end if;

    select (coalesce(p.provider_type::text, 'local') = 'local')
      into v_is_local
      from public.partners p
     where p.id = new.partner_id;

    if coalesce(v_is_local, false) = false then
        return new;
    end if;

    if tg_op = 'UPDATE' then
        if old.partner_id is distinct from new.partner_id
           and old.partner_id is not null then
            delete from public.partner_app_notifications
             where partner_id = old.partner_id
               and booking_id = new.id
               and type = 'new_booking';
        end if;

        if old.partner_id is distinct from new.partner_id
           and new.status::text = 'pending' then
            v_type := 'new_booking';

        elsif old.status::text is distinct from new.status::text then
            v_type := case new.status::text
                when 'paid' then 'paid'
                when 'cancelled' then 'cancelled'
                when 'expired' then 'expired'
                when 'payment_expired' then 'payment_expired'
                else null
            end;
        end if;

    elsif tg_op = 'INSERT' then
        if new.status::text = 'pending' then
            v_type := 'new_booking';
        end if;
    end if;

    if v_type is not null then
        insert into public.partner_app_notifications(partner_id, booking_id, type)
        values (new.partner_id, new.id, v_type)
        on conflict (partner_id, booking_id, type) where booking_id is not null
        do nothing;
    end if;

    return new;
end;
$function$;

create or replace function public.ride24_client_queue_partner_decision_push()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
    if new.client_id is null then
        return new;
    end if;

    if old.status::text is not distinct from new.status::text then
        return new;
    end if;

    if new.status::text in ('accepted', 'awaiting_payment')
       and old.status::text not in ('accepted', 'awaiting_payment') then
        insert into public.client_app_notifications(client_id, booking_id, type)
        values (new.client_id, new.id, 'payment_required')
        on conflict (client_id, booking_id, type) where booking_id is not null do nothing;

    elsif new.status::text = 'rejected'
       and old.status::text <> 'rejected' then
        insert into public.client_app_notifications(client_id, booking_id, type)
        values (new.client_id, new.id, 'booking_rejected')
        on conflict (client_id, booking_id, type) where booking_id is not null do nothing;
    end if;

    return new;
end;
$function$;

create or replace function public.ride24_client_dispatch_push()
returns trigger language plpgsql security definer set search_path to 'public', 'vault', 'net' as $function$
declare
    v_secret text;
    v_url text := 'https://zwyerdeuvyzgkgwglowr.supabase.co/functions/v1/client-push';
begin
    begin
        select decrypted_secret into v_secret
        from vault.decrypted_secrets
        where name = 'client_push_secret'
        limit 1;

        if nullif(v_secret, '') is null then
            select decrypted_secret into v_secret
            from vault.decrypted_secrets
            where name = 'partner_push_secret'
            limit 1;
        end if;
    exception when others then
        v_secret := null;
    end;

    if nullif(v_secret, '') is null then
        raise warning 'Ride24 client push: brak client_push_secret/partner_push_secret';
        return new;
    end if;

    perform net.http_post(
        url := v_url,
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'x-ride24-push-secret', v_secret
        ),
        body := jsonb_build_object('notification_id', new.id)
    );

    return new;
exception when others then
    raise warning 'Ride24 client push dispatch skipped: %', sqlerrm;
    return new;
end;
$function$;

create or replace function public.client_app_register_device(p_fcm_token text, p_locale text default 'pl', p_payment_enabled boolean default true)
returns void language plpgsql security definer set search_path to 'public' as $function$
begin
    if auth.uid() is null then
        raise exception 'AUTH_REQUIRED';
    end if;
    if nullif(trim(p_fcm_token), '') is null then
        return;
    end if;

    insert into public.client_app_devices(user_id, fcm_token, locale, payment_enabled, updated_at)
    values (auth.uid(), trim(p_fcm_token), left(coalesce(nullif(trim(p_locale), ''), 'pl'), 16), coalesce(p_payment_enabled, true), now())
    on conflict (fcm_token) do update set
        user_id = excluded.user_id,
        locale = excluded.locale,
        payment_enabled = excluded.payment_enabled,
        updated_at = now();
end;
$function$;

create or replace function public.partner_app_register_device(p_fcm_token text, p_locale text default 'pl')
returns void language plpgsql security definer set search_path to 'public' as $function$
declare
    v_partner_id uuid;
begin
    if auth.uid() is null then
        raise exception 'AUTH_REQUIRED';
    end if;
    if nullif(trim(p_fcm_token), '') is null then
        raise exception 'FCM_TOKEN_REQUIRED';
    end if;

    select p.id into v_partner_id
      from public.partners p
     where p.user_id = auth.uid()
       and coalesce(p.provider_type::text, 'local') = 'local'
     order by p.created_at desc nulls last
     limit 1;

    if v_partner_id is null then
        raise exception 'PARTNER_NOT_FOUND_OR_NOT_LOCAL';
    end if;

    insert into public.partner_app_devices(partner_id, user_id, fcm_token, locale, platform, updated_at)
    values (v_partner_id, auth.uid(), trim(p_fcm_token), left(coalesce(nullif(trim(p_locale), ''), 'pl'), 16), 'android', now())
    on conflict (fcm_token) do update
       set partner_id = excluded.partner_id,
           user_id = excluded.user_id,
           locale = excluded.locale,
           platform = 'android',
           updated_at = now();
end;
$function$;

create trigger trg_ride24_partner_app_booking_notification
after insert or update of status, partner_id on public.bookings
for each row execute function public.ride24_partner_app_queue_booking_notification();

create trigger trg_ride24_client_partner_decision_push_queue
after update of status on public.bookings
for each row execute function public.ride24_client_queue_partner_decision_push();

create trigger trg_ride24_client_push_dispatch
after insert on public.client_app_notifications
for each row execute function public.ride24_client_dispatch_push();
