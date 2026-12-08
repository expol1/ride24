// LOCAL TEST ONLY: stands in for https://deno.land/std@0.224.0/http/server.ts in the
// local function host, so each function's handler is registered with the host
// instead of opening its own port. The handler itself is the real function code.
export function serve(handler: unknown, options?: unknown) {
  const h = typeof handler === 'function' ? handler : (handler as any)?.handler;
  return (Deno as any).serve(options ?? {}, h);
}
