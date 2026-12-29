import { Router, type IRouter, type Response } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { logger } from "../lib/logger";
import { optionalAuth, requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { requireSchoolRole } from "../lib/tenant";
import { publicSchoolVisible } from "../lib/publicSchool";
import { cleanName, normalizeEmail, requesterKey } from "../lib/guestApplications";
import { loadSchoolAdmissionSettings } from "../lib/admissionApproval";
import { sendEmailOrThrow } from "../lib/email";
import { DEFAULT_LOCALE, isLocale, LOCALES, t, type Locale } from "../i18n";
import { dispatchWaitlistSoon, JOINS_PER_DAY, MAX_TRIES, readWaitlistText, renderOpeningEmail, WAITLIST_LIMITS, WAITLIST_SETUP, waitlistSetupMissing, waitlistText } from "../lib/applicationWaitlist";

/**
 *   POST   /schools/:id/waitlist           public: tell me when applications open
 *   GET    /admissions/waitlist            admin: the list, with when each joined and was told
 *   DELETE /admissions/waitlist/:id        admin: take someone off
 *   GET    /admissions/waitlist/text       admin: the school's words and the standard ones
 *   PUT    /admissions/waitlist/text       admin: save them (empty: the standard text)
 *   POST   /admissions/waitlist/preview    admin: the e-mail as it will look
 *   POST   /admissions/waitlist/test-email admin: that e-mail, to yourself
 */
const router: IRouter = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A super admin who isn't in a school has no list to look at. */
const inSchool = (res: Response, schoolId: string) => {
  if (schoolId) return true;
  res.status(400).json({ error: "You are not associated with a school" });
  return false;
};
const one = (v: unknown) => String(Array.isArray(v) ? v[0] : (v ?? ""));

router.post("/schools/:id/waitlist", optionalAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = one(req.params.id);
  const body = (req.body ?? {}) as Record<string, unknown>;
  // "evil.com" becomes "evil. com": mail programs turn the first into a link. "Ma.Theresa" is still her name.
  const name = cleanName(typeof body.name === "string" ? body.name.replace(/[.\u3002\uff0e\uff61](?=[\p{L}\p{N}]{2,})/gu, ". ") : body.name);
  // A name with an address in it is an advertisement, sent out under the school's name.
  if (!name || /https?:|www\.|\/\/|@/i.test(name)) {
    res.status(400).json({ code: "name_required", error: "Enter your name" });
    return;
  }
  const email = normalizeEmail(body.email);
  if (!email) {
    res.status(400).json({ code: "email_invalid", error: "Enter a valid email address" });
    return;
  }
  const programId = body.programId === undefined || body.programId === null || body.programId === "" ? null : body.programId;
  if (!UUID.test(schoolId)) {
    res.status(404).json({ error: "School not found" });
    return;
  }
  const { data: school, error } = await supabaseAdmin.from("schools").select("id, slug, is_active, applications_open").eq("id", schoolId).is("deleted_at", null).maybeSingle();
  if (error) {
    res.status(503).json({ code: "try_again", error: "Something went wrong. Please try again." });
    return;
  }
  if (!school) {
    res.status(404).json({ error: "School not found" });
    return;
  }
  if (!(await publicSchoolVisible(req, res, school))) return;

  let programOpen = true;
  if (programId !== null) {
    const found = typeof programId === "string" && UUID.test(programId)
      ? await supabaseAdmin.from("programs").select("*").eq("id", programId).eq("school_id", schoolId).maybeSingle()
      : { data: null, error: null };
    if (found.error) {
      res.status(503).json({ code: "try_again", error: "Something went wrong. Please try again." });
      return;
    }
    if (!found.data || found.data.deleted_at) {
      res.status(404).json({ code: "program_not_found", error: "Program not found" });
      return;
    }
    programOpen = found.data.is_active !== false;
  }
  if (school.applications_open === true && programOpen) {
    res.status(409).json({ code: "applications_are_open", error: "Applications are open now. You can apply today." });
    return;
  }

  const requester = requesterKey(req.ip);
  // A real read, not a HEAD: that one answers a missing table without saying so.
  const { count, error: countError } = await supabaseAdmin.from("application_waitlist").select("id", { count: "exact" })
    .eq("requester_hash", requester).gte("created_at", new Date(Date.now() - 86_400_000).toISOString()).limit(1);
  if (waitlistSetupMissing(countError)) {
    res.status(503).json(WAITLIST_SETUP);
    return;
  }
  if (countError) {
    res.status(503).json({ code: "try_again", error: "Something went wrong. Please try again." });
    return;
  }
  if ((count ?? 0) >= JOINS_PER_DAY) {
    res.status(429).json({ code: "too_many", error: "Too many requests. Please try again tomorrow." });
    return;
  }
  const { error: insertError } = await supabaseAdmin.from("application_waitlist").insert({
    school_id: schoolId, program_id: programId, name, email, locale: isLocale(body.locale) ? body.locale : null, requester_hash: requester,
  });
  // Already waiting (23505): the same answer, so nobody can find out who is on the list.
  if (insertError && insertError.code !== "23505") {
    logger.error({ err: insertError.message, schoolId }, "[waitlist] join failed");
    res.status(503).json({ code: "try_again", error: "Something went wrong. Please try again." });
    return;
  }
  if (insertError) {
    // On the list, but their mailbox refused us for three days and we gave up: they ask again, so we try again.
    let again = supabaseAdmin.from("application_waitlist").update({ attempts: 0, next_try_at: null, last_error: null })
      .eq("school_id", schoolId).eq("email", email).is("notified_at", null).gte("attempts", MAX_TRIES);
    again = programId === null ? again.is("program_id", null) : again.eq("program_id", programId as string);
    const { error: againError } = await again;
    if (againError) {
      res.status(503).json({ code: "try_again", error: "Something went wrong. Please try again." });
      return;
    }
  }
  res.status(201).json({ joined: true });
  // Opened in this very moment: they are told now, not left behind.
  dispatchWaitlistSoon();
});

