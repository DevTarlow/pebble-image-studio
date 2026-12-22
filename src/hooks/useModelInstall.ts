import { useCallback, useEffect, useRef, useState } from "react";

import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import {
  cancelModelDownload,
  downloadModels,
  getModelPlan,
  listenForModelDownloads,
  type ModelDownloadEvent,
  type ModelPlan,
} from "../lib/models";

export function useModelInstall(pathKey: string) {
  const [plan, setPlan] = useState<ModelPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailure, setLoadFailure] = useState<CommandFailure | null>(null);
  const [downloadFailure, setDownloadFailure] =
    useState<CommandFailure | null>(null);
  const [activity, setActivity] = useState<Record<string, ModelDownloadEvent>>(
    {},
  );
  const [downloading, setDownloading] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const downloadActive = useRef(false);
  const unlistenRef = useRef<(() => void) | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      unlistenRef.current?.();
      unlistenRef.current = null;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setPlan(null);
    setLoading(true);
    setLoadFailure(null);
    setDownloadFailure(null);
    setActivity({});

    getModelPlan()
      .then((loaded) => {
        if (active) {
          setPlan(loaded);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setLoadFailure(describeCommandFailure(error));
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [pathKey, loadAttempt]);

  function applyDownloadEvent(event: ModelDownloadEvent) {
    if (!downloadActive.current) {
      return;
    }

    if (event.status === "ready") {
      setPlan((current) => {
        if (current === null) {
          return current;
        }
        return {
          ...current,
          files: current.files.map((file) =>
            file.id === event.id
              ? {
                  ...file,
                  status: "ready" as const,
                  availableBytes: file.sizeBytes,
                }
              : file,
          ),
        };
      });
      setActivity((current) => {
        const next = { ...current };
        delete next[event.id];
        return next;
      });
      return;
    }

    setActivity((current) => ({ ...current, [event.id]: event }));
  }

  async function startDownload() {
    if (downloading || plan === null) {
      return;
    }

    setDownloading(true);
    downloadActive.current = true;
    setDownloadFailure(null);
    setActivity({});

    try {
      unlistenRef.current = await listenForModelDownloads(applyDownloadEvent);
      const finalPlan = await downloadModels();
      downloadActive.current = false;
      if (mounted.current) {
        setPlan(finalPlan);
        setActivity({});
      }
    } catch (error: unknown) {
      downloadActive.current = false;
      if (mounted.current) {
        const failure = describeCommandFailure(error);
        if (failure.code !== "cancelled") {
          setDownloadFailure(failure);
        }
        setActivity({});
        try {
          setPlan(await getModelPlan());
        } catch {
          // Keep the last known plan and let the user retry the download.
        }
      }
    } finally {
      downloadActive.current = false;
      unlistenRef.current?.();
      unlistenRef.current = null;
      if (mounted.current) {
        setDownloading(false);
        setPausing(false);
      }
    }
  }

  const cancelDownload = useCallback(async () => {
    if (!downloadActive.current) {
      return;
    }
    setPausing(true);
    try {
      await cancelModelDownload();
    } catch {
      // The download command will settle on its own.
    }
  }, []);

  const retryLoad = useCallback(() => {
    setLoadAttempt((current) => current + 1);
  }, []);

  return {
    plan,
    loading,
    loadFailure,
    downloadFailure,
    activity,
    downloading,
    pausing,
    startDownload,
    cancelDownload,
    retryLoad,
  };
}
