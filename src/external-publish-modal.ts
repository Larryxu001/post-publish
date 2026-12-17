import { type App, Component, getLinkpath, Modal, Notice, setIcon, Setting, type TFile } from "obsidian";
import type PostPublishPlugin from "./main";
import type { ExternalPublishSettings } from "./types";
import { setName } from "./accessible-name";
import { renderPlatformSwitch } from "./platform-switch";
import { openPageWindow, windowAvailable } from "./session/page-window";
import { saveAccount } from "./session/accounts";
import { startPublishRun, type PublishRun } from "./session/run";
import PAGE_SCRIPT from "page-script";
import { TARGET_LABEL, type BridgeJob, type BridgeStatus, type PublishTargetId } from "./bridge/protocol";
import { applyCover, buildJob, buildWeiboPostJob, buildXhsJob, defaultPublishTitle, firstImageSource, frontmatterCoverSource, layoutXhs, noteImageCandidates, prepareBase, weiboDefaults, xhsDefaults, type PreparedBase, type PreparedPublish, type XhsLayout } from "./external/prepare";
import type { AssetBag, ImageCache } from "./external/assets";
import { CoverSection } from "./cover/cover-section";
import { COVER_SPECS } from "./cover/spec";
import type { CoverResult } from "./cover/cover-picker";
import { renderCardControls } from "./external-card-controls";
import { BINANCE_KEY_ID, binancePostText, startBinancePost } from "./binance-post";
import { BinancePostConfirm } from "./binance-post-confirm";
import { recordPublished } from "./publish-record";
import { optionalSecret } from "./secret-storage";
import { COPY_TARGETS, copyableArticle } from "./external/copy-article";
import { ExternalPreview } from "./external-preview";
import { CARD_HEIGHT, CARD_WIDTH } from "./external/card-styles";
import { ZoomModal } from "./zoom-modal";
import { checkWeiboPost, checkXhs, isPost, POST_RULES, normalizeTopics, truncateText, WEIBO_ARTICLE_TITLE_MAX, WEIBO_POST_TEXT_MAX, weiboPostBodyLength, XHS_TEXT_MAX, XHS_TITLE_MAX, xhsBodyLength, xhsTextBudget, ZHIHU_TITLE_MAX, TOUTIAO_TITLE_MAX, textLength, type ExternalCheck } from "./external/limits";

const INTRO: Record<PublishTargetId, string> = {
  x: "写进 X 文章编辑器，只存为草稿，由你在 X 里检查后再发布。需要 X Premium。",
  zhihu: "写进知乎文章草稿，由你在知乎里检查后再发布。",
  xhs: "把笔记排成 3:4 图文卡片，预填到小红书创作平台，由你检查后再发布。",
  weibo: "写成普通微博（正文 + 话题 + 图片），预填到微博发布框，由你检查后再发布。",
  toutiao: "写进头条号的文章编辑器，头条会自动存成草稿。标题 2～30 字；封面和发布设置请在头条里选。",
  juejin: "转成 Markdown 写进掘金草稿，图片会上传到掘金。分类、标签和封面在掘金点「发布」时选。",
  "weibo-article": "写成微博长文草稿，由你在微博里检查后再发布。标题最多 32 字。",
  substack: "写进你的 Substack 草稿，由你检查后再发布。摘要会成为副标题。",
  "binance-post": "通过币安官方 API 发短文：文字加最多 4 张图。没有草稿，确认预览后会立刻公开。",
  binance: "实验功能：发的是币安广场的「文章」（长文）。会自动打开编辑器，填入标题、正文、图片和封面，由你检查后再发布。",
};

const THUMB_WIDTH = 96;
/** Their covers are chosen in the platform's own publish step. */
const NO_COVER: ReadonlySet<PublishTargetId> = new Set(["toutiao", "juejin"]);

interface CardEntry { key: string; card: HTMLElement }

/**
 * One window for every browser-based platform: the form on the left, the platform's own page as a phone on the right, the send
 * buttons pinned at the bottom. The slow work (rendering the note, reading its pictures) happens once when the window opens;
 * editing the title, the copy or a card style only redoes the cheap part.
 */
export class ExternalPublishModal extends Modal {
  private readonly component = new Component();
  private articleTitle: string;
  private readonly card: ExternalPublishSettings;
  private destroyControls: (() => void) | null = null;
  private base: PreparedBase | null = null;
  private prepared: PreparedPublish | null = null;
  private xhs: XhsLayout | null = null;
  private assetUrls = new Map<string, string>();
  private generation = 0;
  private prepareTimer: number | null = null;
  private phoneTimer: number | null = null;
  private run: PublishRun | null = null;
  private busy = false;
  private posted = "";
  private preparing = false;
  private entries: CardEntry[] = [];
  private checks: ExternalCheck[] = [];
  private preparationError: ExternalCheck | null = null;
  /** Xiaohongshu copy the person can edit; untouched until they edit, so a re-layout keeps their words. */
  private xhsText = "";
  private xhsTopics: string[] = [];
  private textEdited = false;
  private topicsEdited = false;
  private copyAdopted = false;
  /** Weibo post copy the person can edit. */
  private weiboText = "";
  private weiboTopics: string[] = [];
  private weiboTextEdited = false;
  private weiboTopicsEdited = false;
  private weiboImageIds: string[] = [];
  private weiboCopyAdopted = false;
  /** Text the person selected in the editor before opening the window; used as the default Weibo body. */
  private readonly weiboSelection: string;
  /** Cards taken out of this post, by position and content size so a re-layout that changes nothing keeps them out. */
  private excluded = new Set<string>();
  private preview!: ExternalPreview;
  /** X and Zhihu: the article body as Markdown, editable here; null until edited, when the note itself is rendered. */
  private markdown: string | null = null;
  private markdownArea!: HTMLTextAreaElement;
  private markdownNote!: HTMLElement;
  private markdownTimer: number | null = null;
  private readonly imageCache: ImageCache = new Map();
  private cover: CoverSection | null = null;
  private coverStarted = false;
  private coverResult: CoverResult | null = null;
  private coverUrl = "";
  private titleInput!: HTMLElement;
  private formEl!: HTMLElement;
  private textArea!: HTMLTextAreaElement;
  private counterEl!: HTMLElement;
  private copyNote!: HTMLElement;
  private topicsEl!: HTMLElement;
  private cardsEl!: HTMLElement;
  private imagesEl!: HTMLElement;
  private checksEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private actionsEl!: HTMLElement;
  private publishButton!: HTMLButtonElement;
  private copyButton: HTMLButtonElement | null = null;
  private stopButton!: HTMLButtonElement;

