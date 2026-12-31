// Isolated Stripe test checkout only. Production remains a hard stop, not an
// environment variable that accidentally opens public sales.
export function gcSandboxCheckoutEnabled(env) {
  const raw=env("SUPABASE_URL")||"";
  let u;try{u=new URL(raw);}catch{return false;}
  const isolated= !raw.includes("zwyerdeuvyzgkgwglowr") &&
    (["localhost","127.0.0.1","[::1]","kong","host.docker.internal"].includes(u.hostname)
      || (u.protocol==="https:"&&u.hostname.endsWith(".supabase.co")));
  return isolated&&env("RIDE24_DEPLOYMENT_ENVIRONMENT")==="test"
    &&env("GOCARS_SANDBOX_CHECKOUT_ENABLED")==="true"
    &&env("GOCARS_SANDBOX_WRITE_ALLOWED")==="true"
    &&/^sk_test_/.test(env("STRIPE_SECRET_KEY")||"");
}
export function gcSandboxCredentialAllowed(credentials,env) {
  if(!gcSandboxCheckoutEnabled(env))return false;
  try {
    const u=new URL(credentials.api_url);
    return u.hostname==="sandbox.gocars.gr"&&u.protocol==="https:"&&u.pathname.replace(/\/$/,"")==="/api/v2"
      &&credentials.gocars_config?.host===u.hostname&&credentials.gocars_config?.reviewed===true
      &&credentials.gocars_config?.sandbox_checkout_approved===true&&credentials.auth_type==="bearer";
  }catch{return false;}
}
