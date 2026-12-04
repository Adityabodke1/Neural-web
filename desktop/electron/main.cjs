"use strict";

/**
 * NEURAL WEB — Electron main process.
 *
 * Responsibilities:
 *  - pick a free localhost port and start the Python backend sidecar
 *  - show a branded splash while the engine boots, then the real app window
 *  - keep all writable data in ~/.neuralweb (shared with the CLI memory)
 *  - native menu, native folder picker, external links in the real browser
 *  - clean shutdown of the sidecar when the app quits or crashes
 */

const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const APP_NAME = "NEURAL WEB";
const APP_VERSION = app.getVersion();
const IS_MAC = process.platform === "darwin";
const IS_WIN = process.platform === "win32";

const ROOT = path.join(__dirname, "..", "..");
const DATA_DIR = path.resolve(
  process.env.NEURAL_WEB_DATA_DIR || path.join(os.homedir(), ".neuralweb")
);
const LOG_DIR = path.join(DATA_DIR, "logs");
const LOG_FILE = path.join(LOG_DIR, "desktop.log");
const STATE_FILE = path.join(DATA_DIR, "window-state.json");

app.setName(APP_NAME);
if (IS_WIN) app.setAppUserModelId("com.neuralweb.desktop");
app.commandLine.appendSwitch("force-color-profile", "srgb");
if (!IS_WIN) {
  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: APP_VERSION,
    version: APP_VERSION,
    copyright: "Copyright © 2026 Aditya Bodke",
    credits: "Autonomous AI development & web intelligence.\nCreated by ADITYA BODKE.",
  });
}

let mainWindow = null;
let splashWindow = null;
let backend = null;
let backendUrl = "";
let quitting = false;
let splashStatus = "Starting the local engine…";

/* ------------------------------------------------------------------ logging */

function ensureDataDir() {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.mkdirSync(path.join(DATA_DIR, "exports"), { recursive: true });
}

