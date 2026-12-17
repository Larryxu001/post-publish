import type { Component, TFile } from "obsidian";
import PAGE_SCRIPT from "page-script";
import type PostPublishPlugin from "./main";
import type { BatchPrepared } from "./batch";
import { BINANCE_KEY_ID, binancePostText, startBinancePost } from "./binance-post";
import { resolveArticleAppearance } from "./article-style";
import type { BridgeJob, BridgeStatus, PublishTargetId } from "./bridge/protocol";
import type { CoverResult } from "./cover/cover-picker";
import { CoverSection } from "./cover/cover-section";
import type { CoverSource } from "./cover/source";
import { COVER_SPECS, type CoverPlatform } from "./cover/spec";
import { buildWechatHtml, resolveWechatTheme } from "./export-html";
import { type AssetBag, type ImageCache, loadArticleImage } from "./external/assets";
import { checkWeiboArticle, checkWeiboPost, checkXhs, type ExternalCheck, isPost, POST_RULES, type PostTarget, textLength, truncateText, WEIBO_ARTICLE_SUMMARY_MAX, WEIBO_ARTICLE_TITLE_MAX, WEIBO_POST_TEXT_MAX, weiboPostBodyLength, XHS_TITLE_MAX, xhsTextBudget, ZHIHU_TITLE_MAX, TOUTIAO_TITLE_MAX } from "./external/limits";
import { applyCover, buildJob, buildWeiboPostJob, buildXhsJob, defaultPublishTitle, firstImageSource, frontmatterCoverSource, layoutXhs, prepareBase, type PreparedBase, weiboDefaults, xhsDefaults } from "./external/prepare";
import type { PublishChoice } from "./platform-switch";
import { recordPublished } from "./publish-record";
import { metaFromFrontmatter, preflight, publishDraft, recordDraft, resolveCover } from "./publisher";
import { renderNoteForWechat } from "./render-note";
import { optionalSecret } from "./secret-storage";
import { saveAccount } from "./session/accounts";
import { openPageWindow } from "./session/page-window";
import { type PublishRun, startPublishRun } from "./session/run";
import { WechatTransportRouter } from "./transport-router";

/** In a batch nobody may be at the desk, so a missing sign-in holds up the other platforms only this long. */
const LOGIN_TIMEOUT_MS = 3 * 60_000;

export interface BatchContext {
  plugin: PostPublishPlugin;
  file: TFile;
  component: Component;
  /** Pictures already read for an earlier platform are not read again. */
  cache: ImageCache;
  /** Shows the short post that would become public at once; nothing is sent without a yes. */
  confirmPost(post: { text: string; images: string[] }): Promise<boolean>;
}

export const TITLE_LIMIT: Partial<Record<PublishChoice, number>> = { xhs: XHS_TITLE_MAX, "weibo-article": WEIBO_ARTICLE_TITLE_MAX, zhihu: ZHIHU_TITLE_MAX, toutiao: TOUTIAO_TITLE_MAX };

export function batchTitle(frontmatter: Record<string, unknown>, fileName: string, choice: PublishChoice): string {
  const own = choice === "xhs" ? frontmatter.xhs_title ?? frontmatter["小红书标题"] : undefined;
  return typeof own === "string" && own.trim() ? own.trim() : defaultPublishTitle(frontmatter, fileName);
}

export function titleTooLong(title: string, choice: PublishChoice): boolean {
  const limit = TITLE_LIMIT[choice];
  return limit !== undefined && textLength(title.trim()) > limit;
}

/** Errors stop this platform before anything is sent; warnings come back as notes. */
function settle(checks: readonly { level: string; message: string }[]): string[] {
  const errors = checks.filter((check) => check.level === "error");
  if (errors.length) throw new Error(errors.map((check) => check.message).join("；"));
  return checks.filter((check) => check.level === "warning").map((check) => `注意：${check.message}。`);
}

/** The same cover the platform's own window would start with, cut to its size. */
async function defaultCover(context: BatchContext, spec: CoverPlatform, title: string, source: CoverSource | null, options: { orTitle: boolean; coverText?: string }): Promise<CoverResult | null> {
  const { plugin } = context;
  const section = new CoverSection(createDiv(), {
    app: plugin.app, spec: COVER_SPECS[spec], title: () => title, candidates: () => [], initial: async () => source,
    allowNone: !options.orTitle, fallbackMode: options.orTitle ? "title" : "none", coverText: options.coverText,
    style: () => plugin.settings.wechat.cover, updateStyle: () => {}, onChange: () => {},
  });
  try { await section.start(); return await section.result(); } finally { section.destroy(); }
}

