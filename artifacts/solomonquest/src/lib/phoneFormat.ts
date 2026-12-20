/**
 * Puts dashes between the groups of a phone number, so it reads the same
 * whether or not the person typed them.
 *
 *   5551234567        -> 555-123-4567
 *   +15551234567      -> +1 555-123-4567
 *   +33612345678      -> +33 612-345-678
 *   +2250701020304    -> +225 070-102-0304
 *
 * The country code is recognised from the ITU list (codes are prefix-free:
 * 1 and 7 are one digit, the two-digit ones are listed, all others are
 * three). Without "+", the number is taken as a local one: 3-4 for seven
 * digits, 3-3-4 for ten, otherwise groups of three with a final group of up
 * to four.
 * Anything that isn't a digit or a leading "+" is dropped; an extension
 * ("x123", "ext. 12") is kept after a space.
 */
const TWO_DIGIT_CODES = new Set([
  "20", "27", "30", "31", "32", "33", "34", "36", "39", "40", "41", "43", "44", "45", "46", "47", "48", "49",
  "51", "52", "53", "54", "55", "56", "57", "58", "60", "61", "62", "63", "64", "65", "66",
  "81", "82", "84", "86", "90", "91", "92", "93", "94", "95", "98",
]);

export const PHONE_MAX_DIGITS = 15; // E.164

function countryCodeLength(digits: string): number {
  if (digits.startsWith("1") || digits.startsWith("7")) return 1;
  if (TWO_DIGIT_CODES.has(digits.slice(0, 2))) return 2;
  return 3;
}

/** Groups of three, the last group taking up to four (never a lone digit at the end). */
function groupNational(d: string): string {
  if (d.length <= 4) return d;
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  const groups: string[] = [];
  let i = 0;
  while (d.length - i > 4) {
    groups.push(d.slice(i, i + 3));
    i += 3;
  }
  groups.push(d.slice(i));
  return groups.join("-");
}

/** Local (no "+") numbers while typing: 3-4 for seven digits (555-0199), 3-3-4 for ten, the rest grouped as above. */
function groupLocal(d: string): string {
  if (d.length <= 3) return d;
  if (d.length <= 7) return `${d.slice(0, 3)}-${d.slice(3)}`;
  if (d.length <= 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  return groupNational(d);
}

export function formatPhone(input: string): string {
  if (!input) return "";
  const ext = /\s*(?:x|ext\.?|extension)\s*(\d{1,6})\s*$/i.exec(input);
  const main = ext ? input.slice(0, ext.index) : input;
  const plus = main.trim().startsWith("+") || main.trim().startsWith("00");
  let digits = main.replace(/\D/g, "");
  if (main.trim().startsWith("00")) digits = digits.slice(2);
  digits = digits.slice(0, PHONE_MAX_DIGITS);
  let out: string;
  if (!plus) out = groupLocal(digits);
  else if (!digits) out = "+";
  else {
    const n = Math.min(countryCodeLength(digits), digits.length);
    const cc = digits.slice(0, n);
    const rest = digits.slice(n);
    out = rest ? `+${cc} ${groupNational(rest)}` : `+${cc}`;
  }
  return ext && out ? `${out} x${ext[1]}` : out;
}

/** How many digits a formatted or raw number holds (for "is it long enough"). */
export function phoneDigitCount(v: string): number {
  return v.replace(/\D/g, "").length;
}
