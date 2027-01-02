import { useEffect, useRef, useState, type DependencyList, type Dispatch, type SetStateAction } from "react";
import type { FieldValues, UseFormReturn } from "react-hook-form";

/**
 * Changing the language remounts the whole app (I18nProvider), so a form kept
 * in useState started again from nothing: an applicant who switched to French
 * at the third step lost the program, the answers and the confirmed email.
 *
 * useKeptState is useState that survives that one remount. What it holds stays
 * in this tab's memory only (never on the device), is handed over only within
 * a few seconds of a language change, and is dropped when the page is left any
 * other way, so the next person on the same computer starts with an empty form.
 */
const kept = new Map<string, unknown>();
let languageChangedAt = 0;
const HANDOVER_MS = 4000;
if (typeof window !== "undefined") window.addEventListener("localechange", () => { languageChangedAt = Date.now(); });
const handingOver = () => Date.now() - languageChangedAt < HANDOVER_MS;

export function useKeptState<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    if (handingOver() && kept.has(key)) return kept.get(key) as T;
    kept.delete(key);
    return typeof initial === "function" ? (initial as () => T)() : initial;
  });
  useEffect(() => {
    kept.set(key, value);
  }, [key, value]);
  useEffect(() => () => {
    if (!handingOver()) kept.delete(key);
  }, [key]);
  return [value, setValue];
}

/** The same for a react-hook-form form: what was typed is put back after a language change, and only then. */
export function useKeptForm<T extends FieldValues>(key: string, form: UseFormReturn<T>, onRestored?: (values: T) => void): void {
  useEffect(() => {
    if (handingOver() && kept.has(key)) {
      const values = kept.get(key) as T;
      form.reset(values, { keepDefaultValues: true });
      onRestored?.(values);
    }
    kept.delete(key);
    return () => {
      if (handingOver()) kept.set(key, form.getValues());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

/** An effect for when something CHANGES: not run on the first render (which may be a hand-over). */
export function useOnChange(effect: () => void, deps: DependencyList): void {
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    effect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
