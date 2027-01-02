import { Suspense, type ComponentProps } from "react";
import { lazyPart } from "@/lib/lazyPage";
import { LoadFailed } from "@/components/common/States";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";

/**
 * The onboarding tour and the in-app Help Center are rendered by every
 * dashboard layout but only shown on demand (first visit / help button).
 * Loading them lazily keeps their copy (~65 KB) out of every page load;
 * the chunk is fetched the first time either one actually opens.
 */
const TourOverlayImpl = lazyPart(() => import("@/components/tour/TourOverlay").then((m) => ({ default: m.TourOverlay })), () => <></>);
const HelpCenterImpl = lazyPart(() => import("@/components/help/HelpCenter").then((m) => ({ default: m.HelpCenter })), HelpNotLoaded);

/** The page under it keeps what was typed there: only the person reloads it. */
function HelpNotLoaded({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-sm space-y-2 rounded-xl border bg-card p-3 shadow-lg" data-testid="help-not-loaded">
      <LoadFailed onRetry={() => window.location.reload()} />
      <Button variant="ghost" size="sm" className="w-full" onClick={onClose}>{t("common.close")}</Button>
    </div>
  );
}

export function TourOverlay(props: ComponentProps<typeof TourOverlayImpl>) {
  return (
    <Suspense fallback={null}>
      <TourOverlayImpl {...props} />
    </Suspense>
  );
}

export function HelpCenter(props: ComponentProps<typeof HelpCenterImpl>) {
  return (
    <Suspense fallback={null}>
      <HelpCenterImpl {...props} />
    </Suspense>
  );
}

export { useTour } from "@/components/tour/useTour";
export { HelpButton } from "@/components/help/HelpButton";
