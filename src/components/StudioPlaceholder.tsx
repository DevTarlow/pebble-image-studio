import {
  CARD,
  EYEBROW,
  STEP_DESCRIPTION,
  STEP_TITLE,
} from "../lib/ui";
import type { WorkspaceSnapshot } from "../lib/workspace";
import { BinManager } from "./BinManager";
import { StudioShell } from "./StudioShell";

export function StudioPlaceholder({ setup }: { setup: WorkspaceSnapshot }) {
  return (
    <StudioShell
      headerAside={
        <span className="rounded-full border border-stone-300/80 bg-white/50 px-3 py-1 text-[11px] font-medium tracking-wide text-stone-600">
          Studio
        </span>
      }
    >
      <div className="flex flex-1 flex-col justify-center py-8">
        <section className={CARD}>
          <p className={EYEBROW}>Setup complete</p>
          <h1 className={STEP_TITLE}>Pebble is set up.</h1>
          <p className={STEP_DESCRIPTION}>
            Your workspace and verified models are ready. Your generated images
            and bins will live in this workspace.
          </p>

          {setup.notice !== null && (
            <div className="mt-5 rounded-2xl border border-amber-200/80 bg-amber-50/70 p-4 text-sm leading-6 text-amber-950">
              {setup.notice}
            </div>
          )}

          <dl className="mt-6 space-y-4 rounded-2xl border border-stone-200 bg-stone-50/80 p-4">
            <div>
              <dt className="text-[11px] font-medium uppercase tracking-[0.12em] text-stone-500">
                Workspace folder
              </dt>
              <dd className="mt-1 break-all font-mono text-[11px] leading-5 text-stone-700">
                {setup.workspace?.path}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-medium uppercase tracking-[0.12em] text-stone-500">
                Models folder
              </dt>
              <dd className="mt-1 break-all font-mono text-[11px] leading-5 text-stone-700">
                {setup.modelsPath}
              </dd>
            </div>
          </dl>
        </section>

        <BinManager />
      </div>
    </StudioShell>
  );
}
