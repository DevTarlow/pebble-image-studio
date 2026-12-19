import { HardwareCheck } from "./components/HardwareCheck";
import { WorkspacePanel } from "./components/WorkspacePanel";

export default function App() {
  return (
    <HardwareCheck>
      <WorkspacePanel />
    </HardwareCheck>
  );
}
