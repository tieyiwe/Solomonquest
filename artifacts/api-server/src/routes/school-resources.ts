import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { optionalLink } from "../lib/safeUrl";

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

function rolesFromBody(body: Record<string, unknown>): { ok: true; value: string[] | undefined } | { ok: false } {
  if (typeof body.visibility === "string") {
    const roles = VISIBILITY_ROLES[body.visibility];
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

/** Admins and staff manage resources and see every one; others only those shared with their role. */
function canSee(role: string | undefined, roles: unknown): boolean {
  if (role === "admin" || role === "super_admin" || role === "staff") return true;
  if (!Array.isArray(roles)) return true;
  if (role === "parent") return visibilityOf(roles) === "all";
  return !!role && (roles as string[]).includes(role);
}

/** Row as stored, plus the names the Resources page reads. */
function present(row: Record<string, unknown>) {
  return {
    ...row,
    file_type: row.resource_type ?? null,
    visibility: visibilityOf(row.visible_to),
  };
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

    res.json((data ?? []).filter((r) => canSee(req.userRole, r.visible_to)).map(present));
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

    res.status(201).json(present(data));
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

// PATCH /school-resources/:id
router.patch(
  "/school-resources/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const role = req.userRole;
    if (role !== "admin" && role !== "staff") {
      res.status(403).json({ error: "Forbidden: admin or staff only" });
      return;
    }

    const { id } = req.params;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const f = fieldsFrom(body);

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
    if (
      (f.title !== undefined && (typeof f.title !== "string" || !f.title.trim() || f.title.length > TITLE_MAX)) ||
      (f.description !== undefined && f.description !== null && (typeof f.description !== "string" || f.description.length > TEXT_MAX))
    ) {
      res.status(400).json({ error: "Title or description is invalid" });
      return;
    }

    const updates: Record<string, unknown> = {};
    if (f.title !== undefined) updates.title = (f.title as string).trim();
    if (f.description !== undefined) updates.description = f.description;
    if (typeof f.resourceType === "string" && f.resourceType.trim()) updates.resource_type = resourceTypeOf(f.resourceType);
    if (fileUrl.value !== undefined) updates.file_url = fileUrl.value;
    if (externalUrl.value !== undefined) updates.external_url = externalUrl.value;
    if (typeof f.category === "string") updates.category = f.category.slice(0, 80);
    if (roles.value) updates.visible_to = roles.value;

    if (Object.keys(updates).length === 0) {
      res.status(400).json({ error: "No fields to update" });
      return;
    }

    const { data, error } = await supabaseAdmin
      .from("school_resources")
      .update(updates)
      .eq("id", id)
      .eq("school_id", req.schoolId ?? "")
      .select()
      .single();

    if (error) {
      res.status(404).json({ error: "Resource not found or update failed" });
      return;
    }

    res.json(present(data));
  }
);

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

    const { error } = await supabaseAdmin
      .from("school_resources")
      .delete()
      .eq("id", id)
      .eq("school_id", req.schoolId ?? "");

    if (error) {
      res.status(404).json({ error: "Resource not found" });
      return;
    }

    res.sendStatus(204);
  }
);

export default router;
