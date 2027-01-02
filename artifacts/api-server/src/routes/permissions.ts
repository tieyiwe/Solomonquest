import { Router, type IRouter } from "express";
import { supabaseAdmin } from "../lib/supabase";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { callerHasSchoolRole } from "../lib/tenant";
import { hasStudiedIn } from "../lib/courseAccess";
import { must } from "../lib/must";
import { logPlatformAction } from "../lib/auditLog";
import { featureAppliesTo, featuresFor, GATED_ROLES, invalidateRoleFeatures, permissionList, ROLE_FEATURES, switchExists } from "../lib/roleFeatures";

const router: IRouter = Router();


// GET /permissions/my — the features the caller may use in the school they
// are working in, by the Role Permissions switches (lib/roleFeatures.ts):
// names only, and only their own role's enabled ones. Nothing about other
// roles, the switches that are off, admin or platform settings. Admins
// and platform staff have no switches (`unrestricted`, no list).
router.get("/permissions/my", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const role = req.userRole ?? null;
    // No switches apply: an admin or platform staff, or no school to have them in.
    if (!role || !(GATED_ROLES as readonly string[]).includes(role) || !req.schoolId) {
      return res.json({ role, unrestricted: true, features: {} });
    }
    // Staff see the student pages in their menu only when they study (or studied) here
    // themselves; someone who is a student here too studies in that profile, and those pages send them there.
    const [all, studies] = await Promise.all([featuresFor(req.schoolId, role, req.userId), role === "staff" && req.userId ? (req.heldRoles?.includes("student") ? false : hasStudiedIn(req.userId, req.schoolId)) : undefined]);
    const features = Object.fromEntries(
      ROLE_FEATURES.filter((f) => featureAppliesTo(f, role) && all[f]).map((f) => [f, true]),
    );
    return res.json({ role, unrestricted: false, features, ...(studies === undefined ? {} : { studies }) });
  } catch {
    return res.status(503).json({ error: "Service temporarily unavailable. Please try again." });
  }
});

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

    // `list`: every switch of each role, the area it belongs to and its normal setting.
    return res.json({ permissions: grouped, list: permissionList() });
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

// PUT /permissions - one switch { school_id, role, feature, enabled }, or a
// role's normal settings again { school_id, role, reset: true } (admin only)
router.put("/permissions", requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { school_id, role, feature, enabled, reset } = req.body ?? {};
    const all = reset === true && feature === undefined && enabled === undefined;

    if (!school_id || !role || (!all && (!feature || enabled === undefined))) {
      return res.status(400).json({ error: "school_id, role, feature, and enabled are required" });
    }
    // Only the switches the Settings page shows: any other role or feature
    // name stored a row of its own (no limit), and "yes" was stored as true.
    if (all ? !(GATED_ROLES as readonly unknown[]).includes(role) : !switchExists(role, feature) || typeof enabled !== "boolean") {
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
    // A super admin may name any school: one that exists.
    if (!must(await supabaseAdmin.from("schools").select("id").eq("id", String(school_id)).maybeSingle())) {
      return res.status(404).json({ error: "School not found" });
    }

    const log = (metadata: Record<string, unknown>) =>
      logPlatformAction({ action: "permissions.changed", performedBy: req.userId, targetType: "school", targetId: String(school_id), schoolId: String(school_id), metadata: { schoolId: String(school_id), forRole: role, ...metadata } });

    if (all) {
      const { error } = await supabaseAdmin.from("role_permissions").delete().eq("school_id", String(school_id)).eq("role", role);
      invalidateRoleFeatures(String(school_id));
      if (error) {
        req.log?.error?.({ err: error.message }, "role permission reset failed");
        return res.status(500).json({ error: "The change could not be saved. Please try again." });
      }
      log({ reset: true });
      return res.json({ role, reset: true });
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
      req.log?.error?.({ err: upsertError.message }, "role permission save failed");
      return res.status(500).json({ error: "The change could not be saved. Please try again." });
    }
    invalidateRoleFeatures(String(school_id));
    log({ feature, enabled });

    return res.json(data);
  } catch (error: any) {
    return res.status(500).json({ error: error.message });
  }
});

export default router;