async function prepareWechat(context: BatchContext, say: (text: string) => void): Promise<BatchPrepared> {
  const { plugin, file } = context;
  const { app } = plugin;
  const settings = plugin.settings.wechat;
  const client = new WechatTransportRouter(app, settings);
  const accounts = await client.listAccounts();
  if (!accounts.length) throw new Error(client.errors.join("；") || "尚未连接公众号");
  say("排版笔记…");
  const note = await renderNoteForWechat(app, file, context.component);
  try {
    const meta = metaFromFrontmatter(note.frontmatter, note.title, { accountId: settings.defaultAccountId, author: settings.author, openComment: settings.openComment });
    if (!accounts.some((account) => account.id === meta.accountId)) meta.accountId = accounts[0]!.id;
    const appearance = resolveArticleAppearance(settings, file.path, note.frontmatter);
    const html = buildWechatHtml(note.html, resolveWechatTheme(appearance.themeId), undefined, appearance.style);
    const notes = settle(preflight(meta, html, true, note.warnings, note.imageErrors));
    const found = resolveCover(app, file.path, meta, note.images);
    if (meta.cover && !found) throw new Error(`找不到指定封面：${meta.cover}`);
    const source = found ? { ...(await loadArticleImage(app, found.kind === "url" ? { id: "cover", kind: "remote", name: found.url.split("/").pop() || "cover", url: found.url } : found.image)), origin: "" } : null;
    const coverImage = (await defaultCover(context, "wechat", meta.title, source, { orTitle: true, coverText: meta.coverText })) ?? undefined;
    const old = note.frontmatter.wechat_account === meta.accountId && typeof note.frontmatter.wechat_media_id === "string" ? note.frontmatter.wechat_media_id.trim() : "";
    const mediaId = old && client.canUpdateDraft(meta.accountId) ? old : "";
    return {
      notes,
      dispose: () => note.dispose(),
      start: (tell) => {
        const abort = new AbortController();
        const work = async (): Promise<BridgeStatus> => {
          if (mediaId) {
            try { await client.getDraft(meta.accountId, mediaId); }
            catch (error) { throw new Error(`没法确认上次的草稿（${error instanceof Error ? error.message : String(error)}）。可以点上方「公众号」，选「另建一篇草稿」`, { cause: error }); }
          }
          const result = await publishDraft({ app, client, note, file, wechatHtml: html, meta, existingMediaId: mediaId || undefined, signal: abort.signal, cover: { ...settings.cover }, coverImage, onProgress: tell });
          let text = mediaId ? `已更新「${result.accountName}」里的原草稿。` : `已存到「${result.accountName}」的草稿箱。`;
          if (settings.recordInNote) await recordDraft(app, file, meta.accountId, result.mediaId).catch(() => { text += "没能记录到笔记属性。"; });
          return { state: "done", text };
        };
        return {
          cancel: () => abort.abort(),
          done: work().catch((error: unknown): BridgeStatus => abort.signal.aborted ? { state: "cancelled" } : { state: "error", error: { message: error instanceof Error ? error.message : String(error) } }),
        };
      },
    };
  } catch (error) { note.dispose(); throw error; }
}

function pageRun(context: BatchContext, job: BridgeJob, assets: AssetBag, say: (text: string) => void): PublishRun {
  const { app, settings } = context.plugin;
  const hidden = job.target === "x" && settings.external.xVia === "chrome";
  return startPublishRun({
    job, hidden, script: PAGE_SCRIPT, loginTimeoutMs: LOGIN_TIMEOUT_MS,
    readAsset: async (id) => { const asset = assets.get(id); return asset ? { data: asset.data, mime: asset.mime } : null; },
    open: (title) => openPageWindow(title, !hidden),
    onStatus: (status) => { if (status.text) say(status.text); },
    onAccount: (name) => saveAccount(app, job.target, name),
  });
}

/** Text and pictures of a short post as its own window would start with: the text cut to the limit, the first pictures chosen. */
export function postCopy(base: PreparedBase, target: PostTarget): { text: string; topics: string[]; imageIds: string[]; notes: string[] } {
  const { text: full, topics } = weiboDefaults(base);
  const cut = truncateText(full, Math.max(0, WEIBO_POST_TEXT_MAX - weiboPostBodyLength("", topics)));
  const { images } = POST_RULES[target];
  const all = base.assets.list().filter((asset) => base.note.images.some((image) => image.id === asset.id)).map((asset) => asset.id);
  const notes = cut.truncated ? [`正文太长，只取了开头 ${textLength(cut.text)} 字。`] : [];
  if (all.length > images) notes.push(`图片只取了前 ${images} 张（共 ${all.length} 张）。`);
  return { text: cut.text, topics, imageIds: all.slice(0, images), notes };
}