  constructor(app: App, private readonly file: TFile, private readonly plugin: PostPublishPlugin, private readonly target: PublishTargetId) {
    super(app);
    this.card = plugin.settings.external;
    const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
    const own: unknown = target === "xhs" ? frontmatter.xhs_title ?? frontmatter["小红书标题"] : undefined;
    this.articleTitle = typeof own === "string" && own.trim() ? own.trim() : defaultPublishTitle(frontmatter, file.basename);
    const active = app.workspace.activeEditor;
    this.weiboSelection = active?.file?.path === file.path ? active.editor?.getSelection() ?? "" : "";
  }

  override onOpen(): void {
    this.component.load();
    this.modalEl.addClass("pp-wechat-modal", "pp-external-modal");
    this.setTitle("发布");
    const { contentEl } = this;

    // The phone starts at the very top of the right column; platform switch and tip live in the left column with the form.
    const body = contentEl.createDiv({ cls: "pp-wechat-body" });
    const columns = body.createDiv({ cls: "pp-wechat-columns" });
    const left = columns.createDiv({ cls: "pp-external-left" });
    this.preview = new ExternalPreview(columns, this.target);
    this.preview.zoom = (items, index) => new ZoomModal(this.app, items, index).open();
    renderPlatformSwitch(left, this.target, (choice) => { this.close(); this.plugin.openPublish(this.file, choice); });
    this.renderTip(left);
    const form = left.createDiv({ cls: "pp-wechat-form" });
    this.formEl = form;
    if (this.target === "x") this.renderXVia(form);

    if (!isPost(this.target)) {
      new Setting(form).setName("标题").addText((text) => {
        this.titleInput = text.inputEl;
        text.setValue(this.articleTitle).onChange((value) => { this.articleTitle = value.trim(); this.refreshTitleHint(); this.cover?.syncTitle(); this.schedule(this.target === "xhs" ? 500 : 150); });
        text.inputEl.addClass("pp-wechat-wide");
      });
    }
    if (this.target === "xhs") { this.renderCopyFields(form); this.renderCardControls(form); }
    else if (isPost(this.target)) { this.renderWeiboPostFields(form); }
    else { if (!NO_COVER.has(this.target)) this.renderCover(form); this.renderMarkdown(form); }
    this.cardsEl = form.createDiv({ cls: "pp-external-cards is-empty" });
    this.checksEl = form.createEl("ul", { cls: "pp-wechat-checks" });
    setName(this.checksEl, "发布前检查");

    const footer = contentEl.createDiv({ cls: "pp-wechat-footer" });
    this.statusEl = footer.createDiv({ cls: "pp-wechat-status" });
    this.statusEl.setAttribute("role", "status");
    this.statusEl.setAttribute("aria-live", "polite");
    this.actionsEl = footer.createDiv({ cls: "pp-wechat-actions" });
    this.stopButton = this.actionsEl.createEl("button", { text: "取消" });
    this.stopButton.addEventListener("click", () => this.onStop());
    if (COPY_TARGETS.includes(this.target)) {
      this.copyButton = this.actionsEl.createEl("button", { text: "复制图文" });
      this.copyButton.addEventListener("click", () => void this.copyArticle());
      this.copyButton.disabled = true;
    }
    this.publishButton = this.actionsEl.createEl("button", { text: this.target === "xhs" ? "填入编辑器" : this.target === "binance-post" ? "预览并发布" : this.target === "weibo" ? "填入发布框" : "发到草稿", cls: "mod-cta" });
    this.publishButton.addEventListener("click", () => void this.publish());
    this.publishButton.disabled = true;

    if (!windowAvailable()) {
      this.statusEl.setText("发到这个平台需要桌面版 Obsidian，手机上暂不可用。");
      this.preview.showMessage("手机上暂时无法预览");
      return;
    }
    this.preview.showMessage("正在排版…");
    this.refreshTitleHint();
    this.schedule(0);
  }

  /** One line about what this platform does; closed for good once the person has read it. */
  private renderTip(parent: HTMLElement): void {
    if (this.card.dismissedTips.includes(this.target)) return;
    const tip = parent.createDiv({ cls: "pp-external-tip" });
    setIcon(tip.createSpan({ cls: "pp-external-tip-icon", attr: { "aria-hidden": "true" } }), "info");
    tip.createSpan({ cls: "pp-external-tip-text", text: INTRO[this.target] });
    const close = tip.createEl("button", { cls: "pp-external-tip-close", attr: { type: "button" } });
    setIcon(close.createSpan({ attr: { "aria-hidden": "true" } }), "x");
    close.createSpan({ cls: "pp-wechat-sr-only", text: "关闭提示" });
    close.addEventListener("click", () => {
      tip.remove();
      this.card.dismissedTips = [...new Set([...this.card.dismissedTips, this.target])];
      void this.saveCardChoice();
    });
  }

  // ---------- cover (X and Zhihu) ----------

