import type { ReactNode } from "react";

import { APP_VERSION } from "../lib/ui";

export function StudioShell({
  headerAside,
  footerText = "Everything stays on this PC.",
  children,
}: {
  headerAside?: ReactNode;
  footerText?: string;
  children: ReactNode;
}) {
  return (
    <main className="relative min-h-screen overflow-hidden bg-canvas text-slate-900">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-40 -top-44 size-[28rem] rounded-full bg-shell-glow/80 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-56 -left-36 size-[26rem] rounded-full bg-shell-glow/90 blur-3xl"
      />

      <div className="relative mx-auto flex min-h-screen w-full max-w-3xl flex-col px-5 py-8 sm:px-8 sm:py-12">
        <header className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div
              aria-hidden="true"
              className="grid size-10 shrink-0 place-items-center rounded-2xl bg-brand-ink shadow-sm"
            >
              <div className="size-5 rounded-[48%_52%_46%_54%] bg-brand-pebble" />
            </div>
            <div>
              <p className="font-serif text-lg font-semibold leading-tight tracking-tight">
                Pebble Image Studio
              </p>
              <p className="text-xs text-slate-500">Local image studio</p>
            </div>
          </div>
          {headerAside !== undefined && (
            <div className="hidden sm:block">{headerAside}</div>
          )}
        </header>

        <div className="flex flex-1 flex-col">{children}</div>

        <footer className="flex items-center justify-between gap-4 text-xs text-slate-500">
          <p>{footerText}</p>
          <p className="hidden sm:block">Version {APP_VERSION}</p>
        </footer>
      </div>
    </main>
  );
}
