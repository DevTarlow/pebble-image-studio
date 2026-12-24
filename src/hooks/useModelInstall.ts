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
  toSimulatedModelPlan,
  type ModelDownloadEvent,
  type ModelPlan,
} from "../lib/models";

const SIMULATED_TICK_MS = 80;
const SIMULATED_FILE_DURATION_MS = 2200;
const SIMULATED_VERIFY_MS = 450;

function waitFor(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

export function useModelInstall(pathKey: string, simulated = false) {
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
  const simulatedCancelled = useRef(false);
  const unlistenRef = useRef<(() => void) | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      simulatedCancelled.current = true;
      unlistenRef.current?.();
      unlistenRef.current = null;
    };
  }, []);

  useEffect(() => {
    let active = true;
    simulatedCancelled.current = true;
    setPlan(null);
    setLoading(true);
    setLoadFailure(null);
    setDownloadFailure(null);
    setActivity({});

    getModelPlan()
      .then((loaded) => {
        if (active) {
          setPlan(simulated ? toSimulatedModelPlan(loaded) : loaded);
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
  }, [pathKey, loadAttempt, simulated]);

  function applyDownloadEvent(event: ModelDownloadEvent) {
    if (!downloadActive.current) {
      return;
    }

    if (event.status === "ready") {
      setPlan((current) => {
        if (current === null) {
          return current;
        }
        const files = current.files.map((file) =>
          file.id === event.id
            ? {
                ...file,
                status: "ready" as const,
                availableBytes: file.sizeBytes,
              }
            : file,
        );
        return {
          ...current,
          files,
          allReady: files.length > 0 && files.every((file) => file.status === "ready"),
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

  async function runSimulatedDownload(initialPlan: ModelPlan) {
    simulatedCancelled.current = false;
    try {
      for (const file of initialPlan.files) {
        if (file.status === "ready") {
          continue;
        }
        if (simulatedCancelled.current || !mounted.current) {
          return;
        }

        const totalBytes = file.sizeBytes;
        let currentBytes = Math.min(totalBytes, Math.max(0, file.availableBytes));

        applyDownloadEvent({
          id: file.id,
          fileName: file.fileName,
          status: "starting",
          downloadedBytes: currentBytes,
          totalBytes,
          speedBytesPerSecond: 0,
          etaSeconds: null,
          message: null,
        });

        const remainingBytes = Math.max(0, totalBytes - currentBytes);
        const ticks = Math.max(1, Math.round(SIMULATED_FILE_DURATION_MS / SIMULATED_TICK_MS));
        const bytesPerTick = remainingBytes / ticks;
        const speedBytesPerSecond = (bytesPerTick * 1000) / SIMULATED_TICK_MS;

        for (let tick = 1; tick <= ticks; tick += 1) {
          await waitFor(SIMULATED_TICK_MS);
          if (simulatedCancelled.current || !mounted.current) {
            setPlan((current) => {
              if (current === null) {
                return current;
              }
              return {
                ...current,
                files: current.files.map((entry) =>
                  entry.id === file.id
                    ? {
                        ...entry,
                        status: currentBytes > 0 ? "partial" : "missing",
                        availableBytes: Math.round(currentBytes),
                      }
                    : entry,
                ),
              };
            });
            return;
          }

          currentBytes =
            tick === ticks
              ? totalBytes
              : Math.min(totalBytes, currentBytes + bytesPerTick);
          const etaSeconds =
            speedBytesPerSecond > 0
              ? Math.max(0, Math.ceil((totalBytes - currentBytes) / speedBytesPerSecond))
              : null;

          applyDownloadEvent({
            id: file.id,
            fileName: file.fileName,
            status: "downloading",
            downloadedBytes: Math.round(currentBytes),
            totalBytes,
            speedBytesPerSecond,
            etaSeconds,
            message: null,
          });
        }

        applyDownloadEvent({
          id: file.id,
          fileName: file.fileName,
          status: "verifying",
          downloadedBytes: totalBytes,
          totalBytes,
          speedBytesPerSecond: 0,
          etaSeconds: null,
          message: null,
        });

        await waitFor(SIMULATED_VERIFY_MS);
        if (simulatedCancelled.current || !mounted.current) {
          setPlan((current) => {
            if (current === null) {
              return current;
            }
            return {
              ...current,
              files: current.files.map((entry) =>
                entry.id === file.id
                  ? {
                      ...entry,
                      status: "partial",
                      availableBytes: totalBytes,
                    }
                  : entry,
              ),
            };
          });
          return;
        }

        applyDownloadEvent({
          id: file.id,
          fileName: file.fileName,
          status: "ready",
          downloadedBytes: totalBytes,
          totalBytes,
          speedBytesPerSecond: 0,
          etaSeconds: null,
          message: null,
        });
      }
    } finally {
      downloadActive.current = false;
      if (mounted.current) {
        setActivity({});
        setDownloading(false);
        setPausing(false);
      }
    }
  }

  async function startDownload() {
    if (downloading || plan === null) {
      return;
    }

    setDownloading(true);
    downloadActive.current = true;
    setDownloadFailure(null);
    setActivity({});

    if (simulated) {
      await runSimulatedDownload(plan);
      return;
    }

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
    if (simulated) {
      simulatedCancelled.current = true;
      return;
    }
    try {
      await cancelModelDownload();
    } catch {
      // The download command will settle on its own.
    }
  }, [simulated]);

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
