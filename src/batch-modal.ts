import { type App, Component, Modal, Notice, setIcon, type TFile } from "obsidian";
import { setName } from "./accessible-name";
import { type Batch, type BatchPrepared, type BatchState, startBatch } from "./batch";
import { type BatchContext, batchTitle, prepareTarget, TITLE_LIMIT, titleTooLong } from "./batch-send";
import { BINANCE_KEY_ID } from "./binance-post";
import { BinancePostConfirm } from "./binance-post-confirm";
import type { ImageCache } from "./external/assets";
import { textLength } from "./external/limits";
import type PostPublishPlugin from "./main";
import { CHOICES, type PublishChoice, renderPlatformSwitch } from "./platform-switch";
import { RECORD_KEYS } from "./publish-record";
import { optionalSecret } from "./secret-storage";
import { savedAccount } from "./session/accounts";
import { windowAvailable } from "./session/page-window";

type Choice = Exclude<PublishChoice, "batch">;

interface Row {
  id: Choice;
  label: string;
  title: string;
  /** Why this platform cannot be chosen yet; empty when it can. */
  blocked: string;
  root: HTMLElement;
  box: HTMLInputElement;
  hint: HTMLElement;
  icon: HTMLElement;
  titleLine: HTMLElement | null;
}

const ICONS: Record<BatchState, string> = { waiting: "clock", running: "loader-circle", done: "circle-check", error: "circle-x", cancelled: "circle-minus" };

/** Tick the platforms, press once: each is written in turn, with its own result line. */
export class BatchPublishModal extends Modal {
  private readonly component = new Component();
  private readonly cache: ImageCache = new Map();
  private rows: Row[] = [];
  private batch: Batch | null = null;
  private starting = false;
  private forced = false;
  private statusEl!: HTMLElement;
  private planEl!: HTMLElement;
  private sendButton!: HTMLButtonElement;
  private stopButton!: HTMLButtonElement;

  constructor(app: App, private readonly file: TFile, private readonly plugin: PostPublishPlugin) { super(app); }

  private get busy(): boolean { return this.starting || !!this.batch; }
  private get frontmatter(): Record<string, unknown> { return this.app.metadataCache.getFileCache(this.file)?.frontmatter ?? {}; }

  override onOpen(): void {
    this.component.load();
    this.modalEl.addClass("pp-wechat-modal", "qp-batch-modal");
    this.setTitle("发布");
    const body = this.contentEl.createDiv({ cls: "pp-wechat-body" });
    const columns = body.createDiv({ cls: "pp-wechat-columns" });
    const left = columns.createDiv({ cls: "pp-external-left" });
    this.renderPhone(columns);
    renderPlatformSwitch(left, "batch", (choice) => this.leave(choice));
    left.createDiv({ cls: "qp-batch-intro", text: "勾选后按顺序逐个写入，某个平台失败不影响其他平台。内容用这篇笔记的默认设置；想改封面、文案或配图，请点上方对应的平台。" });
    const list = left.createDiv({ cls: "qp-batch-list", attr: { role: "group" } });
    setName(list, "要发送的平台");
    const chosen = this.initialChoice();
    for (const { id, label } of CHOICES) if (id !== "batch") this.rows.push(this.renderRow(list, id, label, chosen.has(id)));

    const footer = this.contentEl.createDiv({ cls: "pp-wechat-footer" });
    this.statusEl = footer.createDiv({ cls: "pp-wechat-status" });
    this.statusEl.setAttribute("role", "status");
    this.statusEl.setAttribute("aria-live", "polite");
    const actions = footer.createDiv({ cls: "pp-wechat-actions" });
    this.stopButton = actions.createEl("button", { text: "关闭" });
    this.stopButton.addEventListener("click", () => {
      if (!this.batch) { this.close(); return; }
      this.statusEl.setText("正在停止…");
      this.batch.cancel();
    });
    this.sendButton = actions.createEl("button", { cls: "mod-cta" });
    this.sendButton.addEventListener("click", () => void this.send());
    this.refresh();
  }

  /** The right-hand phone: what this press will do, platform by platform, and how far it has got. */
  private renderPhone(parent: HTMLElement): void {
    const screen = parent.createDiv({ cls: "pp-wechat-phone" }).createDiv({ cls: "pp-wechat-phone-screen" });
    const bar = screen.createDiv({ cls: "pp-wechat-phone-bar", attr: { "aria-hidden": "true" } });
    bar.createSpan({ cls: "pp-wechat-phone-time", text: "9:41" });
    bar.createSpan({ cls: "pp-wechat-phone-island" });
    const icons = bar.createSpan({ cls: "pp-wechat-phone-icons" });
    for (const icon of ["signal", "wifi", "battery-full"]) setIcon(icons.createSpan(), icon);
    const scroll = screen.createDiv({ cls: "pp-wechat-phone-scroll qp-batch-plan" });
    const frontmatter = this.frontmatter;
    scroll.createDiv({ cls: "qp-batch-plan-label", text: "发送清单" });
    scroll.createDiv({ cls: "qp-batch-plan-title", text: typeof frontmatter.title === "string" && frontmatter.title.trim() ? frontmatter.title.trim() : this.file.basename });
    this.planEl = scroll.createEl("ol", { cls: "qp-batch-plan-list" });
    screen.createDiv({ cls: "pp-wechat-phone-home", attr: { "aria-hidden": "true" } });
  }

