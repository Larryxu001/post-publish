import { requestUrl } from "obsidian";
import type { BridgeStatus } from "./bridge/protocol";
import type { PublishRun } from "./session/run";

/** Binance Square's official posting interface. It has no drafts: a successful `content/add` is public at once. */
const UPLOAD_URL = "https://www.binance.com/bapi/composite/v2/public/pgc/openApi";
const PUBLISH_URL = "https://www.binance.com/bapi/composite/v1/public/pgc/openApi/content/add";

export const BINANCE_KEY_PAGE = "https://www.binance.com/square/creator-center/home";
export const BINANCE_KEY_ID = "media-publish-binance-square-key";

const ERRORS: Record<string, string> = {
  "220003": "API Key 不对，请在设置里检查",
  "220004": "API Key 已过期，请重新创建",
  "220009": "今天通过 API 发的数量已到上限（每天 100 条）",
  "220014": "今天上传的图片已到上限（每天 400 张）",
  "20002": "内容里有币安不允许的敏感词",
  "20022": "内容里有币安不允许的敏感词",
  "20013": "内容太长，请删减",
  "20027": "内容里有币安不支持的链接，请删掉站外链接",
  "20020": "正文不能为空",
  "220011": "正文不能为空",
  "30008": "这个账号目前被限制发帖",
  "2000001": "这个账号或设备目前被限制发帖",
  "2000002": "这个账号或设备目前被限制发帖",
};

export interface BinancePicture { data: ArrayBuffer; mime: string; name: string }
export interface BinancePost { text: string; pictures: BinancePicture[] }

class Cancelled extends Error {}
const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function read(response: { status: number; text: string }): Record<string, unknown> {
  let answer: { code?: unknown; message?: unknown; data?: unknown };
  try { answer = JSON.parse(response.text) as typeof answer; } catch { throw new Error(`币安没有正常回应（${response.status}），可能是当前网络连不上币安`); }
  const code = String(answer.code ?? "");
  if (code !== "000000") throw new Error(ERRORS[code] ?? `币安返回错误 ${code}：${String(answer.message ?? "")}`);
  return (answer.data ?? {}) as Record<string, unknown>;
}

function send(url: string, key: string, body: unknown) {
  return requestUrl({ url, method: "POST", contentType: "application/json", throw: false, body: JSON.stringify(body),
    headers: { "X-Square-OpenAPI-Key": key, clienttype: "binanceSkill" } });
}

/** Text exactly as it goes out; Binance turns `#topic` and `$COIN` into links itself. */
export function binancePostText(text: string, topics: readonly string[]): string {
  return [text.trim(), topics.map((topic) => `#${topic}`).join(" ")].filter(Boolean).join("\n\n");
}

async function upload(picture: BinancePicture, key: string, check: () => void, pollMs: number): Promise<string> {
  const { presignedUrl, fileTicket } = read(await send(`${UPLOAD_URL}/image/presignedUrl`, key, { imageName: picture.name }));
  if (typeof presignedUrl !== "string" || !presignedUrl.startsWith("https://")) throw new Error("币安没有给出图片上传地址");
  // The address is a storage server's; the key must not go there.
  const stored = await requestUrl({ url: presignedUrl, method: "PUT", contentType: picture.mime, body: picture.data, throw: false });
  if (stored.status < 200 || stored.status >= 300) throw new Error(`图片「${picture.name}」上传失败（${stored.status}）`);
  for (let i = 0; i < 20; i++) {
    check();
    const state = read(await send(`${UPLOAD_URL}/image/imageStatus`, key, { fileTicket }));
    if (state.status === 1 && typeof state.imageUrl === "string") return state.imageUrl;
    if (state.status === 2) throw new Error(`币安没能处理图片「${picture.name}」：${String(state.failedReason ?? "")}`);
    await pause(pollMs);
  }
  throw new Error(`币安处理图片「${picture.name}」超时，还没有发布`);
}

/** Uploads the pictures, then publishes once. It can be stopped until the post itself is sent. */
export function startBinancePost(post: BinancePost, key: string, say: (text: string) => void, pollMs = 2000): PublishRun {
  let cancelled = false;
  const check = () => { if (cancelled) throw new Cancelled(); };
  const work = async (): Promise<BridgeStatus> => {
    const imageList: string[] = [];
    for (const [index, picture] of post.pictures.entries()) {
      check();
      say(`正在上传图片 ${index + 1}/${post.pictures.length}…`);
      imageList.push(await upload(picture, key, check, pollMs));
    }
    check();
    say("正在发布…");
    const unsure: BridgeStatus = { state: "done", text: "币安没有及时回应，这条可能已经发出去了。请先到币安广场的个人主页看一下，不要马上重发。" };
    let response: Awaited<ReturnType<typeof send>>;
    try { response = await send(PUBLISH_URL, key, { contentType: 1, bodyTextOnly: post.text, ...(imageList.length ? { imageList } : {}) }); } catch { return unsure; }
    if (response.status >= 500) return unsure;
    const result = read(response);
    const url = typeof result.shareLink === "string" && /^https:\/\//.test(result.shareLink) ? result.shareLink : undefined;
    return { state: "done", url, remoteId: result.id ? String(result.id) : undefined, text: "已发布到币安广场。" };
  };
  return {
    cancel: () => { cancelled = true; },
    done: work().catch((error: unknown): BridgeStatus => error instanceof Cancelled ? { state: "cancelled" }
      : { state: "error", error: { message: error instanceof Error ? error.message : String(error) } }),
  };
}
