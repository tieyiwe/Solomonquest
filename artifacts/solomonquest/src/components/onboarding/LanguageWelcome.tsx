import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { Check, Globe } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { SUPPORTED_LANGUAGES, setLocale, t, type Locale } from "@/i18n";
import { saveToAccount } from "@/components/LanguageSwitcher";
import { cn } from "@/lib/utils";

const DONE_KEY = (userId: string) => `sq_lang_chosen_${userId}`;
export const LANGUAGE_CHOSEN_EVENT = "sq:language-chosen";

function alreadyChosen(userId: string): boolean {
  try {
    return localStorage.getItem(DONE_KEY(userId)) === "1";
  } catch {
    return false;
  }
}

type MaybeProfile = { id?: string; role?: string | null; locale?: string | null; schoolDefaultLocale?: string | null } | null | undefined;

/** True while a student still has to pick a language (the welcome tour waits for it). */
export function languageChoicePending(user: MaybeProfile): boolean {
  return !!user?.id && user.role === "student" && !user.locale && !alreadyChosen(user.id);
}

/**
 * Onboarding step for students: on their first visit, before the welcome
 * tour, they choose the language the platform (and their emails) use.
 * English is preselected. Shown once; changeable later from the account menu.
 */
export function LanguageWelcome() {
  const { user } = useAuth() as { user?: MaybeProfile };
  const [open, setOpen] = useState(false);
  const [path] = useLocation();
  // English unless the school chose a default language for its people.
  const schoolDefault = SUPPORTED_LANGUAGES.find((l) => l.ready && l.code === user?.schoolDefaultLocale)?.code;
  const [choice, setChoice] = useState<Locale>(schoolDefault ?? "en");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setOpen(languageChoicePending(user));
  }, [user?.id, user?.role, user?.locale]);

  // Someone choosing their first password is signed in already: ask once they are past it,
  // not on top of the boxes they are typing in.
  if (!open || !user?.id || /^\/(auth|invite)\//.test(path)) return null;
  const userId = user.id;

  const confirm = async () => {
    setSaving(true);
    try {
      localStorage.setItem(DONE_KEY(userId), "1");
    } catch {
      /* private mode: the account setting still records it */
    }
    await saveToAccount(choice);
    setOpen(false);
    window.dispatchEvent(new CustomEvent(LANGUAGE_CHOSEN_EVENT));
    // Switching remounts the app in the chosen language (no-op for English).
    await setLocale(choice);
  };

  return (
    <Dialog open onOpenChange={() => { /* a choice is required; English is preselected */ }}>
      <DialogContent
        className="max-w-md [&>button.absolute]:hidden"
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        data-testid="language-welcome"
      >
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 text-primary" aria-hidden>
            <Globe className="h-5 w-5" />
          </span>
          <DialogTitle className="font-serif text-2xl">{t("profile.languageWelcome.title")}</DialogTitle>
        </div>
        <DialogDescription>{t("profile.languageWelcome.body")}</DialogDescription>

        <div role="radiogroup" aria-label={t("common.language")} className="grid gap-2">
          {SUPPORTED_LANGUAGES.filter((l) => l.ready).map((l) => {
            const selected = choice === l.code;
            return (
              <button
                key={l.code}
                type="button"
                role="radio"
                aria-checked={selected}
                lang={l.bcp47}
                onClick={() => setChoice(l.code)}
                className={cn(
                  "flex min-h-[48px] items-center justify-between rounded-lg border px-4 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  selected ? "border-primary bg-primary/5" : "hover:bg-muted/60",
                )}
                data-testid={`language-option-${l.code}`}
              >
                <span className="font-medium">{l.nativeLabel}</span>
                {selected && <Check className="h-4 w-4 text-primary" aria-hidden />}
              </button>
            );
          })}
        </div>

        <p className="text-xs text-muted-foreground">{t("profile.languageWelcome.later")}</p>
        <Button onClick={confirm} disabled={saving} className="w-full" data-testid="language-welcome-continue">
          {t("profile.languageWelcome.continue")}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
