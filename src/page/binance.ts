// Opens Binance Square's article editor and fills it. It only ever clicks the「文章」entry, never a button that posts.
import { dropFile, report, setFieldValue, writeArticle } from "./rich-editor";
import { fileOf, sleep, Stopped, waitFor, type PageJob, type Picture, type Post, type RunState } from "./types";

export interface ArticleEditor { title: HTMLElement; editor: HTMLElement }

/**
 * Finds Binance Square's article editor by what a person sees, not by one kind of element: a field that is called, or shows, "title"
 * and the rich-text area below it. The short-post box has no title, so it is never mistaken for it.
 */
export function findArticleEditor(): ArticleEditor | null {
  const roots: (Document | ShadowRoot)[] = [document];
  for (const root of roots) {
    for (const node of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
      if (node.shadowRoot) roots.push(node.shadowRoot);
      if (node.tagName === "IFRAME") { try { const inner = (node as HTMLIFrameElement).contentDocument; if (inner) roots.push(inner); } catch { /* another site's frame */ } }
    }
  }
  const depth = (a: HTMLElement, b: HTMLElement) => {
    let shared: HTMLElement | null = a;
    while (shared && !shared.contains(b)) shared = shared.parentElement;
    let levels = 0;
    for (; shared; shared = shared.parentElement) levels++;
    return levels;
  };
  for (const root of roots) {
    const seen = (node: HTMLElement) => { const box = node.getBoundingClientRect(); return box.width > 60 && box.height > 0; };
    const editable = Array.from(root.querySelectorAll<HTMLElement>("[contenteditable]")).filter((node) => node.getAttribute("contenteditable") !== "false" && seen(node) && !node.parentElement?.closest("[contenteditable]:not([contenteditable='false'])"));
    const fields = Array.from(root.querySelectorAll<HTMLElement>("input, textarea")).filter((node) => seen(node) && !/^(file|checkbox|radio|hidden|button|submit|search)$/i.test(node.getAttribute("type") ?? "")).concat(editable);
    const named = (node: HTMLElement) => ["placeholder", "aria-label", "aria-placeholder", "data-placeholder"].some((name) => /标题|標題|\btitle\b/i.test(node.getAttribute(name) ?? ""))
      || Array.from(node.querySelectorAll("[data-placeholder]")).some((inner) => /标题|標題|\btitle\b/i.test(inner.getAttribute("data-placeholder") ?? ""));
    let title = fields.find(named);
    if (!title) {
      // The hint can also be plain text lying over the field.
      const hints = Array.from(root.querySelectorAll<HTMLElement>("div, span, p, label, h1, h2")).filter((node) => node.children.length === 0 && /^.{0,6}(标题|標題)$|^(add|enter)?\s*(a\s+)?title$/i.test((node.textContent ?? "").trim()) && seen(node));
      for (const hint of hints) {
        const at = hint.getBoundingClientRect();
        const middle = at.top + at.height / 2;
        title = fields.find((node) => { const box = node.getBoundingClientRect(); return box.top <= middle && box.bottom >= middle && box.left <= at.right && box.right >= at.left; });
        if (title) break;
      }
    }
    if (!title) continue;
    const found = title;
    const top = found.getBoundingClientRect().top;
    // The feed behind the article editor keeps its own short-post box; the right one shares the closest parent with the title.
    const editor = editable.filter((node) => node !== found && node.getBoundingClientRect().top >= top).sort((a, b) => depth(found, b) - depth(found, a))[0];
    if (editor) return { title: found, editor };
  }
  return null;
}

const PLACEHOLDER = /^(分享您的洞见|分享您的洞見|share your (thoughts|insights?)\b.{0,20})$/i;
const visible = (node: Element) => { const box = node.getBoundingClientRect(); return box.width > 0 && box.height > 0; };
const isField = (node: HTMLElement): node is HTMLInputElement | HTMLTextAreaElement => node.tagName === "INPUT" || node.tagName === "TEXTAREA";
const titleText = (node: HTMLElement) => { const text = (isField(node) ? node.value : node.textContent ?? "").trim(); return /^.{0,6}(标题|標題)$|^(add |enter )?title$/i.test(text) && !isField(node) ? "" : text; };

