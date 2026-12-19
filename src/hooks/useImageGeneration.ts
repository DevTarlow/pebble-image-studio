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
  | { status: "generating"; progress: GenerationProgressEvent | null }
  | { status: "failed"; failure: CommandFailure };

export function useImageGeneration() {
  const [state, setState] = useState<ImageGenerationState>({
    status: "idle",
  });
  const active = useRef(false);

  async function generate(
    input: GenerateImageInput,
  ): Promise<Generation | null> {
    if (active.current) {
      return null;
    }

    active.current = true;
    setState({ status: "generating", progress: null });
    let unlisten: (() => void) | null = null;

    try {
      unlisten = await listenForGenerationProgress((progress) => {
        if (active.current) {
          setState({ status: "generating", progress });
        }
      });
      const generation = await generateImage(input);
      active.current = false;
      setState({ status: "idle" });
      return generation;
    } catch (error: unknown) {
      active.current = false;
      const failure = describeCommandFailure(error);
      if (failure.code === "cancelled") {
        // The user stopped the generation; that is not a failure.
        setState({ status: "idle" });
        return null;
      }
      setState({
        status: "failed",
        failure,
      });
      return null;
    } finally {
      active.current = false;
      unlisten?.();
    }
  }

  async function cancel(): Promise<void> {
    if (!active.current) {
      return;
    }
    try {
      await cancelGeneration();
    } catch {
      // The in-flight generate settles on its own when the engine job ends.
    }
  }

  function clearFailure() {
    setState((current) =>
      current.status === "failed" ? { status: "idle" } : current,
    );
  }

  return { state, generate, cancel, clearFailure };
}
