import { useEffect, useRef, useState } from "react";

import { useI18n } from "../../i18n";
import { cn } from "@/lib/utils";

/**
 * The hero's rotating deliverable pill — e.g. "event galleries" → "wedding
 * moments" → "game-day shots" (localized).
 *
 * Three constraints shape it:
 *
 *  - Prerender safety: the first render is always `terms[0]`, so the built HTML
 *    and the hydrated tree agree. No mismatch, and no width jump before the
 *    first interval tick.
 *  - Reduced motion: the cycle is decoration, so it never starts when the user
 *    asks for reduced motion — the pill then sits on `terms[0]`. The global
 *    policy in `index.css` only neutralizes movement inside controls and view
 *    transitions, so this gate has to live here.
 *  - No live region: the text changes without `aria-live`, so assistive tech
 *    reads whichever term is showing when the heading is reached and is never
 *    interrupted mid-cycle.
 */
const ROTATE_MS = 2800;
/** Must stay below `--duration-ui` (200ms) so the outgoing term is faded out
 *  before the text swaps — otherwise the new word fades in from mid-transition. */
const SWAP_MS = 180;

export function RotatingHeadline({ className }: { className?: string }) {
  const { t } = useI18n();
  const terms = t.landing.hero.rotatingTerms;
  const [index, setIndex] = useState(0);
  const [shown, setShown] = useState(true);
  const swapTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const rotate = window.setInterval(() => {
      setShown(false);
      swapTimer.current = window.setTimeout(() => {
        setIndex((i) => (i + 1) % terms.length);
        setShown(true);
      }, SWAP_MS);
    }, ROTATE_MS);

    return () => {
      window.clearInterval(rotate);
      window.clearTimeout(swapTimer.current);
    };
  }, [terms.length]);

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full bg-secondary-container px-3.5 py-1 align-middle shadow-sm",
        "font-heading text-[0.66em] font-extrabold leading-tight tracking-tight text-on-secondary-container",
        "transition-[opacity,translate] duration-(--duration-ui) ease-(--ease-out)",
        shown ? "translate-y-0 opacity-100" : "translate-y-1.5 opacity-0",
        className,
      )}
    >
      {terms[index % terms.length]}
    </span>
  );
}
