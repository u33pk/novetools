import { join } from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";
import { BookWorkspaceManager } from "../app/book-manager.js";
import type { EngineEvent } from "../domain/index.js";
import { resolvePreloadPath, resolveRendererDir } from "./local-server.js";
import { GuiRpcRouter } from "./rpc-router.js";

let mainWindow: BrowserWindow | null = null;
let workspaceManager: BookWorkspaceManager | null = null;
let router: GuiRpcRouter | null = null;
let isQuitting = false;

function createMainWindow(): BrowserWindow {
  const preloadPath = resolvePreloadPath();
  const rendererDir = resolveRendererDir();

  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: "#131416",
    title: "Novetools — 超长篇小说创作中枢",
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.loadFile(join(rendererDir, "index.html"));
  win.on("closed", () => {
    mainWindow = null;
  });

  return win;
}

async function bootstrapElectronApp(): Promise<void> {
  workspaceManager = new BookWorkspaceManager({
    projectRootDir: process.cwd(),
  });
  router = new GuiRpcRouter(workspaceManager);

  ipcMain.handle(
    "novetools:rpc",
    async (_event, method: string, params: Record<string, unknown> = {}) => {
      if (!router) {
        throw new Error("GUI RPC Router 尚未初始化。");
      }
      return await router.dispatch(method, params);
    },
  );

  router.subscribe((engineEvent: EngineEvent) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("novetools:event", engineEvent);
    }
  });

  mainWindow = createMainWindow();
}

app.whenReady().then(bootstrapElectronApp);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    mainWindow = createMainWindow();
  }
});

app.on("before-quit", (event) => {
  if (isQuitting || !workspaceManager) {
    return;
  }
  event.preventDefault();
  isQuitting = true;
  workspaceManager
    .shutdown()
    .catch(() => undefined)
    .finally(() => {
      app.exit(0);
    });
});
