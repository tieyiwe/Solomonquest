import { Clock } from "lucide-react";
import { t } from "@/i18n";

/** Back from the payment page and the server can't say yet whether the money came: said, next to the way to pay. */
export function StillConfirming() {
  return (
    <p role="status" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-foreground" data-testid="still-confirming">
      <Clock className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      {t("admissionPayments.stillConfirming")}
    </p>
  );
}
