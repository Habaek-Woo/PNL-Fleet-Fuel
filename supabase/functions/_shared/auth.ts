// Shared auth for dashboard edge functions. A Supabase user JWT (Authorization: Bearer) is the only way in —
// the pw=/k= shared passwords were removed; interpret-report additionally accepts the service-role key for the bot.
// Admin = app_metadata.role === 'admin' (server-set, users can't edit it).
const SURL = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

// ponytail: verify via /auth/v1/user instead of local jose — no deps, honors revoked sessions; one extra fetch per call is fine at dashboard rates.
export async function verifyUser(req: Request): Promise<any | null> {
  const auth = req.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  try {
    const r = await fetch(`${SURL}/auth/v1/user`, { headers: { apikey: KEY, Authorization: auth } });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

export function isAdminUser(user: any): boolean {
  return user?.app_metadata?.role === "admin";
}
