import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, apiJson } from "@/lib/apiClient";
import { loadPlatformStatus } from "@/lib/platformStatus";
import { t } from "@/i18n";
import { formatDateTime, formatNumber } from "@/i18n/format";
import { toast } from "sonner";

/** What GET /super-admin/platform-settings and /advanced-settings say about each setting. */
export interface SettingsMeta {
  meta: Record<string, { at: string | null; by: string | null }>;
  /** Saved back when the setting did nothing: shown, not used. */
  leftovers: Record<string, unknown>;
}

/** Saves one setting; true once it counts. */
export async function saveSetting(url: string, key: string, value: unknown): Promise<boolean> {
  try {
    await apiJson(url, { method: "PUT", json: { key, value } });
    toast.success(t("superAdmin.settingSaved"));
    void loadPlatformStatus(true);
    return true;
  } catch (e) {
    const b = (e instanceof ApiError ? e.body : null) as { code?: string; min?: number; max?: number; zero?: boolean } | null;
    toast.error(
      b?.code === "idle_lock_range"
        ? t("superAdmin.idleLockRange")
        : b?.code === "setting_invalid" && typeof b.min === "number" && typeof b.max === "number"
          ? rangeText({ min: b.min, max: b.max, zero: !!b.zero })
          : t("superAdmin.failedToSaveSetting"),
    );
    return false;
  }
}

export interface Range {
  min: number;
  max: number;
  /** 0 is allowed too and means "no limit". */
  zero?: boolean;
}
export const rangeText = (r: Range): string => t(r.zero ? "superAdmin.controls.rangeOrNone" : "superAdmin.controls.range", { min: formatNumber(r.min), max: formatNumber(r.max) });

/** One setting: what it is, what it does, who set it last, and a value from the time it did nothing. */
export function SettingCard({ name, title, hint, info, old, children }: { name: string; title: string; hint: ReactNode; info?: SettingsMeta; old?: (v: unknown) => string; children: ReactNode }) {
  const m = info?.meta[name];
  const left = info?.leftovers[name];
  return (
    <section className="rounded-lg border border-border bg-card p-4" aria-labelledby={`setting-${name}`} data-testid={`setting-${name}`}>
      <h3 id={`setting-${name}`} className="font-medium text-foreground">{title}</h3>
      <p className="mb-3 mt-0.5 text-xs text-muted-foreground">{hint}</p>
      {children}
      {left !== undefined && old && (
        <p className="mt-3 rounded-md bg-warning/10 px-3 py-2 text-xs text-foreground" data-testid={`old-${name}`}>{t("superAdmin.controls.leftover", { value: old(left) })}</p>
      )}
      {m?.at && (
        <p className="mt-3 text-xs text-muted-foreground">
          {m.by ? t("superAdmin.controls.setBy", { name: m.by, date: formatDateTime(m.at) }) : t("superAdmin.controls.setAt", { date: formatDateTime(m.at) })}
        </p>
      )}
    </section>
  );
}

/** A whole number with its range; Save only for a value that is allowed. */
export function NumberSetting({ name, title, hint, range, rangeHint, value, info, onSave }: { name: string; title: string; hint: ReactNode; range: Range; rangeHint?: string; value: number; info?: SettingsMeta; onSave: (v: number) => Promise<unknown> }) {
  const [text, setText] = useState(String(value));
  const [saving, setSaving] = useState(false);
  useEffect(() => setText(String(value)), [value]);
  const n = /^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN;
  const ok = (n === 0 && !!range.zero) || (n >= range.min && n <= range.max);
  const save = async () => {
    setSaving(true);
    await onSave(n);
    setSaving(false);
  };
  return (
    <SettingCard name={name} title={title} hint={hint} info={info} old={(v) => String(v)}>
      <form
        className="flex flex-wrap items-center gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok && !saving) void save();
        }}
      >
        <Input inputMode="numeric" value={text} onChange={(e) => setText(e.target.value)} aria-labelledby={`setting-${name}`} aria-describedby={`range-${name}`} aria-invalid={!ok} className="w-32 border-input bg-muted text-foreground" />
        <Button type="submit" size="sm" disabled={!ok || saving}>{saving ? t("superAdmin.saving") : t("superAdmin.save")}</Button>
        <span id={`range-${name}`} className={`text-xs ${ok ? "text-muted-foreground" : "text-destructive"}`}>{rangeHint ?? rangeText(range)}</span>
      </form>
    </SettingCard>
  );
}
