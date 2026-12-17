import { UpdateNotes } from './update-notes';
import { UPDATE_ENTRIES } from './update-notes-release';
import { Menu, type Modal, normalizePath, Notice, Platform, Plugin, TAbstractFile, TFile, addIcon } from "obsidian";
import { DEFAULT_SETTINGS, normalizeSettings } from "./defaults";
import { PostPublishSettingTab } from "./settings-tab";
import type { PostPublishSettings, WechatArticleAppearance } from "./types";
import { WechatPublishModal } from "./publish-modal";
import { BatchPublishModal } from "./batch-modal";
import { ExternalPublishModal } from "./external-publish-modal";
import { TARGET_LABEL, type PublishTargetId } from "./bridge/protocol";
import type { PublishChoice } from "./platform-switch";
import { WechatPreviewView, WECHAT_PREVIEW_VIEW } from "./preview-view";

const PUBLISH_TARGETS = Object.keys(TARGET_LABEL) as PublishTargetId[];

/** The ribbon button: a paper plane on its way out, with speed lines, in a pink-to-blue gradient that reads on light and dark themes alike. Drawn on Obsidian’s 0–100 icon grid in its own line weight. */
const POST_PUBLISH_ICON = `<defs><linearGradient id="post-publish-gradient" x1="10" y1="90" x2="90" y2="10" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#ff5e8a"/><stop offset=".5" stop-color="#8b5cf6"/><stop offset="1" stop-color="#22b8f0"/></linearGradient></defs><g fill="none" stroke="url(#post-publish-gradient)" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"><path d="M90 10L10 44l32 14 14 32z"/><path d="M90 10L42 58"/><path d="M12 76l14-14M24 88l12-12"/></g>`;

export default class PostPublishPlugin extends Plugin {
  updateNotes!: UpdateNotes;
  override settings: PostPublishSettings = normalizeSettings(DEFAULT_SETTINGS);
  private saveQueue: Promise<void> = Promise.resolve();
  private appearanceListeners = new Set<() => void>();
  private modals = new Set<Modal>();

