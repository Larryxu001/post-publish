// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { setRequestUrlHandler } from "./obsidian-stub";
import type { BridgeJob, PublishTargetId } from "../src/bridge/protocol";
import type { PageMessage } from "../src/page/types";
import type { PageWindow } from "../src/session/page-window";
import { PROBES, type PageState } from "../src/session/probes";
import { signIn, startPublishRun, X_CONTENT, ZHIHU_BLOCKED } from "../src/session/run";

function job(target: PublishTargetId): BridgeJob {
  return { v: 1, id: "1", target, title: "标题", noteName: "n", content: { html: '<p>文</p><p><img src="qp-asset://a"></p>', cover: "cover" }, assets: [{ id: "a", name: "a.png", mime: "image/png", bytes: 3 }, { id: "cover", name: "c.png", mime: "image/png", bytes: 3 }] };
}

function fake(states: PageState[], messages: PageMessage[][]) {
  const log = { loads: [] as string[], shown: 0, images: 0, started: null as null | Record<string, unknown>, cancelled: 0, closed: false, saved: "900/1" };
  const win: PageWindow = {
    load: async (url) => { log.loads.push(url); }, url: () => log.loads.at(-1) ?? "", show: () => { log.shown++; }, closed: () => log.closed, close: () => { log.closed = true; },
    run: async <T>(code: string): Promise<T> => {
      const answer = (): unknown => {
        if (Object.values(PROBES).includes(code)) return states.length > 1 ? states.shift() : states[0];
        if (code === X_CONTENT) return log.loads.at(-1)?.includes("/edit/") ? log.saved : "900/1";
        if (code.includes("publicationUsers")) return "https://me.substack.com/publish/home";
        if (code.includes(".image(")) { log.images++; return true; }
        if (code.includes(".start(")) { log.started = JSON.parse(code.slice(code.indexOf("(") + 1, -1)) as Record<string, unknown>; return true; }
        if (code.includes(".take()")) return messages.shift() ?? [];
        if (code.includes(".cancel()")) { log.cancelled++; return true; }
        return true;
      };
      return answer() as T;
    },
  };
  return { win, log };
}

const start = (target: PublishTargetId, win: PageWindow, texts: string[] = []) => startPublishRun({
  job: job(target), open: () => win, script: "void 0", pollMs: 1, onStatus: (status) => texts.push(status.text ?? ""),
  readAsset: async () => ({ data: new Uint8Array([1, 2, 3]).buffer, mime: "image/png" }),
});

describe("publishing in a window", () => {
  it("waits for the sign-in, returns to the editor, then hands over pictures and text", async () => {
    const { win, log } = fake(["login", "login", "away", "ready"], [[{ type: "progress", text: "写入中" }], [{ type: "done", summary: { url: "https://x.com/compose/articles/edit/1" }, message: "好了" }]]);
    const texts: string[] = [];
    expect(await start("x", win, texts).done).toEqual({ state: "done", text: "好了", url: "https://x.com/compose/articles/edit/1", remoteId: undefined });
    expect(texts.some((text) => text.includes("用邮箱或用户名登录 X"))).toBe(true);
    expect(texts).toContain("写入中");
    expect(log.loads).toEqual(["https://x.com/compose/articles", "https://x.com/compose/articles"]);
    expect(log.images).toBe(2);
    expect(log.started).toMatchObject({ target: "x", cover: "qp-asset://cover", marked: { images: [{ source: "qp-asset://a" }] } });
  });

  it("writes Substack from the publication's own address and opens the draft", async () => {
    const { win, log } = fake(["ready"], [[{ type: "done", summary: { url: "https://me.substack.com/publish/post/9", remoteId: "9" }, message: "好了" }]]);
    await start("substack", win).done;
    expect(log.loads).toEqual(["https://substack.com/", "https://me.substack.com/publish/home", "https://me.substack.com/publish/post/9"]);
    expect(log.started).toMatchObject({ images: ["qp-asset://a"], doc: { type: "doc" } });
  });

  it("stays hidden and closes its window when the draft opens in the browser", async () => {
    const { win, log } = fake(["ready"], [[{ type: "done", summary: { url: "https://x.com/compose/articles/edit/7" }, message: "" }]]);
    const run = startPublishRun({ job: job("x"), hidden: true, open: () => win, script: "void 0", pollMs: 1, onStatus: () => {}, readAsset: async () => ({ data: new Uint8Array([1]).buffer, mime: "image/png" }) });
    expect(await run.done).toMatchObject({ state: "done", url: "https://x.com/compose/articles/edit/7" });
    expect(log).toMatchObject({ images: 2, shown: 0, closed: true });
  });

  it("does not call a hidden draft done when the saved copy lost its body", async () => {
    const { win, log } = fake(["ready"], [[{ type: "done", summary: { url: "https://x.com/compose/articles/edit/7" }, message: "" }]]);
    log.saved = "0/0";
    const run = startPublishRun({ job: job("x"), hidden: true, open: () => win, script: "void 0", pollMs: 1, verifyTimeoutMs: 20, onStatus: () => {}, readAsset: async () => ({ data: new Uint8Array([1]).buffer, mime: "image/png" }) });
    expect(await run.done).toMatchObject({ state: "error" });
    expect(log.closed).toBe(true);
  });

  it("reports a platform error, and a closed window as stopped", async () => {
    const failed = fake(["ready"], [[{ type: "error", error: "页面改版" }]]);
    expect(await start("zhihu", failed.win).done).toEqual({ state: "error", error: { message: "页面改版" } });
    const closed = fake(["login"], []);
    const run = start("x", closed.win);
    setTimeout(() => { closed.log.closed = true; }, 10);
    expect((await run.done).state).toBe("cancelled");
  });

  it("asks the page to stop when cancelled during writing", async () => {
    const { win, log } = fake(["ready"], []);
    const run = start("x", win);
    const original = win.run;
    win.run = async <T>(code: string) => { if (code.includes(".take()") && log.cancelled) return [{ type: "cancelled" }] as T; return original<T>(code); };
    setTimeout(() => run.cancel(), 30);
    expect((await run.done).state).toBe("cancelled");
    expect(log.cancelled).toBe(1);
  });
});

describe("a network that blocks Zhihu's file server", () => {
  const texts = async (blocked: boolean) => {
    setRequestUrlHandler(async () => { if (blocked) throw new Error("net::ERR_CONNECTION_RESET"); return { status: 200 }; });
    const { win, log } = fake(["login"], []);
    const said: string[] = [];
    const done = signIn("zhihu", () => win, (text) => { said.push(text); if (said.length > 1) log.closed = true; });
    await done;
    return said;
  };
  it("is named while the person tries to sign in", async () => { expect(await texts(true)).toContain(ZHIHU_BLOCKED); });
  it("is not mentioned when the server answers", async () => { expect(await texts(false)).not.toContain(ZHIHU_BLOCKED); });
});
