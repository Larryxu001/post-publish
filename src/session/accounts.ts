import { TARGET_LANDING_URL, type PublishTargetId } from "../bridge/protocol";
import type { PageWindow } from "./page-window";
import { PROBES, type PageState } from "./probes";

/** Who is signed in on this computer. Kept in local storage, not in the plugin's data file, because a synced vault would carry it elsewhere. */
export interface Account { name: string }
type Accounts = Partial<Record<PublishTargetId, Account>>;

interface LocalStore { loadLocalStorage(key: string): unknown; saveLocalStorage(key: string, value: unknown): void }
const KEY = "media-publish-accounts";

/** Both kinds of Weibo post share one sign-in. */
const owner = (target: PublishTargetId): PublishTargetId => (target === "weibo-article" ? "weibo" : target);

function all(store: LocalStore): Accounts {
  const saved = store.loadLocalStorage(KEY);
  return saved && typeof saved === "object" ? saved as Accounts : {};
}

export function savedAccount(store: LocalStore, target: PublishTargetId): Account | null { return all(store)[owner(target)] ?? null; }

/** An empty name never replaces a known one: the page was recognised, only the name could not be read this time. */
export function saveAccount(store: LocalStore, target: PublishTargetId, name: string | null): void {
  const accounts = all(store);
  const id = owner(target);
  if (name === null) delete accounts[id];
  else accounts[id] = { name: name || accounts[id]?.name || "" };
  store.saveLocalStorage(KEY, accounts);
}

const named = (body: string) => `(async () => {
  const json = (url) => fetch(url, { credentials: "include" }).then((r) => r.ok ? r.json() : null).catch(() => null);
  ${body} })().then((name) => typeof name === "string" ? name.trim() : "").catch(() => "")`;

const WEIBO_NAME = named(`
  const c = window.$CONFIG && window.$CONFIG.user, u = window.userInfo;
  return (c && c.screen_name) || (u && (u.screen_name || u.nick)) || "";`);

export const ACCOUNT_NAMES: Record<PublishTargetId, string> = {
  // The profile entry is the only one-part address in the menu that is not one of X's own pages.
  x: named(`
    const own = /^\\/(home|explore|notifications|messages|jobs|search|settings|compose|login|premium|communities|lists|bookmarks|i)$/i;
    const found = [...document.querySelectorAll("nav a[href], header a[href]")].map((a) => a.getAttribute("href")).filter((h) => /^\\/\\w{1,15}$/.test(h) && !own.test(h));
    return found.length ? "@" + found[found.length - 1].slice(1) : "";`),
  "binance-post": named(`return "";`),
  toutiao: named(`
    const v = await json("/mp/agw/media/get_media_info"), d = v && v.data;
    const name = d && ((d.media && d.media.name) || (d.user && (d.user.screen_name || d.user.name)));
    if (name) return name;
    const shown = document.querySelector(".auth-avator-name, .user-name, .account-name");
    return shown ? shown.textContent : "";`),
  juejin: named(`const v = await json("https://api.juejin.cn/user_api/v1/user/get"); return v && v.data && v.data.user_name;`),
  zhihu: named(`const me = await json("https://www.zhihu.com/api/v4/me"); return me && me.name;`),
  xhs: named(`
    for (const url of ["/api/galaxy/creator/home/personal_info", "/api/galaxy/user/info"]) {
      const v = await json(url), d = v && v.data;
      if (d && (d.name || d.userName || d.nickname)) return d.name || d.userName || d.nickname;
    }
    const shown = document.querySelector(".user-info .name, .user-name, .name-box, .account-name");
    return shown ? shown.textContent : "";`),
  weibo: WEIBO_NAME,
  "weibo-article": WEIBO_NAME,
  substack: named(`const me = await json("/api/v1/user/profile/self"); return me && (me.name || me.handle);`),
  binance: named(`
    const own = document.querySelector("a.nav-item[href*='/square/profile/']");
    return own ? decodeURIComponent(own.getAttribute("href").split("/square/profile/")[1].split(/[/?#]/)[0]) : "";`),
};

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** A call into a page that is navigating may never return. */
async function ask<T>(win: PageWindow, code: string, fallback: T): Promise<T> {
  let timer = 0;
  const limit = new Promise<T>((resolve) => { timer = window.setTimeout(() => resolve(fallback), 8000); });
  try { return await Promise.race([win.run<T>(code).catch(() => fallback), limit]); } finally { window.clearTimeout(timer); }
}

/** Menus appear a moment after the page, so an empty answer is asked again a few times. */
export async function readAccountName(win: PageWindow, target: PublishTargetId, tries = 1, pollMs = 700): Promise<string> {
  for (let i = 0; i < tries && !win.closed(); i++) {
    const name = await ask<unknown>(win, ACCOUNT_NAMES[target], "");
    if (typeof name === "string" && name) return name.slice(0, 60);
    if (i + 1 < tries) await sleep(pollMs);
  }
  return "";
}

/**
 * Looks, in a window nobody sees, whether the saved sign-in still works. Returns the name (may be empty), null when signed
 * out, or undefined when that could not be told, such as without a network.
 */
export async function checkAccount(target: PublishTargetId, open: () => PageWindow, options: { pollMs?: number; settleMs?: number; timeoutMs?: number } = {}): Promise<string | null | undefined> {
  const pollMs = options.pollMs ?? 700;
  const win = open();
  try {
    await win.load(TARGET_LANDING_URL[target]);
    const deadline = Date.now() + (options.timeoutMs ?? 25_000);
    let signedOutSince = 0;
    while (Date.now() < deadline && !win.closed()) {
      const state = await ask<PageState>(win, PROBES[target], "wait");
      if (state === "ready" || state === "away") return await readAccountName(win, target, 6, pollMs);
      // Pages pass through "login" while they are still building, so it has to last before it counts.
      if (state !== "login") signedOutSince = 0;
      else if (!signedOutSince) signedOutSince = Date.now();
      else if (Date.now() - signedOutSince > (options.settleMs ?? 7000)) return null;
      await sleep(pollMs);
    }
    return undefined;
  } catch { return undefined; } finally { win.close(); }
}
