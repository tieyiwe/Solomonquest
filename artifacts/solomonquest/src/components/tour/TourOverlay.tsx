import { useState, useEffect, useCallback, useRef } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Button } from "@/components/ui/button";
import { X, ChevronLeft, ChevronRight, Sparkles } from "lucide-react";
import { getTourSteps, getTourKey, type UserRole } from "./tourData";
import { t } from "@/i18n";

interface TourOverlayProps {
  role?: UserRole | null;
  onClose: () => void;
  /** A teacher's own classes, by name; left out while they aren't known. */
  courses?: string[];
}

export function TourOverlay({ role, onClose, courses }: TourOverlayProps) {
  const steps = getTourSteps(role, courses);
  const [currentStep, setCurrentStep] = useState(0);
  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const [animating, setAnimating] = useState(false);
  const [visible, setVisible] = useState(false);
  // Closing: the overlay fades for 300ms; meanwhile it takes no taps and is
  // hidden from assistive tech (and from a second "Get Started" tap).
  const [closing, setClosing] = useState(false);
  const nextButton = useRef<HTMLButtonElement>(null);

  // Fade in on mount
  useEffect(() => {
    const timer = setTimeout(() => setVisible(true), 30);
    return () => clearTimeout(timer);
  }, []);

  const goTo = useCallback(
    (next: number, dir: "forward" | "back") => {
      if (animating) return;
      setDirection(dir);
      setAnimating(true);
      setTimeout(() => {
        setCurrentStep(next);
        setAnimating(false);
      }, 280);
    },
    [animating]
  );

  const handleNext = () => {
    if (currentStep < steps.length - 1) goTo(currentStep + 1, "forward");
    else handleClose();
  };

  const handlePrev = () => {
    if (currentStep > 0) goTo(currentStep - 1, "back");
  };

  const handleClose = useCallback(() => {
    setClosing(true);
    setVisible(false);
    // Remember right away (not after the fade), so a reload mid-fade doesn't replay it.
    try {
      localStorage.setItem(getTourKey(role), "true");
    } catch {
      /* storage blocked: the tour may show again next time */
    }
    setTimeout(onClose, 300);
  }, [role, onClose]);

  const step = steps[currentStep];
  const isLast = currentStep === steps.length - 1;

  const slideClass = animating
    ? direction === "forward"
      ? "opacity-0 translate-x-8"
      : "opacity-0 -translate-x-8"
    : "opacity-100 translate-x-0";

  // A real dialog: a screen reader hears that it opened and what it says, the
  // keyboard stays in it, Escape skips it, and the place on the page is kept.
  // Turned sideways a phone is shorter than the card: it scrolls.
  return (
    <DialogPrimitive.Root open={!closing} onOpenChange={(o) => { if (!o && !closing) handleClose(); }}>
    <DialogPrimitive.Portal forceMount>
    <DialogPrimitive.Content
      forceMount
      aria-describedby="tour-step-text"
      onPointerDownOutside={(e) => e.preventDefault()}
      onOpenAutoFocus={(e) => { e.preventDefault(); nextButton.current?.focus(); }}
      className="fixed inset-0 z-[9999] flex overflow-y-auto outline-none p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
      aria-hidden={closing || undefined}
      style={{
        // Never undefined: an open dialog switches taps off for the whole page and
        // back on for itself with this very property, so leaving it empty made
        // every button of the tour dead to a finger or a mouse.
        pointerEvents: closing ? "none" : "auto",
        background: "rgba(0,0,0,0.75)",
        backdropFilter: "blur(4px)",
        opacity: visible ? 1 : 0,
        transition: "opacity 0.3s ease",
      }}
    >
      <div
        className="m-auto w-full max-w-lg shrink-0 bg-card rounded-2xl shadow-2xl overflow-hidden"
        style={{
          transform: visible ? "scale(1)" : "scale(0.92)",
          transition: "transform 0.35s cubic-bezier(.22,.68,0,1.2)",
        }}
      >
        {/* Header gradient bar */}
        <div className="h-1.5 bg-gradient-to-r from-primary via-primary to-gold" />

        {/* Top row: step counter + skip */}
        <div className="flex items-center justify-between px-6 pt-5 pb-1">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <span className="text-xs font-semibold text-primary uppercase tracking-widest">
              {t("tour.quickTour")}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted-foreground">
              {t("tour.stepOf", { current: currentStep + 1, total: steps.length })}
            </span>
            <button
              onClick={handleClose}
              className="text-muted-foreground hover:text-foreground transition-colors"
              aria-label={t("tour.close")}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Illustration */}
        <div className="mx-6 mt-3 h-44 bg-muted rounded-xl overflow-hidden border border-border">
          <div
            className={`h-full p-4 transition-all duration-280 ease-out ${slideClass}`}
          >
            {step.illustration}
          </div>
        </div>

        {/* Text */}
        <div className={`px-6 pt-5 pb-2 transition-all duration-280 ease-out ${slideClass}`}>
          <div id="tour-step-text" aria-live="polite">
            <DialogPrimitive.Title className="text-xl font-bold text-foreground mb-2">{step.title}</DialogPrimitive.Title>
            <p className="text-sm text-muted-foreground leading-relaxed">{step.description}</p>
          </div>
          {step.tip && (
            <div className="mt-3 flex items-start gap-2 bg-primary/5 border border-primary/10 rounded-lg px-3 py-2">
              <span className="text-primary text-sm mt-0.5 shrink-0">💡</span>
              <p className="text-xs text-primary/80">{step.tip}</p>
            </div>
          )}
        </div>

        {/* Progress dots */}
        <div className="flex justify-center py-2">
          {steps.map((_, i) => (
            <button
              key={i}
              onClick={() => goTo(i, i > currentStep ? "forward" : "back")}
              className="group flex h-9 min-w-6 items-center justify-center"
              aria-label={t("tour.goToStep", { n: i + 1 })}
              aria-current={i === currentStep ? "step" : undefined}
            >
              <span
                className={`block h-2 rounded-full transition-all duration-200 ${
                  i === currentStep ? "w-5 bg-primary" : "w-2 bg-muted-foreground/30 group-hover:bg-muted-foreground/50"
                }`}
              />
            </button>
          ))}
        </div>

        {/* Actions */}
        <div className="flex items-center justify-between px-6 pb-6 gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={handleClose}
            className="text-muted-foreground hover:text-foreground text-xs"
          >
            {t("tour.skip")}
          </Button>
          <div className="flex gap-2">
            {currentStep > 0 && (
              <Button variant="outline" size="sm" onClick={handlePrev}>
                <ChevronLeft className="h-4 w-4 mr-1" />
                {t("common.back")}
              </Button>
            )}
            <Button ref={nextButton} size="sm" onClick={handleNext} className="px-5">
              {isLast ? (
                t("tour.getStarted")
              ) : (
                <>
                  {t("common.next")}
                  <ChevronRight className="h-4 w-4 ml-1" />
                </>
              )}
            </Button>
          </div>
        </div>
      </div>
    </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

// Moved to ./useTour so layouts don't import this module eagerly.
export { useTour } from "./useTour";
