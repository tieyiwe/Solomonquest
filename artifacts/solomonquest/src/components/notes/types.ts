export interface Note {
  id: string;
  owner_id: string;
  title: string | null;
  content: string;
  color: string;
  is_sticky: boolean;
  pos_x: number;
  pos_y: number;
  width: number;
  height: number;
  created_at: string;
  updated_at: string;
  permission: "owner" | "edit" | "view";
  shared: boolean;
  shareCount?: number;
}

/** Six light backgrounds (dark writing), then six dark ones (white writing). */
export const NOTE_COLORS = ["#fef08a", "#bbf7d0", "#bfdbfe", "#fbcfe8", "#fed7aa", "#e9d5ff", "#1f2937", "#1e3a8a", "#14532d", "#831843", "#7c2d12", "#4c1d95"];
/** The same colours, by name (notes.colors.*): what a screen reader says for each. */
export const NOTE_COLOR_NAMES = ["yellow", "green", "blue", "pink", "orange", "purple", "black", "navy", "darkGreen", "burgundy", "brown", "darkPurple"];

/** White writing reads better than dark on this background (any hex the API takes, short ones too). */
export function isDarkNote(color: string | null | undefined): boolean {
  let h = (color ?? "").replace("#", "");
  if (h.length === 3 || h.length === 4) h = [...h].map((x) => x + x).join("");
  if (!/^[0-9a-f]{6}/i.test(h)) return false;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.179;
}
