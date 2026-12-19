import { useCallback, useEffect, useRef, useState } from "react";

import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import {
  getEngineStatus,
  unloadModel,
  type EngineStatus,
} from "../lib/generation";

export function useEngineStatus() {
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<CommandFailure | null>(null);
  const mounted = useRef(true);
  const statusRef = useRef<EngineStatus | null>(null);
  statusRef.current = status;

  const refresh = useCallback(async () => {
    try {
      const next = await getEngineStatus();
      if (mounted.current) {
        setStatus(next);
        setFailure(null);
      }
    } catch (error: unknown) {
      if (mounted.current) {
        setFailure(describeCommandFailure(error));
      }
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    let stopped = false;
    let timer: number | undefined;

    async function poll() {
      if (stopped) {
        return;
      }
      if (!document.hidden) {
        await refresh();
      }
      if (stopped) {
        return;
      }
      const sleeping =
        statusRef.current === null || statusRef.current.running !== true;
      timer = window.setTimeout(poll, sleeping ? 30000 : 4000);
    }

    function onVisibilityChange() {
      if (!document.hidden) {
        void refresh();
      }
    }

    void poll();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stopped = true;
      mounted.current = false;
      if (timer !== undefined) {
        window.clearTimeout(timer);
      }
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refresh]);

  async function freeVram(): Promise<boolean> {
    setBusy(true);
    setFailure(null);
    try {
      const next = await unloadModel();
      setStatus(next);
      return true;
    } catch (error: unknown) {
      setFailure(describeCommandFailure(error));
      return false;
    } finally {
      setBusy(false);
    }
  }

  function clearFailure() {
    setFailure(null);
  }

  return { status, busy, failure, refresh, freeVram, clearFailure };
}
