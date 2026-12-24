import { isHelping } from "@/lib/helpSession";
import { supabase } from "./supabase";
import { isViewOnly } from "./viewOnly";

interface LogPayload {
  action: string;
  target_type?: string;
  target_id?: string;
  target_name?: string;
  metadata?: Record<string, unknown>;
}

export async function logActivity(payload: LogPayload): Promise<void> {
  // A read-only "View school" tab records nothing (the API would refuse it).
  if (isViewOnly() || isHelping()) return;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return;
    await fetch("/api/activity-log", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    // Non-critical — silently ignore
  }
}
