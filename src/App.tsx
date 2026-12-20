import { useEffect, useState } from "react";

import { InlineError } from "./components/InlineError";
import { OnboardingWizard } from "./components/onboarding/OnboardingWizard";
import { Studio } from "./components/Studio";
import { StudioShell } from "./components/StudioShell";
import {
  describeCommandFailure,
  type CommandFailure,
} from "./lib/errors";
import { CARD, STEP_DESCRIPTION, STEP_TITLE } from "./lib/ui";
import {
  getWorkspace,
  type WorkspaceSnapshot,
} from "./lib/workspace";

type SetupState =
  | { status: "loading" }
  | { status: "ready"; setup: WorkspaceSnapshot }
  | { status: "failed"; failure: CommandFailure };

export default function App() {
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [state, setState] = useState<SetupState>({ status: "loading" });

  useEffect(() => {
    let active = true;

    getWorkspace()
      .then((setup) => {
        if (active) {
          setState({ status: "ready", setup });
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setState({
            status: "failed",
            failure: describeCommandFailure(error),
          });
        }
      });

    return () => {
      active = false;
    };
  }, [loadAttempt]);

  function retry() {
    setState({ status: "loading" });
    setLoadAttempt((current) => current + 1);
  }

  if (state.status === "loading") {
    return (
      <StudioShell>
        <div className="flex flex-1 items-center py-8">
          <section className={CARD}>
            <div className="mt-5 flex items-start gap-4" role="status">
              <span
                aria-hidden="true"
                className="mt-1 size-7 shrink-0 animate-spin rounded-full border-2 border-slate-200 border-t-amber-700 motion-reduce:animate-none"
              />
              <div>
                <h1 className={STEP_TITLE}>Opening your studio</h1>
                <p className={STEP_DESCRIPTION}>
                  Looking for your workspace and saved setup.
                </p>
              </div>
            </div>
          </section>
        </div>
      </StudioShell>
    );
  }

  if (state.status === "failed") {
    return (
      <StudioShell>
        <div className="flex flex-1 items-center py-8">
          <section className={CARD}>
            <h1 className={STEP_TITLE}>We couldn&rsquo;t open your studio.</h1>
            <InlineError failure={state.failure} onRetry={retry} />
          </section>
        </div>
      </StudioShell>
    );
  }

  const { setup } = state;

  if (setup.onboardingCompleted && setup.workspace !== null) {
    return (
      <Studio
        key={setup.workspace.path}
        workspace={setup.workspace}
        modelsPath={setup.modelsPath}
        onSetupChanged={(next) => {
          setState({ status: "ready", setup: next });
        }}
      />
    );
  }

  return (
    <OnboardingWizard
      initialSetup={setup}
      onFinished={(completed) => {
        setState({ status: "ready", setup: completed });
      }}
    />
  );
}
