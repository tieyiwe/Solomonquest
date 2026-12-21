import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { callerHasSchoolRole } from "../lib/tenant";

const router: IRouter = Router();

const DEFAULT_FEATURES = [
  "chat",
  "forum",
  "quizzes",
  "resources",
  "video",
  "assignments",
  "announcements",
  "grades",
  "applications",
  "student_contact_info",
  "student_program_info",
  "student_attendance",
];

const ROLES = ["teacher", "student", "staff"];

// GET /permissions/my: removed (never called by the web app).

// GET /permissions?school_id=X - get all permissions for a school (admin only)
router.get("/permissions", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { school_id } = req.query;

    if (!school_id) {
      return res.status(400).json({ error: "school_id query parameter is required" });
    }

    if (!callerHasSchoolRole(req, req.schoolId, ["admin"])) {
      return res.status(403).json({ error: "Forbidden: admin access required" });
    }

    // Non-super_admin admins may only view their OWN school's permissions —
    // school_id was a raw, unchecked query param, letting any admin read
    // another school's feature-gating config just by passing its id.
    if (!callerHasSchoolRole(req, String(school_id), ["admin"])) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const { data: rolePermissions, error: permError } = await supabaseAdmin
      .from("role_permissions")
      .select("role, feature, is_enabled")
      .eq("school_id", school_id);

    if (permError) {
      return res.status(500).json({ error: permError.message });
    }

    // Group permissions by role
    const grouped: Record<string, Record<string, boolean>> = {};

    for (const perm of rolePermissions ?? []) {
      if (!grouped[perm.role]) {
        grouped[perm.role] = {};
      }
      grouped[perm.role][perm.feature] = perm.is_enabled;
    }

    return res.json({ permissions: grouped });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// PUT /permissions - upsert a permission (admin only)
router.put("/permissions", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { school_id, role, feature, enabled } = req.body;

    if (!school_id || !role || !feature || enabled === undefined) {
      return res.status(400).json({ error: "school_id, role, feature, and enabled are required" });
    }
    // Only the switches the Settings page shows: any other role or feature
    // name stored a row of its own (no limit), and "yes" was stored as true.
    if (!ROLES.includes(role) || !DEFAULT_FEATURES.includes(feature) || typeof enabled !== "boolean") {
      return res.status(400).json({ error: "Unknown role or feature, or enabled is not true/false" });
    }

    if (!callerHasSchoolRole(req, req.schoolId, ["admin"])) {
      return res.status(403).json({ error: "Forbidden: admin access required" });
    }

    // Same fix as GET / above — an admin could otherwise silently rewrite
    // another school's feature-gating config by passing its school_id.
    if (!callerHasSchoolRole(req, String(school_id), ["admin"])) {
      return res.status(403).json({ error: "Forbidden" });
    }

    const { data, error: upsertError } = await supabaseAdmin
      .from("role_permissions")
      .upsert(
        { school_id, role, feature, is_enabled: enabled },
        { onConflict: "school_id,role,feature" }
      )
      .select()
      .single();

    if (upsertError) {
      return res.status(500).json({ error: upsertError.message });
    }

    return res.json(data);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

export default router;
