// Standard semester picker for course creation. Most schools run
// Spring/Summer/Fall terms; the ones a school makes itself under Terms &
// Scheduling are listed first, as its custom terms (AdminCourses.tsx).

export interface SemesterOption {
  value: string;
  label: string;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
}

/** What an older course already says that is in no list: typed by hand, or a semester of past years. */
export const KEPT_SEMESTER_VALUE = "__kept__";
/** A term the school made (Terms & Scheduling): this, then its id. */
export const SCHOOL_TERM_PREFIX = "term:";
/** "No semester": takes one off a course again. */
export const NO_SEMESTER_VALUE = "__none__";

const STANDARD_SEASONS: { name: string; start: string; end: string }[] = [
  { name: "Spring", start: "01-15", end: "05-15" },
  { name: "Summer", start: "06-01", end: "08-15" },
  { name: "Fall", start: "08-25", end: "12-15" },
];

/** Generates standard Spring/Summer/Fall options for the current year through `yearsAhead` years out. */
export function generateSemesterOptions(
  currentYear: number,
  yearsAhead: number = 3
): SemesterOption[] {
  const options: SemesterOption[] = [];
  for (let year = currentYear; year <= currentYear + yearsAhead; year++) {
    for (const season of STANDARD_SEASONS) {
      const label = `${season.name} ${year}`;
      options.push({
        value: label,
        label,
        startDate: `${year}-${season.start}`,
        endDate: `${year}-${season.end}`,
      });
    }
  }
  return options;
}
