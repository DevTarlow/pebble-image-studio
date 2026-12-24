import { useEffect, useRef, useState } from "react";

let supportsDisplayTransition: boolean | undefined;

export function canTransitionDisplay(): boolean {
  if (supportsDisplayTransition !== undefined) {
    return supportsDisplayTransition;
  }
  if (
    typeof window === "undefined" ||
    !window.CSS?.supports?.("transition-behavior", "allow-discrete") ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement("div");
  probe.style.cssText =
    "transition: display 1s allow-discrete !important; display: block;";
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = "none";
  supportsDisplayTransition = getComputedStyle(probe).display === "block";
  probe.remove();
  return supportsDisplayTransition;
}

export function supportsTopLayerExit(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  return Boolean(
    window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay(),
  );
}

/**
 * Keeps an element mounted briefly while its exit transition plays via
 * `[data-closing]`, then unmounts cleanly.
 */
export function usePresence<T extends HTMLElement = HTMLDivElement>(
  open: boolean,
  fallbackMs = 260,
): {
  mounted: boolean;
  closing: boolean;
  ref: React.RefObject<T | null>;
} {
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  const ref = useRef<T | null>(null);

  useEffect(() => {
    if (open) {
      setClosing(false);
      setMounted(true);
      return;
    }

    if (!mounted) {
      return;
    }

    setClosing(true);
    let cancelled = false;
    const finish = () => {
      if (!cancelled) {
        setClosing(false);
        setMounted(false);
      }
    };

    // Wait a frame so React commits `data-closing` before reading animations.
    const raf = window.requestAnimationFrame(() => {
      if (cancelled) {
        return;
      }
      const element = ref.current;
      const animations = element?.getAnimations?.({ subtree: false }) ?? [];
      if (animations.length === 0) {
        finish();
        return;
      }
      const timer = window.setTimeout(finish, fallbackMs);
      void Promise.allSettled(animations.map((anim) => anim.finished)).then(
        () => {
          window.clearTimeout(timer);
          finish();
        },
      );
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(raf);
    };
  }, [open, mounted, fallbackMs]);

  return { mounted, closing, ref };
}