  private renderCover(form: HTMLElement): void {
    const t = this.target;
    const spec = COVER_SPECS[t === "xhs" || t === "toutiao" || t === "juejin" || isPost(t) ? "weibo-article" : t];
    this.cover = new CoverSection(form, {
      app: this.app, spec, title: () => this.articleTitle,
      candidates: () => (this.base ? noteImageCandidates(this.app, this.base.note) : []),
      initial: async () => {
        const base = this.base;
        if (!base) return null;
        return (await frontmatterCoverSource(this.app, this.file, base.note)) ?? (this.target !== "x" ? await firstImageSource(this.app, base.note) : null);
      },
      allowNone: true,
      fallbackMode: "none",
      style: () => this.plugin.settings.wechat.cover,
      updateStyle: (style) => { this.plugin.settings.wechat.cover = style; void this.plugin.saveSettings(); },
      onChange: () => void this.onCoverChange(),
    });
  }

  /** The person changed the cover: cut it, put it into the job, redraw the phone. */
  private async onCoverChange(): Promise<void> {
    if (!this.cover || !this.base) return;
    try { this.coverResult = await this.cover.result(); } catch (error) { new Notice(`封面生成失败：${error instanceof Error ? error.message : String(error)}`); this.coverResult = null; }
    this.syncCover();
    this.refreshChecks();
  }

  /** Puts the current cover into the shared assets (replacing the old one) and refreshes what depends on it. */
  private syncCover(): void {
    const base = this.base;
    if (!base) return;
    applyCover(base, this.coverResult);
    if (this.coverUrl) URL.revokeObjectURL(this.coverUrl);
    this.coverUrl = this.coverResult ? URL.createObjectURL(new Blob([this.coverResult.data], { type: this.coverResult.mime })) : "";
    if (this.coverUrl) this.assetUrls.set("cover", this.coverUrl); else this.assetUrls.delete("cover");
    this.prepared = buildJob(base, this.articleTitle);
    this.updatePhone();
  }

  // ---------- Markdown body (X and Zhihu) ----------

