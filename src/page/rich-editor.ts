import { fileOf, sleep, Stopped, waitFor, type PageJob, type Picture } from "./types";

/** Pastes into a rich-text editor the way a person would: the editor's own paste handler does the work, uploads included. */
function paste(editor: HTMLElement, fill: (data: DataTransfer) => void): void {
  const data = new DataTransfer();
  fill(data);
  editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}

/** Innermost block whose whole text is the marker. */
function findMarker(editor: HTMLElement, marker: string): HTMLElement | null {
  const matches = Array.from(editor.querySelectorAll<HTMLElement>("p, div, h1, h2, h3, li")).filter((node) => node.textContent?.trim() === marker);
  return matches[matches.length - 1] ?? null;
}

const pictureCount = (editor: HTMLElement) => editor.querySelectorAll("img").length;

function select(node: HTMLElement): void {
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

export interface RichEditorOptions {
  /** Looked up again each time: editors replace their root element while loading. */
  editor: () => HTMLElement | null;
  say: (text: string) => void;
  check: () => void;
  /** A hint some editors keep as real text while they are empty. */
  placeholder?: RegExp;
  /** The editor puts a picture beside the marker instead of in its place, so the marker is removed afterwards. */
  removeMarker?: boolean;
}

/** Text first, with a marker paragraph per picture; then every marker is selected and replaced by pasting its picture. */
export async function writeArticle(marked: NonNullable<PageJob["marked"]>, pictures: ReadonlyMap<string, Picture>, options: RichEditorOptions): Promise<void> {
  const { say, check } = options;
  const editor = () => { const found = options.editor(); if (!found) throw new Error("编辑器中途关闭了"); return found; };
  const written = () => { const text = editor().textContent?.trim() ?? ""; return options.placeholder?.test(text) ? "" : text; };
  if (written() || pictureCount(editor())) throw new Error("这篇文章已有内容。为了不覆盖它，已停止写入");
  const files = marked.images.map((image, index) => {
    const picture = pictures.get(image.source);
    if (!picture) throw new Error(`第 ${index + 1} 张图片没有准备好`);
    return { marker: image.marker, file: fileOf(picture) };
  });

  say("正在写入文字…");
  editor().focus();
  await sleep(300);
  paste(editor(), (data) => { data.setData("text/html", marked.html); data.setData("text/plain", marked.text); });
  const last = files[files.length - 1];
  const arrived = await waitFor(() => (last ? findMarker(editor(), last.marker) : !marked.text.trim() || written()), 15_000, check);
  if (!arrived) throw new Error("文字没有写进编辑器，平台页面可能改版了");
  await sleep(500);

  for (const [index, { marker, file }] of files.entries()) {
    check();
    say(`正在上传图片 ${index + 1}/${files.length}…`);
    const node = findMarker(editor(), marker);
    if (!node) throw new Error(`找不到第 ${index + 1} 张图片的位置`);
    const before = pictureCount(editor());
    node.scrollIntoView({ block: "center" });
    select(node);
    await sleep(400);
    paste(editor(), (data) => { data.items.add(file); });
    if (options.removeMarker) {
      if (!(await waitFor(() => pictureCount(editor()) > before, 60_000, check))) throw new Error(`第 ${index + 1} 张图片上传失败`);
      await sleep(600);
      for (let attempt = 0; attempt < 3; attempt++) {
        const left = findMarker(editor(), marker);
        if (!left) break;
        editor().focus();
        select(left);
        await sleep(300);
        document.execCommand("delete");
        await sleep(300);
      }
      if (pictureCount(editor()) <= before) throw new Error(`第 ${index + 1} 张图片没有留在文章里`);
      if (editor().textContent?.includes(marker)) throw new Error(`第 ${index + 1} 张图片已插入，但占位文字 ${marker} 没能去掉`);
      await sleep(800);
      continue;
    }
    const placed = await waitFor(() => !editor().textContent?.includes(marker) && pictureCount(editor()) > before, 60_000, check);
    if (!placed) throw new Error(`第 ${index + 1} 张图片上传失败`);
    await sleep(1200);
  }
}

export function setFieldValue(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new Event("change", { bubbles: true }));
}

export function dropFile(input: HTMLInputElement, file: File): void {
  const data = new DataTransfer();
  data.items.add(file);
  input.files = data.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

export function report(error: unknown, post: (message: unknown) => void): void {
  if (error instanceof Stopped) post({ type: "cancelled" });
  else post({ type: "error", error: error instanceof Error ? error.message : String(error) });
}