  private renderPlan(): void {
    this.planEl.empty();
    const rows = this.busy ? this.rows.filter((row) => row.root.dataset.state) : this.picked();
    if (!rows.length) { this.planEl.createEl("li", { cls: "qp-batch-plan-empty", text: "在左边勾选要发送的平台" }); return; }
    for (const row of rows) {
      const item = this.planEl.createEl("li", { cls: "qp-batch-plan-item" });
      const state = this.busy ? row.root.dataset.state as BatchState : null;
      if (state) { item.dataset.state = state; setIcon(item.createSpan({ cls: "qp-batch-icon" }), ICONS[state]); }
      item.createSpan({ cls: "qp-batch-plan-name", text: row.label });
      item.createSpan({ cls: "qp-batch-plan-state", text: state ? { waiting: "排队中", running: "发送中", done: "完成", error: "没成功", cancelled: "已停止" }[state] : row.id === "binance-post" ? "确认后公开" : "存草稿" });
    }
  }

  /** Escape or a click outside must not end a batch that is halfway. */
  override close(): void {
    if (this.busy && !this.forced) { this.statusEl.setText("正在发送，要结束请先点「停止」。"); return; }
    super.close();
  }

  /** The plugin is being switched off: nothing can go on. */
  shutdown(): void { this.forced = true; this.batch?.cancel(); this.close(); }

  override onClose(): void {
    this.component.unload();
    this.cache.clear();
    this.contentEl.empty();
  }

  private leave(choice: PublishChoice): void {
    if (this.busy) return;
    this.close();
    this.plugin.openPublish(this.file, choice);
  }

  /** Last time's choice; the first time, every platform that is signed in, except the one that publishes without a draft. */
  private initialChoice(): Set<string> {
    const saved = this.plugin.settings.external.batchTargets;
    if (saved.length) return new Set(saved);
    return new Set(CHOICES.map(({ id }) => id).filter((id) => id === "wechat" || (id !== "batch" && id !== "binance-post" && savedAccount(this.app, id))));
  }

  private blocker(id: Choice): string {
    const { wechat } = this.plugin.settings;
    if (id === "wechat") return wechat.connections.length || wechat.bridgeUrl ? "" : "还没有连接公众号，请先点上方「公众号」连接";
    if (id === "binance-post") return optionalSecret(this.app, BINANCE_KEY_ID) ? "" : "还没有填 API Key，请到插件设置的「币安广场 API Key」里填";
    return windowAvailable() ? "" : "需要桌面版 Obsidian";
  }