  /** The article as Markdown, editable for this post only; the note on disk is never touched. */
  private renderMarkdown(form: HTMLElement): void {
    const head = form.createDiv({ cls: "pp-external-md-head" });
    head.createSpan({ cls: "pp-external-md-name", text: "正文（Markdown）" });
    const reset = head.createEl("button", { cls: "pp-external-link", text: "恢复笔记原文", attr: { type: "button" } });
    reset.addClass("is-empty");
    this.markdownArea = form.createEl("textarea", { cls: "pp-external-text is-code", attr: { rows: "14", spellcheck: "false" } });
    setName(this.markdownArea, "正文 Markdown");
    this.markdownNote = form.createDiv({ cls: "pp-external-note", text: "改动只用于这次发布，不会写回笔记。" });
    void this.app.vault.cachedRead(this.file).then((raw) => {
      if (this.markdown === null) this.markdownArea.value = this.stripMarkdownImages(raw.replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/, "").replace(/^\s+/, ""));
    });
    this.markdownArea.addEventListener("input", () => {
      this.markdown = this.markdownArea.value;
      reset.removeClass("is-empty");
      this.statusEl.setText("正在重新排版…");
      this.publishButton.disabled = true;
      if (this.markdownTimer !== null) window.clearTimeout(this.markdownTimer);
      this.markdownTimer = window.setTimeout(() => { this.markdownTimer = null; this.discardBase(); this.schedule(0); }, 600);
    });
    reset.addEventListener("click", () => {
      this.markdown = null;
      reset.addClass("is-empty");
      void this.app.vault.cachedRead(this.file).then((raw) => { this.markdownArea.value = this.stripMarkdownImages(raw.replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/, "").replace(/^\s+/, "")); });
      this.discardBase();
      this.schedule(0);
    });
  }

  /** The text changed, so the rendered note and its pictures are rebuilt; pictures already read come from the cache. */
  private discardBase(): void {
    this.generation++;
    this.base?.dispose();
    this.base = null;
    this.prepared = null;
    this.xhs = null;
    for (const [id, url] of this.assetUrls) if (id !== "cover") { URL.revokeObjectURL(url); this.assetUrls.delete(id); }
  }

  // ---------- Xiaohongshu copy: body, topics, cards ----------

  /** Body text and topics, held to Xiaohongshu's 1000 characters (topics included). */
  private renderCopyFields(form: HTMLElement): void {
    const setting = new Setting(form).setName("正文");
    this.counterEl = setting.descEl;
    this.textArea = form.createEl("textarea", { cls: "pp-external-text", attr: { rows: "7", placeholder: "写给读者的几句话；留空则只发布图片" } });
    setName(this.textArea, "小红书正文");
    this.textArea.addEventListener("input", () => {
      this.xhsText = this.textArea.value;
      this.textEdited = true;
      this.enforceLimit();
      this.refreshChecks();
      this.schedulePhone();
    });
    this.copyNote = form.createDiv({ cls: "pp-external-note is-empty" });
    this.topicsEl = form.createDiv({ cls: "pp-external-topics" });
    this.renderTopics();
  }

  /** Cuts the body back to what is left after the topics; says so when it did. */
  private enforceLimit(source?: string): void {
    const result = truncateText(this.xhsText, xhsTextBudget(this.xhsTopics));
    if (result.truncated) {
      this.xhsText = result.text;
      this.textArea.value = result.text;
      this.copyNote.setText(source ?? `超出 ${XHS_TEXT_MAX} 字（含话题），已自动截取。`);
      this.copyNote.removeClass("is-empty");
    } else if (!source) this.copyNote.addClass("is-empty");
    this.refreshCounter();
  }

  private refreshCounter(): void {
    const used = xhsBodyLength(this.xhsText, this.xhsTopics);
    this.counterEl.setText(`${used} / ${XHS_TEXT_MAX}（含话题）`);
    this.counterEl.toggleClass("is-over", used > XHS_TEXT_MAX);
  }

  private renderTopics(): void {
    this.topicsEl.empty();
    for (const topic of this.xhsTopics) {
      const chip = this.topicsEl.createDiv({ cls: "pp-external-topic" });
      chip.createSpan({ text: `#${topic}` });
      const remove = chip.createEl("button", { cls: "pp-external-topic-remove", attr: { type: "button" } });
      setIcon(remove.createSpan({ attr: { "aria-hidden": "true" } }), "x");
      remove.createSpan({ cls: "pp-wechat-sr-only", text: `删除话题 ${topic}` });
      remove.addEventListener("click", () => { this.xhsTopics = this.xhsTopics.filter((item) => item !== topic); this.topicsEdited = true; this.renderTopics(); this.refreshCounter(); this.refreshChecks(); this.schedulePhone(); });
    }
    const input = this.topicsEl.createEl("input", { cls: "pp-external-topic-input", attr: { type: "text", placeholder: "添加话题，回车确认" } });
    setName(input, "添加话题");
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      const added = normalizeTopics([...this.xhsTopics, input.value], 10);
      if (added.length === this.xhsTopics.length) { input.value = ""; return; }
      this.xhsTopics = added;
      this.topicsEdited = true;
      this.enforceLimit();
      this.renderTopics();
      this.refreshChecks();
      this.schedulePhone();
      this.topicsEl.querySelector<HTMLInputElement>(".pp-external-topic-input")?.focus();
    });
  }

  // ---------- Weibo post: body, topics (#话题#), image grid ----------

  private get postRules() { return POST_RULES[isPost(this.target) ? this.target : "weibo"]; }
  private topicLabel(topic: string): string { return this.target === "weibo" ? `#${topic}#` : `#${topic}`; }

  private renderWeiboPostFields(form: HTMLElement): void {
    const setting = new Setting(form).setName("正文");
    this.counterEl = setting.descEl;
    this.textArea = form.createEl("textarea", { cls: "pp-external-text", attr: { rows: "8", placeholder: "想说点什么；留空则只发图片" } });
    setName(this.textArea, `${this.postRules.name}正文`);
    this.textArea.addEventListener("input", () => {
      this.weiboText = this.textArea.value;
      this.weiboTextEdited = true;
      this.enforceWeiboPostLimit();
      this.refreshChecks();
      this.schedulePhone();
    });
    this.copyNote = form.createDiv({ cls: "pp-external-note is-empty" });
    this.topicsEl = form.createDiv({ cls: "pp-external-topics" });
    this.renderWeiboTopics();
    this.imagesEl = form.createDiv({ cls: "pp-weibo-images" });
    this.renderWeiboImages();
  }

  private enforceWeiboPostLimit(source?: string): void {
    const budget = WEIBO_POST_TEXT_MAX - weiboPostBodyLength("", this.weiboTopics);
    const result = truncateText(this.weiboText, Math.max(0, budget));
    if (result.truncated) {
      this.weiboText = result.text;
      this.textArea.value = result.text;
      this.copyNote.setText(source ?? `超出 ${WEIBO_POST_TEXT_MAX} 字（含话题），已自动截取。`);
      this.copyNote.removeClass("is-empty");
    } else if (!source) this.copyNote.addClass("is-empty");
    this.refreshWeiboPostCounter();
  }

  private refreshWeiboPostCounter(): void {
    const used = weiboPostBodyLength(this.weiboText, this.weiboTopics);
    this.counterEl.setText(`${used} / ${WEIBO_POST_TEXT_MAX}（含话题）`);
    this.counterEl.toggleClass("is-over", used > WEIBO_POST_TEXT_MAX);
  }

  private renderWeiboTopics(): void {
    this.topicsEl.empty();
    for (const topic of this.weiboTopics) {
      const chip = this.topicsEl.createDiv({ cls: "pp-external-topic" });
      chip.createSpan({ text: this.topicLabel(topic) });
      const remove = chip.createEl("button", { cls: "pp-external-topic-remove", attr: { type: "button" } });
      setIcon(remove.createSpan({ attr: { "aria-hidden": "true" } }), "x");
      remove.createSpan({ cls: "pp-wechat-sr-only", text: `删除话题 ${topic}` });
      remove.addEventListener("click", () => { this.weiboTopics = this.weiboTopics.filter((item) => item !== topic); this.weiboTopicsEdited = true; this.renderWeiboTopics(); this.refreshWeiboPostCounter(); this.refreshChecks(); this.schedulePhone(); });
    }
    const input = this.topicsEl.createEl("input", { cls: "pp-external-topic-input", attr: { type: "text", placeholder: "添加话题，回车确认" } });
    setName(input, "添加话题");
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      const added = normalizeTopics([...this.weiboTopics, input.value], 10);
      if (added.length === this.weiboTopics.length) { input.value = ""; return; }
      this.weiboTopics = added;
      this.weiboTopicsEdited = true;
      this.enforceWeiboPostLimit();
      this.renderWeiboTopics();
      this.refreshChecks();
      this.schedulePhone();
      this.topicsEl.querySelector<HTMLInputElement>(".pp-external-topic-input")?.focus();
    });
  }

  /** Thumbnails of every picture in the note; clicking toggles whether it goes into the post (≤9). */
  private renderWeiboImages(): void {
    this.imagesEl.empty();
    const note = this.base?.note;
    if (!note || !note.images.length) {
      this.imagesEl.createDiv({ cls: "pp-weibo-images-empty", text: "这篇笔记没有图片" });
      return;
    }
    const head = this.imagesEl.createDiv({ cls: "pp-weibo-images-head" });
    head.createSpan({ text: `配图（已选 ${this.weiboImageIds.length}/${this.postRules.images}，点击切换）` });
    const grid = this.imagesEl.createDiv({ cls: "pp-weibo-images-grid" });
    for (const image of note.images) {
      const url = this.assetUrls.get(image.id);
      if (!url) continue;
      const selected = this.weiboImageIds.includes(image.id);
      const figure = grid.createEl("button", { cls: `pp-weibo-image${selected ? " is-selected" : ""}`, attr: { type: "button", "aria-pressed": String(selected) } });
      setName(figure, image.name);
      figure.dataset.imageId = image.id;
      figure.createEl("img", { attr: { src: url, alt: image.name, loading: "lazy" } });
      const zoom = figure.createSpan({ cls: "qp-zoom-corner", attr: { role: "button", tabindex: "0", "aria-label": `放大 ${image.name}`, title: "放大" } });
      setIcon(zoom, "maximize-2");
      const openZoom = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
        const urls = note.images.map((item) => this.assetUrls.get(item.id)).filter((src): src is string => !!src);
        new ZoomModal(this.app, urls.map((src) => ({ src })), Math.max(0, urls.indexOf(url))).open();
      };
      zoom.addEventListener("click", openZoom);
      zoom.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") openZoom(event); });
      if (selected) setIcon(figure.createSpan({ cls: "pp-weibo-image-check", attr: { "aria-hidden": "true" } }), "check");
      figure.addEventListener("click", () => {
        const focused = figure.ownerDocument.activeElement === figure;
        this.toggleWeiboImage(image.id);
        if (focused) Array.from(this.imagesEl.querySelectorAll<HTMLButtonElement>("button.pp-weibo-image"))
          .find((button) => button.dataset.imageId === image.id)?.focus();
      });
    }
  }

  private toggleWeiboImage(id: string): void {
    const index = this.weiboImageIds.indexOf(id);
    if (index >= 0) this.weiboImageIds.splice(index, 1);
    else if (this.weiboImageIds.length < this.postRules.images) this.weiboImageIds.push(id);
    else { new Notice(`${this.postRules.name}最多 ${this.postRules.images} 张图`); return; }
    this.renderWeiboImages();
    this.refreshChecks();
    this.schedulePhone();
  }

  private renderCardControls(form: HTMLElement): void {
    this.destroyControls = renderCardControls(form, this.card, () => { void this.saveCardChoice(); this.preview.resetCard(); this.schedule(250); });
    new Setting(form).setName("分页").setDesc("--- 单独成行时总是另起一张。").addDropdown((dropdown) => {
      dropdown.addOption("flow", "按内容自动");
      dropdown.addOption("h2", "每个二级标题一张");
      dropdown.setValue(this.card.cardPagination).onChange((value) => { this.card.cardPagination = value === "h2" ? "h2" : "flow"; void this.saveCardChoice(); this.preview.resetCard(); this.schedule(250); });
    });
  }

  private async saveCardChoice(): Promise<void> {
    await this.plugin.saveSettings().catch(() => new Notice("卡片设置保存失败"));
  }

  private refreshTitleHint(): void {
    const limit = this.target === "xhs" ? XHS_TITLE_MAX : this.target === "zhihu" ? ZHIHU_TITLE_MAX : this.target === "weibo-article" ? WEIBO_ARTICLE_TITLE_MAX : this.target === "toutiao" ? TOUTIAO_TITLE_MAX : 0;
    if (!limit) return;
    const used = textLength(this.articleTitle);
    this.titleInput.toggleClass("is-over", used > limit);
    const setting = this.titleInput.closest(".setting-item")?.querySelector(".setting-item-description");
    const text = `${used}/${limit}`;
    if (setting) setting.setText(text);
    else this.titleInput.closest(".setting-item")?.querySelector(".setting-item-info")?.createDiv({ cls: "setting-item-description", text });
  }

  // ---------- preparing ----------

  private schedule(delay: number): void {
    if (this.prepareTimer !== null) window.clearTimeout(this.prepareTimer);
    this.prepareTimer = window.setTimeout(() => { this.prepareTimer = null; void this.rebuild(); }, delay);
    this.publishButton.disabled = true;
  }

  private schedulePhone(): void {
    if (this.phoneTimer !== null) window.clearTimeout(this.phoneTimer);
    this.phoneTimer = window.setTimeout(() => { this.phoneTimer = null; this.updatePhone(); }, 120);
  }

  /** The note is rendered and its pictures read once; every later call only redoes the part that depends on the edit. */
  private async rebuild(): Promise<void> {
    if (this.busy) return;
    const generation = ++this.generation;
    this.preparing = true;
    this.preparationError = null;
    try {
      if (!this.base) {
        this.statusEl.setText("正在准备…");
        const base = await prepareBase(this.app, this.file, this.component, this.target, {
          markdown: this.markdown ?? undefined, cache: this.imageCache,
          onProgress: (text) => { if (generation === this.generation) this.statusEl.setText(text); },
        });
        if (generation !== this.generation || !this.contentEl.isConnected) { base.dispose(); return; }
        this.base = base;
        for (const asset of base.assets.list()) this.assetUrls.set(asset.id, URL.createObjectURL(new Blob([base.assets.get(asset.id)!.data], { type: asset.mime })));
        if (this.cover) {
          if (this.coverResult) this.syncCover();
          else if (!this.coverStarted) { this.coverStarted = true; void this.cover.start(); }
        }
      }
      const base = this.base;
      if (this.target === "xhs") {
        const layout = await layoutXhs(base, { title: this.articleTitle, card: this.card, author: this.plugin.settings.wechat.author });
        if (generation !== this.generation || !this.contentEl.isConnected) return;
        this.xhs = layout;
        this.adoptXhsCopy(base);
        this.entries = layout.layout.cards.map((card, index) => ({ key: `${index}:${(card.textContent ?? "").length}`, card }));
        this.excluded = new Set([...this.excluded].filter((key) => this.entries.some((entry) => entry.key === key)));
      } else if (isPost(this.target)) {
        this.adoptWeiboPostCopy(base);
      } else {
        this.prepared = buildJob(base, this.articleTitle);
      }
      this.renderCards();
      if (isPost(this.target)) this.renderWeiboImages();
      this.updatePhone();
      this.refreshChecks();
      this.statusEl.setText("");
    } catch (error) {
      if (generation !== this.generation) return;
      this.preparing = false;
      this.prepared = null;
      this.xhs = null;
      this.preparationError = { level: "error", message: `准备失败：${error instanceof Error ? error.message : String(error)}`, fix: "" };
      this.checks = [this.preparationError];
      this.renderChecks();
      this.preview.showMessage("没能排版这篇笔记");
      this.statusEl.setText("");
    } finally {
      if (generation === this.generation) { this.preparing = false; this.refreshButtons(); }
    }
  }

  /** The first time (and until the person edits) the copy comes from the note; their own edits survive later re-layouts. */
  private adoptXhsCopy(base: PreparedBase): void {
    const defaults = xhsDefaults(base);
    if (!this.topicsEdited) { this.xhsTopics = defaults.topics; this.renderTopics(); }
    if (!this.textEdited) {
      this.xhsText = defaults.text;
      this.textArea.value = defaults.text;
      const over = textLength(defaults.text) > xhsTextBudget(this.xhsTopics);
      this.enforceLimit(over && !this.copyAdopted ? `笔记正文 ${textLength(defaults.text)} 字，已自动截取到 ${XHS_TEXT_MAX} 字以内，可以继续修改。` : undefined);
    } else this.refreshCounter();
    this.copyAdopted = true;
  }

  /** The first time (and until the person edits) the weibo copy comes from the note; all images are selected by default (≤9). */
  private adoptWeiboPostCopy(base: PreparedBase): void {
    const defaults = weiboDefaults(base);
    if (!this.weiboTopicsEdited) { this.weiboTopics = defaults.topics; this.renderWeiboTopics(); }
    const rawSelection = this.weiboSelection.trim();
    if (!this.weiboTextEdited) {
      const selection = ExternalPublishModal.stripImageMarkup(rawSelection);
      const body = rawSelection ? selection : defaults.text;
      this.weiboText = body;
      this.textArea.value = body;
      const over = weiboPostBodyLength(body, this.weiboTopics) > WEIBO_POST_TEXT_MAX;
      this.enforceWeiboPostLimit(over && !this.weiboCopyAdopted ? `${rawSelection ? "选中内容" : "笔记正文"} ${weiboPostBodyLength(body, this.weiboTopics)} 字，已自动截取到 ${WEIBO_POST_TEXT_MAX} 字以内，可以继续修改。` : undefined);
    } else this.refreshWeiboPostCounter();
    if (!this.weiboCopyAdopted) {
      const selectedIds = rawSelection ? this.extractImageIds(rawSelection, base) : [];
      this.weiboImageIds = rawSelection ? selectedIds : base.assets.list().filter((asset) => base.note.images.some((image) => image.id === asset.id)).slice(0, this.postRules.images).map((asset) => asset.id);
    }
    this.weiboCopyAdopted = true;
  }

  /** Removes Obsidian wiki embeds (`![[...]]`), Markdown images and `<img>` tags from selected text so they don't leak into the post body. */
  private static stripImageMarkup(text: string): string {
    return text
      .replace(/!\[\[[^\]]+\]\]/g, "")
      .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
      .replace(/<img\b[^>]*>/gi, "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  /** Keep Markdown source intact: editing text must preserve inline image positions. */
  private stripMarkdownImages(text: string): string {
    return text;
  }

  /** Resolve selected sources exactly; equal basenames in other folders/hosts are unrelated. */
  private extractImageIds(selection: string, base: PreparedBase): string[] {
    const references = Array.from(selection.matchAll(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]|!\[[^\]]*\]\(([^)]+)\)/g), (match) => ({
      index: match.index, value: (match[1] ?? match[2] ?? "").trim(), wiki: !!match[1],
    }));
    const available = new Set(base.assets.list().map((asset) => asset.id));
    const ids: string[] = [];
    for (const reference of references) {
      // Markdown destinations may be angle-bracketed or followed by a quoted title.
      const raw = reference.wiki ? reference.value : (reference.value.match(/^<([^>]+)>|^(\S+)/)?.slice(1).find(Boolean) ?? "");
      let path = raw;
      try { path = decodeURIComponent(raw); } catch { /* Keep literal malformed escapes. */ }
      const remote = /^https?:\/\//i.test(raw);
      const resolved = remote ? null : this.app.metadataCache.getFirstLinkpathDest(getLinkpath(path), this.file.path);
      const image = base.note.images.find((item) => available.has(item.id) && (remote
        ? item.kind === "remote" && item.url === raw
        : item.kind === "vault" && resolved?.path === item.file.path));
      if (image && !ids.includes(image.id)) ids.push(image.id);
      if (ids.length >= this.postRules.images) break;
    }
    return ids;
  }

  private includedCards(): CardEntry[] { return this.entries.filter((entry) => !this.excluded.has(entry.key)); }

  // ---------- cards strip ----------

  private renderCards(): void {
    this.cardsEl.empty();
    this.cardsEl.toggleClass("is-empty", this.target !== "xhs" || this.entries.length === 0);
    if (this.target !== "xhs" || !this.entries.length) return;
    const included = this.includedCards();
    const head = this.cardsEl.createDiv({ cls: "pp-external-cards-head" });
    head.createSpan({ text: `共 ${included.length} 张，鼠标移上去点右上角的 × 可以去掉` });
    if (this.excluded.size) {
      const restore = head.createEl("button", { cls: "pp-external-link", text: `恢复已删除的 ${this.excluded.size} 张`, attr: { type: "button" } });
      restore.addEventListener("click", () => { this.excluded.clear(); this.renderCards(); this.refreshChecks(); this.updatePhone(); });
    }
    const row = this.cardsEl.createDiv({ cls: "pp-external-cards-row" });
    for (const [position, entry] of included.entries()) {
      const figure = row.createDiv({ cls: "pp-external-card" });
      const inner = figure.createDiv({ cls: "pp-external-card-inner" });
      inner.setCssProps({ "--qp-scale": String(THUMB_WIDTH / CARD_WIDTH) });
      inner.append(entry.card.cloneNode(true));
      inner.addClass("qp-zoomable");
      inner.setAttribute("title", "点击放大");
      inner.addEventListener("click", () => new ZoomModal(this.app, included.map(({ card }) => ({ card, width: CARD_WIDTH, height: CARD_HEIGHT })), position).open());
      figure.createSpan({ cls: "pp-external-card-number", text: String(position + 1) });
      const remove = figure.createEl("button", { cls: "pp-external-card-remove", attr: { type: "button" } });
      setIcon(remove.createSpan({ attr: { "aria-hidden": "true" } }), "x");
      remove.createSpan({ cls: "pp-wechat-sr-only", text: `不发第 ${position + 1} 张` });
      remove.addEventListener("click", () => { this.excluded.add(entry.key); this.renderCards(); this.refreshChecks(); this.updatePhone(); });
    }
  }

  // ---------- phone ----------

  private updatePhone(): void {
    const author = this.plugin.settings.wechat.author;
    if (this.target === "xhs") {
      if (!this.xhs) return;
      this.preview.showXhs({ title: this.articleTitle, author, text: this.xhsText, topics: this.xhsTopics, cards: this.includedCards().map((entry) => entry.card) });
    } else if (isPost(this.target)) {
      this.preview.showWeiboPost({ author, text: this.weiboText, topics: this.weiboTopics, imageIds: this.weiboImageIds, urls: this.assetUrls });
    } else if (this.prepared && this.base) {
      this.preview.showArticle({ title: this.articleTitle, author, html: this.prepared.previewHtml, urls: this.assetUrls, coverId: this.base.coverId });
    }
  }

  // ---------- checks and buttons ----------

  private computeChecks(): ExternalCheck[] {
    if (this.target === "xhs") {
      if (!this.xhs) return [];
      return [...checkXhs({ title: this.articleTitle, text: this.xhsText, topics: this.xhsTopics, cards: this.includedCards().length }), ...this.xhs.checks];
    }
    if (isPost(this.target)) {
      const checks = checkWeiboPost({ text: this.weiboText, topics: this.weiboTopics, images: this.weiboImageIds.length }, this.target);
      if (this.target === "binance-post") {
        if (!optionalSecret(this.app, BINANCE_KEY_ID)) checks.push({ level: "error", message: "还没有填币安广场的 API Key", fix: "到「设置 → Post Publish → 平台登录」里填写，再重新打开这个窗口" });
        for (const message of this.base?.warnings ?? []) checks.push({ level: "warning", message, fix: "" });
      }
      return checks;
    }
    return this.prepared?.checks ?? [];
  }

  private refreshChecks(): void {
    this.checks = this.preparationError ? [this.preparationError] : this.computeChecks();
    this.renderChecks();
    this.refreshButtons();
  }

  private renderChecks(): void {
    this.checksEl.empty();
    for (const check of this.checks) {
      const item = this.checksEl.createEl("li", { cls: `is-${check.level}` });
      const icon = item.createSpan({ cls: "pp-wechat-check-icon" });
      setIcon(icon, check.level === "error" ? "circle-x" : check.level === "warning" ? "triangle-alert" : "info");
      icon.setAttribute("aria-hidden", "true");
      item.createSpan({ text: check.fix ? `${check.message}。${check.fix}` : check.message });
    }
    this.checksEl.toggleClass("is-empty", this.checks.length === 0);
  }

  private refreshButtons(): void {
    const ready = this.target === "xhs" ? !!this.xhs : isPost(this.target) ? !!this.base : !!this.prepared;
    const blocked = !this.base || !ready || this.preparing || this.markdownTimer !== null || this.prepareTimer !== null || this.checks.some((check) => check.level === "error");
    this.publishButton.disabled = blocked || this.busy || !windowAvailable() || this.posted === this.postKey();
    if (this.copyButton) this.copyButton.disabled = !this.base || !ready || this.preparing || this.markdownTimer !== null || this.prepareTimer !== null || this.busy;
    this.publishButton.setText(this.target === "xhs" ? "填入编辑器" : this.target === "binance-post" ? "预览并发布" : this.target === "weibo" ? "填入发布框" : "发到草稿");
    this.stopButton.setText(this.busy ? "停止" : "取消");
    this.titleInput?.toggleAttribute("disabled", this.busy);
    this.formEl.inert = this.busy;
  }

  /** What a short post consists of; an unchanged one that already went out is not offered again. */
  private postKey(): string { return JSON.stringify([this.weiboText.trim(), this.weiboTopics, this.weiboImageIds]); }

  private onStop(): void {
    if (this.busy && this.run) { this.statusEl.setText("正在停止…"); this.run.cancel(); return; }
    this.close();
  }

  private showStatus(status: BridgeStatus): void {
    if (status.text) this.statusEl.setText(status.text);
  }

  // ---------- sending ----------

  private renderXVia(form: HTMLElement): void {
    new Setting(form).setName("发送方式").setDesc("Chrome：后台写好后，在默认浏览器里打开草稿，不用装扩展。Obsidian 窗口：在弹出的窗口里写入并查看。").addDropdown((dropdown) => {
      dropdown.addOption("chrome", "Chrome").addOption("window", "Obsidian 窗口").setValue(this.card.xVia)
        .onChange((value) => { this.card.xVia = value === "window" ? "window" : "chrome"; void this.plugin.saveSettings(); });
    });
  }

  /** Text and pictures on the clipboard, for pasting into the platform's editor by hand. Title and cover are separate fields there. */
  private async copyArticle(): Promise<void> {
    const job = this.prepared?.job;
    if (!this.base || !job || this.busy) return;
    const { assets } = this.base;
    try {
      const article = copyableArticle(job.content.html ?? "", (id) => assets.get(id));
      await navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob([article.html], { type: "text/html" }),
        "text/plain": new Blob([article.text], { type: "text/plain" }),
      })]);
      this.statusEl.setText(`已复制正文${article.images ? `和 ${article.images} 张图片` : ""}，到${TARGET_LABEL[this.target]}编辑器里粘贴。标题和封面要另外填。`);
    } catch (error) { this.statusEl.setText(`复制失败：${error instanceof Error ? error.message : String(error)}`); }
  }

  /** The job as it will be sent. Xiaohongshu draws its cards here, the one slow step, with progress. */
  private async finalJob(): Promise<{ job: BridgeJob; assets: AssetBag }> {
    const base = this.base!;
    if (this.target === "weibo") {
      const checks = checkWeiboPost({ text: this.weiboText, topics: this.weiboTopics, images: this.weiboImageIds.length });
      const errors = checks.filter(check => check.level === "error");
      if (errors.length) throw new Error(errors.map(check => check.message).join("\n"));
      return buildWeiboPostJob(base, { title: this.articleTitle, text: this.weiboText, topics: this.weiboTopics, imageIds: this.weiboImageIds });
    }
    if (this.target !== "xhs") {
      if (this.cover) { this.coverResult = await this.cover.result(); applyCover(base, this.coverResult); }
      const prepared = buildJob(base, this.articleTitle);
      const errors = prepared.checks.filter(check => check.level === "error");
      if (errors.length) throw new Error(errors.map(check => check.message).join("\n"));
      return { job: prepared.job, assets: base.assets };
    }
    return buildXhsJob(base, this.includedCards().map((entry) => entry.card), {
      title: this.articleTitle, text: this.xhsText, topics: this.xhsTopics, card: this.card,
      onProgress: (text) => this.statusEl.setText(text),
    });
  }

  /** Binance short post: shows exactly what goes out, and sends it only after a yes. */
  private async publishBinancePost(): Promise<void> {
    const base = this.base;
    const key = optionalSecret(this.app, BINANCE_KEY_ID);
    if (!base || this.busy || !key || this.computeChecks().some((check) => check.level === "error")) return;
    const sent = this.postKey();
    const text = binancePostText(this.weiboText, this.weiboTopics);
    const pictures = this.weiboImageIds.map((id) => base.assets.get(id));
    if (pictures.some((picture) => !picture)) { this.statusEl.setText("所选图片尚未准备好，请重新选择图片。"); return; }
    this.busy = true;
    this.refreshButtons();
    try {
      const images = this.weiboImageIds.map((id) => this.assetUrls.get(id) ?? "");
      const yes = await new Promise<boolean>((resolve) => new BinancePostConfirm(this.app, { text, images }, resolve).open());
      if (!yes || !this.contentEl.isConnected) return;
      this.run = startBinancePost({ text, pictures: pictures.map((picture) => picture!) }, key, (status) => this.statusEl.setText(status));
      const final = await this.run.done;
      if (final.state === "done") {
        this.posted = sent;
        this.statusEl.setText(final.text ?? "");
        if (final.url) this.statusEl.createEl("a", { text: "打开看看", href: final.url, attr: { target: "_blank", rel: "noopener noreferrer" } });
        new Notice(final.text ?? "");
        if (final.url || final.remoteId) await this.record(final);
      } else this.statusEl.setText(final.state === "cancelled" ? "已停止，没有发布。" : `没有发布：${final.error?.message ?? "未知原因"}`);
    } finally {
      this.run = null;
      this.busy = false;
      if (this.contentEl.isConnected) this.refreshButtons();
    }
  }

  private async publish(): Promise<void> {
    if (this.target === "binance-post") { await this.publishBinancePost(); return; }
    if (!this.base || this.busy) return;
    this.busy = true;
    this.refreshButtons();
    try {
      this.statusEl.setText(this.target === "xhs" ? "正在生成图片…" : "正在打开窗口…");
      const { job, assets } = await this.finalJob();
      if (!this.contentEl.isConnected) return;
      this.statusEl.setText("正在打开窗口…");
      // X drafts are written out of sight and then opened in the person's own browser.
      const inBrowser = this.target === "x" && this.card.xVia === "chrome";
      this.run = startPublishRun({
        job,
        readAsset: async (id) => { const asset = assets.get(id); return asset ? { data: asset.data, mime: asset.mime } : null; },
        open: (title) => openPageWindow(title, !inBrowser),
        hidden: inBrowser,
        script: PAGE_SCRIPT,
        onStatus: (status) => this.showStatus(status),
        onAccount: (name) => saveAccount(this.app, job.target, name),
      });
      const final = await this.run.done;
      await this.finish(final);
      if (inBrowser && final.state === "done" && final.url) window.open(final.url, "_blank");
    } catch (error) {
      this.statusEl.setText(`没能开始：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.run = null;
      this.busy = false;
      if (this.contentEl.isConnected) this.refreshButtons();
    }
  }

  private async finish(status: BridgeStatus): Promise<void> {
    if (status.state === "done") {
      this.statusEl.setText(status.text ?? "草稿已写入，请在弹出的窗口里检查后再发布。");
      await this.record(status);
      new Notice(this.target === "xhs" ? "已填入小红书编辑器，请检查后暂存或发布" : `已写入${TARGET_LABEL[this.target]}草稿`);
      return;
    }
    if (status.state === "cancelled") { this.statusEl.setText("已停止。平台里可能留下了写到一半的草稿，可以在草稿列表里删除。"); return; }
    this.statusEl.setText(`没能写入${TARGET_LABEL[this.target]}：${status.error?.message ?? "未知原因"}`);
  }

  private async record(status: BridgeStatus): Promise<void> {
    if (!this.plugin.settings.wechat.recordInNote) return;
    try {
      await recordPublished(this.app, this.file, this.target, status.url);
    } catch { new Notice("已完成，但没能记录到笔记属性"); }
  }

  override onClose(): void {
    this.generation++;
    if (this.prepareTimer !== null) window.clearTimeout(this.prepareTimer);
    if (this.phoneTimer !== null) window.clearTimeout(this.phoneTimer);
    this.run?.cancel();
    if (this.markdownTimer !== null) window.clearTimeout(this.markdownTimer);
    this.destroyControls?.();
    this.cover?.destroy();
    if (this.coverUrl) URL.revokeObjectURL(this.coverUrl);
    this.preview?.destroy();
    for (const url of this.assetUrls.values()) URL.revokeObjectURL(url);
    this.assetUrls.clear();
    this.base?.dispose();
    this.base = null;
    this.component.unload();
    this.contentEl.empty();
  }
}