const says = (node: Element, words: RegExp) => words.test((node.textContent ?? "").trim());
const POST = /^(发文|發文|post)$/i;
const typing = (node: Element) => !!node.querySelector("[contenteditable]:not([contenteditable='false']), textarea");

/** The「文章」entry of a short-post box: on the same line as, and left of, its「发文」button, or close to a text box. */
export function articleEntry(): HTMLElement | null {
  const labels = Array.from(document.querySelectorAll<HTMLElement>("button, a, div, span, p")).filter((node) => says(node, /^(文章|article)$/i) && visible(node) && !node.closest("a.nav-item"));
  const innermost = labels.filter((node) => !labels.some((other) => other !== node && node.contains(other))).reverse();
  const buttons = Array.from(document.querySelectorAll<HTMLElement>("button")).filter((node) => says(node, POST) && visible(node)).map((node) => node.getBoundingClientRect());
  const beside = innermost.find((node) => {
    const box = node.getBoundingClientRect();
    return buttons.some((button) => Math.abs((button.top + button.bottom) / 2 - (box.top + box.bottom) / 2) < 24 && button.left > box.left && button.left - box.left < 600);
  });
  return beside ?? innermost.find((node) => {
    let parent = node.parentElement;
    for (let i = 0; parent && i < 7; i++, parent = parent.parentElement) if (typing(parent)) return true;
    return false;
  }) ?? null;
}

/** The「发文」in the side menu, which only opens a post box. The one that posts sits in a box with a text field and is never returned. */
export function composerOpener(): HTMLElement | null {
  return Array.from(document.querySelectorAll<HTMLElement>("button")).filter((node) => says(node, POST) && visible(node)).find((node) => {
    for (let parent = node.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      if (typing(parent)) return false;
      if (parent.querySelector("a.nav-item")) return true;
    }
    return false;
  }) ?? null;
}

/** Which input elements the page has, without anything written in them: enough to see why the editor was not recognised. */
function outline(): string {
  return Array.from(document.querySelectorAll("input, textarea, [contenteditable], iframe")).filter(visible).slice(0, 8)
    .map((node) => `${node.tagName.toLowerCase()}${["contenteditable", "placeholder", "data-placeholder", "aria-label", "role"].map((name) => node.getAttribute(name) ? `[${name}=${node.getAttribute(name)!.slice(0, 20)}]` : "").join("")}`).join(" ");
}

export async function openArticle(say: (text: string, attention?: boolean) => void, check: () => void, limits = { entry: 40_000, open: 5000, person: 110_000 }): Promise<void> {
  if (findArticleEditor()) return;
  say("正在打开币安的「文章」编辑器…");
  // The page shows its buttons before they work, so an early click can be lost: keep trying until the editor is there.
  const until = Date.now() + limits.entry;
  let opened = false;
  do {
    const entry = articleEntry();
    if (entry) entry.click();
    else if (!opened) { const opener = composerOpener(); if (opener) { opened = true; opener.click(); } }
    if (await waitFor(findArticleEditor, entry ? limits.open : 1500, check)) return;
  } while (Date.now() < until);
  say(`没能自动打开「文章」编辑器，请在窗口里点一下「文章」，打开后会自动填入。如果已经打开却没反应，请把这行发给开发者：${outline()}`, true);
  // Shorter than the time after which a silent page counts as stuck.
  if (!(await waitFor(findArticleEditor, limits.person, check, 1000))) throw new Error(`没认出币安的文章编辑器。页面里有：${outline()}`);
}

let known: ArticleEditor | null = null;
/** Once found, the same fields are kept: a filled title may no longer show the hint it was recognised by. */
function current(): ArticleEditor | null {
  if (!known?.title.isConnected || !known.editor.isConnected) known = findArticleEditor();
  return known;
}

