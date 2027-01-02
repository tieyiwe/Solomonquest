const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
/** The owner's choice for a school that hasn't done its branding yet. */
export const UNBRANDED_COVER = "#3b1a66";
/** What a new school is given before it picks a colour (api-server routes/schools.ts and the column's default). */
const STARTING_COLORS = ["#141d33", "#4f46e5"];

/** Its own colour once it has chosen one, dark purple until then. */
export function coverColor(school: { primaryColor?: string | null }): string {
  const c = school.primaryColor?.trim().toLowerCase();
  return c && HEX.test(c) && !STARTING_COLORS.includes(c) ? c : UNBRANDED_COVER;
}
