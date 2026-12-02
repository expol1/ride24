// Explicit sandbox-only test. A successful run ends with a cancelled fictional booking.
import {certifyPremtimi} from '../supabase/functions/_shared/premtimi-certification.mjs';
console.log(await certifyPremtimi(process.env.PREMTIMI_SANDBOX_API_KEY));