  override async onload(): Promise<void> {
    await this.loadSettings();

    this.registerView(WECHAT_PREVIEW_VIEW, (leaf) => new WechatPreviewView(leaf, this));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      const styles = this.settings.wechat.noteStyles;
      let changed = false;
      for (const path of Object.keys(styles)) {
        if (path !== oldPath && !path.startsWith(`${oldPath}/`)) continue;
        styles[`${file.path}${path.slice(oldPath.length)}`] = styles[path]!;
        delete styles[path];
        changed = true;
      }
      if (changed) void this.saveSettings().catch(() => new Notice("排版设置保存失败，请在预览中重试保存"));
    }));
    this.updateNotes = new UpdateNotes(this, UPDATE_ENTRIES, () => 'zh');
    this.addSettingTab(new PostPublishSettingTab(this.app, this));
    addIcon("post-publish", POST_PUBLISH_ICON);
    this.addRibbonIcon("post-publish", "Post Publish", () => {
      const file = this.app.workspace.getActiveFile();
      if (file?.extension === "md") void this.openWechatPreview(file);
      else new Notice("请先打开一篇 Markdown 笔记");
    });

    this.addCommand({
      id: "publish-batch",
      name: "批量发布当前笔记到多个平台",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (file?.extension !== "md") return false;
        if (!checking) this.openBatchPublish(file);
        return true;
      },
    });
    this.addCommand({
      id: "publish-wechat-draft",
      name: "发布当前笔记到公众号草稿箱",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (file?.extension !== "md") return false;
        if (!checking) this.openWechatPublish(file);
        return true;
      },
    });
    for (const target of PUBLISH_TARGETS) {
      this.addCommand({
        id: `publish-${target}-draft`,
        name: `发布当前笔记到${TARGET_LABEL[target]}${target === "binance-post" ? "" : "草稿"}`,
        checkCallback: (checking) => {
          const file = this.app.workspace.getActiveFile();
          if (file?.extension !== "md") return false;
          if (!checking) this.openExternalPublish(file, target);
          return true;
        },
      });
    }
    this.addCommand({
      id: "preview-wechat-note",
      name: "实时预览当前笔记的公众号排版",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (file?.extension !== "md") return false;
        if (!checking) void this.openWechatPreview(file);
        return true;
      },
    });
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu: Menu, file: TAbstractFile) => {
        if (!(file instanceof TFile) || file.extension !== "md") return;
        menu.addItem((item) => item.setTitle("预览公众号排版").setIcon("smartphone").setSection("action").onClick(() => void this.openWechatPreview(file)));
        menu.addItem((item) => item.setTitle("批量发布到多个平台").setIcon("send").setSection("action").onClick(() => this.openBatchPublish(file)));
        menu.addItem((item) => item.setTitle("发布到公众号草稿箱").setIcon("send").setSection("action").onClick(() => this.openWechatPublish(file)));
        for (const target of PUBLISH_TARGETS) menu.addItem((item) => item.setTitle(`发布到${TARGET_LABEL[target]}${target === "binance-post" ? "" : "草稿"}`).setIcon("send").setSection("action").onClick(() => this.openExternalPublish(file, target)));
      })
    );
  }

  async saveSettings(): Promise<void> {
    const snapshot = JSON.parse(JSON.stringify(this.settings)) as PostPublishSettings;
    for (const listener of this.appearanceListeners) listener();
    const task = this.saveQueue.catch(() => {}).then(() => this.saveData(snapshot));
    this.saveQueue = task;
    await task;
  }

  onAppearanceChange(listener: () => void): () => void {
    this.appearanceListeners.add(listener);
    return () => this.appearanceListeners.delete(listener);
  }

  async saveNoteAppearance(path: string, appearance: WechatArticleAppearance | null): Promise<void> {
    if (appearance) this.settings.wechat.noteStyles[path] = { themeId: appearance.themeId, style: { ...appearance.style } };
    else delete this.settings.wechat.noteStyles[path];
    await this.saveSettings();
  }

  async setDefaultAppearance(appearance: WechatArticleAppearance): Promise<void> {
    this.settings.wechat.themeId = appearance.themeId;
    this.settings.wechat.articleStyle = { ...appearance.style };
    await this.saveSettings();
  }

  /** Opens this plugin's page in Obsidian settings (the host has no documented API for it). */
  openSettings(): void {
    const setting = (this.app as unknown as { setting?: { open(): void; openTabById(id: string): void } }).setting;
    if (!setting) { new Notice("请在 设置 → 第三方插件 → Post Publish 中管理公众号连接"); return; }
    setting.open();
    setting.openTabById(this.manifest.id);
  }

  openWechatPublish(file: TFile): void {
    this.showModal(new WechatPublishModal(this.app, file, this));
  }

  /** Opens the publish window for `choice`; the switch row inside every window calls this to hop between platforms. */
  openPublish(file: TFile, choice: PublishChoice): void {
    if (choice === "batch") this.openBatchPublish(file);
    else if (choice === "wechat") this.openWechatPublish(file);
    else this.openExternalPublish(file, choice);
  }

  openBatchPublish(file: TFile): void {
    this.showModal(new BatchPublishModal(this.app, file, this));
  }

  openExternalPublish(file: TFile, target: PublishTargetId): void {
    this.showModal(new ExternalPublishModal(this.app, file, this, target));
  }

  showModal(modal: Modal): void {
    const close = modal.onClose.bind(modal);
    modal.onClose = () => { this.modals.delete(modal); close(); };
    this.modals.add(modal);
    modal.open();
  }

  override onunload(): void {
    for (const modal of this.modals) if (modal instanceof BatchPublishModal) modal.shutdown(); else modal.close();
    this.modals.clear();
    this.appearanceListeners.clear();
  }

  async openWechatPreview(file: TFile): Promise<void> {
    let leaf = this.app.workspace.getLeavesOfType(WECHAT_PREVIEW_VIEW)[0];
    if (!leaf) {
      leaf = Platform.isDesktopApp ? this.app.workspace.getRightLeaf(false) ?? undefined : this.app.workspace.getLeaf("tab");
      await leaf?.setViewState({ type: WECHAT_PREVIEW_VIEW, active: true });
    }
    if (!leaf) { new Notice("无法打开公众号预览"); return; }
    if (leaf.view instanceof WechatPreviewView) leaf.view.setFile(file);
    await this.app.workspace.revealLeaf(leaf);
  }

  private async loadSettings(): Promise<void> {
    const saved: unknown = await this.loadData();
    this.settings = normalizeSettings(saved ?? null);
  }
}
