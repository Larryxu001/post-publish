import { type App, Modal, setIcon } from "obsidian";

/** A picture's address, or a card made in the page (drawn at its own size, then fitted). */
export type ZoomItem = { src: string } | { card: HTMLElement; width: number; height: number };

/** One picture at a time, as large as the window allows; arrows or ← → move between them, Esc closes. */
export class ZoomModal extends Modal {
  constructor(app: App, private readonly items: readonly ZoomItem[], private index = 0) { super(app); }

  private readonly onKey = (event: KeyboardEvent) => {
    if (event.key === "ArrowLeft") { event.preventDefault(); this.step(-1); }
    else if (event.key === "ArrowRight") { event.preventDefault(); this.step(1); }
  };

  override onOpen(): void {
    this.modalEl.addClass("qp-zoom-modal");
    this.modalEl.ownerDocument.addEventListener("keydown", this.onKey);
    this.show();
  }

  override onClose(): void {
    this.modalEl.ownerDocument.removeEventListener("keydown", this.onKey);
    this.contentEl.empty();
  }

  private step(by: number): void {
    if (this.items.length < 2) return;
    this.index = (this.index + by + this.items.length) % this.items.length;
    this.show();
  }

  private show(): void {
    const { contentEl } = this;
    contentEl.empty();
    const item = this.items[this.index];
    if (!item) return;
    const stage = contentEl.createDiv({ cls: "qp-zoom-stage" });
    if ("src" in item) stage.createEl("img", { attr: { src: item.src, alt: `第 ${this.index + 1} 张` } });
    else {
      const view = this.modalEl.ownerDocument.defaultView ?? window;
      const scale = Math.min(1, (view.innerWidth * 0.9) / item.width, (view.innerHeight * 0.82) / item.height);
      const box = stage.createDiv({ cls: "qp-zoom-card" });
      box.setCssProps({ width: `${item.width * scale}px`, height: `${item.height * scale}px` });
      const inner = box.createDiv({ cls: "qp-zoom-card-inner" });
      inner.setCssProps({ "--qp-zoom": String(scale), width: `${item.width}px` });
      inner.append(item.card.cloneNode(true));
    }
    if (this.items.length < 2) return;
    const bar = contentEl.createDiv({ cls: "qp-zoom-bar" });
    const arrow = (icon: string, label: string, by: number) => {
      const button = bar.createEl("button", { cls: "qp-zoom-arrow", attr: { type: "button", "aria-label": label } });
      setIcon(button, icon);
      button.addEventListener("click", () => this.step(by));
    };
    arrow("chevron-left", "上一张", -1);
    bar.createSpan({ cls: "qp-zoom-count", text: `${this.index + 1} / ${this.items.length}` });
    arrow("chevron-right", "下一张", 1);
  }
}
