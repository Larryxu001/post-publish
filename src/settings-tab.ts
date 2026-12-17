import { type App, PluginSettingTab, setIcon, Setting } from "obsidian";
import type PostPublishPlugin from "./main";
import { WechatTransportRouter } from "./transport-router";
import { ConnectionModal } from "./connection-modal";
import { CoverEditor } from "./cover-editor";
import { ThemePicker } from "./theme-picker";
import { resolveWechatTheme } from "./export-html";
import { openPageWindow, windowAvailable } from "./session/page-window";
import { checkAccount, saveAccount, savedAccount } from "./session/accounts";
import { signIn } from "./session/run";
import { TARGET_LABEL, type PublishTargetId } from "./bridge/protocol";
import { renderCardControls } from "./external-card-controls";
import { BINANCE_KEY_ID, BINANCE_KEY_PAGE } from "./binance-post";
import { optionalSecret } from "./secret-storage";
import type { WechatConnection } from "./types";

/** One sign-in serves both kinds of Weibo post. */
const SIGN_IN: { id: PublishTargetId; label?: string; hint: string }[] = [
  { id: "x", hint: "写文章需要 X Premium。" },
  { id: "zhihu", hint: "写进知乎文章草稿。" },
  { id: "xhs", hint: "小红书创作平台，预填图文笔记。" },
  { id: "weibo", label: "微博 / 微博长文", hint: "一次登录，两种微博都能用。" },
  { id: "toutiao", label: "今日头条", hint: "头条号后台，写进文章草稿。" },
  { id: "juejin", hint: "写进掘金 Markdown 草稿。" },
  { id: "substack", hint: "需要先有一个自己的刊物。" },
  { id: "binance", label: "币安广场（文章）", hint: "实验功能。人机验证和登录都需要你自己完成。" },
];

/** Saved sign-ins are looked at once per start of Obsidian. */
let accountsChecked = false;

type Section = "accounts" | "browser" | "style" | "about";

const SECTIONS: { id: Section; label: string }[] = [
  { id: "accounts", label: "公众号" },
  { id: "browser", label: "平台登录" },
  { id: "style", label: "排版与封面" },
  { id: "about", label: "关于" },
];

const EXTERNAL = { target: "_blank", rel: "noopener noreferrer" };

export class PostPublishSettingTab extends PluginSettingTab {
  private section: Section = "accounts";
  private cleanups: (() => void)[] = [];
  private sampleTitle = "把笔记发到每个平台";

  constructor(app: App, private readonly plugin: PostPublishPlugin) { super(app, plugin); }

