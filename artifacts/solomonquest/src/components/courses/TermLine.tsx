import { CalendarRange } from "lucide-react";
import { formatDate } from "@/i18n/format";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

const DAY = { day: "numeric", month: "short", year: "numeric" } as const;

export const termDay = (v: string): string => formatDate(v, DAY);

/** "10 Jan 2027 – 30 Mar 2027"; one of the two alone is named, so nobody takes a start for a finish. */
export function termDates(start?: string | null, end?: string | null): string {
  if (start && end) return `${termDay(start)} – ${termDay(end)}`;
  if (start) return t("terms.startsOn", { date: termDay(start) });
  if (end) return t("terms.endsOn", { date: termDay(end) });
  return "";
}

/** The term a course is in, with its start and finish. Nothing for a course that says neither. */
export function TermLine({ course, className }: { course: { term?: string | null; termStartDate?: string | null; termEndDate?: string | null }; className?: string }) {
  const dates = termDates(course.termStartDate, course.termEndDate);
  if (!course.term && !dates) return null;
  return (
    <p className={cn("flex items-start gap-1 text-xs text-muted-foreground", className)} data-testid="course-term">
      <CalendarRange className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0 break-words">{[course.term, dates].filter(Boolean).join(" · ")}</span>
    </p>
  );
}
