/** The job one publish window hands to the script that runs inside a platform's page, and the status that comes back. */
export const BRIDGE_VERSION = 1;

export type PublishTargetId = "x" | "zhihu" | "xhs" | "weibo" | "weibo-article" | "substack" | "binance" | "binance-post" | "toutiao" | "juejin";

export const TARGET_LANDING_URL: Record<PublishTargetId, string> = {
  x: "https://x.com/compose/articles",
  zhihu: "https://zhuanlan.zhihu.com/write",
  xhs: "https://creator.xiaohongshu.com/publish/publish?source=official&target=image",
  weibo: "https://weibo.com/",
  "weibo-article": "https://card.weibo.com/article/v5/editor",
  substack: "https://substack.com/",
  binance: "https://www.binance.com/zh-CN/square",
  // Sent through Binance's own interface; no page is opened for it.
  "binance-post": "https://www.binance.com/zh-CN/square",
  toutiao: "https://mp.toutiao.com/profile_v4/graphic/publish",
  juejin: "https://juejin.cn/editor/drafts/new?v=2",
};

export const TARGET_LABEL: Record<PublishTargetId, string> = { x: "X 文章", zhihu: "知乎", xhs: "小红书", weibo: "微博", "weibo-article": "微博长文", substack: "Substack", binance: "币安文章", "binance-post": "币安短文", toutiao: "今日头条", juejin: "掘金" };

export interface BridgeAsset {
  id: string;
  name: string;
  mime: string;
  bytes: number;
}

export interface BridgeJobContent {
  /** X: Markdown whose images use `https://qm-image.local/<assetId>` addresses. */
  markdown?: string;
  /** Every long-article platform: article HTML whose images use `qp-asset://<assetId>`. */
  html?: string;
  /** Xiaohongshu / Weibo post: plain body text, without the topics. */
  text?: string;
  topics?: string[];
  /** Asset id of the cover (article platforms). */
  cover?: string;
  /** Xiaohongshu: asset ids of the 3:4 cards, in order. */
  cards?: string[];
  /** Weibo post: asset ids of the attached images, in order (≤9). */
  images?: string[];
  summary?: string;
}

export interface BridgeJob {
  v: typeof BRIDGE_VERSION;
  id: string;
  target: PublishTargetId;
  title: string;
  noteName: string;
  content: BridgeJobContent;
  assets: BridgeAsset[];
}

export type BridgeState = "running" | "done" | "error" | "cancelled";

export interface BridgeStatus {
  state: BridgeState;
  text?: string;
  /** Where the draft lives, once the platform has accepted it. */
  url?: string;
  remoteId?: string;
  error?: { code?: string; message: string };
}
