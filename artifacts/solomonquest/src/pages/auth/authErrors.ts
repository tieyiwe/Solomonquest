import { getLocale, t } from "@/i18n";

// Sign-in service messages people actually see, shown in their language.
// English shows the service's own wording unchanged; anything unrecognised passes through.
// The browser's words, not the service's: never shown as they are, in any language.
const NETWORK = /^(failed to fetch|load failed|networkerror.*|network request failed)$/i;
const KNOWN: [RegExp, string][] = [
  [/^invalid login credentials$/i, "auth.errors.invalidCredentials"],
  [/^email not confirmed$/i, "auth.errors.emailNotConfirmed"],
  [/^user already registered$/i, "auth.errors.alreadyRegistered"],
  [/rate limit|too many requests/i, "auth.errors.rateLimited"],
  [NETWORK, "auth.errors.network"],
];

/** A readable message for a sign-in/sign-up error, or `fallback` when there is none. */
export function authErrorMessage(error: unknown, fallback: string): string {
  const msg =
    error instanceof Error && error.message ? error.message : typeof error === "string" && error ? error : "";
  // The sign-in service fell over (it couldn't send the e-mail, say): its library then gives "{}" for a message.
  if (!msg || /^\s*([[{<]|\[object)/.test(msg)) return fallback;
  if (getLocale() === "en" && !NETWORK.test(msg.trim())) return msg;
  for (const [re, key] of KNOWN) if (re.test(msg.trim())) return t(key);
  return msg;
}
