/**
 * The one rule for a new password, used everywhere an account gets one
 * (start a school, accept an invitation, set or reset a password, change it
 * on the profile). Signing in is NOT checked against it, so accounts made
 * before the rule keep working.
 *
 * At least 8 characters, an uppercase letter, a lowercase letter and a number.
 * Letters count in any alphabet (É, Ç, Ñ…), digits in any script.
 */
export const PASSWORD_MIN_LENGTH = 8;

export type PasswordRule = "length" | "upper" | "lower" | "number";

export const PASSWORD_RULES: PasswordRule[] = ["length", "upper", "lower", "number"];

export function passwordChecks(pw: string): Record<PasswordRule, boolean> {
  return {
    length: [...pw].length >= PASSWORD_MIN_LENGTH,
    upper: /\p{Lu}/u.test(pw),
    lower: /\p{Ll}/u.test(pw),
    number: /\p{Nd}/u.test(pw),
  };
}

export function isStrongPassword(pw: string): boolean {
  const c = passwordChecks(pw);
  return PASSWORD_RULES.every((r) => c[r]);
}
