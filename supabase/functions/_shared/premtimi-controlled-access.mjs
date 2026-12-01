// Premtimi-only controlled access while public sales are closed.
//
// Default: OFF. A user may see Premtimi offers, quote options, create a
// booking and pay while partners.api_enabled=false ONLY when ALL hold:
//   1. Edge env PREMTIMI_CONTROLLED_ACCESS_ENABLED === 'true'
//   2. Edge env PREMTIMI_CONTROLLED_USER_ID equals the caller's verified
//      Supabase auth user id (the server names the single owner account)
//   3. profiles.role === 'admin' for that user (existing Ride24 admin role)
//   4. partners.api_settings.premtimi_controlled_live === true (DB kill switch)
//   5. the partner row is active and its environment binding resolves.
// Booking creation and payment additionally require the LIVE environment;
// in sandbox the owner may only browse and quote.
// Turning off any of 1, 2 or 4 closes every entry point immediately.
// Nothing here applies to other partners or to public sales.

import {PREMTIMI_PARTNER_ID, premtimiEnvironment} from './premtimi-environment.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const defaultEnv = name => (typeof Deno !== 'undefined' ? Deno.env.get(name) : undefined);
const deny = reason => ({allowed: false, canBook: false, reason});

// Cheap pre-check so that no extra work happens for anyone while the mode is off.
export function premtimiControlledModeConfigured(env = defaultEnv) {
  return env('PREMTIMI_CONTROLLED_ACCESS_ENABLED') === 'true' &&
    UUID.test(String(env('PREMTIMI_CONTROLLED_USER_ID') || '').trim());
}

// Verified user id from the request's Supabase JWT, or null (anonymous,
// anon key, expired or forged token). Uses the existing auth.getUser check.
export async function verifiedUserId(admin, req) {
  const header = req.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token) return null;
  try {
    const {data, error} = await admin.auth.getUser(token);
    return error || !data?.user?.id ? null : data.user.id;
  } catch { return null; }
}

export async function premtimiControlledAccess(admin, userId, env = defaultEnv) {
  if (!premtimiControlledModeConfigured(env)) return deny('CONTROLLED_MODE_OFF');
  const owner = String(env('PREMTIMI_CONTROLLED_USER_ID')).trim().toLowerCase();
  if (typeof userId !== 'string' || userId.toLowerCase() !== owner) return deny('NOT_CONTROLLED_USER');
  const one = async query => { const {data, error} = await query; if (error) throw Error('LOOKUP_FAILED'); return data; };
  let profile, partner, credentials;
  try {
    [profile, partner, credentials] = await Promise.all([
      one(admin.from('profiles').select('role').eq('id', userId).maybeSingle()),
      one(admin.from('partners').select('api_enabled,api_settings,active,account_status,provider_type')
        .eq('id', PREMTIMI_PARTNER_ID).maybeSingle()),
      one(admin.from('partner_api_credentials').select('partner_id,api_url')
        .eq('partner_id', PREMTIMI_PARTNER_ID).maybeSingle()),
    ]);
  } catch { return deny('LOOKUP_FAILED'); }
  if (profile?.role !== 'admin') return deny('ADMIN_REQUIRED');
  if (!partner || partner.active !== true || partner.account_status !== 'active' || partner.provider_type !== 'api')
    return deny('PARTNER_UNAVAILABLE');
  if (partner.api_settings?.premtimi_controlled_live !== true) return deny('CONTROLLED_MODE_OFF');
  if (partner.api_enabled === true) return deny('PUBLIC_SALES_OPEN');
  let environment;
  try {
    environment = premtimiEnvironment({...credentials,
      premtimi_environment: partner.api_settings?.premtimi_environment ?? 'sandbox'}, env).name;
  } catch { return deny('ENVIRONMENT_UNAVAILABLE'); }
  return {allowed: true, environment, canBook: environment === 'live'};
}

export {premtimiControlledPayer} from './premtimi-environment.mjs';
