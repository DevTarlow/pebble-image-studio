import { useCallback, useEffect, useState } from "react";

import {
  DEFAULT_ADVANCED_SETTINGS,
  getAdvancedSettings,
  type AdvancedSettings,
} from "../lib/advanced";
import {
  describeCommandFailure,
  type CommandFailure,
} from "../lib/errors";

interface AdvancedSettingsState {
  settings: AdvancedSettings;
  loaded: boolean;
  failure: CommandFailure | null;
}

export function useAdvancedSettings() {
  const [state, setState] = useState<AdvancedSettingsState>({
    settings: DEFAULT_ADVANCED_SETTINGS,
    loaded: false,
    failure: null,
  });

  const refresh = useCallback(async () => {
    try {
      const settings = await getAdvancedSettings();
      setState({ settings, loaded: true, failure: null });
    } catch (error: unknown) {
      setState((current) => ({
        ...current,
        failure: describeCommandFailure(error),
      }));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const apply = useCallback((settings: AdvancedSettings) => {
    setState({ settings, loaded: true, failure: null });
  }, []);

  return { ...state, refresh, apply };
}
