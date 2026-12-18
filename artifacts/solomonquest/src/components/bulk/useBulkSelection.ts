import { useCallback, useEffect, useMemo, useState } from "react";

/**
 * Row selection for a list with bulk actions. `ids` are the rows currently
 * shown (after search/filters); anything selected that is no longer shown is
 * dropped, so an action never touches a row the person can't see.
 */
export function useBulkSelection(ids: string[]) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const key = ids.join("|");

  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const shown = new Set(ids);
      const next = new Set(Array.from(prev).filter((id) => shown.has(id)));
      return next.size === prev.size ? prev : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const selectAll = useCallback(() => setSelected(new Set(ids)), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const clear = useCallback(() => setSelected(new Set()), []);

  return useMemo(() => {
    const count = selected.size;
    const allSelected = ids.length > 0 && count === ids.length;
    return {
      selected,
      /** Selected ids in the list's order. */
      selectedIds: ids.filter((id) => selected.has(id)),
      count,
      total: ids.length,
      allSelected,
      /** For a header checkbox: true / false / "indeterminate". */
      headerState: (allSelected ? true : count > 0 ? "indeterminate" : false) as boolean | "indeterminate",
      isSelected: (id: string) => selected.has(id),
      toggle,
      selectAll,
      clear,
      toggleAll: () => (allSelected ? clear() : selectAll()),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, key, toggle, selectAll, clear]);
}

export type BulkSelection = ReturnType<typeof useBulkSelection>;
