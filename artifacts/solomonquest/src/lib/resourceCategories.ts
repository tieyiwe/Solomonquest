import { t } from "@/i18n";

/** The kinds of school resource, as stored; shown in the reader's language. */
const CATEGORY_KEYS: Record<string, string> = {
  General: "admin.resources.categories.General",
  Curriculum: "admin.resources.categories.Curriculum",
  "Forms & Documents": "admin.resources.categories.Forms",
  Policies: "admin.resources.categories.Policies",
  Media: "admin.resources.categories.Media",
  References: "admin.resources.categories.References",
};

export function categoryLabel(cat: string): string {
  return CATEGORY_KEYS[cat] ? t(CATEGORY_KEYS[cat]) : cat;
}
