import { Check, Circle } from "lucide-react";
import { t } from "@/i18n";
import { PASSWORD_RULES, passwordChecks } from "@/lib/passwordRules";
import { usePlatformStatus } from "@/lib/platformStatus";
import { cn } from "@/lib/utils";

/** Live list of the password rules under a new-password field, each ticked once met. */
export function PasswordChecklist({ password, id, className }: { password: string; id?: string; className?: string }) {
  const { passwordMinLength } = usePlatformStatus();
  const checks = passwordChecks(password ?? "");
  return (
    <ul id={id} className={cn("mt-1.5 grid grid-cols-1 gap-x-4 gap-y-0.5 text-xs sm:grid-cols-2", className)} aria-label={t("auth.passwordRules.title")}>
      {PASSWORD_RULES.map((r) => {
        const ok = checks[r];
        return (
          <li key={r} data-rule={r} data-ok={ok ? "true" : "false"} className={cn("flex items-center gap-1.5", ok ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground")}>
            {ok ? <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : <Circle className="h-3 w-3 shrink-0" aria-hidden="true" />}
            <span>
              {t(`auth.passwordRules.${r}`, { count: passwordMinLength })}
              <span className="sr-only">{ok ? ` (${t("auth.passwordRules.met")})` : ` (${t("auth.passwordRules.notMet")})`}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
