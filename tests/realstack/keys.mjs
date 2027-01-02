import { signJwt } from "./jwt.mjs";
import { JWT_SECRET } from "./config.mjs";
// Test-only secret (config.mjs): signs the throwaway database's JWTs, nothing else.
export const SECRET = JWT_SECRET;
const far = Math.floor(Date.now() / 1000) + 10 * 365 * 86400;
export const SERVICE_KEY = signJwt({ role: "service_role", iss: "supabase", exp: far }, SECRET);
export const ANON_KEY = signJwt({ role: "anon", iss: "supabase", exp: far }, SECRET);
export const userToken = (id, email) => signJwt({ sub: id, role: "authenticated", aud: "authenticated", email, exp: Math.floor(Date.now() / 1000) + 6 * 3600 }, SECRET);
