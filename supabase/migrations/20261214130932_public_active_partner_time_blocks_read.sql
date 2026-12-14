-- Public opening-hour data only; the existing owner write policies are unchanged.
grant select (id, partner_id, location_id, applies_to, starts_at, ends_at, active)
on public.partner_time_blocks to anon;

create policy time_block_read_public_active_locations
on public.partner_time_blocks
for select to anon, authenticated
using (
  active is true
  and exists (
    select 1 from public.partners p
    where p.id = partner_time_blocks.partner_id
      and p.active is true
      and p.account_status = 'active'
      and coalesce(p.provider_type, 'local') = 'local'
  )
  and (
    location_id is null
    or exists (
      select 1 from public.partner_locations l
      where l.id = partner_time_blocks.location_id
        and l.partner_id = partner_time_blocks.partner_id
        and l.active is true
        and l.operator_hidden is not true
    )
  )
);
notify pgrst, 'reload schema';