router.get("/admissions/waitlist", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = req.schoolId ?? "";
  if (!requireSchoolRole(req, res, schoolId, ["admin"]) || !inSchool(res, schoolId)) return;
  const { data, error } = await supabaseAdmin.from("application_waitlist").select("id, program_id, name, email, created_at, notified_at, attempts, last_error")
    .eq("school_id", schoolId).order("created_at", { ascending: false });
  if (waitlistSetupMissing(error)) {
    res.json({ available: false, waiting: 0, people: [] });
    return;
  }
  const { data: programs, error: programError } = error ? { data: null, error } : await supabaseAdmin.from("programs").select("*").eq("school_id", schoolId);
  if (error || programError) {
    res.status(500).json({ error: "The list could not be loaded" });
    return;
  }
  const names = new Map((programs ?? []).map((p) => [p.id as string, p.name as string]));
  const people = (data ?? []).map((r) => ({
    id: r.id, name: r.name, email: r.email,
    programId: r.program_id ?? null,
    programName: r.program_id ? names.get(r.program_id as string) ?? null : null,
    joinedAt: r.created_at,
    informedAt: r.notified_at ?? null,
    // Tried for three days without success: the school can contact them another way.
    failed: !r.notified_at && Number(r.attempts) >= MAX_TRIES,
  }));
  const waiting = people.filter((p) => !p.informedAt);
  // Who is mailed the moment applications open (claim_application_waitlist): not who waits for a program that stays closed.
  const open = new Set((programs ?? []).filter((p) => p.is_active !== false && !p.deleted_at).map((p) => p.id as string));
  const toTell = waiting.filter((p) => !p.failed && (!p.programId || open.has(p.programId as string)));
  const count = (list: typeof people) => new Set(list.map((p) => p.email)).size;
  res.json({ available: true, waiting: count(waiting), toTell: count(toTell), people });
});

router.get("/admissions/waitlist/text", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = req.schoolId ?? "";
  if (!requireSchoolRole(req, res, schoolId, ["admin"]) || !inSchool(res, schoolId)) return;
  const l: Locale = isLocale(req.query.locale) ? req.query.locale : DEFAULT_LOCALE;
  res.json({
    text: waitlistText(await loadSchoolAdmissionSettings(schoolId)),
    // Shown in the boxes until the school writes its own.
    standard: { emailSubject: t(l, "waitlist.email.subject_program"), emailMessage: t(l, "waitlist.email.message_program") },
    limits: WAITLIST_LIMITS,
  });
});

