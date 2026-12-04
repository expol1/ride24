CREATE OR REPLACE FUNCTION public.premtimi_live_record(p_id bigint, p_event text, p_supplier text, p_partner text, p_status text, p_changed timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 w record;
 v_disposition text;
 review_status text;
begin
 if p_id is null or p_id not between 1 and 9007199254740991 or
    p_event is null or p_event not in ('booking.confirmed','booking.rejected','booking.expired','booking.cancelled','booking.changed','booking.picked_up','booking.completed') or
    p_supplier is null or p_supplier !~ '^[A-Za-z0-9_-]{1,64}$' or
    p_partner is null or p_partner !~* '^R24-PRM-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or
    p_status is null or p_status not in ('pending','confirmed','rejected','expired','cancelled','picked_up','completed') or p_changed is null
 then raise exception 'INVALID_PREMTIMI_LIVE_EVENT' using errcode='22023'; end if;
 insert into premtimi_live.delivery(event_id,event_type,supplier_reference,partner_reference,supplier_status,changed_at)
 values(p_id,p_event,p_supplier,p_partner,p_status,p_changed)
 on conflict(event_id) do nothing;
 if not found then return jsonb_build_object('disposition','duplicate'); end if;
 -- Exact supplier and Ride24 references plus the LIVE-pinned paid workflow.
 -- Never use a webhook to create a booking or to switch an environment.
 select a.booking_id,a.state,a.fulfilled_at,a.paid_at,a.payment_intent,b.status as local_status
 into w
 from public.api_booking_workflows a join public.bookings b on b.id=a.booking_id
 where b.id=substring(p_partner from 9)::uuid
 and b.partner_id='510e5ce5-60e7-4c51-82d5-0308bcf9b446'::uuid
 and a.prepared_quote->>'provider'='premtimi_live'
 and a.prepared_quote->'request'->>'partner_reference'=p_partner
 and a.provider_reference=p_supplier
 for update of b;
 if not found then
   v_disposition:='unmatched';
 elsif exists(select 1 from premtimi_live.delivery d where d.partner_reference=p_partner and d.changed_at>p_changed) then
   v_disposition:='older_observation';
 elsif w.state='provider_pending' and w.fulfilled_at is null and w.paid_at is not null and w.payment_intent is not null and w.local_status='pending' then
   -- Wake the existing payment-first reconciliation worker. It will GET the
   -- supplier status itself and retain its existing idempotency/refund rules.
   v_disposition:='wake_pending';
 elsif w.state='confirmed' and w.fulfilled_at is not null and w.local_status='paid'
 and (p_status in ('cancelled','rejected','expired') or p_event='booking.changed') then
   -- Post-confirmation supplier changes are reviewed by the owner; never
   -- issue a refund, rewrite the booking or create another supplier order here.
   review_status:='premtimi_live_'||case when p_status in ('cancelled','rejected','expired') then p_status else 'changed' end;
   update public.bookings set manual_review=true where id=w.booking_id and partner_id='510e5ce5-60e7-4c51-82d5-0308bcf9b446'::uuid and status='paid';
   if not exists(select 1 from public.booking_review_queue q where q.booking_id=w.booking_id::text and q.provider_key='premtimi_live' and q.provider_status=review_status and q.resolved is not true) then
     insert into public.booking_review_queue(booking_id,provider_key,provider_status,api_response)
     values(w.booking_id::text,'premtimi_live',review_status,jsonb_build_object('event_id',p_id,'reference',p_supplier,'status',p_status,'changed_at',p_changed)::text);
   end if;
   v_disposition:='manual_review';
 else
   v_disposition:='observed';
 end if;
 update premtimi_live.delivery set disposition=v_disposition where event_id=p_id;
 return jsonb_build_object('disposition',v_disposition,'booking_id',case when v_disposition='wake_pending' then w.booking_id else null end);
end $function$
;
