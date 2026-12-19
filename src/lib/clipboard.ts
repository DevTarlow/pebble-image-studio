import { convertFileSrc } from "@tauri-apps/api/core";

import { joinPath } from "./studio";

// Copies a workspace PNG to the system clipboard as image/png.
// Throws when the file cannot be fetched or the clipboard write is denied.
export async function copyImageFileToClipboard(
  workspacePath: string,
  filename: string,
): Promise<void> {
  const response = await fetch(
    convertFileSrc(joinPath(workspacePath, filename)),
  );
  if (!response.ok) {
    throw new Error(`Unexpected response ${response.status}`);
  }
  const png = new Blob([await response.arrayBuffer()], { type: "image/png" });
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}
