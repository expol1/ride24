-- DRAFT, NOT APPLIED. Apply only after Arvent returns EDO / AOE in GET /locations
-- and live offers pass verification (TZX already has dictionary entries).
-- Names: Arvent/Mustafa 2026-11-30; Polish forms follow existing entries
-- (e.g. "Lotnisko Kayseri–Erkilet (ASR)").

insert into public.locations_dictionary (category, name_en, name_pl, keywords, slug, parent_country_en, parent_region_en)
select * from (values
  ('region',   'Balıkesir', 'Balıkesir', 'Balıkesir, Balikesir', 'tr-region-balikesir', 'Turkey', null),
  ('city',     'Edremit',   'Edremit',   'Edremit',              'tr-city-edremit',     'Turkey', 'Balıkesir'),
  ('location', 'Balıkesir Koca Seyit Airport (EDO)', 'Lotnisko Balıkesir Koca Seyit – Edremit (EDO)',
               'EDO, Edremit Airport, Koca Seyit, Balikesir Airport, lotnisko Edremit, lotnisko Balikesir',
               'balikesir-koca-seyit-airport-edo', 'Turkey', 'Balıkesir'),
  ('region',   'Eskişehir', 'Eskişehir', 'Eskişehir, Eskisehir', 'tr-region-eskisehir', 'Turkey', null),
  ('city',     'Eskişehir', 'Eskişehir', 'Eskişehir, Eskisehir', 'tr-city-eskisehir',   'Turkey', 'Eskişehir'),
  ('location', 'Eskişehir Hasan Polatkan Airport (AOE)', 'Lotnisko Eskişehir Hasan Polatkan (AOE)',
               'AOE, Eskisehir Airport, Hasan Polatkan, lotnisko Eskisehir',
               'eskisehir-hasan-polatkan-airport-aoe', 'Turkey', 'Eskişehir')
) v(category, name_en, name_pl, keywords, slug, parent_country_en, parent_region_en)
where not exists (select 1 from public.locations_dictionary d where d.slug = v.slug);
