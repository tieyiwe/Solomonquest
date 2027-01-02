import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { isLocale, type Locale } from "../i18n/core";
import { schoolLocale } from "../i18n/recipients";
import { audiencesForRole, getSop, listSops, localeFromAcceptLanguage, type SopReader } from "../sops";
import { isSchoolOwner } from "../lib/tenant";
import { isViewOnly } from "../lib/viewSession";

/**
 * SOP hub: step-by-step procedures for school staff.
 *
 *   GET /sops      → the SOPs the caller's role may read (summaries)
 *   GET /sops/:id  → one SOP in full; 404 when it doesn't exist or the
 *                    caller's role may not read it (same answer, so an
 *                    admin-only SOP's existence isn't revealed)
 *
 * Super admins read everything; admins read every school SOP; teachers read
 * teacher and all-staff SOPs; staff read staff and all-staff SOPs. "Owner"
 * SOPs (handing the school over safely) are for the owner of the school the
 * caller is working in, and super admins: other admins don't list them and
 * get 404 by id. Students, parents and accounts without a role get 403. The
 * content is filtered here, on the server: nothing admin-only is sent to
 * anyone else.
 *
 * Language: ?lang=, else the caller's own language (profiles.locale), else
 * Accept-Language, else the school's default, else English. A SOP without a
 * translation in that language comes back in English (its `lang` says so).
 */

const router: IRouter = Router();

async function profileLocale(userId: string | undefined): Promise<Locale | null> {
  if (!userId) return null;
  try {
    const { data, error } = await supabaseAdmin.from("profiles").select("locale").eq("id", userId).maybeSingle();
    if (error) return null; // e.g. i18n.sql not applied yet: fall through to the next source
    const locale = (data as { locale?: unknown } | null)?.locale;
    return isLocale(locale) ? locale : null;
  } catch {
    return null;
  }
}

async function requestLocale(req: AuthenticatedRequest): Promise<Locale> {
  const q = typeof req.query.lang === "string" ? req.query.lang.trim().toLowerCase() : "";
  if (isLocale(q)) return q;
  const own = await profileLocale(req.userId);
  if (own) return own;
  const header = localeFromAcceptLanguage(req.headers["accept-language"]);
  if (header) return header;
  try {
    return await schoolLocale(req.schoolId);
  } catch {
    return "en";
  }
}

/** The owner of the school this request is about (not a read-only "View school" tab). A failed lookup reads as "no". */
async function readerOf(req: AuthenticatedRequest): Promise<SopReader> {
  if (!req.userId || !req.schoolId || isViewOnly(req)) return {};
  // School assist: the super admin helps with the owner's work too.
  if (req.assistSession) return { isOwner: true };
  // The owner's own guides, while they work as an admin (several-roles.sql): not in their teacher or student profile.
  if (req.userRole !== "admin") return {};
  try {
    return { isOwner: await isSchoolOwner(req.userId, req.schoolId) };
  } catch {
    return {};
  }
}

function forbidden(res: Response) {
  res.status(403).json({ error: "The SOP hub is for school staff." });
}

router.get("/sops", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!audiencesForRole(req.userRole)) return forbidden(res);
  const locale = await requestLocale(req);
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ locale, sops: listSops(req.userRole, locale, await readerOf(req)) });
});

router.get("/sops/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  if (!audiencesForRole(req.userRole)) return forbidden(res);
  const id = String(req.params.id ?? "");
  const locale = await requestLocale(req);
  const sop = /^[a-z0-9-]{1,80}$/.test(id) ? getSop(req.userRole, id, locale, await readerOf(req)) : null;
  res.setHeader("Cache-Control", "private, no-store");
  if (!sop) {
    res.status(404).json({ error: "SOP not found" });
    return;
  }
  res.json({ locale, sop });
});

export default router;
