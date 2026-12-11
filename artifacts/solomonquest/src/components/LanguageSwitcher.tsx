import { Globe } from "lucide-react";
import { SUPPORTED_LANGUAGES, getLocale, setLocale, t, type Locale } from "@/i18n";
import { apiJson } from "@/lib/apiClient";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/utils";

/** Saves the choice to the account when signed in (so emails follow it too). */
export async function saveToAccount(locale: Locale) {
  try {
    const { data } = await supabase.auth.getSession();
    if (!data.session) return;
    await apiJson("/api/users/me/locale", { method: "PUT", json: { locale } });
  } catch {
    /* the choice still applies in this browser */
  }
}

export function LanguageSwitcher({ className, compact = false }: { className?: string; compact?: boolean }) {
  const languages = SUPPORTED_LANGUAGES.filter((l) => l.ready);
  if (languages.length < 2) return null;
  const current = getLocale();
  return (
    <label className={cn("inline-flex items-center gap-1.5 text-sm text-muted-foreground", className)} translate="no">
      <Globe className="h-4 w-4 shrink-0" aria-hidden />
      <span className="sr-only">{t("common.language")}</span>
      <select
        value={current}
        onChange={(e) => {
          const next = e.target.value as Locale;
          void setLocale(next).then(() => saveToAccount(next));
        }}
        className={cn(
          "min-h-[44px] cursor-pointer appearance-none rounded-md bg-transparent pr-1 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0",
          compact && "max-w-[8rem]",
        )}
      >
        {languages.map((l) => (
          <option key={l.code} value={l.code} lang={l.bcp47}>
            {l.nativeLabel}
          </option>
        ))}
      </select>
    </label>
  );
}
