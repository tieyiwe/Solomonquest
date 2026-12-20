/**
 * A person's initials for their avatar when they have no photo: the first
 * letter of the first name and of the last name ("Sam Patel" -> "SP"). With
 * only one name, the first letters of its first two words, or its first
 * letter. With no name at all, the first two letters of the e-mail's local
 * part ("jo.smith@..." -> "JO"). Empty only when there is nothing to go on
 * (the caller shows a person icon then, never a made-up letter).
 *
 * Letters are whole graphemes, so accents written as combining marks
 * ("E\u0301mile"), non-Latin scripts and emoji stay intact.
 */
const segmenter: { segment(s: string): Iterable<{ segment: string }> } | null =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new (Intl as unknown as { Segmenter: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter(undefined, { granularity: "grapheme" })
    : null;

function graphemes(s: string): string[] {
  if (segmenter) return Array.from(segmenter.segment(s), (x) => x.segment);
  return Array.from(s);
}

/** The first letter-like grapheme of a word (skips leading punctuation such as quotes or brackets). */
function firstLetter(word: string): string {
  for (const g of graphemes(word)) {
    if (/[\p{L}\p{N}\p{So}]/u.test(g)) return g;
  }
  return "";
}

const upper = (s: string) => s.toLocaleUpperCase();
const words = (s: string | null | undefined) => (s ?? "").trim().split(/[\s\u3000]+/).filter(Boolean);

export function personInitials(p: { firstName?: string | null; lastName?: string | null; email?: string | null } | null | undefined): string {
  const first = words(p?.firstName);
  const last = words(p?.lastName);
  if (first.length && last.length) return upper(firstLetter(first[0]) + firstLetter(last[last.length - 1]));
  const only = first.length ? first : last;
  if (only.length >= 2) return upper(firstLetter(only[0]) + firstLetter(only[only.length - 1]));
  if (only.length === 1) {
    const a = firstLetter(only[0]);
    if (a) return upper(a);
  }
  const local = (p?.email ?? "").split("@")[0] ?? "";
  const letters = graphemes(local).filter((g) => /[\p{L}\p{N}]/u.test(g));
  return upper(letters.slice(0, 2).join(""));
}

/** "First Last", else the e-mail, else "". */
export function personName(p: { firstName?: string | null; lastName?: string | null; email?: string | null } | null | undefined): string {
  const name = [p?.firstName, p?.lastName].map((s) => (s ?? "").trim()).filter(Boolean).join(" ");
  return name || (p?.email ?? "").trim();
}