  override display(): void {
    this.runCleanups();
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("pp-publish-settings");

    const header = containerEl.createDiv({ cls: "qp-header" });
    const identity = header.createDiv({ cls: "qp-identity" });
    setIcon(identity.createSpan({ attr: { "aria-hidden": "true" } }), "send");
    new Setting(identity).setName("Post Publish").setHeading();
    const tabs = header.createDiv({ cls: "qp-tabs", attr: { role: "tablist" } });
    for (const [index, item] of SECTIONS.entries()) {
      const selected = this.section === item.id;
      const button = tabs.createEl("button", { text: item.label, cls: "qp-tab", attr: { type: "button", role: "tab", "aria-selected": String(selected), tabindex: selected ? "0" : "-1" } });
      if (selected) button.addClass("is-active");
      const go = (id: Section) => { this.section = id; this.display(); this.containerEl.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus(); };
      button.addEventListener("click", () => go(item.id));
      button.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        go(SECTIONS[(index + (event.key === "ArrowRight" ? 1 : SECTIONS.length - 1)) % SECTIONS.length]!.id);
      });
    }

    const body = containerEl.createDiv({ cls: "qp-body", attr: { role: "tabpanel" } });
    if (this.section === "accounts") this.renderAccounts(body);
    else if (this.section === "browser") this.renderBrowser(body);
    else if (this.section === "style") this.renderStyle(body);
    else this.renderAbout(body);
  }

  override hide(): void { this.runCleanups(); super.hide(); }

  private runCleanups(): void {
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
  }

  // ---------- shared pieces ----------

  private head(parent: HTMLElement, title: string, hint: string): HTMLElement {
    const head = parent.createDiv({ cls: "qp-head" });
    const text = head.createDiv({ cls: "qp-head-text" });
    new Setting(text).setName(title).setHeading();
    text.createEl("p", { text: hint });
    return head.createDiv({ cls: "qp-head-actions" });
  }

  private button(parent: HTMLElement, label: string, icon: string, primary = false): HTMLButtonElement {
    const button = parent.createEl("button", { cls: primary ? "qp-button is-primary" : "qp-button", attr: { type: "button" } });
    setIcon(button.createSpan({ cls: "qp-button-icon", attr: { "aria-hidden": "true" } }), icon);
    button.createSpan({ text: label });
    return button;
  }

  // ---------- 公众号 ----------

  private renderAccounts(body: HTMLElement): void {
    const wechat = this.plugin.settings.wechat;
    const section = body.createDiv({ cls: "qp-section" });
    const actions = this.head(section, "公众号", "连接后可把笔记发到草稿箱，不会直接群发；不连接也能复制公众号格式。可以连接多个公众号，发布时选择。");
    this.button(actions, "添加公众号", "plus", true).addEventListener("click", () => this.openConnection(null));

    const list = section.createDiv({ cls: "qp-list" });
    if (wechat.connections.length === 0) {
      const empty = list.createDiv({ cls: "qp-empty" });
      setIcon(empty.createSpan({ attr: { "aria-hidden": "true" } }), "newspaper");
      empty.createEl("strong", { text: "还没有连接公众号" });
      empty.createEl("p", { text: "准备好 AppID 和 AppSecret，点「添加公众号」，一分钟内可以完成。" });
      this.button(empty, "添加公众号", "plus").addEventListener("click", () => this.openConnection(null));
    }
    for (const connection of wechat.connections) this.renderAccountRow(list, connection);

    this.renderPublishDefaults(body);
    this.renderBridge(body);
  }

  private renderAccountRow(list: HTMLElement, connection: WechatConnection): void {
    const wechat = this.plugin.settings.wechat;
    const isDefault = wechat.defaultAccountId === connection.id;
    const row = list.createDiv({ cls: "qp-row" });
    const main = row.createEl("button", { cls: "qp-row-main", attr: { type: "button" } });
    setIcon(main.createSpan({ cls: "qp-row-icon", attr: { "aria-hidden": "true" } }), connection.mode === "relay" ? "cloud" : "monitor-smartphone");
    const text = main.createDiv({ cls: "qp-row-text" });
    const name = text.createDiv({ cls: "qp-row-name" });
    name.createSpan({ text: connection.name });
    if (isDefault) name.createSpan({ cls: "qp-badge", text: "默认" });
    const tail = connection.appId ? ` · AppID …${connection.appId.slice(-4)}` : "";
    const hasSecret = Boolean(this.app.secretStorage.getSecret(connection.appSecretId));
    const sub = text.createDiv({ cls: `qp-row-sub${connection.appId && hasSecret ? "" : " is-attention"}` });
    sub.setText(`${connection.mode === "relay" ? "固定 IP 中转" : "当前设备直连"}${tail}${connection.appId && hasSecret ? "" : " · 信息不完整，点开补充"}`);
    setIcon(main.createSpan({ cls: "qp-chevron", attr: { "aria-hidden": "true" } }), "chevron-right");
    main.addEventListener("click", () => this.openConnection(connection));
    if (!isDefault) {
      const make = row.createEl("button", { cls: "qp-row-action", text: "设为默认", attr: { type: "button" } });
      make.addEventListener("click", () => void (async () => { wechat.defaultAccountId = connection.id; await this.plugin.saveSettings(); this.display(); })());
    }
  }

  private openConnection(connection: WechatConnection | null): void {
    this.plugin.showModal(new ConnectionModal(this.app, this.plugin, connection, () => this.display()));
  }

  private renderPublishDefaults(body: HTMLElement): void {
    const wechat = this.plugin.settings.wechat;
    const section = body.createDiv({ cls: "qp-section" });
    this.head(section, "发布", "新笔记的默认值；每篇笔记的属性可以覆盖。");
    const list = section.createDiv({ cls: "qp-list qp-settings" });
    if (wechat.connections.length > 1) {
      new Setting(list).setName("默认公众号").setDesc("打开发布窗口时预选的公众号。")
        .addDropdown((dropdown) => {
          for (const connection of wechat.connections) dropdown.addOption(connection.id, connection.name);
          dropdown.setValue(wechat.connections.some((item) => item.id === wechat.defaultAccountId) ? wechat.defaultAccountId : wechat.connections[0]!.id)
            .onChange(async (value) => { wechat.defaultAccountId = value; await this.plugin.saveSettings(); this.display(); });
        });
    }
    new Setting(list).setName("默认作者").setDesc("笔记属性 author 或 作者 优先。")
      .addText((text) => text.setValue(wechat.author).onChange(async (value) => { wechat.author = value.trim(); await this.plugin.saveSettings(); }));
    new Setting(list).setName("打开留言").addToggle((toggle) => toggle.setValue(wechat.openComment).onChange(async (value) => { wechat.openComment = value; await this.plugin.saveSettings(); }));
    new Setting(list).setName("记录到笔记属性").setDesc("成功后写入 wechat_media_id、wechat_draft_at 和 wechat_account，下次默认更新同一篇草稿。")
      .addToggle((toggle) => toggle.setValue(wechat.recordInNote).onChange(async (value) => { wechat.recordInNote = value; await this.plugin.saveSettings(); }));
  }

  /** The original server-side Bridge keeps working, but is folded away for everyone else. */
  private renderBridge(body: HTMLElement): void {
    const wechat = this.plugin.settings.wechat;
    const details = body.createEl("details", { cls: "qp-advanced" });
    details.open = Boolean(wechat.bridgeUrl);
    details.createEl("summary", { text: "高级：自建 Bridge（已有部署才需要）" });
    const list = details.createDiv({ cls: "qp-list qp-settings" });
    new Setting(list).setName("Bridge 地址").setDesc("例如 https://bridge.example.com；必须是 https。")
      .addText((text) => text.setPlaceholder("https://").setValue(wechat.bridgeUrl).onChange(async (value) => { wechat.bridgeUrl = value.trim(); await this.plugin.saveSettings(); }));
    new Setting(list).setName("访问令牌").setDesc("即 Bridge 的 BRIDGE_TOKEN，保存在 Obsidian SecretStorage，不写入 data.json。")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setValue(this.app.secretStorage.getSecret(wechat.secretId) ?? "");
        text.onChange((value) => this.app.secretStorage.setSecret(wechat.secretId, value.trim()));
      });
    const account = new Setting(list).setName("Bridge 上的默认公众号").setDesc(wechat.defaultAccountId ? `当前：${wechat.defaultAccountId}` : "点「加载」读取 Bridge 的公众号。");
    account.addButton((button) => button.setButtonText("加载").onClick(async () => {
      button.setDisabled(true);
      try {
        const router = new WechatTransportRouter(this.app, wechat);
        const accounts = await router.listAccounts();
        if (accounts.length === 0) throw new Error(router.errors.join("；") || "尚未配置可用公众号");
        if (!accounts.some((item) => item.id === wechat.defaultAccountId)) wechat.defaultAccountId = accounts[0]!.id;
        account.setDesc(`已加载 ${accounts.length} 个公众号。${router.errors.join("；")}`);
        account.controlEl.querySelector("select")?.remove();
        account.addDropdown((dropdown) => {
          for (const item of accounts) dropdown.addOption(item.id, item.name);
          dropdown.setValue(wechat.defaultAccountId).onChange(async (value) => { wechat.defaultAccountId = value; await this.plugin.saveSettings(); });
        });
        await this.plugin.saveSettings();
      } catch (error) { account.setDesc(`连接失败：${error instanceof Error ? error.message : String(error)}`); }
      finally { button.setDisabled(false); }
    }));
  }

  // ---------- 排版与封面 ----------

  private renderStyle(body: HTMLElement): void {
    const wechat = this.plugin.settings.wechat;
    const theme = body.createDiv({ cls: "qp-section" });
    this.head(theme, "排版主题", "新笔记默认使用的样式。在预览里点齿轮可以单独调整某一篇，并可「设为默认」。");
    const themeList = theme.createDiv({ cls: "qp-list qp-settings" });
    const themeSetting = new Setting(themeList).setName("默认主题").setDesc(resolveWechatTheme(wechat.themeId).description);
    const picker = new ThemePicker(themeSetting.controlEl, (themeId) => {
      wechat.themeId = themeId;
      picker.setValue(themeId, wechat.articleStyle.primaryColor);
      themeSetting.setDesc(resolveWechatTheme(themeId).description);
      void this.plugin.saveSettings();
    }, "field");
    picker.setValue(resolveWechatTheme(wechat.themeId).id, wechat.articleStyle.primaryColor);
    this.cleanups.push(() => picker.destroy());

    const cover = body.createDiv({ cls: "qp-section" });
    this.head(cover, "标题封面", "笔记里没有图片时，发布会自动生成这样一张封面。");
    const card = cover.createDiv({ cls: "qp-card" });
    const title = new Setting(card).setName("试试你的标题").setDesc("只用于预览，不会保存。");
    let editor: CoverEditor | null = null;
    title.addText((text) => text.setValue(this.sampleTitle).onChange((value) => { this.sampleTitle = value; editor?.sync(); }));
    editor = new CoverEditor(card, {
      title: () => this.sampleTitle,
      style: () => wechat.cover,
      update: (style) => { wechat.cover = style; void this.plugin.saveSettings(); },
    });
    this.cleanups.push(() => editor?.destroy());
  }

  // ---------- 浏览器平台 ----------

  private renderBrowser(body: HTMLElement): void {
    const external = this.plugin.settings.external;
    const section = body.createDiv({ cls: "qp-section" });
    this.head(section, "平台登录", "在 Obsidian 弹出的窗口里登录一次，以后发布直接使用。登录状态只保存在这台电脑；除了币安短文，插件只写草稿，发布由你来点。");

    const list = section.createDiv({ cls: "qp-list qp-settings" });
    const available = windowAvailable();
    const checks: (() => Promise<void>)[] = [];
    for (const item of SIGN_IN) {
      const row = new Setting(list).setName(item.label ?? TARGET_LABEL[item.id]);
      let busy = false;
      row.addButton((button) => {
        const show = () => {
          const account = available ? savedAccount(this.app, item.id) : null;
          button.setButtonText(account ? "打开" : "登录").setDisabled(!available);
          if (!account) { row.setDesc(available ? item.hint : "需要桌面版 Obsidian，手机上暂不可用。"); return; }
          const text = createFragment();
          const line = text.createSpan({ cls: "qp-signed-in" });
          setIcon(line.createSpan({ attr: { "aria-hidden": "true" } }), "circle-check");
          line.createSpan({ text: account.name ? `已登录 · ${account.name}` : "已登录" });
          row.setDesc(text);
        };
        show();
        button.onClick(async () => {
          busy = true;
          button.setDisabled(true);
          row.setDesc("正在打开…");
          try {
            const name = await signIn(item.id, openPageWindow, (text) => row.setDesc(text));
            if (name !== null) saveAccount(this.app, item.id, name);
            show();
            if (name === null && !savedAccount(this.app, item.id)) row.setDesc("窗口已关闭，没有确认到登录。");
          } catch (error) { row.setDesc(error instanceof Error ? error.message : String(error)); }
          finally { busy = false; button.setDisabled(false); }
        });
        checks.push(async () => {
          if (busy) return;
          const known = savedAccount(this.app, item.id) !== null;
          if (!known) row.setDesc("正在检查是否已登录…");
          const name = await checkAccount(item.id, () => openPageWindow(`Post Publish · ${TARGET_LABEL[item.id]}`, false));
          if (busy) return;
          if (name !== undefined) saveAccount(this.app, item.id, name);
          show();
        });
      });
    }
    if (available && !accountsChecked) {
      accountsChecked = true;
      void (async () => { for (const check of checks) await check(); })();
    }
    const desc = createFragment();
    desc.appendText("发短文用，只保存在本机，不写入同步文件。在");
    desc.createEl("a", { text: "币安创作者中心", href: BINANCE_KEY_PAGE, attr: EXTERNAL });
    desc.appendText("创建。");
    new Setting(list).setName("币安广场 API Key").setDesc(desc).addText((text) => {
      text.inputEl.type = "password";
      text.inputEl.autocomplete = "off";
      text.setValue(optionalSecret(this.app, BINANCE_KEY_ID)).onChange((value) => this.app.secretStorage.setSecret(BINANCE_KEY_ID, value.trim()));
    });
    section.createEl("p", { cls: "qp-hint", text: "发布：打开笔记，点预览顶部的「多平台发布」，在窗口最上面选平台；也可以用命令面板搜「草稿」，或在文件上点右键。" });

    const cards = body.createDiv({ cls: "qp-section" });
    this.head(cards, "小红书图文卡片", "笔记会排成 3:4 卡片再上传。每次发布时也能在窗口里改。");
    const cardList = cards.createDiv({ cls: "qp-list qp-settings" });
    this.cleanups.push(renderCardControls(cardList, external, () => void this.plugin.saveSettings()));
    new Setting(cardList).setName("分页").setDesc("--- 单独成行时总是另起一张。").addDropdown((dropdown) => {
      dropdown.addOption("flow", "按内容自动");
      dropdown.addOption("h2", "每个二级标题一张");
      dropdown.setValue(external.cardPagination).onChange((value) => { external.cardPagination = value === "h2" ? "h2" : "flow"; void this.plugin.saveSettings(); });
    });
  }

  // ---------- 关于 ----------

  private renderAbout(body: HTMLElement): void {
    const about = body.createDiv({ cls: "qp-about" });

    const hero = about.createDiv({ cls: "qp-hero" });
    const release = hero.createDiv({ cls: "qp-release" });
    release.createSpan({ cls: "qp-label", text: "当前版本" });
    release.createSpan({ cls: "qp-version", text: `v${this.plugin.manifest.version}` });
    const actions = hero.createDiv({ cls: "qp-hero-actions" });
    for (const [label, icon, href] of [
      ["项目主页", "book-open", "https://github.com/Larryxu001/post-publish#readme"],
    ] as const) {
      const link = actions.createEl("a", { cls: "qp-action", href, attr: EXTERNAL });
      setIcon(link.createSpan({ attr: { "aria-hidden": "true" } }), icon);
      link.createSpan({ text: label });
    }

    this.plugin.updateNotes.addButton(actions);

    const footer = about.createDiv({ cls: "qp-footer" });
    footer.createEl("p", { text: "只有你主动发送草稿时，正文与图片才会发给你选择的平台或连接。AppSecret 和中转令牌保存在本机 SecretStorage，不写入同步的插件数据。" });
    footer.createEl("p", { text: "Post Publish · 开源软件 · MIT 许可" });
  }
}