router.put("/admissions/waitlist/text", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = req.schoolId ?? "";
  if (!requireSchoolRole(req, res, schoolId, ["admin"]) || !inSchool(res, schoolId)) return;
  const read = readWaitlistText(req.body);
  if (!read.ok) {
    res.status(400).json({ error: read.error });
    return;
  }
  // The standard text saved unchanged is still the standard text: everyone keeps reading it in their own language.
  const standard = (key: string, v: string | null) => (v && LOCALES.some((l) => t(l, key) === v) ? null : v);
  const x = read.text;
  const { data, error } = await supabaseAdmin.from("school_admission_settings").upsert({
    school_id: schoolId,
    waitlist_title: x.title, waitlist_message: x.message,
    waitlist_email_subject: standard("waitlist.email.subject_program", x.emailSubject),
    waitlist_email_message: standard("waitlist.email.message_program", x.emailMessage),
    updated_by: req.userId ?? null, updated_at: new Date().toISOString(),
  }, { onConflict: "school_id" }).select().single();
  if (waitlistSetupMissing(error)) {
    res.status(503).json(WAITLIST_SETUP);
    return;
  }
  if (error || !data) {
    res.status(500).json({ error: "The text could not be saved" });
    return;
  }
  res.json({ text: waitlistText(data as Record<string, unknown>) });
});

/** The e-mail as someone waiting for the school's first closed (else first) program would get it. */
async function sample(req: AuthenticatedRequest, schoolId: string) {
  const read = readWaitlistText(req.body);
  if (!read.ok) return read;
  const [{ data: school }, { data: programs }, { data: me }] = await Promise.all([
    supabaseAdmin.from("schools").select("name, slug, logo_url").eq("id", schoolId).maybeSingle(),
    supabaseAdmin.from("programs").select("*").eq("school_id", schoolId).order("name").limit(50),
    supabaseAdmin.from("profiles").select("email, first_name").eq("id", req.userId!).maybeSingle(),
  ]);
  const live = (programs ?? []).filter((p) => !p.deleted_at);
  const p = live.find((x) => x.is_active === false) ?? live[0];
  const l: Locale = isLocale(req.body?.locale) ? req.body.locale : DEFAULT_LOCALE;
  return {
    ok: true as const,
    to: (me?.email as string | null) ?? null,
    mail: renderOpeningEmail({
      locale: l, name: (me?.first_name as string | null) || t(l, "admission.fallback.student"),
      school: { name: String(school?.name ?? ""), slug: String(school?.slug ?? ""), logoUrl: school?.logo_url as string | null },
      programs: p ? [{ id: p.id as string, name: p.name as string }] : [], joinedAt: new Date().toISOString(), text: read.text,
    }),
  };
}

router.post("/admissions/waitlist/preview", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = req.schoolId ?? "";
  if (!requireSchoolRole(req, res, schoolId, ["admin"]) || !inSchool(res, schoolId)) return;
  const s = await sample(req, schoolId);
  if (!s.ok) {
    res.status(400).json({ error: s.error });
    return;
  }
  res.json({ subject: s.mail.subject, html: s.mail.html });
});

router.post("/admissions/waitlist/test-email", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = req.schoolId ?? "";
  if (!requireSchoolRole(req, res, schoolId, ["admin"]) || !inSchool(res, schoolId)) return;
  const s = await sample(req, schoolId);
  if (!s.ok) {
    res.status(400).json({ error: s.error });
    return;
  }
  if (!s.to) {
    res.status(400).json({ error: "Your account has no email address" });
    return;
  }
  try {
    await sendEmailOrThrow(s.to, `[Test] ${s.mail.subject}`, s.mail.html, s.mail.text);
    res.json({ sent: true, to: s.to });
  } catch {
    res.status(502).json({ code: "email_unavailable", error: "Could not send the test email" });
  }
});

router.delete("/admissions/waitlist/:id", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  const schoolId = req.schoolId ?? "";
  if (!requireSchoolRole(req, res, schoolId, ["admin"]) || !inSchool(res, schoolId)) return;
  const id = one(req.params.id);
  const { data, error } = UUID.test(id) ? await supabaseAdmin.from("application_waitlist").delete().eq("id", id).eq("school_id", schoolId).select("id") : { data: [], error: null };
  if (error) {
    res.status(500).json({ error: "This person could not be removed" });
    return;
  }
  if (!data?.length) {
    res.status(404).json({ error: "This person is no longer on the list" });
    return;
  }
  res.sendStatus(204);
});

export default router;
