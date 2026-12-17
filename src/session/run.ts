import { htmlToMarkdown, requestUrl } from "obsidian";
import { TARGET_LABEL, TARGET_LANDING_URL, type BridgeJob, type BridgeStatus, type PublishTargetId } from "../bridge/protocol";
import { markedArticle, substackDoc, withoutOutsideLinks } from "../external/article-blocks";
import { ZHIHU_IMAGE_SCHEME } from "../external/schemes";
import type { PageJob, PageMessage } from "../page/types";
import { readAccountName } from "./accounts";
import type { PageWindow } from "./page-window";
import { PROBES, SUBSTACK_HOME, WEIBO_ACCOUNT, type PageState } from "./probes";

export interface PublishRun {
  /** Resolves with the final status; never rejects. */
  done: Promise<BridgeStatus>;
  cancel(): void;
}

export interface PublishRunOptions {
  job: BridgeJob;
  readAsset(id: string): Promise<{ data: ArrayBuffer; mime: string } | null>;
  open(title: string): PageWindow;
  /** The bundled script that runs inside the page. */
  script: string;
  onStatus(status: BridgeStatus): void;
  /** Told once the platform recognised the account; the name may be empty. */
  onAccount?(name: string): void;
  /** The window only appears when the person is needed, and closes at the end; the draft is opened elsewhere. */
  hidden?: boolean;
  loginTimeoutMs?: number;
  idleTimeoutMs?: number;
  verifyTimeoutMs?: number;
  pollMs?: number;
}

const LOGIN_TIMEOUT_MS = 10 * 60_000;
const IDLE_TIMEOUT_MS = 180_000;
const LOAD_TIMEOUT_MS = 60_000;
const CHUNK = 512 * 1024;
/** After the draft exists, these platforms show it at its own address; the others already have it on screen. */
const OPEN_AFTER: ReadonlySet<PublishTargetId> = new Set(["zhihu", "substack", "weibo-article", "toutiao", "juejin"]);

class Cancelled extends Error {}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function base64(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** A page that is navigating can leave a call hanging forever, so every call has a limit. */
async function evaluate<T>(win: PageWindow, code: string, timeoutMs = 20_000): Promise<T> {
  let timer = 0;
  const limit = new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(new Error("网页没有响应")), timeoutMs); });
  try { return await Promise.race([win.run<T>(code), limit]); } finally { window.clearTimeout(timer); }
}

