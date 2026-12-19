import { useState } from "react";
import { Monitor, Moon, Sun, Check, Globe } from "lucide-react";
import { DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { getThemePreference, setThemePreference, type ThemePreference } from "@/lib/theme";
import { SUPPORTED_LANGUAGES, getLocale, setLocale, t } from "@/i18n";
import { saveToAccount } from "@/components/LanguageSwitcher";

function getOptions(): { value: ThemePreference; label: string; icon: typeof Sun }[] {
  return [
    { value: "light", label: t("layout.theme.light"), icon: Sun },
    { value: "dark", label: t("layout.theme.dark"), icon: Moon },
    { value: "system", label: t("layout.theme.system"), icon: Monitor },
  ];
}

/** Appearance picker rendered inside a DropdownMenuContent. */
export function ThemeMenuItems() {
  const [pref, setPref] = useState<ThemePreference>(() => getThemePreference());

  return (
    <>
      <DropdownMenuLabel className="text-xs font-medium text-muted-foreground pt-1.5 pb-1">
        {t("layout.theme.appearance")}
      </DropdownMenuLabel>
      {getOptions().map(({ value, label, icon: Icon }) => (
        <DropdownMenuItem
          key={value}
          className="cursor-pointer gap-2"
          onSelect={(e) => {
            e.preventDefault();
            setThemePreference(value);
            setPref(value);
          }}
          aria-checked={pref === value}
          role="menuitemradio"
        >
          <Icon className="h-4 w-4 text-muted-foreground" />
          <span>{label}</span>
          {pref === value && <Check className="ml-auto h-4 w-4 text-primary" />}
        </DropdownMenuItem>
      ))}
    </>
  );
}

/**
 * Language picker rendered inside a DropdownMenuContent (the signed-in account
 * menu). Saves the choice to the account like LanguageSwitcher; the app
 * remounts in the new language.
 */
export function LanguageMenuItems() {
  const languages = SUPPORTED_LANGUAGES.filter((l) => l.ready);
  if (languages.length < 2) return null;
  const current = getLocale();
  return (
    <>
      <DropdownMenuLabel className="text-xs font-medium text-muted-foreground pt-1.5 pb-1 flex items-center gap-1.5">
        <Globe className="h-3.5 w-3.5" aria-hidden="true" />
        {t("common.language")}
      </DropdownMenuLabel>
      {languages.map((l) => (
        <DropdownMenuItem
          key={l.code}
          className="cursor-pointer gap-2"
          onSelect={() => {
            if (l.code === current) return;
            void setLocale(l.code).then(() => saveToAccount(l.code));
          }}
          aria-checked={current === l.code}
          role="menuitemradio"
          lang={l.bcp47}
          translate="no"
          data-testid={`language-option-${l.code}`}
        >
          <span className="pl-6">{l.nativeLabel}</span>
          {current === l.code && <Check className="ml-auto h-4 w-4 text-primary" />}
        </DropdownMenuItem>
      ))}
    </>
  );
}
