import { getLocale, t } from "@/i18n";

/**
 * The server writes each at-risk flag's label in English (lib/studentProgress.ts
 * riskFlags). Rebuild it in the reader's language from the numbers in it;
 * anything unrecognised is shown as sent.
 */
export function riskFlagLabel(flag: { rule: string; label: string }): string {
  if (getLocale() === "en") return flag.label;
  const l = flag.label;
  let m: RegExpExecArray | null;
  if (flag.rule === "grade" && (m = /Average grade ([\d.]+)% \(below ([\d.]+)%\)/.exec(l))) {
    return t("reports.flags.grade", { grade: m[1], min: m[2] });
  }
  if (flag.rule === "attendance" && (m = /Attendance ([\d.]+)% \(below ([\d.]+)%\)/.exec(l))) {
    return t("reports.flags.attendance", { attendance: m[1], min: m[2] });
  }
  if (flag.rule === "missing_late" && (m = /(\d+) missing, (\d+) late in the last (\d+) days/.exec(l))) {
    return t("reports.flags.missingLate", { missing: m[1], late: m[2], days: m[3] });
  }
  if (flag.rule === "absences" && (m = /(\d+) absences in a row(?: \((.*)\))?$/.exec(l))) {
    return m[2] ? t("attendance.risk.flagAbsencesCourse", { count: Number(m[1]), course: m[2] }) : t("attendance.risk.flagAbsences", { count: Number(m[1]) });
  }
  if (flag.rule === "inactive" && (m = /No login in (\d+)\+ days/.exec(l))) {
    return t("reports.flags.inactive", { days: m[1] });
  }
  return l;
}
