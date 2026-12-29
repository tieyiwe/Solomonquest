import { supabaseAdmin } from "./supabase";
import { TtlCache } from "./ttlCache";

/**
 * CORS for schools on their own web address. A school with a verified custom
 * domain gets the app served there (App.tsx looks the school up by host), and
 * the browser sends that address as `Origin` on every write, even to the
 * same site. Only ALLOWED_ORIGINS were accepted, so every write from a
 * custom domain (applying, enrolling, anything signed in) was refused with
 * "CORS not allowed".
 *
 * Accepted: exactly `https://<host>` where <host> is a school's custom domain
 * in status "verified" and the school is not archived. Anything else (http,
 * a port, a path, a domain still waiting for DNS, a look-alike) is refused.
 * Answers are kept for a minute per host, so probing random origins costs one
 * indexed lookup each at most once a minute.
 */

/** Host -> the school it belongs to, or "". */
const verifiedHosts = new TtlCache<string>(60_000, 1000);

export async function isVerifiedSchoolOrigin(origin: string): Promise<boolean> {
  return (await schoolOfOrigin(origin)) !== null;
}

/** The school whose verified address this is, or null. The school runs that address: what is sent there is in its hands. */
export async function schoolOfOrigin(origin: string): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port || origin !== `https://${url.host}`) return null;
  const host = url.hostname.toLowerCase();
  if (host.length > 253 || !/^[a-z0-9.-]+$/.test(host)) return null;
  try {
    return (await verifiedHosts.wrap(`domain:${host}`, async () => {
      const { data, error } = await supabaseAdmin
        .from("schools")
        .select("id")
        .eq("custom_domain", host)
        .eq("custom_domain_status", "verified")
        .is("deleted_at", null)
        .limit(1);
      if (error) throw error;
      return ((data ?? [])[0]?.id as string | undefined) ?? "";
    })) || null;
  } catch {
    return null;
  }
}