function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.join(" ")}\n`;
  try {
    fs.appendFileSync(LOG_FILE, line);
  } catch {
    /* logging must never crash the app */
  }
  if (!app.isPackaged) process.stdout.write(line);
}

/* --------------------------------------------------------------- utilities */

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function waitForHealth(url, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const probe = () => {
      const req = http.get(`${url}/api/health`, { timeout: 1500 }, (res) => {
        res.resume();
        if (res.statusCode === 200) return resolve(true);
        retry();
      });
      req.on("timeout", () => req.destroy());
      req.on("error", retry);
    };
    const retry = () => {
      if (Date.now() > deadline) return resolve(false);
      setTimeout(probe, 300);
    };
    probe();
  });
}

function readWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    if (Number.isFinite(s.width) && Number.isFinite(s.height)) return s;
  } catch {
    /* first run */
  }
  return { width: 1360, height: 900 };
}

function saveWindowState(win) {
  if (!win || win.isDestroyed() || win.isMinimized() || win.isMaximized()) return;
  const b = win.getBounds();
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(b));
  } catch {
    /* ignore */
  }
}

function iconPath() {
  const p = path.join(__dirname, "..", "build", "icon.png");
  return fs.existsSync(p) ? p : undefined;
}

/* ----------------------------------------------------------------- backend */

function backendCommand(port) {
  const common = [
    "--host", "127.0.0.1",
    "--port", String(port),
    "--data-dir", DATA_DIR,
    "--frontend-dist", frontendDist(),
    "--log-level", "warning",
  ];

  if (app.isPackaged) {
    const exe = path.join(
      process.resourcesPath,
      "backend",
      IS_WIN ? "neural-web-backend.exe" : "neural-web-backend"
    );
    return { command: exe, args: common };
  }

  const python = process.env.NEURAL_WEB_PYTHON ||
    (IS_WIN
      ? path.join(ROOT, ".venv", "Scripts", "python.exe")
      : path.join(ROOT, ".venv", "bin", "python"));
  return {
    command: python,
    args: [path.join(ROOT, "desktop", "backend_entry.py"), ...common],
  };
}

function frontendDist() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "frontend")
    : path.join(ROOT, "frontend", "dist");
}

function startBackend(port) {
  const { command, args } = backendCommand(port);
  log(`starting backend: ${command} ${args.join(" ")}`);

  if (!fs.existsSync(command)) {
    return { error: `Backend not found:\n${command}` };
  }

  backend = spawn(command, args, {
    cwd: DATA_DIR,
    env: {
      ...process.env,
      NEURAL_WEB_DATA_DIR: DATA_DIR,
      NEURAL_WEB_FRONTEND_DIST: frontendDist(),
      NEURAL_WEB_DESKTOP: "1",
      PYTHONUNBUFFERED: "1",
      PYTHONIOENCODING: "utf-8",
    },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const pipe = (stream, tag) => {
    stream.setEncoding("utf8");
    let buf = "";
    stream.on("data", (chunk) => {
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || "";
      for (const line of lines) if (line.trim()) log(`[${tag}] ${line}`);
    });
  };
  pipe(backend.stdout, "out");
  pipe(backend.stderr, "err");

  backend.on("error", (err) => log(`backend spawn error: ${err.message}`));
  backend.on("exit", (code, signal) => {
    log(`backend exited code=${code} signal=${signal}`);
    if (!quitting && mainWindow && !mainWindow.isDestroyed()) {
      dialog.showMessageBox(mainWindow, {
        type: "error",
        title: `${APP_NAME} engine stopped`,
        message: "The local engine stopped unexpectedly.",
        detail: `Exit code: ${code ?? "unknown"}\n\nLogs: ${LOG_FILE}`,
        buttons: ["Quit"],
      }).finally(() => app.quit());
    }
  });

  return {};
}

function stopBackend() {
  if (!backend || backend.killed) return;
  const child = backend;
  backend = null;
  try {
    if (IS_WIN) {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } else {
      child.kill("SIGTERM");
      setTimeout(() => {
        try {
          if (!child.killed) child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }, 4000).unref();
    }
  } catch (err) {
    log(`backend stop failed: ${err.message}`);
  }
}

/* ----------------------------------------------------------------- windows */

function splashHtml() {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${APP_NAME}</title>
<style>
  html,body{height:100%;margin:0;background:#05070d;color:#e5e7eb;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Ubuntu,sans-serif;
    overflow:hidden;user-select:none}
  .wrap{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px}
  .mark{width:74px;height:74px;border-radius:20px;position:relative;
    background:radial-gradient(circle at 30% 25%,#22d3ee33,transparent 55%),
      linear-gradient(145deg,#0e1726,#05070d);
    border:1px solid #22d3ee44;box-shadow:0 0 44px #22d3ee22, inset 0 0 24px #22d3ee12}
  .mark:before{content:"";position:absolute;inset:19px;border-radius:50%;
    border:1px solid #22d3ee88;box-shadow:0 0 18px #22d3ee55}
  .mark:after{content:"";position:absolute;left:50%;top:50%;width:7px;height:7px;
    margin:-3.5px;border-radius:50%;background:#22d3ee;box-shadow:0 0 14px #22d3ee}
  h1{margin:0;font-size:15px;letter-spacing:.32em;font-weight:600;color:#f1f5f9}
  .sub{font-size:10px;letter-spacing:.22em;color:#64748b;text-transform:uppercase}
  .bar{width:210px;height:2px;background:#0f172a;border-radius:2px;overflow:hidden}
  .bar i{display:block;width:38%;height:100%;border-radius:2px;background:linear-gradient(90deg,#0891b2,#22d3ee);
    animation:slide 1.25s ease-in-out infinite}
  @keyframes slide{0%{transform:translateX(-110%)}100%{transform:translateX(390%)}}
  #status{font-size:11px;color:#64748b;min-height:14px}
</style></head>
<body><div class="wrap">
  <div class="mark"></div>
  <h1>NEURAL WEB</h1>
  <div class="sub">Autonomous AI Intelligence</div>
  <div class="bar"><i></i></div>
  <div id="status">Starting the local engine…</div>
</div></body></html>`;
}

function setSplashStatus(text) {
  splashStatus = text;
  if (!splashWindow || splashWindow.isDestroyed()) return;
  splashWindow.webContents
    .executeJavaScript(
      `document.getElementById("status").textContent = ${JSON.stringify(text)}`
    )
    .catch(() => {});
}

function createSplash() {
  splashWindow = new BrowserWindow({
    width: 420,
    height: 300,
    frame: false,
    resizable: false,
    show: false,
    backgroundColor: "#05070d",
    icon: iconPath(),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  splashWindow.loadURL(
    "data:text/html;charset=utf-8," + encodeURIComponent(splashHtml())
  );
  splashWindow.webContents.on("did-finish-load", () => setSplashStatus(splashStatus));
  splashWindow.once("ready-to-show", () => splashWindow.show());
}

function createMainWindow() {
  const state = readWindowState();
  mainWindow = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: APP_NAME,
    backgroundColor: "#05070d",
    icon: iconPath(),
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
    },
  });

  const base = new URL(backendUrl).origin;
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(base)) return { action: "allow" };
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(base)) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });
  mainWindow.webContents.on("render-process-gone", (_e, details) => {
    log(`renderer gone: ${details.reason}`);
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
    mainWindow.focus();
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
      splashWindow = null;
    }
  });
  mainWindow.on("close", () => saveWindowState(mainWindow));
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.loadURL(backendUrl);
}

