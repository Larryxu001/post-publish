import type { PublishTargetId } from "../bridge/protocol";

/**
 * Asked again and again while a window is open. `ready`: signed in and on the right page. `login`: the person has to sign in.
 * `away`: signed in but elsewhere (sites often land on their home page after a sign-in). `wait`: still loading.
 */
export type PageState = "ready" | "login" | "away" | "wait";

const probe = (body: string) => `(async () => { const host = location.hostname, path = location.pathname;
  const has = (s) => !!document.querySelector(s);
  const ok = (url, test) => fetch(url, { credentials: "include" }).then((r) => r.ok ? r.json() : null).then((v) => !!(v && test(v))).catch(() => false);
  ${body} })()`;

export const PROBES: Record<PublishTargetId, string> = {
  // X no longer marks its elements for tests; the account id cookie is there exactly while someone is signed in.
  x: probe(`
    if (!/(^|\\.)x\\.com$/.test(host) || !/(?:^|;\\s*)twid=u(?:%3D|=)\\d+/.test(document.cookie)) return "login";
    if (path.startsWith("/i/flow")) return "login";
    return path.startsWith("/compose/articles") ? "ready" : "away";`),
  zhihu: probe(`
    if (!host.endsWith("zhihu.com")) return "login";
    if (!await ok("https://www.zhihu.com/api/v4/me", (v) => v.id)) return "login";
    return host === "zhuanlan.zhihu.com" ? "ready" : "away";`),
  xhs: probe(`
    if (host !== "creator.xiaohongshu.com" || path.startsWith("/login")) return "login";
    if (!path.startsWith("/publish")) return "away";
    return has("div.creator-tab, input[type='file']") ? "ready" : "wait";`),
  weibo: probe(`
    if (host !== "weibo.com" && host !== "www.weibo.com") return "login";
    return has("textarea[placeholder*='新鲜事']") ? "ready" : "login";`),
  "weibo-article": probe(`
    if (host === "weibo.com" || host === "www.weibo.com") return has("textarea[placeholder*='新鲜事']") ? "away" : "login";
    if (host !== "card.weibo.com") return "login";
    let uid = String(window.ERR_UID || (window.userInfo && window.userInfo.uid) || "");
    if (!uid) { try { uid = String(window.__WB_GET_CONFIG().config.uid || ""); } catch {} }
    return /^\\d{1,20}$/.test(uid) && uid !== "0" ? "ready" : document.readyState === "complete" ? "login" : "wait";`),
  substack: probe(`
    if (host !== "substack.com") return "login";
    return await ok("/api/v1/user/profile/self", (v) => v.id) ? "ready" : "login";`),
  // The page script opens the article editor itself. Signed out, Square shows a sign-in button and its menu links to nobody's profile.
  // Binance short posts go through its interface and never open a page.
  "binance-post": probe(`return "wait";`),
  toutiao: probe(`
    if (host !== "mp.toutiao.com" || /login/.test(path)) return "login";
    if (!path.startsWith("/profile_v4")) return "login";
    if (!path.startsWith("/profile_v4/graphic/publish")) return "away";
    return has(".ProseMirror") ? "ready" : "wait";`),
  juejin: probe(`
    if (!host.endsWith("juejin.cn")) return "login";
    if (path.startsWith("/editor/drafts")) return has(".CodeMirror") ? "ready" : "wait";
    return await ok("https://api.juejin.cn/user_api/v1/user/get", (v) => v.data && v.data.user_id) ? "away" : "login";`),
  binance: probe(`
    if (!/(^|\\.)binance\\.com$/.test(host) || host.startsWith("accounts.") || /\\/(login|register)/.test(path)) return "login";
    if (/\\/my\\//.test(path)) return "away";
    if (!/\\/square(\\/|$)/.test(path)) return "wait";
    const look = () => {
      if (!has("a.nav-item")) return "wait";
      if (has("a.nav-item[href*='/square/profile/']")) return "ready";
      return [...document.querySelectorAll("button, a")].some((n) => /^(登录|登入|log ?in|sign ?in)$/i.test(n.textContent.trim())) ? "login" : "ready";
    };
    const first = look();
    if (first !== "ready") return first;
    await new Promise((r) => setTimeout(r, 1500));
    return look();`),
};

/** Substack drafts belong to a publication with its own address; returns it, or an empty string when there is none. */
export const SUBSTACK_HOME = `fetch("/api/v1/user/profile/self", { credentials: "include" }).then((r) => r.json()).then((p) => {
  const users = p.publicationUsers || [];
  const pub = p.primaryPublication || (users.find((u) => u.is_primary) || users[0] || {}).publication;
  return pub && /^[a-z0-9-]+$/i.test(pub.subdomain || "") ? "https://" + pub.subdomain + ".substack.com/publish/home" : "";
})`;

export const WEIBO_ACCOUNT = `(() => { let uid = String(window.ERR_UID || (window.userInfo && window.userInfo.uid) || ""); if (!uid) { try { uid = String(window.__WB_GET_CONFIG().config.uid || ""); } catch {} } return uid; })()`;
