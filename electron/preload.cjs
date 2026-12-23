const { contextBridge, ipcRenderer } = require("electron");

function resolveApiBaseUrl() {
  const arg = process.argv.find((a) => a.startsWith("--market-radar-api-base="));
  const fromArg = arg ? arg.slice("--market-radar-api-base=".length).trim() : "";
  if (/^http:\/\/127\.0\.0\.1:\d+$/.test(fromArg)) {
    return fromArg;
  }
  try {
    const fromIpc = ipcRenderer.sendSync("market-radar:get-api-base");
    if (typeof fromIpc === "string" && /^http:\/\/127\.0\.0\.1:\d+$/.test(fromIpc)) {
      return fromIpc;
    }
  } catch {
    // Graceful fallback if sync IPC is unavailable
  }
  return null;
}

contextBridge.exposeInMainWorld("marketRadarDesktop", {
  isDesktop: true,
  readOnly: true,
  platform: process.platform,
  apiBaseUrl: resolveApiBaseUrl(),
});
