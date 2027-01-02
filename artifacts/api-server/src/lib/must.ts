/**
 * The rows of a read that a payment (or anything else that must not be lost)
 * depends on. PostgREST errors come back as a value: ignoring `error` turned
 * "the database could not answer" into "there is no such row", and a Stripe
 * event was then answered 200 and never sent again. Throwing instead makes
 * the webhook answer 500, so Stripe asks again.
 */
export function must<T>(r: { data: T; error: DbError | null }): T {
  if (r.error) throw Object.assign(new Error(r.error.message), { dbCode: r.error.code });
  return r.data;
}

type DbError = { message: string; code?: string };

/** A table or column this database doesn't have yet: its SQL file wasn't run. */
export const notThere = (code: string | undefined): boolean => ["42P01", "PGRST205", "42703", "PGRST204"].includes(code ?? "");

/**
 * A read for work that goes on after the answer (a notice, a letter), which
 * nobody asks for again: up to three tries, then it throws. Reads only.
 */
export async function again<T>(read: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await read();
    } catch (err) {
      if (tries === 3) throw err;
      await new Promise((r) => setTimeout(r, 200 * tries));
    }
  }
}

/** must(), for a table that may not be there yet: null then. */
export function mustIfThere<T>(r: { data: T; error: DbError | null }): T | null {
  return r.error && notThere(r.error.code) ? null : must(r);
}
