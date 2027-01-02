/**
 * A form that is open while its record is read again (coming back to the tab,
 * or saving another card of the same page): what the person changed stays, the
 * rest follows the record. `from` is what the form was last filled with.
 */
export function mergeFresh<T extends object>(typed: T, from: T, now: T): T {
  const out = { ...now };
  for (const k of Object.keys(now) as (keyof T)[]) if (JSON.stringify(typed[k]) !== JSON.stringify(from[k])) out[k] = typed[k];
  return out;
}
