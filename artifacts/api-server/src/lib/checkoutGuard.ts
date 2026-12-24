import { getStripe } from "./stripe";
import { logger } from "./logger";

/**
 * One open Stripe Checkout per thing being paid (a tuition installment, a
 * flexible balance, an application fee or a course enrollment).
 *
 * Two tabs, or a second click after the first checkout page was left open,
 * each made a session for the same amount; both could be paid, and the money
 * overshot the balance (fixed plans: the second payment was even dropped by
 * the webhook). Before a new session is made, the previous one is looked up
 * on the school's own Stripe account:
 *   open                  -> expired (it can no longer be paid)
 *   paid, not recorded    -> refused: that payment is still going through
 *   finished unpaid, its payment still processing (a bank debit takes days)
 *                         -> refused: a second checkout could pay it twice
 *   anything else         -> fine (a failed or cancelled payment can be retried)
 * Requests for the same thing run one after the other on this instance, and
 * re-read the previous session inside that turn, so two at once can't both
 * miss it. (Across instances a payment can still overshoot; the webhook then
 * records it as credit and tells the school, see routes/stripe-webhook.ts.)
 */

const locks = new Map<string, Promise<unknown>>();
/** Runs calls with the same key one after the other (on this instance). */
export function inTurn<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined);
  locks.set(key, tail);
  void tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key);
  });
  return run;
}

type SessionLike = { id: string; status?: string | null; payment_status?: string | null; payment_intent?: string | { id: string } | null };
const piOf = (s: SessionLike): string | null => (typeof s.payment_intent === "string" ? s.payment_intent : s.payment_intent?.id) ?? null;

/**
 * Closes a checkout that must not be paid any more (the thing it pays for was
 * declined). Best effort: a session already completed is left alone (the
 * webhook records that payment and tells the school), and errors are logged.
 */
export async function closeOpenCheckout(sessionId: string | null | undefined, stripeAccount: string | null | undefined): Promise<void> {
  if (!sessionId || !stripeAccount) return;
  try {
    const stripe = getStripe();
    const s = (await stripe.checkout.sessions.retrieve(sessionId, undefined, { stripeAccount })) as unknown as SessionLike;
    if (s?.status === "open") await stripe.checkout.sessions.expire(sessionId, undefined, { stripeAccount });
  } catch (err) {
    logger.warn({ err: (err as Error)?.message }, "[checkout] could not close a checkout session");
  }
}

export async function withSingleCheckout<T extends { id: string }>(opts: {
  lockKey: string;
  stripeAccount: string;
  /** The session made last time (read fresh, inside the turn). */
  currentSessionId: () => Promise<string | null>;
  /** Whether a paid session's PaymentIntent is already in our books. */
  isRecorded: (paymentIntentId: string) => Promise<boolean>;
  /** Still something to pay (read fresh, inside the turn). */
  stillDue?: () => Promise<boolean>;
  create: () => Promise<T>;
  store: (session: T) => Promise<void>;
}): Promise<{ ok: true; session: T } | { ok: false; code: "payment_processing" | "payment_pending" | "nothing_due" }> {
  return inTurn(opts.lockKey, async () => {
    if (opts.stillDue && !(await opts.stillDue())) return { ok: false as const, code: "nothing_due" as const };
    const prevId = await opts.currentSessionId();
    if (prevId) {
      const stripe = getStripe();
      // Null: Stripe says there is no such session on this account (the school
      // connected another account since). "unknown": Stripe couldn't be asked.
      const look = async (): Promise<SessionLike | null | "unknown"> => {
        try {
          return (await stripe.checkout.sessions.retrieve(prevId, undefined, { stripeAccount: opts.stripeAccount })) as unknown as SessionLike;
        } catch (err) {
          logger.warn({ err: (err as Error)?.message }, "[checkout] could not look up the previous checkout session");
          const e = err as { statusCode?: number; code?: string };
          // No such session, or the account is no longer ours to ask: nothing of ours can be open there.
          return e?.statusCode === 404 || e?.statusCode === 403 || e?.code === "resource_missing" || e?.code === "account_invalid" ? null : "unknown";
        }
      };
      let prev = await look();
      // Can't tell whether the previous checkout is still open, or paid and
      // not recorded yet: refuse rather than open a second one beside it
      // (the payer could pay both), as for a payment that can't be looked up.
      if (prev === "unknown") return { ok: false as const, code: "payment_processing" as const };
      if (prev?.status === "open") {
        try {
          await stripe.checkout.sessions.expire(prevId, undefined, { stripeAccount: opts.stripeAccount });
          prev = { ...prev, status: "expired" };
        } catch {
          // Completed a moment ago? Look again. Still open: refuse rather than open a second one.
          prev = await look();
          if (prev === "unknown" || prev?.status === "open") return { ok: false as const, code: "payment_processing" as const };
        }
      }
      if (prev?.status === "complete" && prev.payment_status === "paid") {
        const pi = piOf(prev);
        if (pi && !(await opts.isRecorded(pi))) return { ok: false as const, code: "payment_processing" as const };
      }
      // Checkout finished but the money hasn't arrived yet (bank debit and
      // other delayed methods): ask Stripe about the payment itself. While it
      // is processing, a second checkout could take the money twice. Can't
      // tell (Stripe unreachable): refuse rather than risk it.
      if (prev?.status === "complete" && prev.payment_status !== "paid") {
        const pi = piOf(prev);
        if (pi) {
          let piStatus: string | null = null;
          try {
            const intent = (await stripe.paymentIntents.retrieve(pi, undefined, { stripeAccount: opts.stripeAccount })) as unknown as { status?: string };
            piStatus = intent.status ?? null;
          } catch (err) {
            logger.warn({ err: (err as Error)?.message }, "[checkout] could not look up the previous payment");
            return { ok: false as const, code: "payment_processing" as const };
          }
          if (piStatus === "processing" || piStatus === "requires_capture" || piStatus === "succeeded") {
            return { ok: false as const, code: piStatus === "succeeded" ? ("payment_processing" as const) : ("payment_pending" as const) };
          }
        }
      }
    }
    const session = await opts.create();
    await opts.store(session);
    return { ok: true as const, session };
  });
}
