import type { NextFunction, Request, Response } from "express";
import { logger } from "./logger";

/**
 * A value the database can't read is the sender's mistake, not a fault.
 *
 * Many routes answer 500 with whatever the database said. For two of its
 * answers that is wrong: a value that isn't one of the column's kind (an id
 * that is no id, a number too large, "2026-02-30") is a 400, and "change this
 * row" where there is no such row is a 404. As a 500 they asked the person to
 * try again, and anybody could fill the Health page's error count with them.
 *
 * Mounted after honestFailures (lib/dbFailures.ts), so it speaks first: when
 * the database really failed during the request, that still wins.
 */
const NOT_A_VALUE = /^(?:[a-z ]+ failed: )?(?:invalid input syntax for type |date\/time field value out of range|value "[^"]*" is out of range for type |(?:smallint|integer|bigint|numeric field) (?:out of range|overflow)|invalid input value for enum |time zone displacement out of range|timestamp out of range)/i;
const NO_ROW = /^(?:JSON object requested, multiple \(or no\) rows returned|Cannot coerce the result to a single JSON object)$/;

export function badInputIsNotAFault(req: Request, res: Response, next: NextFunction): void {
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    const said = (body as { error?: unknown } | null)?.error;
    if (res.statusCode === 500 && typeof said === "string") {
      const status = NO_ROW.test(said) ? 404 : NOT_A_VALUE.test(said) ? 400 : 0;
      if (status) {
        logger.warn({ path: req.path, status, dbError: said.slice(0, 300) }, "A value the database can't use");
        res.status(status);
        return json({ ...(body as object), error: status === 404 ? "Not found" : "That request could not be completed." });
      }
    }
    return json(body);
  };
  next();
}
