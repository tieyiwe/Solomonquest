/**
 * The rows of a read that a payment (or anything else that must not be lost)
 * depends on. PostgREST errors come back as a value: ignoring `error` turned
 * "the database could not answer" into "there is no such row", and a Stripe
 * event was then answered 200 and never sent again. Throwing instead makes
 * the webhook answer 500, so Stripe asks again.
 */
export function must<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}
