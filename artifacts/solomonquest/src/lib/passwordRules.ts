/**
 * The one rule for a new password, used everywhere an account gets one
 * (start a school, accept an invitation, set or reset a password, change it
 * on the profile). Signing in is NOT checked against it, so accounts made
 * before the rule keep working.
 *
 * At least 8 characters (or more, when the platform asks for more), an uppercase letter, a lowercase letter and a number.
 * Letters count in any alphabet (É, Ç, Ñ…), digits in any script.
 */
const PASSWORD_MIN_LENGTH = 8;
let minLength = PASSWORD_MIN_LENGTH;
/** The console (Advanced Settings) can ask for longer ones (lib/platformStatus.ts), never for shorter. */
export const passwordMinLength = (): number => minLength;
export function setPasswordMinLength(n: number): void {
  minLength = Number.isInteger(n) ? Math.max(PASSWORD_MIN_LENGTH, n) : PASSWORD_MIN_LENGTH;
}

export type PasswordRule = "length" | "upper" | "lower" | "number";

export const PASSWORD_RULES: PasswordRule[] = ["length", "upper", "lower", "number"];

export function passwordChecks(pw: string): Record<PasswordRule, boolean> {
  return {
    length: [...pw].length >= minLength,
    upper: /\p{Lu}/u.test(pw),
    lower: /\p{Ll}/u.test(pw),
    number: /\p{Nd}/u.test(pw),
  };
}

export function isStrongPassword(pw: string): boolean {
  const c = passwordChecks(pw);
  return PASSWORD_RULES.every((r) => c[r]);
}