async function prepareExternal(context: BatchContext, target: PublishTargetId, title: string, say: (text: string) => void): Promise<BatchPrepared> {
  const { plugin, file, component, cache } = context;
  const { app } = plugin;
  const key = target === "binance-post" ? optionalSecret(app, BINANCE_KEY_ID) : "";
  if (target === "binance-post" && !key) throw new Error("还没有填币安广场的 API Key，请到设置里填写");
  const base = await prepareBase(app, file, component, target, { cache, onProgress: say });
  try {
    let job: BridgeJob;
    let assets: AssetBag = base.assets;
    const notes: string[] = [];
    const warnings = base.warnings.map((message): ExternalCheck => ({ level: "warning", message, fix: "" }));
    if (isPost(target)) {
      const copy = postCopy(base, target);
      notes.push(...copy.notes, ...settle([...checkWeiboPost({ text: copy.text, topics: copy.topics, images: copy.imageIds.length }, target), ...warnings]));
      if (target === "binance-post") {
        const text = binancePostText(copy.text, copy.topics);
        const pictures = copy.imageIds.map((id) => base.assets.get(id)!);
        const images = pictures.map((picture) => URL.createObjectURL(new Blob([picture.data], { type: picture.mime })));
        let yes = false;
        try { yes = await context.confirmPost({ text, images }); } finally { for (const url of images) URL.revokeObjectURL(url); }
        if (!yes) throw new Error("你没有确认，所以没有发布");
        return { notes, dispose: () => base.dispose(), start: (tell) => startBinancePost({ text, pictures }, key, tell) };
      }
      ({ job, assets } = buildWeiboPostJob(base, { title, text: copy.text, topics: copy.topics, imageIds: copy.imageIds }));
    } else if (target === "xhs") {
      const card = plugin.settings.external;
      const { text: full, topics } = xhsDefaults(base);
      const cut = truncateText(full, xhsTextBudget(topics));
      if (cut.truncated) notes.push(`正文太长，只取了开头 ${textLength(cut.text)} 字。`);
      say("正在排版卡片…");
      const { layout, checks } = await layoutXhs(base, { title, card, author: plugin.settings.wechat.author });
      notes.push(...settle([...checkXhs({ title, text: cut.text, topics, cards: layout.cards.length }), ...checks]));
      ({ job, assets } = await buildXhsJob(base, layout.cards, { title, text: cut.text, topics, card, onProgress: say }));
    } else {
      const source = (await frontmatterCoverSource(app, file, base.note)) ?? (target !== "x" ? await firstImageSource(app, base.note) : null);
      if (target !== "toutiao" && target !== "juejin") applyCover(base, await defaultCover(context, target, title, source, { orTitle: false }));
      const prepared = buildJob(base, title);
      job = prepared.job;
      let { checks } = prepared;
      const { summary } = job.content;
      if (target === "weibo-article" && summary && textLength(summary) > WEIBO_ARTICLE_SUMMARY_MAX) {
        job.content.summary = truncateText(summary, WEIBO_ARTICLE_SUMMARY_MAX).text;
        notes.push(`摘要已截短到 ${WEIBO_ARTICLE_SUMMARY_MAX} 字以内。`);
        checks = [...checkWeiboArticle({ title, summary: job.content.summary }), ...warnings];
      }
      notes.push(...settle(checks));
    }
    return { notes, dispose: () => base.dispose(), start: (tell) => pageRun(context, job, assets, tell) };
  } catch (error) { base.dispose(); throw error; }
}

/** Everything one platform needs, made from the note with the same defaults its own window starts with. */
export async function prepareTarget(context: BatchContext, choice: Exclude<PublishChoice, "batch">, title: string, say: (text: string) => void): Promise<BatchPrepared> {
  if (choice === "wechat") return prepareWechat(context, say);
  const prepared = await prepareExternal(context, choice, title, say);
  return {
    ...prepared,
    start: (tell) => {
      const run = prepared.start(tell);
      const done = run.done.then(async (status): Promise<BridgeStatus> => {
        // Without an address or id Binance never confirmed the post, so nothing is recorded for it.
        const known = choice !== "binance-post" || !!(status.url || status.remoteId);
        if (status.state !== "done" || !known || !context.plugin.settings.wechat.recordInNote) return status;
        try { await recordPublished(context.plugin.app, context.file, choice, status.url); return status; }
        catch { return { ...status, text: `${status.text ?? ""}没能记录到笔记属性。` }; }
      });
      return { done, cancel: () => run.cancel() };
    },
  };
}
