import { type App, Modal } from "obsidian";
import { ZoomModal } from "./zoom-modal";

/** The last look before a post goes public: the exact text and pictures. Closing it in any other way than the button sends nothing. */
export class BinancePostConfirm extends Modal {
  private confirmed = false;

  constructor(app: App, private readonly post: { text: string; images: string[] }, private readonly answer: (confirmed: boolean) => void) { super(app); }

  override onOpen(): void {
    this.setTitle("确认发布到币安广场");
    const { contentEl } = this;
    contentEl.createEl("p", { text: "确认后会立刻公开，没有草稿。插件不能撤回，要删除得去币安。" });
    const box = contentEl.createDiv({ cls: "pp-weibo-post qp-post-confirm" });
    if (this.post.text) box.createDiv({ cls: "pp-weibo-post-text", text: this.post.text });
    if (this.post.images.length) {
      const grid = box.createDiv({ cls: "pp-weibo-post-grid" });
      for (const [index, src] of this.post.images.entries()) {
        const img = grid.createEl("img", { cls: "qp-zoomable", attr: { src, alt: "", title: "点击放大" } });
        img.addEventListener("click", () => new ZoomModal(this.app, this.post.images.map((item) => ({ src: item })), index).open());
      }
    }
    const row = contentEl.createDiv({ cls: "modal-button-container" });
    const back = row.createEl("button", { text: "返回修改" });
    back.addEventListener("click", () => this.close());
    row.createEl("button", { text: "确认发布", cls: "mod-cta" }).addEventListener("click", () => { this.confirmed = true; this.close(); });
    back.focus();
  }

  override onClose(): void { this.contentEl.empty(); this.answer(this.confirmed); }
}
