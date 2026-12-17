import { Platform } from "obsidian";

/** One window belongs to this partition; sign-ins made there stay on this computer and are shared by later windows. */
export const PARTITION = "persist:media-publish";

/** The small part of an Electron window this plugin uses; tests replace it. */
export interface PageWindow {
  load(url: string): Promise<void>;
  url(): string;
  run<T>(code: string): Promise<T>;
  show(): void;
  closed(): boolean;
  close(): void;
}

/**
 * Obsidian sends every navigation or pop-up that a page starts itself to the default browser. A sign-in is a chain of such
 * steps, so it would end up in Chrome while this window stays empty. This lifts that rule for one window and the pop-ups it
 * opens, for web addresses only; Obsidian's own windows keep it. It has to run in the main process: a pop-up navigates before
 * a listener on this side would hear of it.
 */
export const KEEP_SIGN_IN_INSIDE = `(function keep(contents) {
  contents.removeAllListeners("will-navigate");
  contents.on("will-navigate", (event, url) => { if (!/^https?:/i.test(url)) event.preventDefault(); });
  contents.setWindowOpenHandler(({ url }) => ({ action: /^(https?:|about:blank$|$)/i.test(url) ? "allow" : "deny" }));
  contents.on("did-create-window", (child) => keep(child.webContents));
})`;

interface Remote {
  require(name: "vm"): { runInThisContext(code: string): (contents: unknown) => void };
  BrowserWindow: new (options: Record<string, unknown>) => {
    loadURL(url: string): Promise<void>;
    isDestroyed(): boolean;
    isMinimized(): boolean;
    restore(): void;
    show(): void;
    focus(): void;
    destroy(): void;
    webContents: { getURL(): string; executeJavaScript(code: string, userGesture?: boolean): Promise<unknown> };
  };
}

function remote(): Remote | null {
  const load = (window as unknown as { require?: (name: string) => unknown }).require;
  if (!Platform.isDesktopApp || !load) return null;
  for (const name of ["@electron/remote", "electron"]) {
    try {
      const module = load(name) as { remote?: Remote } & Partial<Remote>;
      const found = module.remote ?? module;
      if (found?.BrowserWindow) return found as Remote;
    } catch { /* try the other name */ }
  }
  return null;
}

export function windowAvailable(): boolean { return remote() !== null; }

export function openPageWindow(title: string, visible = true): PageWindow {
  const host = remote();
  if (!host) throw new Error("这个版本的 Obsidian 不能打开登录窗口，需要桌面版");
  const win = new host.BrowserWindow({
    width: 1280, height: 900, title, show: visible, autoHideMenuBar: true,
    webPreferences: { partition: PARTITION, nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false, backgroundThrottling: false },
  });
  host.require("vm").runInThisContext(KEEP_SIGN_IN_INSIDE)(win.webContents);
  const closed = () => { try { return win.isDestroyed(); } catch { return true; } };
  return {
    closed,
    close: () => { if (!closed()) win.destroy(); },
    url: () => (closed() ? "" : win.webContents.getURL()),
    // A redirect during loading rejects with ERR_ABORTED although the page arrives; the readiness probe decides instead.
    load: async (url) => {
      try { await win.loadURL(url); }
      catch (error) { if (!/ERR_ABORTED|\(-3\)/.test(String(error))) throw new Error(`网页打不开：${new URL(url).hostname}。请检查网络后重试`, { cause: error }); }
    },
    run: <T>(code: string) => win.webContents.executeJavaScript(code, true) as Promise<T>,
    show: () => { if (closed()) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); },
  };
}
