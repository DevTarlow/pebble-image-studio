import { useEffect, useId, useRef, type ReactNode } from "react";

import { supportsTopLayerExit } from "../hooks/usePresence";

export type ModalCloseBehavior = "any" | "closerequest" | "none";

export function Modal({
  title,
  subtitle,
  onClose,
  onRequestClose,
  closedBy = "any",
  children,
  width = "max-w-2xl",
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  /** Return false to keep the dialog open (e.g. unsaved changes or active work). */
  onRequestClose?: () => boolean;
  closedBy?: ModalCloseBehavior;
  children: ReactNode;
  width?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const closingRef = useRef(false);
  const close = useRef(onClose);
  close.current = onClose;
  const requestClose = useRef(onRequestClose);
  requestClose.current = onRequestClose;
  const closedByRef = useRef(closedBy);
  closedByRef.current = closedBy;

  function closeWithAnimation() {
    const element = dialog.current;
    if (element === null || !element.open || closingRef.current) {
      return;
    }
    if (requestClose.current !== undefined && !requestClose.current()) {
      return;
    }
    if (supportsTopLayerExit()) {
      element.close();
      return;
    }
    closingRef.current = true;
    element.setAttribute("data-closing", "");
    const animations = element.getAnimations?.({ subtree: true }) ?? [];
    if (animations.length === 0) {
      element.removeAttribute("data-closing");
      closingRef.current = false;
      element.close();
      return;
    }
    const timer = window.setTimeout(() => {
      if (element.hasAttribute("data-closing")) {
        element.removeAttribute("data-closing");
        closingRef.current = false;
        if (element.open) {
          element.close();
        }
      }
    }, 360);
    void Promise.allSettled(animations.map((anim) => anim.finished)).then(() => {
      window.clearTimeout(timer);
      if (element.hasAttribute("data-closing")) {
        element.removeAttribute("data-closing");
        closingRef.current = false;
        if (element.open) {
          element.close();
        }
      }
    });
  }

  function attemptClose() {
    closeWithAnimation();
  }

  useEffect(() => {
    const element = dialog.current;
    if (element === null) {
      return;
    }
    if (!element.open) {
      element.showModal();
    }

    // close() queues the close event as a task instead of firing it
    // synchronously, so an event queued by a previous effect cleanup can
    // fire after a StrictMode re-setup reopened the dialog and re-attached
    // this listener. Only treat the event as a real close when the dialog
    // is actually closed.
    const handleClose = () => {
      if (element.open) {
        return;
      }
      element.returnValue = "";
      close.current();
    };
    const handleCancel = (event: Event) => {
      event.preventDefault();
      if (closedByRef.current === "none") {
        requestClose.current?.();
        return;
      }
      closeWithAnimation();
    };
    element.addEventListener("close", handleClose);
    element.addEventListener("cancel", handleCancel);

    // Light dismiss fallback when the browser does not support <dialog closedby>.
    // Test pointer position rather than event.target, because the dialog
    // itself is the target for backdrop clicks and its own padding.
    const supportsClosedBy = "closedBy" in HTMLDialogElement.prototype;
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
      if (
        closedByRef.current === "any" &&
        pressedOutside &&
        isOutside(event)
      ) {
        closeWithAnimation();
      }
    };

    if (!supportsClosedBy) {
      element.addEventListener("pointerdown", onPointerDown);
      element.addEventListener("pointerup", onPointerUp);
    }

    return () => {
      element.removeEventListener("close", handleClose);
      element.removeEventListener("cancel", handleCancel);
      if (!supportsClosedBy) {
        element.removeEventListener("pointerdown", onPointerDown);
        element.removeEventListener("pointerup", onPointerUp);
      }
      if (element.open) {
        element.close();
      }
    };
  }, []);

  const dialogAttrs = { closedby: closedBy } as Record<string, string>;

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      className={`modal-panel w-full ${width} p-3 sm:p-5`}
      {...dialogAttrs}
    >
      {/* The height cap uses viewport units, not a percentage: the dialog's
          height is fit-content, and WebKit resolves a percentage max-height
          against that indefinite height as zero, collapsing the panel to its
          borders. The caps mirror the dialog's p-3 / sm:p-5 padding. */}
      <section className="flex max-h-[calc(100dvh_-_1.5rem)] min-h-0 w-full flex-col overflow-hidden rounded-[28px] border border-white/70 bg-surface shadow-[0_28px_90px_rgba(41,31,18,0.32)] outline-none sm:max-h-[calc(100dvh_-_2.5rem)]">
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-slate-200/70 px-5 py-4 sm:px-6">
          <div>
            <h1
              id={titleId}
              className="font-serif text-2xl font-medium tracking-tight text-slate-950"
            >
              {title}
            </h1>
            {subtitle !== undefined && (
              <p className="mt-1 text-xs leading-5 text-slate-500">
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={attemptClose}
            aria-label="Close"
            className="flex size-9 shrink-0 items-center justify-center rounded-full border border-slate-300/70 bg-white/70 text-slate-500 transition-colors hover:border-slate-400 hover:text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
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