function setTitle(value: string): void {
  const title = current()?.title;
  if (!title) return;
  if (isField(title)) { setFieldValue(title, value); return; }
  title.focus();
  const range = document.createRange();
  range.selectNodeContents(title);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  document.execCommand("insertText", false, value);
}

/** The cover box: the nearest parent of「上传封面」with a file input of its own, not the one of the text's picture button. */
export function coverInput(): HTMLInputElement | null {
  const found = current();
  if (!found) return null;
  const root = found.title.getRootNode() as Document | ShadowRoot;
  const labels = Array.from(root.querySelectorAll<HTMLElement>("div, span, p, label, button")).filter((node) => node.children.length === 0 && /封面|\bcover\b/i.test(node.textContent ?? "") && visible(node));
  for (const label of labels) {
    for (let parent = label.parentElement; parent && !parent.contains(found.title) && !parent.contains(found.editor); parent = parent.parentElement) {
      const input = parent.querySelector<HTMLInputElement>("input[type='file']");
      if (input) return input;
    }
  }
  return null;
}

async function setCover(file: File, check: () => void): Promise<boolean> {
  const input = coverInput();
  if (!input) return false;
  const pictures = () => Array.from(document.querySelectorAll("img")).filter(visible).length + document.querySelectorAll("[style*='background-image']").length;
  const before = pictures();
  dropFile(input, file);
  return !!(await waitFor(() => pictures() > before, 30_000, check));
}

/** What Binance says next to「保存失败」, such as "[20027]Unsupported link."; null when the draft is saved. */
export function saveFailure(): string | null {
  const label = Array.from(document.querySelectorAll<HTMLElement>("div, span, p")).find((node) => node.children.length === 0 && /保存失败|儲存失敗|failed to save|save failed/i.test(node.textContent ?? "") && visible(node));
  if (!label) return null;
  for (let parent: HTMLElement | null = label, i = 0; parent && i < 4; parent = parent.parentElement, i++) {
    const reason = /\[\d{4,}\][^\n\[]{0,80}/.exec(parent.textContent ?? "");
    if (reason) return reason[0].trim();
  }
  return "";
}

export async function run(job: PageJob, pictures: Map<string, Picture>, post: Post, state: RunState): Promise<void> {
  const say = (text: string, attention?: boolean) => post({ type: "progress", text, attention });
  const check = () => { if (state.cancel) throw new Stopped("已停止"); };
  try {
    await openArticle(say, check);
    await sleep(800);
    known = null;
    const found = current();
    if (!found) throw new Error("币安的文章编辑器中途关闭了");
    if (titleText(found.title)) throw new Error("编辑器里已经有标题。为了不覆盖它，已停止写入");
    // Title first: Binance saves the draft by itself while the pictures go in.
    setTitle(job.title);
    await sleep(500);
    await writeArticle(job.marked!, pictures, { editor: () => current()?.editor ?? null, say, check, placeholder: PLACEHOLDER, removeMarker: true });
    const notes: string[] = [];
    const title = current()?.title;
    if (!title || titleText(title) !== job.title.trim()) notes.push("标题没能确认是否写入，请检查。");
    const cover = job.cover ? pictures.get(job.cover) : undefined;
    if (cover) {
      say("正在上传封面…");
      if (!(await setCover(fileOf(cover), check))) notes.push("封面没能确认是否传上，请在窗口里检查或手动添加。");
    }
    say("正在等币安保存…");
    await sleep(3000);
    await waitFor(() => saveFailure() === null, 15_000, check);
    const failure = saveFailure();
    if (failure !== null) notes.push(`币安显示「保存失败」${failure ? `，原因：${failure}` : "，点右上角「预览」可以看到原因"}。草稿没存上，先别关窗口。`);
    if (job.unlinked) notes.push(`币安不支持站外链接，${job.unlinked} 个链接已改成纯文字。`);
    post({ type: "done", summary: { url: location.href }, message: `已填入币安广场的文章编辑器，还没有发布。${notes.join("")}检查后由你自己点「发布」，在那之前先别关窗口。` });
  } catch (error) { report(error, post); }
}
