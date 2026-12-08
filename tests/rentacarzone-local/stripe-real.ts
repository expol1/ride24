// LOCAL TEST ONLY – real Stripe TEST mode (import-map-real-stripe.json).
// The REAL Stripe SDK with two local-only changes; production code is unchanged:
//  * every Stripe call goes through fetch, so the local host's outbound guard
//    applies (only api.stripe.com is added in this mode);
//  * Checkout return URLs that point at the production site
//    (https://ride24.pl/klient.html...) are rewritten to the local host's
//    /__local/payment-return page, so a TEST payment never lands on production.
// Refuses anything but a Stripe TEST secret key.
import Stripe from 'npm:stripe@14.0.0'; // the real SDK (import-map scope for this file)

const PRODUCTION_RETURN = 'https://ride24.pl/klient.html';

export function localReturnUrl(url: unknown, localBase = Deno.env.get('SUPABASE_URL') ?? '') {
  if (typeof url !== 'string' || !url.startsWith(PRODUCTION_RETURN)) return url;
  const base = new URL(localBase);
  if (base.hostname !== '127.0.0.1' && base.hostname !== 'localhost') throw Error('LOCAL_ONLY: return URL base must be local');
  return new URL('/__local/payment-return' + url.slice(PRODUCTION_RETURN.length), base).href;
}

export default class LocalTestStripe extends (Stripe as any) {
  constructor(key: string, options: Record<string, unknown> = {}) {
    if (!/^sk_test_/.test(String(key ?? ''))) throw Error('LOCAL_ONLY: Stripe TEST secret key required');
    super(key, {...options, httpClient: (Stripe as any).createFetchHttpClient()});
    const sessions = (this as any).checkout.sessions;
    const create = sessions.create.bind(sessions);
    sessions.create = (params: Record<string, unknown>, requestOptions?: unknown) =>
      create({...params, success_url: localReturnUrl(params?.success_url), cancel_url: localReturnUrl(params?.cancel_url)}, requestOptions);
  }
}
