import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { optionalLink } from "../lib/safeUrl";
import { dispatchNotifications } from "../lib/notifyAudience";
import { schoolMemberIds } from "../lib/notifications";
import type { SchoolRole } from "../lib/tenant";
import { msg } from "../i18n";
import { logger } from "../lib/logger";
import { must } from "../lib/must";

const router: IRouter = Router();

const ALL_ROLES = ["admin", "teacher", "student", "staff"];

// The Resources page sends a single "visibility" choice; the table stores
// the roles that may see a resource (school_resources.visible_to).
const VISIBILITY_ROLES: Record<string, string[]> = {
  all: ALL_ROLES,
  teachers: ["admin", "teacher"],
  students: ["admin", "student"],
  admin: ["admin"],
};

/** Who is told of a new one: the people it was chosen for ("all" is everyone in the school, parents too). */
const TOLD: Record<string, SchoolRole[]> = {
  all: ["admin", "teacher", "student", "staff", "parent"],
  teachers: ["teacher"],
  students: ["student"],
  admin: ["admin"],
};

function rolesFromBody(body: Record<string, unknown>): { ok: true; value: string[] | undefined } | { ok: false } {
  if (typeof body.visibility === "string") {
    const roles = Object.hasOwn(VISIBILITY_ROLES, body.visibility) ? VISIBILITY_ROLES[body.visibility] : undefined;
    return roles ? { ok: true, value: roles } : { ok: false };
  }
  const raw = body.visibleTo ?? body.visible_to;
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (!Array.isArray(raw) || raw.some((r) => typeof r !== "string" || !ALL_ROLES.includes(r))) return { ok: false };
  return { ok: true, value: Array.from(new Set(["admin", ...(raw as string[])])) };
}

function visibilityOf(roles: unknown): string {
  const r = Array.isArray(roles) ? (roles as string[]) : ALL_ROLES;
  if (r.includes("student") && r.includes("teacher")) return "all";
  if (r.includes("teacher")) return "teachers";
  if (r.includes("student")) return "students";
  return "admin";
}

/** Admins see every one; others only those shared with their role ("Admin only" is not for staff). */
function canSee(role: string | undefined, roles: unknown): boolean {
  if (role === "admin" || role === "super_admin") return true;
  if (!Array.isArray(roles)) return true;
  if (role === "parent") return visibilityOf(roles) === "all";
  return !!role && (roles as string[]).includes(role);
}

/** Row as stored, plus the names the Resources pages read. `uploaded_by` is the person's name: the page printed their account id. */
function present(row: Record<string, unknown>, names: Map<string, string>) {
  return {
    ...row,
    uploaded_by: names.get(row.uploaded_by as string) ?? null,
    file_url: row.file_url ?? row.external_url ?? null,
    file_type: row.resource_type ?? null,
    visibility: visibilityOf(row.visible_to),
  };
}

async function uploaderNames(rows: Record<string, unknown>[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.map((r) => r.uploaded_by as string | null).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const people = must(await supabaseAdmin.from("profiles").select("id, first_name, last_name").in("id", ids.slice(i, i + 200))) ?? [];
    for (const p of people) names.set(p.id as string, [p.first_name, p.last_name].filter(Boolean).join(" "));
  }
  return names;
}

/**
 * "New school resource" for the people it was shared with, through the shared
 * delivery (their switches, language, current members only). The link opens
 * the resource itself, on a page every role has.
 */
async function tellAudience(schoolId: string, resource: { id: string; title: string; visible_to: unknown }, by: string | undefined): Promise<void> {
  const ids = await schoolMemberIds(schoolId, TOLD[visibilityOf(resource.visible_to)]);
  if (!ids.length) return;
  dispatchNotifications({
    recipients: ids.map((userId) => ({ userId, link: `/resources?open=${resource.id}` })),
    type: "resource_published",
    category: "resources",
    title: msg("notifications.schoolResource.title"),
    body: msg("notifications.schoolResource.body", { resource: resource.title }),
    metadata: { schoolResourceId: resource.id },
    schoolId,
    membersOnly: TOLD[visibilityOf(resource.visible_to)],
    excludeUserId: by,
    dedupeKey: `school-resource:${resource.id}`,
  });
}

/** Accepts both the camelCase API names and the snake_case names the Resources page sends. */
function fieldsFrom(body: Record<string, unknown>) {
  return {
    title: body.title,
    description: body.description,
    resourceType: body.resourceType ?? body.resource_type ?? body.file_type,
    fileUrl: body.fileUrl ?? body.file_url,
    externalUrl: body.externalUrl ?? body.external_url,
    category: body.category,
  };
}

