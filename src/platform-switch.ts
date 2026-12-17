import { TARGET_LABEL, type PublishTargetId } from "./bridge/protocol";

export type PublishChoice = "batch" | "wechat" | PublishTargetId;

export const CHOICES: readonly { id: PublishChoice; label: string }[] = [
  { id: "batch", label: "批量发布" },
  { id: "wechat", label: "公众号" },
  { id: "x", label: TARGET_LABEL.x },
  { id: "zhihu", label: TARGET_LABEL.zhihu },
  { id: "xhs", label: TARGET_LABEL.xhs },
  { id: "weibo", label: TARGET_LABEL.weibo },
  { id: "weibo-article", label: TARGET_LABEL["weibo-article"] },
  { id: "toutiao", label: TARGET_LABEL.toutiao },
  { id: "juejin", label: TARGET_LABEL.juejin },
  { id: "substack", label: TARGET_LABEL.substack },
  { id: "binance", label: TARGET_LABEL.binance },
  { id: "binance-post", label: TARGET_LABEL["binance-post"] },
];

/** One row at the top of every publish window: where this note goes. Picking another platform swaps the window. */
export function renderPlatformSwitch(parent: HTMLElement, current: PublishChoice, onPick: (choice: PublishChoice) => void): HTMLElement {
  const row = parent.createDiv({ cls: "pp-platform-switch", attr: { role: "group" } });
  for (const choice of CHOICES) {
    const button = row.createEl("button", { cls: "pp-platform-chip", text: choice.label, attr: { type: "button", "aria-pressed": String(choice.id === current) } });
    if (choice.id === current) button.addClass("is-active");
    else button.addEventListener("click", () => onPick(choice.id));
  }
  return row;
}