/* -------------------------------------------------------------------- menu */

function buildMenu() {
  const isDev = !app.isPackaged;
  const template = [
    ...(IS_MAC
      ? [{
          label: APP_NAME,
          submenu: [
            { role: "about" },
            { type: "separator" },
            {
              label: "Open data folder",
              click: () => shell.openPath(DATA_DIR),
            },
            { type: "separator" },
            { role: "services" },
            { type: "separator" },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            { role: "quit" },
          ],
        }]
      : []),
    {
      label: "File",
      submenu: [
        {
          label: "New chat",
          accelerator: "CmdOrCtrl+N",
          click: () => {
            if (mainWindow) mainWindow.loadURL(backendUrl);
          },
        },
        {
          label: "Open data folder",
          click: () => shell.openPath(DATA_DIR),
        },
        { type: "separator" },
        IS_MAC ? { role: "close" } : { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        ...(isDev ? [{ role: "toggleDevTools" }] : []),
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        {
          label: "About NEURAL WEB",
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: "info",
              title: `About ${APP_NAME}`,
              message: `${APP_NAME} ${APP_VERSION}`,
              detail:
                "Autonomous AI development & web intelligence.\n" +
                "Created by ADITYA BODKE.\n\n" +
                `Data folder: ${DATA_DIR}\nLogs: ${LOG_FILE}`,
              buttons: ["OK"],
            });
          },
        },
        {
          label: "Open logs",
          click: () => shell.openPath(LOG_DIR),
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* -------------------------------------------------------------- IPC bridge */

function registerIpc() {
  ipcMain.handle("app:info", () => ({
    name: APP_NAME,
    version: APP_VERSION,
    platform: process.platform,
    arch: process.arch,
    dataDir: DATA_DIR,
    backendUrl,
    isDesktop: true,
  }));

  ipcMain.handle("dialog:chooseFolder", async (_e, initial) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Choose a folder for the coding agent",
      defaultPath: typeof initial === "string" && initial ? initial : os.homedir(),
      properties: ["openDirectory", "createDirectory"],
      buttonLabel: "Use this folder",
    });
    return result.canceled ? "" : result.filePaths[0] || "";
  });

  ipcMain.handle("app:openDataFolder", () => shell.openPath(DATA_DIR));

  ipcMain.handle("shell:openExternal", (_e, url) => {
    if (typeof url === "string" && /^https?:\/\//i.test(url)) return shell.openExternal(url);
    return false;
  });
}

/* ------------------------------------------------------------------- boot */

async function boot() {
  ensureDataDir();
  log(`\n=== ${APP_NAME} ${APP_VERSION} (${process.platform}/${process.arch}) ===`);
  log(`data dir: ${DATA_DIR}`);

  const dist = frontendDist();
  if (!fs.existsSync(path.join(dist, "index.html"))) {
    dialog.showErrorBox(
      `${APP_NAME} — UI missing`,
      `The frontend build was not found:\n${dist}\n\n` +
        "From the project root run:\n  cd frontend && npm install && npm run build"
    );
    app.quit();
    return;
  }

  createSplash();
  registerIpc();
  buildMenu();

  const port = await freePort();
  backendUrl = `http://127.0.0.1:${port}`;
  log(`using port ${port}`);

  const started = startBackend(port);
  if (started.error) {
    dialog.showErrorBox(`${APP_NAME} — engine missing`, started.error);
    app.quit();
    return;
  }

  setSplashStatus("Warming up models & memory…");
  const healthy = await waitForHealth(backendUrl);
  if (!healthy) {
    const choice = dialog.showMessageBoxSync({
      type: "error",
      title: `${APP_NAME} — engine did not start`,
      message: "The local engine did not become ready in time.",
      detail: `See the log for details:\n${LOG_FILE}`,
      buttons: ["Open log", "Quit"],
      defaultId: 0,
      cancelId: 1,
    });
    if (choice === 0) shell.openPath(LOG_FILE);
    stopBackend();
    app.quit();
    return;
  }

  log("engine healthy — opening window");
  setSplashStatus("Ready");
  createMainWindow();
}

/* -------------------------------------------------------------- lifecycle */

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(boot);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0 && backendUrl) createMainWindow();
  });

  app.on("window-all-closed", () => {
    app.quit();
  });

  app.on("before-quit", () => {
    quitting = true;
    saveWindowState(mainWindow);
    stopBackend();
  });

  process.on("exit", stopBackend);
  process.on("SIGINT", () => app.quit());
  process.on("SIGTERM", () => app.quit());
}
