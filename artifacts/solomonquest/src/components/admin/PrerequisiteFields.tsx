import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { LoadFailed } from "@/components/common/States";
import { t } from "@/i18n";

/**
 * The choice already saved, while its list is still on the way (or no longer
 * has it): without an entry of its own the box looked empty, as if nothing had
 * been chosen.
 */
export const savedChoice = (value: string, list: readonly { id: string }[] | null | undefined, name?: string | null) =>
  value && !list?.some((o) => o.id === value) ? <SelectItem value={value}>{name || (list ? "—" : t("common.loading"))}</SelectItem> : null;

/** What a program or course form keeps about its prerequisite (api-server lib/prerequisites.ts). */
export interface PrerequisiteValue {
  on: boolean;
  id: string;
  /** The school may let in someone who hasn't completed it. */
  approval: boolean;
}

export const readPrerequisite = (id: string | null | undefined, approval: boolean | null | undefined): PrerequisiteValue => ({ on: !!id, id: id ?? "", approval: approval !== false });

/** What to tick or pick before saving, or null. */
export const prerequisiteProblem = (v: PrerequisiteValue): string | null => (v.on && !v.id ? t("admin.prerequisite.required") : null);

/** "People must complete another one first": the tick box, the list, and whether the school may make exceptions. */
export function PrerequisiteFields({ kind, value, onChange, options, onRetry }: {
  kind: "program" | "course";
  value: PrerequisiteValue;
  onChange: (v: PrerequisiteValue) => void;
  /** The school's others, this one left out; undefined while they load. */
  options: { id: string; label: string }[] | undefined;
  /** Set when they couldn't be read. */
  onRetry?: () => void;
}) {
  return (
    <div className="space-y-3 rounded-lg border p-3" data-testid="prerequisite-fields">
      <label className="flex min-h-6 cursor-pointer items-start gap-2.5">
        <Checkbox className="mt-0.5" checked={value.on} onCheckedChange={(c) => onChange({ ...value, on: c === true })} data-testid="prerequisite-on" />
        <span className="text-sm font-medium">{t(`admin.prerequisite.${kind}.check`)}</span>
      </label>
      {value.on && (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="prerequisite-pick">{t(`admin.prerequisite.${kind}.pick`)}</Label>
            {onRetry ? (
              <LoadFailed onRetry={onRetry} />
            ) : options?.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="prerequisite-none">{t(`admin.prerequisite.${kind}.none`)}</p>
            ) : (
              <Select value={value.id} onValueChange={(id) => onChange({ ...value, id })}>
                <SelectTrigger id="prerequisite-pick" data-testid="prerequisite-pick">
                  <SelectValue placeholder={t(`admin.prerequisite.${kind}.choose`)} />
                </SelectTrigger>
                <SelectContent>
                  {savedChoice(value.id, options)}
                  {(options ?? []).map((o) => (
                    <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <p className="text-xs text-muted-foreground">{t("admin.prerequisite.completedHint")}</p>
          </div>
          <label className="flex min-h-6 cursor-pointer items-start gap-2.5">
            <Checkbox className="mt-0.5" checked={value.approval} onCheckedChange={(c) => onChange({ ...value, approval: c === true })} data-testid="prerequisite-approval" />
            <span className="min-w-0">
              <span className="block text-sm font-medium">{t("admin.prerequisite.approval")}</span>
              <span className="block text-xs text-muted-foreground" data-testid="prerequisite-approval-hint">{t(value.approval ? "admin.prerequisite.approvalOn" : "admin.prerequisite.approvalOff")}</span>
            </span>
          </label>
        </div>
      )}
    </div>
  );
}

/** The API's 409 prerequisite_missing. */
export interface PrerequisiteMissing {
  canOverride: boolean;
  name: string;
  forName: string;
}

export function prerequisiteMissing(body: unknown): PrerequisiteMissing | null {
  const b = body as { code?: string; canOverride?: boolean; prerequisite?: { name?: string; forName?: string } } | null;
  return b?.code === "prerequisite_missing" ? { canOverride: b.canOverride === true, name: b.prerequisite?.name ?? "", forName: b.prerequisite?.forName ?? "" } : null;
}

/** "They haven't completed X. Let them in anyway?", or why nobody may. */
export function PrerequisiteAsk({ ask, student, onLetIn, onClose }: { ask: PrerequisiteMissing | null; student: string; onLetIn: () => void; onClose: () => void }) {
  return (
    <AlertDialog open={!!ask} onOpenChange={(v) => { if (!v) onClose(); }}>
      <AlertDialogContent data-testid="prerequisite-ask">
        <AlertDialogHeader>
          <AlertDialogTitle className="font-serif text-xl font-medium">{t("admin.prerequisite.askTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {ask && t(ask.canOverride ? "admin.prerequisite.askBody" : "admin.prerequisite.strictBody", { student, name: ask.name, forName: ask.forName })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{ask?.canOverride ? t("common.cancel") : t("common.close")}</AlertDialogCancel>
          {ask?.canOverride && <AlertDialogAction onClick={onLetIn} data-testid="prerequisite-let-in">{t("admin.prerequisite.letIn")}</AlertDialogAction>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