/** school_resources.resource_type allows document/image/video/link/other; the page sends file extensions. */
const RESOURCE_TYPES = ["document", "image", "video", "link", "other"];
function resourceTypeOf(raw: string): string {
  const v = raw.trim().toLowerCase();
  if (RESOURCE_TYPES.includes(v)) return v;
  if (["pdf", "doc", "docx", "txt", "rtf", "xls", "xlsx", "ppt", "pptx", "csv"].includes(v)) return "document";
  if (["jpg", "jpeg", "png", "gif", "svg", "webp"].includes(v)) return "image";
  if (["mp4", "mov", "avi", "webm"].includes(v)) return "video";
  return "other";
}

const TITLE_MAX = 200;
const TEXT_MAX = 2000;

// GET /school-resources
router.get(
  "/school-resources",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { category } = req.query;

    let query = supabaseAdmin
      .from("school_resources")
      .select("*")
      .eq("school_id", req.schoolId ?? "")
      .order("created_at", { ascending: false });

    if (typeof category === "string" && category) {
      query = query.eq("category", category);
    }

    const { data, error } = await query;

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    const rows = (data ?? []).filter((r) => canSee(req.userRole, r.visible_to));
    const names = await uploaderNames(rows);
    res.json(rows.map((r) => present(r, names)));
  }
);

// POST /school-resources
router.post(
  "/school-resources",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const role = req.userRole;
    if (role !== "admin" && role !== "staff") {
      res.status(403).json({ error: "Forbidden: admin or staff only" });
      return;
    }
    if (!req.schoolId) {
      res.status(400).json({ error: "No school associated with this account" });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const f = fieldsFrom(body);

    if (typeof f.title !== "string" || !f.title.trim() || typeof f.resourceType !== "string" || !f.resourceType.trim()) {
      res.status(400).json({ error: "title and resourceType are required" });
      return;
    }
    if (f.title.length > TITLE_MAX || (typeof f.description === "string" && f.description.length > TEXT_MAX)) {
      res.status(400).json({ error: "Title or description is too long" });
      return;
    }
    const fileUrl = optionalLink(f.fileUrl);
    const externalUrl = optionalLink(f.externalUrl);
    if (!fileUrl.ok || !externalUrl.ok) {
      res.status(400).json({ error: "Links must be web addresses starting with https://" });
      return;
    }
    const roles = rolesFromBody(body);
    if (!roles.ok) {
      res.status(400).json({ error: "Unknown visibility" });
      return;
    }

    const { data, error } = await supabaseAdmin
      .from("school_resources")
      .insert({
        school_id: req.schoolId,
        title: f.title.trim(),
        description: typeof f.description === "string" ? f.description : null,
        resource_type: resourceTypeOf(f.resourceType),
        file_url: fileUrl.value ?? null,
        external_url: externalUrl.value ?? null,
        category: typeof f.category === "string" ? f.category.slice(0, 80) : null,
        ...(roles.value ? { visible_to: roles.value } : {}),
        uploaded_by: req.userId,
      })
      .select()
      .single();

    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    void tellAudience(req.schoolId, data as { id: string; title: string; visible_to: unknown }, req.userId).catch((err) => logger.error({ err }, "[school-resources] could not tell its audience"));
    res.status(201).json(present(data, await uploaderNames([data]).catch(() => new Map<string, string>())));
  }
);

// POST /school-resources/:id/download — count a download (any school member)
router.post(
  "/school-resources/:id/download",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    if (!req.schoolId) {
      res.status(404).json({ error: "Resource not found" });
      return;
    }
    // Only a resource the caller may see (the same rule as the list): this
    // counted downloads of, and confirmed, staff-only resources for anyone.
    const { data: resource } = await supabaseAdmin
      .from("school_resources")
      .select("visible_to")
      .eq("id", id)
      .eq("school_id", req.schoolId)
      .maybeSingle();
    if (!resource || !canSee(req.userRole, resource.visible_to)) {
      res.status(404).json({ error: "Resource not found" });
      return;
    }

    const { data, error } = await supabaseAdmin.rpc("increment_school_resource_download", {
      p_resource_id: id,
      p_school_id: req.schoolId,
    });

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    if (data === null || data === undefined) {
      res.status(404).json({ error: "Resource not found" });
      return;
    }

    res.json({ downloadCount: data });
  }
);

// PATCH /school-resources/:id: removed (never called by the web app).

// DELETE /school-resources/:id
router.delete(
  "/school-resources/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const role = req.userRole;
    if (role !== "admin" && role !== "staff") {
      res.status(403).json({ error: "Forbidden: admin or staff only" });
      return;
    }

    const { id } = req.params;

    let gone = supabaseAdmin
      .from("school_resources")
      .delete()
      .eq("id", id)
      .eq("school_id", req.schoolId ?? "");
    // Staff take down what they shared themselves, not what an admin did.
    if (role === "staff") gone = gone.eq("uploaded_by", req.userId ?? "");
    const { data, error } = await gone.select("id");

    // Nothing taken down (not theirs, or gone already): said, not answered as done.
    if (error || !data?.length) {
      res.status(404).json({ error: "Resource not found" });
      return;
    }

    res.sendStatus(204);
  }
);

export default router;
