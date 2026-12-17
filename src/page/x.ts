import { dropFile, report, setFieldValue, writeArticle } from "./rich-editor";
import { fileOf, sleep, Stopped, waitFor, type PageJob, type Picture, type Post, type RunState } from "./types";

const EDITOR = "[contenteditable='true'][role='textbox'].x-article-editor";
const TITLE = "textarea[aria-label='Article Title'], input[aria-label='Article Title'], textarea[placeholder]";
/** The button is plain text in the language of the account. */
const CREATE = ["create", "compose", "write", "撰写", "新建", "创建", "撰寫", "建立", "新規", "作成"];

const visible = (node: HTMLElement) => node.getBoundingClientRect().width > 0;
const SAVE_MS = 6000;
const saving = () => Array.from(document.querySelectorAll<HTMLElement>("span, div")).some((node) => !node.childElementCount && visible(node) && !editor()?.contains(node) && /^(正在保存|正在儲存|保存中|Saving)[.…]*$/i.test(node.textContent?.trim() ?? ""));
const editor = () => document.querySelector<HTMLElement>(EDITOR);

export function createButton(): HTMLElement | null {
  const root = document.querySelector("main") ?? document.body;
  return Array.from(root.querySelectorAll<HTMLElement>("button, a[role='button'], a[role='link']")).filter(visible)
    .find((node) => [node.textContent, node.getAttribute("aria-label")].some((label) => CREATE.includes((label ?? "").trim().toLowerCase()))) ?? null;
}

/** The picture above the title belongs to the first file input in front of the editor. */
function coverInput(): HTMLInputElement | null {
  const body = editor();
  if (!body) return null;
  return Array.from(document.querySelectorAll<HTMLInputElement>("input[type='file']"))
    .find((node) => !body.contains(node) && (node.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) ?? null;
}

function applyButton(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-testid='applyButton']")
    ?? Array.from(document.querySelectorAll<HTMLElement>("[role='dialog'] button")).filter(visible).find((node) => ["apply", "应用", "套用", "適用"].includes(node.textContent?.trim().toLowerCase() ?? "")) ?? null;
}

/**
 * Gets a new article editor on screen. The button lookup is only a shortcut: X renames and moves things,
 * so when it fails the person opens the editor and the run carries on. The editor wait stays under the
 * run's idle limit. writeArticle refuses an editor that already holds text, so an old draft is safe.
 */
export async function openEditor(post: Post, check: () => void, waits = { find: 15_000, open: 20_000, person: 150_000 }): Promise<boolean> {
  const button = await waitFor(createButton, waits.find, check);
  if (button) {
    button.click();
    if (await waitFor(editor, waits.open, check)) return true;
  }
  post({ type: "progress", attention: true, text: "没能自动新建文章。请在弹出的 X 窗口里点一下「撰写」（或新建文章），打开空白编辑器后会自动继续" });
  return !!(await waitFor(editor, waits.person, check));
}

export async function run(job: PageJob, pictures: Map<string, Picture>, post: Post, state: RunState): Promise<void> {
  const say = (text: string) => post({ type: "progress", text });
  const check = () => { if (state.cancel) throw new Stopped("已停止"); };
  try {
    say("正在新建 X 文章草稿…");
    if (!(await openEditor(post, check))) throw new Error("没有等到 X 的文章编辑器。请确认这个账号能写文章（需要 X Premium）");
    await sleep(800);

    const title = document.querySelector<HTMLTextAreaElement | HTMLInputElement>(TITLE);
    if (title && job.title) setFieldValue(title, job.title);
    await writeArticle(job.marked!, pictures, { editor, say, check });

    let note = title ? "" : "标题没能填上，请手动补。";
    const cover = job.cover ? pictures.get(job.cover) : undefined;
    if (cover) {
      say("正在设置封面…");
      const input = coverInput();
      if (input) {
        const outside = () => Array.from(document.querySelectorAll("img")).filter((node) => !editor()?.contains(node)).length;
        const before = outside();
        dropFile(input, fileOf(cover));
        // X may open its crop window; the picture is already 5:2, so its own "apply" keeps it whole.
        let applied = false;
        const placed = await waitFor(() => {
          const apply = applyButton();
          if (apply) { if (!applied) { applied = true; apply.click(); } return false; }
          return applied || outside() > before;
        }, 30_000, check);
        if (!placed) note += "封面没能确认是否设上，请检查。";
      } else note += "没找到封面入口，请手动添加封面。";
    }
    say("正在等待 X 保存草稿…");
    // X sends the body about three seconds after the last change; leaving earlier loses it.
    await sleep(SAVE_MS);
    if (!(await waitFor(() => !saving(), 30_000, check))) note += "X 一直显示正在保存，请检查内容是否完整。";
    check();
    post({ type: "done", summary: { url: location.href }, message: `草稿已写入 X，图片都在原来的位置。${note}检查后再发布。` });
  } catch (error) { report(error, post); }
}
