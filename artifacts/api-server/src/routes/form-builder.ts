import { Router, type IRouter } from "express";
import { must } from "../lib/must";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, optionalAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { publicSchoolVisible } from "../lib/publicSchool";

const router: IRouter = Router();

/**
 * Every admin write route below keyed its row scoping on the raw
 * :schoolId path param and only checked the caller's ROLE — an admin of
 * school A could add, edit, delete, or reorder the application form fields
 * of any school B just by putting B's id in the URL. A non-super_admin
 * caller's :schoolId must be their own school.
 */
function assertOwnSchool(req: AuthenticatedRequest, schoolIdParam: string | string[]): string | null {
  const schoolId = Array.isArray(schoolIdParam) ? schoolIdParam[0] : schoolIdParam;
  if (req.userRole !== "admin" && req.userRole !== "super_admin") return null;
  if (req.userRole !== "super_admin" && req.schoolId !== schoolId) return null;
  return schoolId;
}

// The question types the Settings page offers and the apply page draws
// (application-form-types.sql lets the database store them all).
const FIELD_TYPES = ["text", "paragraph", "dropdown", "checkbox", "date", "file", "number"];
const MAX_FIELDS = 100;
const MAX_OPTIONS = 100;

/** What's wrong with a field's sent values (only those present), or null. */
function fieldProblem(b: Record<string, unknown>, creating: boolean): string | null {
  if (creating || b.label !== undefined) {
    if (typeof b.label !== "string" || !b.label.trim() || b.label.length > 500) return "Each question needs a label of at most 500 characters";
  }
  if (creating || b.fieldType !== undefined) {
    if (typeof b.fieldType !== "string" || !FIELD_TYPES.includes(b.fieldType)) return "Unknown question type";
  }
  if (b.isRequired !== undefined && typeof b.isRequired !== "boolean") return "isRequired must be true or false";
  if (b.options !== undefined && b.options !== null) {
    if (!Array.isArray(b.options) || b.options.length > MAX_OPTIONS || b.options.some((o) => typeof o !== "string" || o.length > 200)) {
      return `A question can have at most ${MAX_OPTIONS} choices of at most 200 characters`;
    }
  }
  if (b.sortOrder !== undefined && b.sortOrder !== null && !Number.isInteger(b.sortOrder)) return "sortOrder must be a whole number";
  return null;
}

// ─── GET /schools/:schoolId/application-form ─────────────────────────────────
// Public: get form fields for a school ordered by sort_order
router.get(
  "/schools/:schoolId/application-form",
  optionalAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const schoolId = String(req.params.schoolId);

    // A suspended school's questions are hidden with its apply page (platform staff may preview), and a deleted one's.
    if (/^[0-9a-f-]{36}$/i.test(schoolId)) {
      const { data: school } = await supabaseAdmin.from("schools").select("slug, is_active, deleted_at").eq("id", schoolId).maybeSingle();
      if (school?.deleted_at) {
        res.status(404).json({ error: "School not found" });
        return;
      }
      if (school && !(await publicSchoolVisible(req, res, school))) return;
    }

    const { data, error } = await supabaseAdmin
      .from("application_form_fields")
      .select("*")
      .eq("school_id", schoolId)
      .order("sort_order", { ascending: true });

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    res.json(
      (data ?? []).map((f: Record<string, unknown>) => ({
        id: f.id,
        schoolId: f.school_id,
        label: f.label,
        fieldType: f.field_type,
        isRequired: f.is_required,
        options: f.options,
        sortOrder: f.sort_order,
        createdAt: f.created_at,
      }))
    );
  }
);

// ─── POST /schools/:schoolId/application-form/fields ─────────────────────────
// Admin: add a new field to the school's application form
router.post(
  "/schools/:schoolId/application-form/fields",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const schoolId = assertOwnSchool(req, req.params.schoolId);
    if (!schoolId) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const { label, fieldType, isRequired, options, sortOrder } = req.body;

    const problem = fieldProblem(req.body ?? {}, true);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }
    const { count: existing, error: countError } = await supabaseAdmin
      .from("application_form_fields")
      .select("id", { count: "exact", head: true })
      .eq("school_id", schoolId);
    if (countError) throw countError;
    if ((existing ?? 0) >= MAX_FIELDS) {
      res.status(400).json({ error: `An application form can have at most ${MAX_FIELDS} questions` });
      return;
    }

    // Default sort_order to end of list if not provided
    let resolvedSortOrder = sortOrder;
    if (resolvedSortOrder === undefined || resolvedSortOrder === null) {
      resolvedSortOrder = (existing ?? 0) + 1;
    }

    const { data, error } = await supabaseAdmin
      .from("application_form_fields")
      .insert({
        school_id: schoolId,
        label,
        field_type: fieldType,
        is_required: isRequired ?? false,
        options: options ?? null,
        sort_order: resolvedSortOrder,
      })
      .select()
      .single();

    if (error) {
      req.log?.error?.({ err: error.message }, "application form field insert failed");
      res.status(400).json({ error: "The question could not be saved" });
      return;
    }

    res.status(201).json({
      id: data.id,
      schoolId: data.school_id,
      label: data.label,
      fieldType: data.field_type,
      isRequired: data.is_required,
      options: data.options,
      sortOrder: data.sort_order,
      createdAt: data.created_at,
    });
  }
);

// ─── PATCH /schools/:schoolId/application-form/fields/:fieldId ───────────────
// Admin: update any field properties
router.patch(
  "/schools/:schoolId/application-form/fields/:fieldId",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { fieldId } = req.params;
    const schoolId = assertOwnSchool(req, req.params.schoolId);
    if (!schoolId) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const { label, fieldType, isRequired, options, sortOrder } = req.body;
    const problem = fieldProblem(req.body ?? {}, false);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }

    const updates: Record<string, unknown> = {};
    if (label !== undefined) updates.label = label;
    if (fieldType !== undefined) updates.field_type = fieldType;
    if (isRequired !== undefined) updates.is_required = isRequired;
    if (options !== undefined) updates.options = options;
    if (sortOrder !== undefined) updates.sort_order = sortOrder;

    if (Object.keys(updates).length === 0) {
      res.status(400).json({ error: "No fields to update" });
      return;
    }

    const { data, error } = await supabaseAdmin
      .from("application_form_fields")
      .update(updates)
      .eq("id", fieldId)
      .eq("school_id", schoolId)
      .select()
      .single();

    if (error || !data) {
      res.status(404).json({ error: "Field not found" });
      return;
    }

    res.json({
      id: data.id,
      schoolId: data.school_id,
      label: data.label,
      fieldType: data.field_type,
      isRequired: data.is_required,
      options: data.options,
      sortOrder: data.sort_order,
      createdAt: data.created_at,
    });
  }
);

// ─── DELETE /schools/:schoolId/application-form/fields/:fieldId ──────────────
// Admin: delete a field
router.delete(
  "/schools/:schoolId/application-form/fields/:fieldId",
  requireAuth,
  async (req: AuthenticatedRequest, res): Promise<void> => {
    const { fieldId } = req.params;
    const schoolId = assertOwnSchool(req, req.params.schoolId);
    if (!schoolId) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const { error } = await supabaseAdmin
      .from("application_form_fields")
      .delete()
      .eq("id", fieldId)
      .eq("school_id", schoolId);

    if (error) {
      res.status(404).json({ error: "Field not found or could not be deleted" });
      return;
    }

    res.status(204).send();
  }
);

// PATCH /schools/:schoolId/application-form/reorder: removed (never called by the web app).

export default router;
