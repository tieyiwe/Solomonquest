import { schoolZone } from "../lib/schoolDay";
import { Router, type IRouter } from "express";
import { idleLockMinutes } from "../lib/idleLock";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { invalidateCachedProfile } from "../lib/profileCache";
import { upsertMembership } from "../lib/memberships";
import { platformPermissionsFor } from "../lib/platformPermissions";
import { memberNumberOf } from "../lib/memberNumbers";

const router: IRouter = Router();

// This is by far the most frequently called endpoint in the app (every page
// load re-checks the session). Email is denormalized onto profiles and kept
// in sync by a DB trigger (see supabase-perf-denormalize-email.sql), so the
// common case here is a single `profiles` read — the Auth Admin API is only
// ever called on the rare paths where a profile doesn't exist yet or its
// email somehow hasn't been synced.
router.get("/auth/me", requireAuth, async (req: AuthenticatedRequest, res): Promise<void> => {
  // "View school (read only)" tab (lib/viewSession.ts): the viewed school's
  // read-only admin. Nothing below (profile repair, email backfill) runs, and
  // no console permission is reported, so the app shows only school pages.
  // School assist is the same with changes allowed: `assist` instead of `viewOnly`.
  const tabSession = req.viewSession ?? req.assistSession;
  if (tabSession) {
    const v = tabSession;
    const [{ data: me }, { data: school }] = await Promise.all([
      supabaseAdmin.from("profiles").select("id, first_name, last_name, avatar_url, bio, email, locale, chat_auto_translate").eq("id", req.userId!).maybeSingle(),
      supabaseAdmin.from("schools").select("default_locale").eq("id", v.schoolId).maybeSingle(),
    ]);
    const p = (me ?? {}) as Record<string, unknown>;
    res.json({
      id: req.userId,
      schoolId: v.schoolId,
      role: "admin",
      firstName: p.first_name ?? null,
      lastName: p.last_name ?? null,
      avatarUrl: p.avatar_url ?? null,
      bio: p.bio ?? null,
      email: p.email ?? null,
      internalEmail: null,
      uniqueStudentId: null,
      testModeEnabled: false,
      locale: p.locale ?? null,
      schoolDefaultLocale: (school as { default_locale?: string | null } | null)?.default_locale ?? null,
      schoolTimeZone: await schoolZone(v.schoolId).catch(() => null),
      chatAutoTranslate: p.chat_auto_translate ?? true,
      platformPermissions: [],
      idleLockMinutes: await idleLockMinutes(),
      [req.assistSession ? "assist" : "viewOnly"]: { schoolId: v.schoolId, schoolName: v.schoolName, expiresAt: v.expiresAt, archived: v.schoolArchived, suspended: !v.schoolActive },
    });
    return;
  }

  let { data: profile, error: readError } = await supabaseAdmin
    .from("profiles")
    .select("*")
    .eq("id", req.userId)
    .maybeSingle();
  // Not read is not "missing": making it anew put the sign-up name and phone back over what they had changed.
  if (readError) {
    res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
    return;
  }

  // Auto-create profile if missing (e.g. signed up before trigger existed)
  if (!profile) {
    const { data: userData } = await supabaseAdmin.auth.admin.getUserById(req.userId!);
    const authUser = userData?.user;
    if (authUser) {
      const meta = authUser.user_metadata ?? {};
      const firstName = (meta.first_name ?? meta.full_name?.split(" ")[0] ?? "").trim();
      const lastName = (meta.last_name ?? meta.full_name?.split(" ").slice(1).join(" ") ?? "").trim();
      // Made meanwhile (another tab, the sign-up trigger): that one stays as it is.
      await supabaseAdmin
        .from("profiles")
        .upsert({ id: req.userId, first_name: firstName, last_name: lastName, phone: meta.phone ?? null, email: authUser.email ?? null }, { onConflict: "id", ignoreDuplicates: true });
      ({ data: profile } = await supabaseAdmin.from("profiles").select("*").eq("id", req.userId).maybeSingle());
    }
  }

  if (!profile) {
    res.status(404).json({ error: "Profile not found" });
    return;
  }

  // Belt-and-suspenders: an account created before the email column existed
  // (or one the sync trigger somehow missed) gets backfilled here, once —
  // after that this endpoint never needs the Admin API again for this user.
  if (!profile.email) {
    const { data: userData } = await supabaseAdmin.auth.admin.getUserById(req.userId!);
    const liveEmail = userData?.user?.email;
    if (liveEmail) {
      await supabaseAdmin.from("profiles").update({ email: liveEmail }).eq("id", req.userId!);
      profile.email = liveEmail;
    }
  }

  // Auto-repair role: if user owns a school but has no role, set them as admin.
  // Only the school's OWNER: this used to make ANY account with a school and
  // no role an admin of that school, just by signing in.
  let ownsProfileSchool = false;
  if (!profile.role && profile.school_id) {
    const { data: own } = await supabaseAdmin.from("schools").select("id").eq("id", profile.school_id).eq("owner_id", req.userId!).is("deleted_at", null).maybeSingle();
    ownsProfileSchool = !!own;
  }
  if (!profile.role && profile.school_id && ownsProfileSchool) {
    await supabaseAdmin.from("profiles").update({ role: "admin" }).eq("id", req.userId!).is("role", null).eq("school_id", profile.school_id);
    await upsertMembership(req.userId!, profile.school_id, "admin");
    invalidateCachedProfile(req.userId!);
    profile.role = "admin";
  } else if (!profile.role && !profile.school_id) {
    // Check if this user is the owner of a school (the first one, if several)
    const { data: owned } = await supabaseAdmin
      .from("schools")
      .select("id")
      .eq("owner_id", req.userId)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .limit(1);
    const ownedSchool = (owned ?? [])[0] as { id: string } | undefined;
    if (ownedSchool) {
      await supabaseAdmin
        .from("profiles")
        .update({ role: "admin", school_id: ownedSchool.id })
        .eq("id", req.userId!);
      await upsertMembership(req.userId!, ownedSchool.id, "admin");
      invalidateCachedProfile(req.userId!);
      profile.role = "admin";
      profile.school_id = ownedSchool.id;
    }
  }

  // The school's default language, for people who haven't chosen one.
  let schoolDefaultLocale: string | null = null;
  if (profile.school_id) {
    const { data: school } = await supabaseAdmin
      .from("schools")
      .select("default_locale, deleted_at")
      .eq("id", profile.school_id)
      .maybeSingle();
    const sch = school as { default_locale?: string | null; deleted_at?: string | null } | null;
    schoolDefaultLocale = sch?.default_locale ?? null;
    // Same rule as the auth middleware: platform staff have no school while
    // theirs is deleted (archived) or gone, so the app sends them to the
    // platform console instead of the archived school's dashboard.
    if ((profile.role === "super_admin" || profile.role === "platform_supervisor") && (!sch || sch.deleted_at)) {
      profile.school_id = null;
      schoolDefaultLocale = null;
    }
  }

  res.json({
    id: profile.id,
    schoolId: profile.school_id,
    role: profile.role,
    firstName: profile.first_name,
    lastName: profile.last_name,
    avatarUrl: profile.avatar_url,
    bio: profile.bio,
    email: profile.email ?? null,
    internalEmail: profile.internal_email ?? null,
    // Their number in the school they are working in (member-numbers.sql).
    uniqueStudentId: await memberNumberOf(profile.id as string, profile.school_id as string | null),
    testModeEnabled: profile.test_mode_enabled ?? false,
    // Language chosen by the person (also used for their emails), the
    // school's default, and their chat auto-translation setting.
    locale: profile.locale ?? null,
    schoolDefaultLocale,
    // The school's time zone (null: not chosen), so the pages mean its "today".
    schoolTimeZone: await schoolZone(profile.school_id as string | null).catch(() => null),
    chatAutoTranslate: profile.chat_auto_translate ?? true,
    // Platform console permissions: every id for a super admin, the granted
    // (+implied) ids for a platform supervisor, [] for everyone else.
    platformPermissions: await platformPermissionsFor(req.userId, profile.role),
    idleLockMinutes: await idleLockMinutes(),
  });
});

export default router;
