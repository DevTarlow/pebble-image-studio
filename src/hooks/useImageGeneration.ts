import { useRef, useState } from "react";

import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import {
  cancelGeneration,
  generateImage,
  listenForGenerationProgress,
  type GenerateImageInput,
  type GenerationProgressEvent,
} from "../lib/generation";
import type { Generation } from "../lib/workspace";

export type ImageGenerationState =
  | { status: "idle" }
  | {
      status: "generating";
      progress: GenerationProgressEvent | null;
      stopping: boolean;
    }
  | { status: "failed"; failure: CommandFailure };

export function useImageGeneration(options?: {
  onFailure?: (failure: CommandFailure) => void;
}) {
  const [state, setState] = useState<ImageGenerationState>({
    status: "idle",
  });
  const active = useRef(false);
  const userAborted = useRef(false);
  const onFailureRef = useRef(options?.onFailure);
  onFailureRef.current = options?.onFailure;

  async function generate(
    input: GenerateImageInput,
  ): Promise<Generation | null> {
    if (active.current) {
      return null;
    }

    active.current = true;
    userAborted.current = false;
    setState({ status: "generating", progress: null, stopping: false });
    let unlisten: (() => void) | null = null;

    try {
      unlisten = await listenForGenerationProgress((progress) => {
        if (active.current) {
          setState((current) => ({
            status: "generating",
            progress,
            stopping:
              current.status === "generating" ? current.stopping : false,
          }));
        }
      });
      const generation = await generateImage(input);
      active.current = false;
      userAborted.current = false;
      setState({ status: "idle" });
      return generation;
    } catch (error: unknown) {
      const aborted = userAborted.current;
      active.current = false;
      userAborted.current = false;
      const failure = describeCommandFailure(error);
      if (aborted || failure.code === "cancelled") {
        // The user stopped the generation or freed VRAM; that is not a failure.
        setState({ status: "idle" });
        return null;
      }
      if (onFailureRef.current !== undefined) {
        // The caller displays the failure dialog; avoid rendering a duplicate
        // inline error card behind the modal.
        setState({ status: "idle" });
        onFailureRef.current(failure);
      } else {
        setState({
          status: "failed",
          failure,
        });
      }
      return null;
    } finally {
      active.current = false;
      userAborted.current = false;
      unlisten?.();
    }
  }

  async function cancel(): Promise<void> {
    if (!active.current) {
      return;
    }
    userAborted.current = true;
    setState((current) =>
      current.status === "generating" ? { ...current, stopping: true } : current,
    );
    try {
      await cancelGeneration();
    } catch {
      // The in-flight generate settles on its own when the engine job ends.
    }
  }

  function markUserAborted() {
    if (active.current) {
      userAborted.current = true;
      setState((current) =>
        current.status === "generating"
          ? { ...current, stopping: true }
          : current,
      );
    }
  }

  function clearFailure() {
    setState((current) =>
      current.status === "failed" ? { status: "idle" } : current,
    );
  }

  return { state, generate, cancel, markUserAborted, clearFailure };
}
