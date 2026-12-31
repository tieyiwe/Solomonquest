import { Eye, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { canBeViewOnly, featureDesc, featureName, isExtra, switchesOf, type GatedRole, type RoleFeature } from "@/lib/featureGroups";
import { roleLabel } from "@/lib/roleHome";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

/**
 * A role's switches: every area (seeing it), and under it what may be done
 * there. An area with nothing on under it says "View only". Used for the whole
 * school (Settings, Role Permissions) and for one person (Roles and privileges).
 */
export function PermissionSwitches({ role, value, usual, usualLabel, onChange, disabled, busy, testId }: {
  role: GatedRole;
  value: (feature: RoleFeature) => boolean;
  /** What it is when nobody chose otherwise: the normal setting, or the school's. */
  usual: (feature: RoleFeature) => boolean;
  usualLabel: string;
  onChange: (feature: RoleFeature, on: boolean) => void;
  disabled?: boolean;
  /** Is this switch being saved? */
  busy?: (feature: RoleFeature) => boolean;
  testId: string;
}) {
  const line = (f: RoleFeature, { under, viewOnly }: { under?: RoleFeature; viewOnly?: boolean } = {}) => {
    const on = value(f), closed = !!under && !value(under);
    const id = `${testId}-${role}-${f}`;
    return (
      <div key={f} className={cn("flex items-start justify-between gap-4 py-2.5", closed && "opacity-60")}>
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-foreground">
            <span id={id} className={under ? "" : "font-medium"}>{featureName(f)}</span>
            {viewOnly && <Badge variant="outline" className="gap-1 text-[11px]" data-testid={`${testId}-viewonly-${f}`}><Eye className="h-3 w-3" aria-hidden="true" />{t("permissions.viewOnly")}</Badge>}
            {isExtra(f, role) && <Badge variant="outline" className="border-gold/60 bg-gold/10 text-[11px]">{t("permissions.extra")}</Badge>}
            {on !== usual(f) && <Badge variant="outline" className="border-primary/40 text-[11px] text-primary" data-testid={`${testId}-changed-${f}`}>{usualLabel}</Badge>}
          </p>
          <p id={`${id}-about`} className="text-xs text-muted-foreground">
            {featureDesc(f, role)}{closed && ` ${t("permissions.areaOff", { area: featureName(under!) })}`}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2 pt-0.5">
          {busy?.(f) && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden="true" />}
          <Switch
            checked={on && !closed}
            onCheckedChange={(v) => onChange(f, v)}
            disabled={disabled || closed || busy?.(f)}
            aria-label={`${roleLabel(role)}: ${featureName(f)}`}
            aria-describedby={`${id}-about`}
            data-testid={`${testId}-${f}`}
          />
        </div>
      </div>
    );
  };
  return (
    <div className="space-y-5">
      {switchesOf(role).map((g) => (
        <fieldset key={g.key} data-testid={`${testId}-group-${g.key}`}>
          <legend className="sq-label mb-1 text-muted-foreground">{t(`admin.settings.featureGroups.${g.key}`)}</legend>
          <div className="divide-y">
            {g.items.map(({ key, actions }) => (
              <div key={key}>
                {line(key, { viewOnly: value(key) && canBeViewOnly(key) && !actions.some((a) => value(a)) })}
                {actions.length > 0 && <div className="mb-2 ml-1 border-l-2 pl-3 sm:ml-2 sm:pl-4">{actions.map((a) => line(a, { under: key }))}</div>}
              </div>
            ))}
          </div>
        </fieldset>
      ))}
    </div>
  );
}
