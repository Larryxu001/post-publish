// Runs inside Toutiao's article editor (mp.toutiao.com). Fills in title, text and pictures; Toutiao keeps it as a draft by itself.
import { report, setFieldValue, writeArticle } from "./rich-editor";
import { sleep, Stopped, waitFor, type PageJob, type Picture, type Post, type RunState } from "./types";

const editor = () => document.querySelector<HTMLElement>(".ProseMirror[contenteditable='true']");
const title = () => document.querySelector<HTMLTextAreaElement | HTMLInputElement>("textarea[placeholder*='标题'], input[placeholder*='标题']");
const saved = () => Array.from(document.querySelectorAll<HTMLElement>("span, div")).some((node) => !node.childElementCount && /草稿已保存|已保存/.test(node.textContent ?? ""));

export async function run(job: PageJob, pictures: Map<string, Picture>, post: Post, state: RunState): Promise<void> {
  const say = (text: string) => post({ type: "progress", text });
  const check = () => { if (state.cancel) throw new Stopped("已停止"); };
  try {
    say("正在等待头条的编辑器…");
    if (!(await waitFor(() => editor() && title(), 30_000, check))) throw new Error("没有等到头条的文章编辑器，页面可能改版了");
    await sleep(800);
    const field = title()!;
    if (field.value.trim()) throw new Error("编辑器里已有一篇没写完的文章。为了不覆盖它，已停止写入");
    setFieldValue(field, job.title);
    await writeArticle(job.marked!, pictures, { editor, say, check, placeholder: /^请输入正文/ });
    say("正在等头条保存草稿…");
    const ok = await waitFor(saved, 15_000, check);
    post({ type: "done", summary: { url: location.href }, message: `已写入今日头条。${ok ? "" : "没看到「已保存」提示，请在头条里确认一下草稿。"}封面和发布设置请在头条里选好再发布。` });
  } catch (error) { report(error, post); }
}
