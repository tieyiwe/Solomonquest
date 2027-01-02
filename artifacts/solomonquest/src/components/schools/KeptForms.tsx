import { useEffect } from "react";
import { useLocation } from "wouter";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { discardForm, formsWaiting, KEPT_FORMS_EVENT, type KeptForm, type KeptFormsNews } from "@/lib/formKeeper";
import { t } from "@/i18n";

const idOf = (f: KeptForm) => `kept-${f.id}`;

function Note({ form, leftOver, shown, onShow, onOpen }: { form: KeptForm; leftOver?: boolean; shown?: boolean; onShow?: () => void; onOpen?: () => void }) {
  const words = form.fields.filter((f) => f.kind === "text" && f.value.trim());
  return (
    <div className="space-y-2" data-testid={leftOver ? "kept-form-left-over" : "kept-form"}>
      <p>{leftOver ? t("schools.keptForm.leftOver") : t("schools.keptForm.waiting")}</p>
      {words.length > 0 && (
        leftOver || shown ? (
          <dl className="max-h-40 select-text space-y-1 overflow-y-auto break-words" tabIndex={0} aria-label={t("schools.keptForm.show")}>
            {words.map((f, i) => (
              <div key={i}>
                {f.label && <dt className="text-xs">{f.label}</dt>}
                <dd className="whitespace-pre-wrap text-foreground">{f.value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <button type="button" className="py-1 text-left underline underline-offset-2" onClick={onShow} data-testid="kept-form-show">
            {t("schools.keptForm.show")}
          </button>
        )
      )}
      <div className="flex flex-wrap gap-2">
        {onOpen && (
          <Button size="sm" onClick={onOpen} data-testid="kept-form-open">
            {t("schools.keptForm.open")}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          data-testid="kept-form-discard"
          onClick={() => {
            discardForm(form.id);
            toast.dismiss(idOf(form));
          }}
        >
          {leftOver ? t("schools.keptForm.done") : t("schools.keptForm.discard")}
        </Button>
      </div>
    </div>
  );
}

/**
 * Back in the school where a form was left half-filled (lib/formKeeper.ts):
 * says so, with the way to its page, and says it again when it is back in.
 */
export function KeptForms(): null {
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const userId = user?.id ?? null;
  const schoolId = user?.schoolId ?? null;

  useEffect(() => {
    if (!userId || !schoolId) return;
    const shown = new Map<string, KeptForm>();
    const offer = (form: KeptForm, open = false) => {
      shown.set(form.id, form);
      toast(form.page ? t("schools.keptForm.title", { page: form.page }) : t("schools.keptForm.titleNoPage"), {
        id: idOf(form),
        duration: Infinity,
        closeButton: true,
        // Shown by offering it again: the note is measured when it is offered.
        description: (
          <Note
            form={form}
            shown={open}
            onShow={() => offer(form, true)}
            onOpen={() => {
              // Out of the way of the page's own buttons; the form says so when it is back in.
              toast.dismiss(idOf(form));
              setLocation(form.path);
            }}
          />
        ),
      });
    };
    // After the move itself is over.
    const timer = window.setTimeout(() => formsWaiting(userId, schoolId).slice(-3).forEach((f) => offer(f)), 600);
    const onNews = (e: Event) => {
      const { what, form } = (e as CustomEvent<KeptFormsNews>).detail;
      toast.dismiss(idOf(form));
      shown.delete(form.id);
      if (what === "back") toast.success(t("schools.keptForm.back"), { description: t("schools.keptForm.check"), duration: 10000 });
      else toast(form.page ? t("schools.keptForm.title", { page: form.page }) : t("schools.keptForm.titleNoPage"), { id: `${idOf(form)}-rest`, duration: Infinity, closeButton: true, description: <Note form={{ ...form, id: `${form.id}-rest` }} leftOver /> });
    };
    // Put back, or discarded, in another tab.
    const onStorage = () => {
      const left = new Set(formsWaiting(userId, schoolId).map((f) => f.id));
      for (const [id, form] of shown) if (!left.has(id)) { toast.dismiss(idOf(form)); shown.delete(id); }
    };
    window.addEventListener(KEPT_FORMS_EVENT, onNews);
    window.addEventListener("storage", onStorage);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(KEPT_FORMS_EVENT, onNews);
      window.removeEventListener("storage", onStorage);
      // What is of this school doesn't stay on screen in the next one, or for the next person.
      for (const form of shown.values()) toast.dismiss(idOf(form));
    };
  }, [userId, schoolId, setLocation]);
  return null;
}
