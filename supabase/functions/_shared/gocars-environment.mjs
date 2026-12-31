// Isolated Stripe test checkout; live uses the independent gated binding below.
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

// LIVE stays closed by default. A future release needs independently verified
// evidence, not just a key or a successful GET. No sandbox IDs/certification
// can pass this tenant binding.
export function gcLiveProject(env){
  try{return new URL(env("SUPABASE_URL")||"").hostname==="zwyerdeuvyzgkgwglowr.supabase.co"&&/^sk_live_/.test(env("STRIPE_SECRET_KEY")||"");}catch{return false;}
}
export function gcLiveBindingAllowed(c,env) {
  if(!gcLiveProject(env))return false;
  try {
    const u=new URL(c.api_url),x=c.gocars_config;
    return u.protocol==="https:"&&u.hostname.endsWith(".gocars.gr")&&u.hostname!=="sandbox.gocars.gr"&&u.pathname.replace(/\/$/,"")==="/api/v2"
      &&!u.search&&!u.hash&&!u.username&&!u.password&&!u.port
      &&c.auth_type==="bearer"&&typeof c.bearer_token==="string"&&c.bearer_token.trim().length>0
      &&typeof c.gocars_consume_rate==="function"
      &&x?.host===u.hostname&&x.reviewed===true&&x.currency==="EUR"&&x.live_read_verified===true
      &&x.sandbox_e2e_verified===true&&x.shared_rate_verified===true&&x.commercial_terms_verified===true
      &&x.model_based_verified===true&&x.customer_fields_verified===true;
  }catch{return false;}
}
export function gcLiveEntryEnabled(env){
  return gcLiveProject(env)&&env("GOCARS_LIVE_SALES_APPROVED")==="true"&&env("GOCARS_LIVE_WRITE_ALLOWED")==="true"&&env("GOCARS_STRIPE_FIRST_APPROVED")==="true"&&env("GOCARS_LIVE_CANCELLATION_ALLOWED")==="true";
}
export function gcLiveActivationAllowed(c,env){
  return gcLiveEntryEnabled(env)&&gcLiveBindingAllowed(c,env)&&c.gocars_account_active===true;
}
export function gcLiveCredentialAllowed(c,env){
  return gcLiveActivationAllowed(c,env)&&c.gocars_api_enabled===true;
}
export function gcCheckoutAllowed(c,env,email){
  if(gcLiveCredentialAllowed(c,env))return true;
  return gcSandboxCredentialAllowed(c,env)&&String(email||"").endsWith("@example.com");
}
export function gcPreparedEnvironment(c,env){
  if(gcLiveCredentialAllowed(c,env))return "live";
  if(gcSandboxCredentialAllowed(c,env))return "sandbox";
  return null;
}
