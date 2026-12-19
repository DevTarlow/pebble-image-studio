import { useEffect, useRef, type ReactNode } from "react";

export function Modal({
  title,
  subtitle,
  onClose,
  children,
  width = "max-w-2xl",
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  width?: string;
}) {
  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusFrame = window.requestAnimationFrame(() => {
      const active = document.activeElement;
      if (
        panel.current !== null &&
        (active === null || !panel.current.contains(active))
      ) {
        panel.current.focus();
      }
    });

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        close.current();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      window.cancelAnimationFrame(focusFrame);
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5"
      role="presentation"
    >
      <div
        aria-hidden="true"
        className="absolute inset-0 cursor-default bg-stone-950/55 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <section
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        className={`relative z-10 flex max-h-[calc(100vh-1.5rem)] w-full ${width} flex-col overflow-hidden rounded-[28px] border border-white/70 bg-[#fbf8f2] shadow-[0_28px_90px_rgba(41,31,18,0.32)] outline-none`}
      >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-stone-200/70 px-5 py-4 sm:px-6">
          <div>
            <h2 className="font-serif text-2xl font-medium tracking-tight text-stone-950">
              {title}
            </h2>
            {subtitle !== undefined && (
              <p className="mt-1 text-xs leading-5 text-stone-500">
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex size-9 shrink-0 items-center justify-center rounded-full border border-stone-300/70 bg-white/70 text-stone-500 transition-colors hover:border-stone-400 hover:text-stone-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
          >
            <svg
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
              className="size-4"
            >
              <path d="M5 5l10 10M15 5L5 15" />
            </svg>
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      </section>
    </div>
  );
}
