const { app, BrowserWindow, Tray, Menu, shell, nativeImage, ipcMain } = require("electron");
const { spawn, execFile } = require("child_process");
const path = require("path");
const fs = require("fs");

// Enforce single-instance lock so double-clicking the desktop icon focuses the existing window
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let tray = null;
let isQuitting = false;
let serverProcess = null;
let resolvedApiBaseUrl = null;

function resolveIconPath() {
  const candidates = [
    path.join(__dirname, "..", "build", "icon.png"),
    path.join(process.resourcesPath || "", "icon.png"),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return undefined;
}

function resolveDistDir() {
  const candidates = [
    path.join(__dirname, "..", "dist"),
    path.join(process.resourcesPath || "", "app.asar", "dist"),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(path.join(p, "index.html"))) return p;
  }
  return path.join(__dirname, "..", "dist");
}

function resolveServerEntry() {
  const candidates = [
    path.join(process.resourcesPath || "", "app.asar.unpacked", "dist-server", "server.cjs"),
    path.join(__dirname, "..", "dist-server", "server.cjs"),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function resolveEnvPath() {
  const candidates = [
    path.join(app.getPath("userData"), ".env"),
    path.join(path.dirname(process.execPath), ".env"),
    path.join(__dirname, "..", ".env"),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return "";
}

function startLocalServer() {
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  // In Electron dev mode pointing at running server, reuse that server
  if (devUrl && /^http:\/\/(localhost|127\.0\.0\.1):3000/.test(devUrl)) {
    resolvedApiBaseUrl = devUrl.replace(/\/+$/, "");
    return Promise.resolve(resolvedApiBaseUrl);
  }

  const serverEntry = resolveServerEntry();
  if (!serverEntry) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (baseUrl) => {
      if (settled) return;
      settled = true;
      resolvedApiBaseUrl = baseUrl;
      resolve(baseUrl);
    };

    const envPath = resolveEnvPath();
    const childEnv = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      MARKET_RADAR_ELECTRON: "1",
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: "0",
      MARKET_RADAR_DIST_DIR: resolveDistDir(),
    };
    if (envPath) {
      childEnv.MARKET_RADAR_ENV_PATH = envPath;
    }

    const child = spawn(process.execPath, [serverEntry], {
      env: childEnv,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    serverProcess = child;

    const timer = setTimeout(() => {
      finish(null);
    }, 10000);

    let stdoutBuf = "";
    child.stdout.on("data", (chunk) => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || "";
      for (const line of lines) {
        if (line.startsWith("MARKET_RADAR_SERVER_READY ")) {
          try {
            const payload = JSON.parse(line.slice("MARKET_RADAR_SERVER_READY ".length));
            if (payload && typeof payload.port === "number" && payload.port > 0) {
              clearTimeout(timer);
              finish(`http://127.0.0.1:${payload.port}`);
              return;
            }
          } catch {
            // Continue waiting for ready output
          }
        }
        const m = line.match(/http:\/\/127\.0\.0\.1:(\d+)/);
        if (m) {
          clearTimeout(timer);
          finish(`http://127.0.0.1:${m[1]}`);
        }
      }
    });

    child.stderr.on("data", (chunk) => {
      const msg = chunk.toString("utf8").trim();
      if (msg) {
        console.error("[MarketRadar Server]", msg);
      }
    });

    child.on("exit", () => {
      if (serverProcess === child) {
        serverProcess = null;
      }
      clearTimeout(timer);
      finish(null);
    });

    child.on("error", (err) => {
      console.error("[MarketRadar Server Spawn Error]", err);
      clearTimeout(timer);
      finish(null);
    });
  });
}

function stopLocalServer() {
  const proc = serverProcess;
  serverProcess = null;
  if (!proc || proc.killed) return;

  const pid = proc.pid;
  try {
    proc.kill("SIGTERM");
  } catch {
    // Ignore kill error if already exited
  }

  if (process.platform === "win32" && pid) {
    setTimeout(() => {
      try {
        if (!proc.killed) {
          execFile("taskkill", ["/pid", String(pid), "/t", "/f"], () => {});
        }
      } catch {
        // Ignore cleanup errors on exit
      }
    }, 350).unref();
  }
}

function createTray() {
  const iconPath = resolveIconPath();
  const icon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
  tray = new Tray(icon.isEmpty() ? icon : icon.resize({ width: 16, height: 16 }));
  tray.setToolTip("Market Radar (Read-Only)");

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "Open Market Radar",
      click: () => {
        if (!mainWindow) {
          createMainWindow();
        } else {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    { type: "separator" },
    {
      label: "Quit",
      click: () => {
        isQuitting = true;
        stopLocalServer();
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on("double-click", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function isSafeExternalUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    // Never treat loopback server URLs as external browser opens
    if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") return false;
    return true;
  } catch {
    return false;
  }
}

function createMainWindow() {
  const iconPath = resolveIconPath();
  const additionalArguments = resolvedApiBaseUrl
    ? [`--market-radar-api-base=${resolvedApiBaseUrl}`]
    : [];

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    title: "Market Radar",
    backgroundColor: "#0B0F14",
    icon: iconPath,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      additionalArguments,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.once("ready-to-show", () => {
    if (mainWindow) mainWindow.show();
  });

  // Open external links in the default OS browser rather than spawning an Electron window
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    const currentUrl = mainWindow ? mainWindow.webContents.getURL() : "";
    if (url !== currentUrl && isSafeExternalUrl(url)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  // Load Vite dev server if specified, otherwise load built relative dist/index.html
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl && /^http:\/\/(localhost|127\.0\.0\.1):\d+/.test(devUrl)) {
    mainWindow.loadURL(devUrl);
  } else {
    const distHtml = path.join(__dirname, "..", "dist", "index.html");
    mainWindow.loadFile(distHtml);
  }

  // Minimize to Windows system tray on close unless explicitly quitting
  mainWindow.on("close", (event) => {
    if (!isQuitting && process.platform === "win32") {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

ipcMain.on("market-radar:get-api-base", (event) => {
  event.returnValue = resolvedApiBaseUrl;
});

app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.on("before-quit", () => {
  isQuitting = true;
  stopLocalServer();
});

app.on("will-quit", () => {
  stopLocalServer();
});

app.whenReady().then(async () => {
  await startLocalServer();
  createMainWindow();
  try {
    createTray();
  } catch {
    // Graceful fallback if tray creation is unavailable in headless environments
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    isQuitting = true;
    stopLocalServer();
    app.quit();
  }
});
