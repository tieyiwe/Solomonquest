/**
 * What names one row in each table: its primary key. "id" unless listed here.
 * A list read page after page (lib/restFetch.ts) is put in this order, so
 * that a row saved between two pages can't come twice or push another out.
 * Suite "scale" compares this with the database; a new table without an id
 * goes here.
 */
export const ROW_KEYS: Record<string, string> = {
  certificate_settings: "school_id",
  chat_channel_members: "channel_id,user_id",
  chat_direct_hides: "channel_id,user_id",
  chat_message_translations: "message_id,lang",
  course_enrollments: "course_id,student_id",
  course_leavers: "course_id,student_id",
  help_grants: "session_id,area",
  help_settings: "school_id",
  notification_events: "key",
  platform_announcement_people: "announcement_id,user_id",
  platform_health_log: "kind,name,hour",
  platform_settings: "key",
  platform_supervisor_permissions: "user_id",
  program_admission_settings: "program_id",
  program_sponsor_minimums: "program_id",
  scheduled_job_runs: "job",
  school_admission_settings: "school_id",
  school_agents: "school_id",
  school_digest_settings: "school_id",
  school_giving_settings: "school_id",
  school_member_numbers: "school_id,user_id",
  school_member_privileges: "user_id,school_id,role,feature",
  school_member_roles: "user_id,school_id,role",
  school_member_suspensions: "user_id,school_id",
  school_memberships: "user_id,school_id",
  school_money_record_rows: "record_id,section,n",
  school_owner_power_grants: "school_id,user_id,power",
  school_payment_methods: "school_id",
  school_presence: "user_id,school_id",
  school_risk_settings: "school_id",
  school_transfer_codes: "school_id",
  view_as_sessions: "session_id",
  // No primary key: these name a row (unique index).
  user_activity_days: "user_id,school_id,day",
};

/** `order` made complete: what it says, then the table's own key. */
export function totalOrder(table: string, order: string | null): string {
  const named = new Set((order ?? "").split(",").map((p) => p.split(".")[0]));
  return [order, ...(ROW_KEYS[table] ?? "id").split(",").filter((k) => !named.has(k))].filter(Boolean).join(",");
}
