import { useRef, useState } from "react";

import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import {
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
      setState({
        status: "failed",
        failure: describeCommandFailure(error),
      });
      return null;
    } finally {
      active.current = false;
      unlisten?.();
    }
  }

  function clearFailure() {
    setState((current) =>
      current.status === "failed" ? { status: "idle" } : current,
    );
  }

  return { state, generate, clearFailure };
}
