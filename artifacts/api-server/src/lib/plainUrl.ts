import type { NextFunction, Request, Response } from "express";

/**
 * An address Express would read differently from the way it is written is
 * refused before anything else sees it. Browsers never send one.
 *
 * Given a "#", a stray non-ASCII byte or a full "http://host/…" address,
 * Express cuts the path out of it and still finds the route, while the
 * guards that compare the address itself (what a helper may do, the features
 * a school switched off, School assist) saw text that matched none of their
 * rules: PATCH /users/:id/role# changed a role from inside a help session.
 */
export function plainUrl(req: Request, res: Response, next: NextFunction): void {
  if (/^[^/]|#|[^\x21-\x7e]/.test(req.url)) {
    res.status(400).json({ error: "Bad request" });
    return;
  }
  next();
}
