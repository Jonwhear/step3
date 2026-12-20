import type { ReactNode } from "react";

/**
 * Standard page frame: constrained width, bottom-nav clearance.
 *
 * Nothing is appended here. A global footer repeating the same disclaimer on
 * every screen was pure chrome — the learner read it once and then scrolled
 * past it forever — so the educational-use statement is stated once, during
 * onboarding, and the app itself stays free of standing boilerplate.
 */
export function PageShell({
  children,
  width = "reading",
}: {
  children: ReactNode;
  /**
   * `reading` is a single column of prose-width content. `wide` is for screens
   * that put two columns side by side, so a big display is filled across rather
   * than scrolled down — the chart and the service board both work that way.
   */
  width?: "reading" | "wide";
}) {
  const max = width === "wide" ? "max-w-6xl" : "max-w-3xl";
  return <div className={`mx-auto ${max} px-4 pb-28 pt-4`}>{children}</div>;
}
