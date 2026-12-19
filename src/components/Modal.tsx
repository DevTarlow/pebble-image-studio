import { useEffect, useId, useRef, type ReactNode } from "react";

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
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const element = dialog.current;
    if (element === null) {
      return;
    }
    if (!element.open) {
      element.showModal();
    }

    const handleClose = () => close.current();
    element.addEventListener("close", handleClose);

    // Light dismiss: a press and a release both outside the dialog bounds.
    // Test pointer position rather than event.target, because the dialog
    // itself is the target for backdrop clicks and its own padding.
    let pressedOutside = false;
    const isOutside = (event: PointerEvent) => {
      const rect = element.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    const onPointerDown = (event: PointerEvent) => {
      pressedOutside = isOutside(event);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutside && isOutside(event)) {
        element.close();
      }
    };
    element.addEventListener("pointerdown", onPointerDown);
    element.addEventListener("pointerup", onPointerUp);

    return () => {
      element.removeEventListener("close", handleClose);
      element.removeEventListener("pointerdown", onPointerDown);
      element.removeEventListener("pointerup", onPointerUp);
      if (element.open) {
        element.close();
      }
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      className={`modal-panel w-full ${width} p-3 sm:p-5`}
    >
      <section className="flex max-h-full min-h-0 w-full flex-col overflow-hidden rounded-[28px] border border-white/70 bg-[#fbf8f2] shadow-[0_28px_90px_rgba(41,31,18,0.32)] outline-none">
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-stone-200/70 px-5 py-4 sm:px-6">
          <div>
            <h1
              id={titleId}
              className="font-serif text-2xl font-medium tracking-tight text-stone-950"
            >
              {title}
            </h1>
            {subtitle !== undefined && (
              <p className="mt-1 text-xs leading-5 text-stone-500">
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => dialog.current?.close()}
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
    </dialog>
  );
}
