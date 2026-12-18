import { createRemoteJWKSet, decodeProtectedHeader, errors as joseErrors, jwtVerify } from "jose";
import { supabaseAdmin, supabaseUrl } from "./supabase";
import { logger } from "./logger";

// Supabase's asymmetric (ES256) JWT signing keys are published here. `jose`
// fetches and caches them, and transparently handles key rotation (a token
// signed with a newly-rotated key just resolves against a re-fetched set).
const jwks = supabaseUrl
  ? createRemoteJWKSet(new URL(`${supabaseUrl}/auth/v1/.well-known/jwks.json`))
  : null;

// What a Supabase user access token always carries. Pinning these means a
// JWT signed by the same project keys for some other purpose (another
// audience, a different issuer) is never accepted as a user session.
const ISSUER = supabaseUrl ? `${supabaseUrl.replace(/\/+$/, "")}/auth/v1` : undefined;
const AUDIENCE = "authenticated";
const ASYMMETRIC_ALGS = ["ES256", "RS256", "EdDSA"];

if (!jwks) {
  logger.warn(
    "SUPABASE_URL not set — cannot verify tokens locally against Supabase's JWKS endpoint. Every authenticated request will fall back to a network call to Supabase's Auth API."
  );
}

export interface VerifiedUser {
  id: string;
}

/**
 * Verifies a Supabase access token and returns the user id it belongs to,
 * or null if it's invalid/expired.
 *
 * Verifies the JWT locally against Supabase's public JWKS — no network
 * call to the Auth API, no shared secret to manage — pinning the algorithm
 * (asymmetric only), the audience ("authenticated") and the issuer (this
 * project's /auth/v1). Falls back to the network call
 * (supabaseAdmin.auth.getUser) only when the local check can't decide: a
 * project still using the older HS256 shared-secret signing mode, a key
 * not in the cached set, a JWKS fetch error. A forged, tampered, expired or
 * wrong-audience token is rejected locally, so auth never breaks regardless
 * of which signing mode is active and junk tokens never reach the Auth API.
 *
 * Trade-off worth knowing: local verification only checks the token's
 * signature and expiry, not whether the underlying session was explicitly
 * revoked server-side (e.g. an admin force-signing someone out) before the
 * token's own expiry — that takes effect once the token naturally expires
 * (Supabase's default access token lifetime is 1 hour), not instantly.
 */
export async function verifyAccessToken(token: string): Promise<VerifiedUser | null> {
  // Not even a JWT: Supabase would reject it too, so don't spend an Auth API
  // call (billed and rate-limited) on it. Same for a token that names no
  // algorithm we could ever accept ("none", or anything unknown).
  let alg: string | undefined;
  try {
    alg = decodeProtectedHeader(token).alg;
  } catch {
    return null;
  }
  if (alg !== "HS256" && !ASYMMETRIC_ALGS.includes(alg ?? "")) return null;

  if (jwks && alg !== "HS256") {
    try {
      const { payload } = await jwtVerify(token, jwks, {
        algorithms: ASYMMETRIC_ALGS,
        audience: AUDIENCE,
        ...(ISSUER ? { issuer: ISSUER } : {}),
      });
      const sub = payload.sub;
      if (typeof sub === "string" && sub) return { id: sub };
      return null;
    } catch (err) {
      // A bad signature, an expired token or the wrong audience is a
      // definite no: asking the Auth API as well would only let anyone
      // turn junk tokens into Auth API calls. Everything else (a rotated
      // key not in the cached set yet, a JWKS fetch error, an issuer that
      // differs because the project is behind a custom domain) falls
      // through to the network check below.
      if (
        err instanceof joseErrors.JWSSignatureVerificationFailed ||
        err instanceof joseErrors.JWTExpired ||
        (err instanceof joseErrors.JWTClaimValidationFailed && err.claim !== "iss")
      ) {
        return null;
      }
    }
  }

  // HS256 (older shared-secret signing mode) or local verification was
  // inconclusive: Supabase's Auth API decides.
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data.user) return null;
  return { id: data.user.id };
}
