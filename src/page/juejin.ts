// Runs inside Juejin's Markdown editor (juejin.cn/editor/drafts). Juejin saves drafts by itself as the text changes.
import { report, setFieldValue } from "./rich-editor";
import { fileOf, sleep, Stopped, waitFor, type PageJob, type Picture, type Post, type RunState } from "./types";

interface Pos { line: number; ch: number }
interface CodeMirror {
  getValue(): string; setValue(text: string): void; focus(): void;
  posFromIndex(index: number): Pos; setSelection(from: Pos, to: Pos): void; replaceRange(text: string, from: Pos, to: Pos): void;
  getInputField(): HTMLElement;
}

const mirror = () => (document.querySelector(".CodeMirror") as unknown as { CodeMirror?: CodeMirror } | null)?.CodeMirror ?? null;
const title = () => document.querySelector<HTMLInputElement>("input.title-input");
const uploaded = (text: string) => (text.match(/!\[[^\]]*\]\(https?:\/\/[^)]+\)/g) ?? []).length;

function find(cm: CodeMirror, marker: string): { from: Pos; to: Pos } | null {
  const index = cm.getValue().indexOf(marker);
  return index < 0 ? null : { from: cm.posFromIndex(index), to: cm.posFromIndex(index + marker.length) };
}

export async function run(job: PageJob, pictures: Map<string, Picture>, post: Post, state: RunState): Promise<void> {
  const say = (text: string) => post({ type: "progress", text });
  const check = () => { if (state.cancel) throw new Stopped("已停止"); };
  try {
    say("正在等待掘金的编辑器…");
    if (!(await waitFor(() => mirror() && title(), 30_000, check))) throw new Error("没有等到掘金的 Markdown 编辑器，页面可能改版了");
    await sleep(800);
    const cm = mirror()!;
    if (cm.getValue().trim() || title()!.value.trim()) throw new Error("这篇草稿已有内容。为了不覆盖它，已停止写入");
    setFieldValue(title()!, job.title);
    say("正在写入文字…");
    cm.setValue(job.markdown ?? "");
    const images = job.marked?.images ?? [];
    for (const [index, image] of images.entries()) {
      check();
      say(`正在上传图片 ${index + 1}/${images.length}…`);
      const picture = pictures.get(image.source);
      if (!picture) throw new Error(`第 ${index + 1} 张图片没有准备好`);
      const at = find(cm, image.marker);
      if (!at) throw new Error(`找不到第 ${index + 1} 张图片的位置`);
      const before = uploaded(cm.getValue());
      cm.focus();
      cm.setSelection(at.from, at.to);
      const data = new DataTransfer();
      data.items.add(fileOf(picture));
      cm.getInputField().dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      if (!(await waitFor(() => uploaded(cm.getValue()) > before, 60_000, check))) throw new Error(`第 ${index + 1} 张图片上传失败`);
      await sleep(300);
      const left = find(cm, image.marker);
      if (left) cm.replaceRange("", left.from, left.to);
    }
    await waitFor(() => /\/editor\/drafts\/\d+/.test(location.pathname), 10_000, check);
    await sleep(2500);
    post({ type: "done", summary: { url: location.href }, message: "草稿已写入掘金。分类、标签和封面请在点「发布」时选好。" });
  } catch (error) { report(error, post); }
}
