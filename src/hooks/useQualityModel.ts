import { useRef, useState } from "react";

import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import {
  downloadModelsForMode,
  getModelPlanForMode,
  listenForModelDownloads,
  type ModelDownloadEvent,
  type ModelPlan,
} from "../lib/models";

export type QualityModelStatus =
  | "idle"
  | "checking"
  | "downloading"
  | "ready"
  | "failed";

export interface QualityModelState {
  status: QualityModelStatus;
  plan: ModelPlan | null;
  activity: Record<string, ModelDownloadEvent>;
  failure: CommandFailure | null;
}

export function useQualityModel() {
  const [state, setState] = useState<QualityModelState>({
    status: "idle",
    plan: null,
    activity: {},
    failure: null,
  });
  const status = useRef<QualityModelStatus>("idle");
  const running = useRef(false);

  async function ensure() {
    if (running.current) {
      return;
    }
    if (
      status.current === "ready" ||
      status.current === "checking" ||
      status.current === "downloading"
    ) {
      return;
    }

    running.current = true;
    status.current = "checking";
    setState({
      status: "checking",
      plan: null,
      activity: {},
      failure: null,
    });
    let unlisten: (() => void) | null = null;

    try {
      const plan = await getModelPlanForMode("quality");
      if (plan.allReady) {
        status.current = "ready";
        setState({
          status: "ready",
          plan,
          activity: {},
          failure: null,
        });
        return;
      }

      status.current = "downloading";
      setState({
        status: "downloading",
        plan,
        activity: {},
        failure: null,
      });

      unlisten = await listenForModelDownloads((event) => {
        if (status.current !== "downloading") {
          return;
        }
        setState((current) => {
          if (current.plan === null) {
            return current;
          }

          if (event.status === "ready") {
            const activity = { ...current.activity };
            delete activity[event.id];
            return {
              ...current,
              plan: {
                ...current.plan,
                files: current.plan.files.map((file) =>
                  file.id === event.id
                    ? {
                        ...file,
                        status: "ready" as const,
                        availableBytes: file.sizeBytes,
                      }
                    : file,
                ),
              },
              activity,
            };
          }

          return {
            ...current,
            activity: { ...current.activity, [event.id]: event },
          };
        });
      });

      const finalPlan = await downloadModelsForMode("quality");
      status.current = "ready";
      setState({
        status: "ready",
        plan: finalPlan,
        activity: {},
        failure: null,
      });
    } catch (error: unknown) {
      status.current = "failed";
      setState((current) => ({
        status: "failed",
        plan: current.plan,
        activity: {},
        failure: describeCommandFailure(error),
      }));
    } finally {
      running.current = false;
      unlisten?.();
    }
  }

  return { state, ensure };
}
