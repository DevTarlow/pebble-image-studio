import { useEffect, useState } from "react";

import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";
import { probeHardware, type HardwareReport } from "../lib/hardware";

export type HardwareProbeState =
  | { status: "checking" }
  | { status: "ready"; report: HardwareReport }
  | { status: "failed"; failure: CommandFailure };

export function useHardwareProbe() {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<HardwareProbeState>({
    status: "checking",
  });

  useEffect(() => {
    let active = true;

    probeHardware()
      .then((report) => {
        if (active) {
          setState({ status: "ready", report });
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
  }, [attempt]);

  function retry() {
    setState({ status: "checking" });
    setAttempt((current) => current + 1);
  }

  return { state, retry };
}