/** Juejin writes Markdown; picture markers stay on lines of their own. */
function juejinMarkdown(html: string): string {
  return htmlToMarkdown(html).replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

export function pageJob(job: BridgeJob): PageJob {
  const address = (id: string) => `${ZHIHU_IMAGE_SCHEME}${id}`;
  const { content } = job;
  const html = content.html ?? "";
  const page: PageJob = {
    target: job.target, title: job.title, summary: content.summary ?? "", html, cover: content.cover ? address(content.cover) : "",
    text: content.text ?? "", topics: content.topics ?? [], cards: (content.cards ?? []).map(address), images: (content.images ?? []).map(address),
  };
  if (job.target === "x") page.marked = markedArticle(html);
  if (job.target === "binance") { const plain = withoutOutsideLinks(html); page.marked = markedArticle(plain.html); page.unlinked = plain.removed; }
  if (job.target === "toutiao") page.marked = markedArticle(html);
  if (job.target === "juejin") { page.marked = markedArticle(html); page.markdown = juejinMarkdown(page.marked.html); }
  if (job.target === "substack") { const built = substackDoc(html); page.doc = built.doc; page.images = built.images; }
  return page;
}

/**
 * Zhihu's sign-in needs a script from its file server. Some networks let zhihu.com through but not that server; Zhihu then only
 * answers "10001:请求参数异常，请升级客户端后重试", which says nothing about the network.
 */
const ZHIHU_FILE_SERVER = "https://unpkg.zhimg.com/@cfe/assets@1.5.0/dist/third-party/du_web_sdk.js";
export const ZHIHU_BLOCKED = "当前网络连不上知乎的文件服务器（zhimg.com），登录会提示「请求参数异常」，图片也传不上去。请换个网络（例如手机热点）再试";

async function zhihuBlocked(): Promise<boolean> {
  try { await requestUrl({ url: ZHIHU_FILE_SERVER, throw: false }); return false; } catch { return true; }
}

/** Waits until the person is signed in and the page is the right one. Used by publishing and by the sign-in buttons. */
export async function waitUntilReady(win: PageWindow, target: PublishTargetId, options: { say(text: string): void; cancelled(): boolean; timeoutMs?: number; pollMs?: number; signInOnly?: boolean }): Promise<void> {
  const pollMs = options.pollMs ?? 700;
  const deadline = Date.now() + (options.timeoutMs ?? LOGIN_TIMEOUT_MS);
  let returns = 0;
  let waitingSince = Date.now();
  let shown = false;
  let hint = "";
  for (;;) {
    if (options.cancelled() || win.closed()) throw new Cancelled();
    const state = await evaluate<PageState>(win, PROBES[target]).catch(() => "wait" as const);
    if (state === "ready") return;
    if (state !== "wait") waitingSince = Date.now();
    if (state === "login") {
      returns = 0;
      if (!shown) { shown = true; win.show(); if (target === "zhihu") void zhihuBlocked().then((blocked) => { if (blocked) hint = ZHIHU_BLOCKED; }); }
      options.say(hint ? hint : target === "x" ? "请在弹出的窗口里用邮箱或用户名登录 X，登录后会自动继续（Google、Apple 登录在这里用不了）" : `请在弹出的窗口里登录${target === "binance" ? "币安" : TARGET_LABEL[target]}，登录后会自动继续`);
    } else if (state === "away") {
      if (++returns > 3) throw new Error(target === "x" ? "X 没有打开文章页。写文章需要 X Premium，请确认这个账号有权限" : `已登录，但${TARGET_LABEL[target]}的写作页打不开`);
      await win.load(TARGET_LANDING_URL[target]);
    } else if (target === "binance") {
      // Binance may ask for a human check first; that takes as long as it takes.
      if (Date.now() - waitingSince > 8000) options.say("币安的页面还没有准备好。如果窗口里有人机验证，请先完成，之后会自动继续");
    } else if (!options.signInOnly && Date.now() - waitingSince > LOAD_TIMEOUT_MS) throw new Error(`${TARGET_LABEL[target]}的页面一直没有准备好，可能改版了或需要你在窗口里操作`);
    if (Date.now() > deadline) throw new Error("等待登录超时，请登录后再试一次");
    await sleep(pollMs);
  }
}

export function startPublishRun(options: PublishRunOptions): PublishRun {
  const { job } = options;
  let cancelled = false;
  let win: PageWindow | null = null;
  const say = (text: string) => options.onStatus({ state: "running", text });

  const work = async (): Promise<BridgeStatus> => {
    const payload = pageJob(job);
    win = options.open(`Post Publish · ${TARGET_LABEL[job.target]}`);
    const page = win;
    const check = () => { if (cancelled || page.closed()) throw new Cancelled(); };
    say(`正在打开${TARGET_LABEL[job.target]}…`);
    await page.load(TARGET_LANDING_URL[job.target]);
    await waitUntilReady(page, job.target, { say, cancelled: () => cancelled, timeoutMs: options.loginTimeoutMs, pollMs: options.pollMs });
    if (options.onAccount) options.onAccount(await readAccountName(page, job.target));
    if (job.target === "substack") {
      const home = await evaluate<string>(page, SUBSTACK_HOME);
      if (!home) throw new Error("这个 Substack 账号还没有自己的刊物，请先在 Substack 里创建");
      await page.load(home);
    }
    check();
    if (job.target === "weibo-article") (payload as PageJob & { pageAccount?: string }).pageAccount = await evaluate<string>(page, WEIBO_ACCOUNT);
    await evaluate(page, `${options.script}\n;true`);
    for (const [index, asset] of job.assets.entries()) {
      check();
      say(`正在准备图片 ${index + 1}/${job.assets.length}…`);
      const loaded = await options.readAsset(asset.id);
      if (!loaded) throw new Error(`图片「${asset.name}」读取失败`);
      const text = base64(loaded.data);
      const meta = { mime: loaded.mime, fileName: asset.name, bytes: loaded.data.byteLength };
      for (let at = 0; at < text.length; at += CHUNK) {
        await evaluate(page, `window.__mediaPublish.image(${JSON.stringify(`${ZHIHU_IMAGE_SCHEME}${asset.id}`)},${JSON.stringify(meta)},${JSON.stringify(text.slice(at, at + CHUNK))})`);
      }
    }
    check();
    if (!(await evaluate<boolean>(page, `window.__mediaPublish.start(${JSON.stringify(payload)})`))) throw new Error("还不支持这个平台");

    let heard = Date.now();
    let stopping = 0;
    for (;;) {
      if (page.closed()) throw new Cancelled();
      if (cancelled && !stopping) { stopping = Date.now(); await evaluate(page, "window.__mediaPublish.cancel()", 3000).catch(() => {}); }
      if (stopping && Date.now() - stopping > 4000) throw new Cancelled();
      const messages = await evaluate<PageMessage[]>(page, "window.__mediaPublish ? window.__mediaPublish.take() : null", 10_000).catch(() => []);
      if (!messages) throw new Error("网页中途跳转了，写入没有完成。请在窗口里检查草稿后再试");
      for (const message of messages) {
        heard = Date.now();
        if (message.type === "progress") { if (message.attention) page.show(); say(message.text); }
        else if (message.type === "cancelled") throw new Cancelled();
        else if (message.type === "error") throw new Error(message.error);
        else {
          const { url, remoteId } = message.summary;
          if (url && OPEN_AFTER.has(job.target)) await page.load(url).catch(() => {});
          // Nobody sees a hidden window, so the saved draft is loaded again and compared before it is called done.
          if (options.hidden && job.target === "x" && url) {
            say("正在核对 X 里保存的草稿…");
            const written = await evaluate<string>(page, X_CONTENT);
            await page.load(url);
            const deadline = Date.now() + (options.verifyTimeoutMs ?? 40_000);
            while (await evaluate<string>(page, X_CONTENT).catch(() => "") !== written) {
              check();
              if (Date.now() > deadline) throw new Error("X 没有把正文保存完整，请删掉这篇草稿后再试一次");
              await sleep(options.pollMs ?? 700);
            }
          }
          if (!options.hidden) page.show();
          return { state: "done", text: message.message, url, remoteId };
        }
      }
      if (Date.now() - heard > (options.idleTimeoutMs ?? IDLE_TIMEOUT_MS)) throw new Error("网页长时间没有响应");
      await sleep(options.pollMs ?? 400);
    }
  };

  const done = work().catch((error: unknown): BridgeStatus => error instanceof Cancelled
    ? { state: "cancelled", text: "已停止" }
    : { state: "error", error: { message: error instanceof Error ? error.message : String(error) } })
    .finally(() => { if (options.hidden) win?.close(); });
  return { done, cancel: () => { cancelled = true; } };
}

/** What is in the X editor: characters and pictures. */
export const X_CONTENT = `(() => { const e = document.querySelector("[contenteditable='true'][role='textbox']"); return e ? e.textContent.replace(/\\s/g, "").length + "/" + e.querySelectorAll("img").length : ""; })()`;

/** The sign-in buttons in settings: open the platform and return the account's name once it is recognised, or null when the window was closed. */
export async function signIn(target: PublishTargetId, open: (title: string) => PageWindow, say: (text: string) => void): Promise<string | null> {
  try {
    const win = open(`Post Publish · 登录${TARGET_LABEL[target]}`);
    await win.load(TARGET_LANDING_URL[target]);
    await waitUntilReady(win, target, { say, cancelled: () => false, signInOnly: true });
    return await readAccountName(win, target, 6);
  } catch (error) {
    if (error instanceof Cancelled) return null;
    throw error;
  }
}
