import type { ReactNode } from "react";
import { hexToRgb, hslHex, readableOn, rgbToHsl } from "@/lib/schoolTheme";
import { cn } from "@/lib/utils";

/**
 * Small building blocks shared by the public pages (home, auth, onboarding,
 * verify). Colours come from the public tokens in index.css (paper, ink,
 * gold-ink, hairline…), which have light and dark values.
 */

export function Container({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8", className)}>{children}</div>;
}

/** Small-caps label with a short gold rule. `onNight` for the always-dark bands. */
export function Eyebrow({
  children,
  onNight = false,
  className,
}: {
  children: ReactNode;
  onNight?: boolean;
  className?: string;
}) {
  return (
    <p className={cn("sq-eyebrow flex items-center gap-3", onNight ? "text-[#d6b673]" : "text-gold-ink", className)}>
      <span aria-hidden="true" className={cn("h-px w-8 shrink-0", onNight ? "bg-[#c9a054]/70" : "bg-gold-fill")} />
      {children}
    </p>
  );
}

/** One primary action per view: gold fill, ink text (6.9:1). */
export const goldCta =
  "inline-flex items-center justify-center gap-2 min-h-12 px-6 py-2 text-center max-w-full [&_svg]:shrink-0 rounded-full bg-gold-fill text-[#141d33] text-[0.95rem] font-semibold tracking-[0.01em] shadow-[0_1px_0_rgba(255,255,255,0.35)_inset,0_10px_30px_-12px_rgba(201,160,84,0.75)] transition-[transform,box-shadow,background-color] duration-200 hover:bg-[#d3ad66] hover:-translate-y-px active:translate-y-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c9a054]";

/** Quiet secondary action on paper. */
export const quietCta =
  "inline-flex items-center justify-center gap-2 min-h-12 px-6 py-2 text-center max-w-full [&_svg]:shrink-0 rounded-full border border-ink/20 text-ink text-[0.95rem] font-medium transition-colors duration-200 hover:border-ink/45 hover:bg-ink/[0.03] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c9a054]";

/** Ink-filled action (used where gold is already the view's primary). */
export const inkCta =
  "inline-flex items-center justify-center gap-2 min-h-12 px-6 py-2 text-center max-w-full [&_svg]:shrink-0 rounded-full bg-ink text-paper text-[0.95rem] font-semibold transition-[opacity,transform] duration-200 hover:opacity-90 hover:-translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c9a054]";

/** Secondary action on the always-dark bands. */
export const nightCta =
  "inline-flex items-center justify-center gap-2 min-h-12 px-6 py-2 text-center max-w-full [&_svg]:shrink-0 rounded-full border border-white/25 text-[#f4efe3] text-[0.95rem] font-medium transition-colors duration-200 hover:border-[#c9a054]/70 hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c9a054]";

/** Text link in body copy: ink with a gold underline. */
export const inlineLink =
  "font-medium text-ink underline decoration-gold-fill/70 decoration-1 underline-offset-[5px] transition-colors hover:decoration-gold-fill hover:text-gold-ink";

/** A soft card on paper. */
export function PaperCard({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        "rounded-2xl border border-hairline bg-paper-card shadow-[0_1px_2px_rgba(20,29,51,0.04),0_12px_40px_-24px_rgba(20,29,51,0.25)] dark:shadow-[0_1px_0_rgba(255,255,255,0.03)_inset,0_20px_50px_-30px_rgba(0,0,0,0.8)]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Page wrapper for small single-purpose public pages (verify, 404, join…). */
export function PaperBackdrop({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("relative isolate flex-1 overflow-hidden bg-paper text-ink", className)}>
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
        <div className="absolute left-1/2 top-[-18rem] h-[34rem] w-[60rem] -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,rgba(201,160,84,0.14),transparent)] dark:bg-[radial-gradient(closest-side,rgba(201,160,84,0.08),transparent)]" />
        <div className="sq-grain absolute inset-0 opacity-[0.035] mix-blend-multiply dark:opacity-[0.05] dark:mix-blend-screen" />
      </div>
      {children}
    </div>
  );
}

/** A school's colour as a tile fill, with white or ink text, whichever reads (≥ 4.5:1). */
export function schoolTileColors(hex: string | null | undefined): { backgroundColor: string; color: string } {
  const rgb = hex ? hexToRgb(hex) : null;
  if (!rgb) return { backgroundColor: "#141d33", color: "#f4efe3" };
  return { backgroundColor: hex!, color: hslHex(readableOn(rgbToHsl(rgb))) };
}
