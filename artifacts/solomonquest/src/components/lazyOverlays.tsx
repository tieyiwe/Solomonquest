import { lazy, Suspense, type ComponentProps } from "react";

/**
 * The onboarding tour and the in-app Help Center are rendered by every
 * dashboard layout but only shown on demand (first visit / help button).
 * Loading them lazily keeps their copy (~65 KB) out of every page load;
 * the chunk is fetched the first time either one actually opens.
 */
const TourOverlayImpl = lazy(() => import("@/components/tour/TourOverlay").then((m) => ({ default: m.TourOverlay })));
const HelpCenterImpl = lazy(() => import("@/components/help/HelpCenter").then((m) => ({ default: m.HelpCenter })));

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
