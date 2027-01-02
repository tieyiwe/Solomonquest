import { useEffect } from "react";

const PHONE = "(max-width: 767px)";
/** Wider than this, a table stays a (scrolling) grid even on phones — e.g. a gradebook matrix. */
const MAX_CARD_COLUMNS = 9;

function headerLabels(table: HTMLTableElement): string[] {
  const row = table.tHead?.rows[table.tHead.rows.length - 1];
  if (!row) return [];
  const labels: string[] = [];
  for (const th of Array.from(row.cells)) {
    const text = (th.textContent || th.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ");
    for (let i = 0; i < (th.colSpan || 1); i++) labels.push(text);
  }
  return labels;
}

function enhance(table: HTMLTableElement) {
  if (table.dataset.sqKeepTable !== undefined || table.closest("[role=dialog],[data-sq-keep-table]")) return;
  // Screen-reader-only data tables (behind charts): the card styles' 100%
  // width undid sr-only, and the hidden table pushed the page sideways.
  if (table.closest(".sr-only")) return;
  const labels = headerLabels(table);
  if (!labels.length || labels.length > MAX_CARD_COLUMNS) return;
  table.classList.add("sq-rtable");
  for (const body of Array.from(table.tBodies)) {
    for (const row of Array.from(body.rows)) {
      let col = 0;
      let primary = false;
      for (const cell of Array.from(row.cells)) {
        const label = labels[col] ?? "";
        if (cell.getAttribute("data-label") !== label) cell.setAttribute("data-label", label);
        // Row selection box: top-right corner of the card.
        if (!label && cell.querySelector('[role="checkbox"], input[type="checkbox"]') && !cell.textContent?.trim()) cell.setAttribute("data-check", "");
        // The first real column (name / title) is the card's headline.
        else if (!primary && cell.colSpan <= 1) {
          primary = true;
          cell.setAttribute("data-primary", "");
        }
        // A full-width cell (empty state, "load more") spans the card.
        if (cell.colSpan > 1) cell.setAttribute("data-span", "");
        col += cell.colSpan || 1;
      }
    }
  }
}

/**
 * Phones: list tables (users, courses, programs, balances…) read as stacked
 * cards instead of a grid you scroll sideways. Each row becomes a card and
 * each cell a "Label  value" line, labelled from the table's own header (see
 * .sq-rtable in index.css). Tables in dialogs, very wide grids (gradebook
 * matrix) and tables marked data-sq-keep-table keep their layout. Nothing
 * changes on tablets and computers.
 */
export function ResponsiveTables() {
  useEffect(() => {
    const mq = window.matchMedia?.(PHONE);
    if (!mq) return;
    let frame = 0;
    let obs: MutationObserver | null = null;
    const scan = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        document.querySelectorAll<HTMLTableElement>(".sq-page table").forEach(enhance);
      });
    };
    const start = () => {
      if (!mq.matches) {
        obs?.disconnect();
        obs = null;
        document.querySelectorAll(".sq-rtable").forEach((t) => t.classList.remove("sq-rtable"));
        return;
      }
      scan();
      if (!obs) {
        obs = new MutationObserver(scan);
        obs.observe(document.body, { childList: true, subtree: true });
      }
    };
    start();
    mq.addEventListener?.("change", start);
    return () => {
      cancelAnimationFrame(frame);
      obs?.disconnect();
      mq.removeEventListener?.("change", start);
    };
  }, []);
  return null;
}
