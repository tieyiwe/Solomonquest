/**
 * Where sticky notes go on screen. The database default for a new note is
 * (80, 80), which lands on the sidebar menu, so the client picks a free spot
 * inside the page's content area instead and keeps every note on screen.
 */
export const DB_DEFAULT_POS = 80;
const MARGIN = 16;
const DEFAULT_W = 240;
const DEFAULT_H = 200;

interface Box { x: number; y: number; w: number; h: number }

/** The visible content area: right of the sidebar, below the top bar. */
export function contentArea(): { left: number; top: number; right: number; bottom: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const main = document.querySelector("main");
  const r = main?.getBoundingClientRect();
  const header = document.querySelector("header");
  const hb = header?.getBoundingClientRect();
  const left = Math.max(0, r && r.width > 200 ? r.left : 0);
  const top = Math.max(hb && hb.bottom > 0 && hb.bottom < vh / 3 ? hb.bottom : 0, r ? r.top : 0, 0);
  return { left, top, right: vw, bottom: vh };
}

/** Keep a note's box fully inside the viewport (its title bar always reachable). */
export function clampToViewport(b: Box): { x: number; y: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const x = Math.min(Math.max(0, b.x), Math.max(0, vw - Math.min(b.w, vw)));
  const y = Math.min(Math.max(0, b.y), Math.max(0, vh - Math.min(b.h, vh)));
  return { x: Math.round(x), y: Math.round(y) };
}

/**
 * A free spot for a new note: the bottom-right corner of the content area
 * (page actions live top-right), cascading up and left past notes that are
 * already pinned there.
 */
export function freeSpot(existing: Box[], w = DEFAULT_W, h = DEFAULT_H): { x: number; y: number } {
  const area = contentArea();
  const startX = area.right - w - MARGIN * 2;
  const startY = area.bottom - h - MARGIN * 2;
  for (let i = 0; i < 12; i++) {
    const x = Math.max(area.left + MARGIN, startX - (i % 4) * 28 - Math.floor(i / 4) * (w + MARGIN));
    const y = Math.max(area.top + MARGIN, startY - (i % 4) * 28);
    const taken = existing.some((e) => Math.abs(e.x - x) < 20 && Math.abs(e.y - y) < 20);
    if (!taken) return clampToViewport({ x, y, w, h });
  }
  return clampToViewport({ x: area.left + MARGIN, y: area.top + MARGIN, w, h });
}

/**
 * A note still at the database default (80, 80) was never placed (it would sit
 * on the sidebar menu), so it gets a spot in the content area. Notes the user
 * moved somewhere themselves stay where they put them (only kept on screen).
 */
export function needsPlacement(x: number, y: number): boolean {
  return x === DB_DEFAULT_POS && y === DB_DEFAULT_POS;
}
