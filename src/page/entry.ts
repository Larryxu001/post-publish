// Bundled into one string and run inside the platform's page, in the window the person signed in to. It only ever writes drafts.
import type { PageJob, PageMessage, Picture, RunState } from "./types";
import { run as x } from "./x";
import { run as substack } from "./substack";
import { run as binance } from "./binance";
import { run as zhihu } from "./zhihu";
import { run as xhs } from "./xhs";
import { run as weibo } from "./weibo";
import { run as weiboArticle } from "./weibo-article";
import { run as toutiao } from "./toutiao";
import { run as juejin } from "./juejin";

const WRITERS: Record<string, (job: PageJob, pictures: Map<string, Picture>, post: (message: unknown) => void, state: RunState) => Promise<void>> = {
  x, substack, binance, zhihu, xhs, weibo, "weibo-article": weiboArticle, toutiao, juejin,
};

const pictures = new Map<string, Picture>();
const state: RunState = { cancel: false };
const queue: PageMessage[] = [];

(window as unknown as { __mediaPublish: unknown }).__mediaPublish = {
  image(source: string, meta: Omit<Picture, "base64">, chunk: string): true {
    const picture = pictures.get(source) ?? { ...meta, base64: "" };
    picture.base64 += chunk;
    pictures.set(source, picture);
    return true;
  },
  start(job: PageJob): boolean {
    const writer = WRITERS[job.target];
    if (!writer) return false;
    void writer(job, pictures, (message) => { queue.push(message as PageMessage); }, state);
    return true;
  },
  take(): PageMessage[] { return queue.splice(0); },
  cancel(): true { state.cancel = true; return true; },
};
