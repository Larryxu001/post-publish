import type { App, TFile } from "obsidian";
import type { PublishTargetId } from "./bridge/protocol";

/** Note properties that remember where and when a note was last written to each platform. */
export const RECORD_KEYS: Record<PublishTargetId, { url: string; at: string }> = {
  x: { url: "x_draft_url", at: "x_draft_at" },
  zhihu: { url: "zhihu_draft_url", at: "zhihu_draft_at" },
  xhs: { url: "xhs_editor_url", at: "xhs_prefilled_at" },
  weibo: { url: "weibo_post_url", at: "weibo_post_at" },
  "weibo-article": { url: "weibo_draft_url", at: "weibo_draft_at" },
  substack: { url: "substack_draft_url", at: "substack_draft_at" },
  binance: { url: "binance_draft_url", at: "binance_draft_at" },
  "binance-post": { url: "binance_post_url", at: "binance_post_at" },
  toutiao: { url: "toutiao_draft_url", at: "toutiao_draft_at" },
  juejin: { url: "juejin_draft_url", at: "juejin_draft_at" },
};

export async function recordPublished(app: App, file: TFile, target: PublishTargetId, url?: string): Promise<void> {
  const keys = RECORD_KEYS[target];
  await app.fileManager.processFrontMatter(file, (frontmatter: Record<string, unknown>) => {
    if (url) frontmatter[keys.url] = url;
    frontmatter[keys.at] = new Date().toISOString();
  });
}
