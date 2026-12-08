// Rent a Car Zone only: controlled access while public sales are closed.
//
// Default: OFF. A user may see Rent a Car Zone offers, quote options, create a
// booking and pay while partners.api_enabled=false ONLY when ALL hold:
//   1. Edge env RENTACARZONE_ENABLED === 'true' (master switch)
//   2. Edge env RENTACARZONE_CONTROLLED_ACCESS_ENABLED === 'true'
//   3. Edge env RENTACARZONE_CONTROLLED_USER_ID equals the caller's verified
//      Supabase auth user id (the server names the single owner account)
//   4. profiles.role === 'admin' for that user (existing Ride24 admin role)
//   5. partners.api_settings.rentacarzone_controlled_live === true (DB kill switch)
//   6. the partner row is active, api_enabled is false and its environment resolves.
// Booking creation and payment additionally require the LIVE environment: TEST
// offers are never shown on the production project, so in TEST the owner gets
// nothing more than before (local/test stacks keep their own TEST gates).
// Turning off any of 1, 2, 3 or 5 closes every entry point immediately.
// Nothing here applies to other partners or to public sales.

import {RCZ_PARTNER_ID, rczEnabled, rczEnvironment} from './rentacarzone-environment.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const defaultEnv = name => (typeof Deno !== 'undefined' ? Deno.env.get(name) : undefined);
const deny = reason => ({allowed: false, canBook: false, reason});

// Cheap pre-check so that no extra work happens for anyone while the mode is off.
export function rczControlledModeConfigured(env = defaultEnv) {
  return rczEnabled(env) && env('RENTACARZONE_CONTROLLED_ACCESS_ENABLED') === 'true' &&
    UUID.test(String(env('RENTACARZONE_CONTROLLED_USER_ID') || '').trim());
}

export async function rczControlledAccess(admin, userId, env = defaultEnv) {
  if (!rczControlledModeConfigured(env)) return deny('CONTROLLED_MODE_OFF');
  const owner = String(env('RENTACARZONE_CONTROLLED_USER_ID')).trim().toLowerCase();
  if (typeof userId !== 'string' || userId.toLowerCase() !== owner) return deny('NOT_CONTROLLED_USER');
  const one = async query => { const {data, error} = await query; if (error) throw Error('LOOKUP_FAILED'); return data; };
  let profile, partner;
  try {
    [profile, partner] = await Promise.all([
      one(admin.from('profiles').select('role').eq('id', userId).maybeSingle()),
      one(admin.from('partners').select('api_enabled,api_settings,active,account_status,provider_type')
        .eq('id', RCZ_PARTNER_ID).maybeSingle()),
    ]);
  } catch { return deny('LOOKUP_FAILED'); }
  if (profile?.role !== 'admin') return deny('ADMIN_REQUIRED');
  if (!partner || partner.active !== true || partner.account_status !== 'active' || partner.provider_type !== 'api')
    return deny('PARTNER_UNAVAILABLE');
  if (partner.api_settings?.rentacarzone_controlled_live !== true) return deny('CONTROLLED_MODE_OFF');
  if (partner.api_enabled === true) return deny('PUBLIC_SALES_OPEN');
  let environment;
  try {
    environment = rczEnvironment({partner_id: RCZ_PARTNER_ID,
      rentacarzone_environment: partner.api_settings?.rentacarzone_environment ?? 'test'}, env).name;
  } catch { return deny('ENVIRONMENT_UNAVAILABLE'); }
  // Only LIVE: a TEST quote never reaches a production client.
  if (environment !== 'live') return deny('LIVE_REQUIRED');
  return {allowed: true, environment, canBook: true};
}

// Public sales OR the controlled owner: the single entry decision used by
// search, booking options, booking creation and checkout.
export async function rczEntryAllowed(admin, partnerRow, userId, env = defaultEnv) {
  const {rczSalesOpen} = await import('./rentacarzone-environment.mjs');
  if (rczSalesOpen(partnerRow, env)) return true;
  if (!userId || !rczControlledModeConfigured(env)) return false;
  return (await rczControlledAccess(admin, userId, env)).canBook === true;
}

export {rczControlledPayer} from './rentacarzone-environment.mjs';