  private describe(id: Choice): string {
    const at = this.frontmatter[id === "wechat" ? "wechat_draft_at" : RECORD_KEYS[id].at];
    const date = typeof at === "string" ? new Date(at) : null;
    const before = date && !Number.isNaN(date.getTime()) ? `上次发送 ${date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : "";
    const account = id === "wechat" || id === "binance-post" ? null : savedAccount(this.app, id);
    const who = id === "wechat" ? "存到草稿箱，已有草稿会更新"
      : id === "binance-post" ? "没有草稿：先给你预览，确认后立刻公开"
      : account ? `已登录${account.name ? `：${account.name}` : ""}` : "未登录，发送时会弹出登录窗口";
    return [who, before].filter(Boolean).join(" · ");
  }

  private renderRow(list: HTMLElement, id: Choice, label: string, checked: boolean): Row {
    const blocked = this.blocker(id);
    const root = list.createDiv({ cls: "qp-batch-row" });
    const main = root.createEl("label", { cls: "qp-batch-main" });
    const box = main.createEl("input", { attr: { type: "checkbox" } });
    box.checked = checked && !blocked;
    const text = main.createDiv({ cls: "qp-batch-text" });
    text.createDiv({ cls: "qp-batch-name", text: label });
    const hint = text.createDiv({ cls: "qp-batch-hint", text: blocked || this.describe(id) });
    const icon = root.createSpan({ cls: "qp-batch-icon", attr: { "aria-hidden": "true" } });
    box.addEventListener("change", () => this.refresh());
    const row: Row = { id, label, title: batchTitle(this.frontmatter, this.file.basename, id), blocked, root, box, hint, icon, titleLine: null };
    if (titleTooLong(row.title, id)) this.renderTitle(row);
    return row;
  }

  /** Only for a platform whose limit the note's title exceeds. */
  private renderTitle(row: Row): void {
    const line = row.titleLine = row.root.createDiv({ cls: "qp-batch-title" });
    const input = line.createEl("input", { attr: { type: "text" } });
    input.value = row.title;
    setName(input, `${row.label}标题`);
    const count = line.createSpan({ cls: "qp-batch-count" });
    const show = () => {
      const over = titleTooLong(row.title, row.id);
      count.setText(`${textLength(row.title)}/${TITLE_LIMIT[row.id]}${over ? " 字，请改短" : " 字"}`);
      count.toggleClass("is-over", over);
    };
    input.addEventListener("input", () => { row.title = input.value.trim(); show(); this.refresh(); });
    show();
  }

  private picked(): Row[] { return this.rows.filter((row) => row.box.checked); }

  private refresh(): void {
    const picked = this.picked();
    const wrong = picked.filter((row) => !row.title || titleTooLong(row.title, row.id));
    for (const row of this.rows) {
      row.box.disabled = this.busy || !!row.blocked;
      row.titleLine?.toggleClass("is-empty", !row.box.checked);
      const input = row.titleLine?.querySelector("input");
      if (input) input.disabled = this.busy;
    }
    this.sendButton.disabled = this.busy || !picked.length || !!wrong.length;
    this.sendButton.setText(this.busy ? "发送中…" : picked.length ? `发送到 ${picked.length} 个平台` : "请先勾选平台");
    this.stopButton.setText(this.busy ? "停止" : "关闭");
    this.stopButton.disabled = this.starting;
    this.renderPlan();
    if (!this.busy) this.statusEl.setText(wrong.length ? `${wrong.map((row) => row.label).join("、")}的标题需要改短` : "");
  }

  private show(id: Choice, state: BatchState, text: string, url?: string): void {
    const row = this.rows.find((item) => item.id === id)!;
    if (row.root.dataset.state !== state) { row.root.dataset.state = state; row.icon.empty(); setIcon(row.icon, ICONS[state]); }
    row.hint.setText(text);
    this.renderPlan();
    if (url && state === "done" && (id === "binance-post" || id === "x")) row.hint.createEl("a", { text: " 打开看看", href: url, attr: { target: "_blank", rel: "noopener noreferrer" } });
  }

  private async send(): Promise<void> {
    if (this.sendButton.disabled) return;
    const titles = new Map(this.picked().map((row) => [row.id, row.title]));
    const ids = [...titles.keys()];
    this.starting = true;
    this.refresh();
    this.statusEl.setText("正在准备…");
    this.plugin.settings.external.batchTargets = ids;
    void this.plugin.saveSettings().catch(() => new Notice("平台选择保存失败"));

    const context: BatchContext = {
      plugin: this.plugin, file: this.file, component: this.component, cache: this.cache,
      confirmPost: (post) => new Promise((resolve) => new BinancePostConfirm(this.app, post, resolve).open()),
    };
    const prepare = (id: Choice, say: (text: string) => void) => prepareTarget(context, id, titles.get(id)!, say);
    // The one question of a batch comes first, so the person can leave once it has been answered.
    let post: Promise<BatchPrepared> | null = null;
    if (titles.has("binance-post")) {
      post = prepare("binance-post", (text) => this.show("binance-post", "running", text));
      await post.catch(() => {});
    }
    const dropPost = () => void post?.then((prepared) => prepared.dispose(), () => {});
    if (this.forced) { dropPost(); return; }

    const drafts: string[] = [];
    let finished = 0;
    this.batch = startBatch(ids, {
      prepare: (id, say) => (id === "binance-post" && post ? post : prepare(id, say)),
      onState: (id, state, text, url) => {
        if (!this.contentEl.isConnected) return;
        this.show(id, state, text, url);
        const row = this.rows.find((item) => item.id === id)!;
        if (state === "running") this.statusEl.setText(`正在发送第 ${finished + 1}/${ids.length} 个：${row.label}`);
        else if (state !== "waiting") finished++;
        if (state !== "done") return;
        // What succeeded is unticked, so pressing again only repeats the rest.
        row.box.checked = false;
        if (id === "x" && url && this.plugin.settings.external.xVia === "chrome") drafts.push(url);
      },
    });
    this.starting = false;
    this.refresh();
    const { done, error, cancelled } = await this.batch.done;
    this.batch = null;
    dropPost();
    const summary = [`${done} 个完成`, error ? `${error} 个没成功` : "", cancelled ? `${cancelled} 个已停止` : ""].filter(Boolean).join("，");
    new Notice(`批量发布结束：${summary}`, 10_000);
    if (!this.contentEl.isConnected) return;
    // X was written out of sight; its draft opens in the browser only now, so it does not cover the windows still at work.
    for (const url of drafts) window.open(url, "_blank");
    this.refresh();
    this.statusEl.setText(`${summary}。${error || cancelled ? "没成功的还勾着，再点一次只会重发这些。" : "请到各平台检查草稿后再发布。"}`);
  }
}
