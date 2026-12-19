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
    void refresh();
    const interval = window.setInterval(() => {
      void refresh();
    }, 4000);
    return () => {
      mounted.current = false;
      window.clearInterval(interval);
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
