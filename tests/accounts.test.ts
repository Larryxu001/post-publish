// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { ACCOUNT_NAMES, checkAccount, saveAccount, savedAccount } from "../src/session/accounts";
import type { PageWindow } from "../src/session/page-window";
import { PROBES, type PageState } from "../src/session/probes";

function store() {
  const data = new Map<string, unknown>();
  return { loadLocalStorage: (key: string) => data.get(key) ?? null, saveLocalStorage: (key: string, value: unknown) => { data.set(key, value); } };
}

function page(states: PageState[], name: string) {
  const log = { closed: false };
  const win: PageWindow = {
    load: async () => {}, url: () => "", show: () => {}, closed: () => log.closed, close: () => { log.closed = true; },
    run: async <T>(code: string) => (Object.values(PROBES).includes(code) ? (states.length > 1 ? states.shift() : states[0]) : name) as T,
  };
  return { win, log };
}
const quick = { pollMs: 1, settleMs: 15, timeoutMs: 200 };

describe("signed-in accounts", () => {
  it("shares one account between both kinds of Weibo post, and keeps a known name", () => {
    const local = store();
    saveAccount(local, "weibo-article", "小明");
    saveAccount(local, "weibo", "");
    expect(savedAccount(local, "weibo")).toEqual({ name: "小明" });
    saveAccount(local, "weibo", null);
    expect(savedAccount(local, "weibo-article")).toBeNull();
  });

  it("tells signed in, signed out and unknown apart, and always closes its window", async () => {
    const inside = page(["login", "wait", "ready"], "小明");
    expect(await checkAccount("zhihu", () => inside.win, quick)).toBe("小明");
    const outside = page(["login"], "");
    expect(await checkAccount("zhihu", () => outside.win, quick)).toBeNull();
    const unknown = page(["wait"], "");
    expect(await checkAccount("zhihu", () => unknown.win, quick)).toBeUndefined();
    expect([inside, outside, unknown].every((p) => p.log.closed)).toBe(true);
  });

  it("recognises a Binance sign-in without the article editor", async () => {
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("https://www.binance.com/zh-CN/square");
    const menu = (profile: string, rest = "") => { document.body.innerHTML = `<a class="nav-item" href="/zh-CN/square">发现</a><a class="nav-item" href="${profile}">个人主页</a>${rest}`; };
    const state = () => (0, eval)(PROBES.binance) as Promise<PageState>;
    document.body.innerHTML = "<p>Let's confirm you are human</p>";
    expect(await state()).toBe("wait");
    menu("/zh-CN", "<button> 登录 </button>");
    expect(await state()).toBe("login");
    menu("/zh-CN");
    expect(await state()).toBe("ready");
    menu("/zh-CN/square/profile/some_one");
    expect(await state()).toBe("ready");
    expect(await (0, eval)(ACCOUNT_NAMES.binance)).toBe("some_one");
  });

  beforeEach(() => { document.body.innerHTML = ""; });
  it("finds the X handle among the menu's own pages", async () => {
    document.body.innerHTML = `<header><nav>${["/home", "/explore", "/i/chat", "/compose/articles", "/some_one1"].map((h) => `<a href="${h}"></a>`).join("")}</nav></header>`;
    expect(await (0, eval)(ACCOUNT_NAMES.x)).toBe("@some_one1");
  });
});
