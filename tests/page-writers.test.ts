// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markedArticle, substackDoc } from "../src/external/article-blocks";
import { articleEntry, composerOpener, coverInput, findArticleEditor, run as binance, saveFailure } from "../src/page/binance";
import { writeArticle } from "../src/page/rich-editor";
import { run as substack } from "../src/page/substack";
import { draftFromEditor, run as zhihu } from "../src/page/zhihu";
import type { PageJob, PageMessage, Picture } from "../src/page/types";
import { createButton, openEditor } from "../src/page/x";

const picture = (fileName: string): Picture => ({ base64: btoa("x"), mime: "image/png", fileName, bytes: 1 });
const pictures = new Map([["qp-asset://a", picture("a.png")], ["qp-asset://b", picture("b.png")]]);
const wide = { width: 600, height: 40, top: 0, left: 0, right: 600, bottom: 40, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;

beforeEach(() => { vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(wide); HTMLElement.prototype.scrollIntoView = () => {}; });
afterEach(() => { vi.restoreAllMocks(); document.body.innerHTML = ""; });

/** Stands in for Lexical: HTML pastes insert, a pasted file replaces the selected block. */
function editorThatPastes(): HTMLElement {
  document.body.innerHTML = '<div id="e" contenteditable="true"></div>';
  const editor = document.querySelector<HTMLElement>("#e")!;
  editor.addEventListener("paste", (event) => {
    const data = (event as ClipboardEvent).clipboardData!;
    const file = Array.from(data.files)[0] ?? Array.from(data.items).find((item) => item.kind === "file")?.getAsFile();
    if (!file) { editor.innerHTML = data.getData("text/html"); return; }
    const node = window.getSelection()!.getRangeAt(0).startContainer;
    const block = (node.nodeType === 1 ? node as Element : node.parentElement!).closest("p")!;
    const image = document.createElement("img");
    image.alt = file.name;
    block.replaceWith(image);
  });
  return editor;
}

describe("rich editor writer", () => {
  it("puts every picture exactly where its marker was", async () => {
    const editor = editorThatPastes();
    const marked = markedArticle('<p>一</p><p><img src="qp-asset://a"></p><p>二</p><p><img src="qp-asset://b"></p><p>三</p>');
    await writeArticle(marked, pictures, { editor: () => editor, say: () => {}, check: () => {} });
    expect(Array.from(editor.children).map((node) => node.getAttribute("alt") ?? node.textContent)).toEqual(["一", "a.png", "二", "b.png", "三"]);
  }, 20_000);

  it("never writes over existing content", async () => {
    const editor = editorThatPastes();
    editor.innerHTML = "<p>旧稿</p>";
    await expect(writeArticle(markedArticle("<p>新</p>"), pictures, { editor: () => editor, say: () => {}, check: () => {} })).rejects.toThrow("已有内容");
    expect(editor.textContent).toBe("旧稿");
  });
});

describe("finding the editors", () => {
  it("recognises X's text-only button in Chinese", () => {
    document.body.innerHTML = "<main><button>草稿</button><button><span>撰写</span></button></main>";
    expect(createButton()?.textContent).toBe("撰写");
  });
  it("asks the person to open the editor when X's button is not recognised", async () => {
    document.body.innerHTML = "<main><button>换了个名字</button></main>";
    const messages: { attention?: boolean }[] = [];
    const opened = openEditor((message) => {
      messages.push(message as { attention?: boolean });
      document.body.innerHTML = '<div contenteditable="true" role="textbox" class="x-article-editor"></div>';
    }, () => {}, { find: 10, open: 10, person: 1000 });
    expect(await opened).toBe(true);
    expect(messages[0]?.attention).toBe(true);
  });
  it("does not mistake Binance's short-post box for the article editor", () => {
    document.body.innerHTML = '<input placeholder="搜索"><div contenteditable="true"></div>';
    expect(findArticleEditor()).toBeNull();
    document.body.innerHTML = '<textarea placeholder="请输入标题"></textarea><div contenteditable="true"></div>';
    expect(findArticleEditor()?.editor).toBeTruthy();
  });
});

describe("binance writer", () => {
  // Every element sits below the one before it, as on the real page.
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const hint = this.tagName === "SPAN" && /标题/.test(this.textContent ?? "") ? this.nextElementSibling ?? this : this;
      const top = Array.from(document.querySelectorAll("*")).indexOf(hint) * 50;
      return { ...wide, top, y: top, bottom: top + 40 };
    });
  });
  const feed = '<section><div id="short" contenteditable="true"></div><button>发文</button><div id="entry"><svg></svg><span>文章</span></div></section>';
  const overlay = (title: string) => `<main><div id="cover"><span>上传封面</span><input id="cover-file" type="file"></div>${title}<div id="long" contenteditable="true"></div><input type="file"></main>`;
  const titles = { textarea: '<textarea placeholder="添加标题"></textarea>', "a rich-text title": '<div contenteditable="true" data-placeholder="添加标题"></div>', "a title whose hint is plain text": '<div><span>添加标题</span><div contenteditable="plaintext-only"></div></div>' };
  for (const [name, title] of Object.entries(titles)) it(`finds the article and not the short post behind it: ${name}`, () => {
    document.body.innerHTML = feed;
    expect(findArticleEditor()).toBeNull();
    document.body.innerHTML = feed + overlay(title);
    expect(findArticleEditor()?.editor.id).toBe("long");
    expect(coverInput()?.id).toBe("cover-file");
  });

  it("reads Binance's own reason for a failed save", () => {
    expect(saveFailure()).toBeNull();
    document.body.innerHTML = "<header><div><span>11:54 保存失败</span></div><span>[20027]Unsupported link.</span></header>";
    expect(saveFailure()).toBe("[20027]Unsupported link.");
  });

  it("opens a post box only from the side menu, never with the button that posts", () => {
    document.body.innerHTML = feed;
    expect(composerOpener()).toBeNull();
    document.body.innerHTML = `<aside><a class="nav-item" href="/x">发现</a><button id="menu">发文</button></aside>${feed}`;
    expect(composerOpener()?.id).toBe("menu");
  });

  it("opens the article editor, fills everything and never presses a button that posts", async () => {
    document.body.innerHTML = feed;
    expect(articleEntry()?.textContent).toBe("文章");
    const clicks: string[] = [];
    document.body.addEventListener("click", (event) => clicks.push((event.target as HTMLElement).textContent ?? ""));
    let early = true;
    document.querySelector("#entry")!.addEventListener("click", () => {
      if (early) { early = false; return; } // the page was not listening yet
      document.body.insertAdjacentHTML("beforeend", overlay(titles.textarea));
      const long = document.querySelector<HTMLElement>("#long")!;
      long.addEventListener("paste", (event) => {
        const data = (event as ClipboardEvent).clipboardData!;
        if (data.getData("text/html")) { long.innerHTML = data.getData("text/html"); return; }
        const node = window.getSelection()!.getRangeAt(0).startContainer;
        // As on Binance: the picture lands above the marker, which stays.
        (node.nodeType === 1 ? node as Element : node.parentElement!).closest("p")!.before(document.createElement("img"));
      });
      document.execCommand = ((command: string) => { if (command === "delete") window.getSelection()!.getRangeAt(0).deleteContents(); return true; }) as typeof document.execCommand;
      document.querySelector("#cover-file")!.addEventListener("change", () => document.querySelector("#cover")!.append(document.createElement("img")));
    });
    const job: PageJob = { target: "binance", title: "标题", summary: "", html: "", cover: "qp-asset://b", text: "", topics: [], cards: [], images: [], marked: markedArticle('<p>文</p><p><img src="qp-asset://a"></p>') };
    const messages: PageMessage[] = [];
    await binance(job, pictures, (message) => messages.push(message as PageMessage), { cancel: false });
    const last = messages.at(-1) as { type: string; message?: string };
    expect(last).toMatchObject({ type: "done", message: expect.stringContaining("已填入") });
    expect(last.message).not.toContain("没能确认");
    expect(document.querySelector("textarea")!.value).toBe("标题");
    expect(document.querySelector("#long")!.querySelectorAll("img").length).toBe(1);
    expect(document.querySelector("#short")!.textContent).toBe("");
    expect(document.querySelector("#long")!.textContent).not.toContain("QPIMG");
    expect(clicks).toEqual(["文章", "文章"]);
  }, 20_000);
});

describe("substack writer", () => {
  it("uploads once per picture and creates one draft with their addresses", async () => {
    vi.stubGlobal("Image", class { onload?: () => void; naturalWidth = 800; naturalHeight = 600; set src(_: string) { queueMicrotask(() => this.onload?.()); } });
    const calls: { path: string; method: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      calls.push({ path, method: init.method!, body: String(init.body ?? "") });
      const value = path.endsWith("/self") ? { id: 7 } : path.endsWith("/image") ? { url: `https://cdn/${calls.length}.png` } : path.endsWith("/drafts") ? { id: 42 } : JSON.parse(String(init.body));
      return { ok: true, status: 200, json: async () => value, text: async () => "" };
    });
    const built = substackDoc('<p>文</p><p><img src="qp-asset://a"></p>');
    const job: PageJob = { target: "substack", title: "标题", summary: "摘要", html: "", cover: "qp-asset://b", text: "", topics: [], cards: [], images: built.images, doc: built.doc };
    const messages: PageMessage[] = [];
    await substack(job, pictures, (message) => messages.push(message as PageMessage), { cancel: false });
    vi.unstubAllGlobals();
    expect(messages.at(-1)).toMatchObject({ type: "done", summary: { remoteId: "42" } });
    const draft = JSON.parse(calls.find((call) => call.path.endsWith("/drafts"))!.body) as Record<string, unknown>;
    expect(draft).toMatchObject({ draft_title: "标题", draft_subtitle: "摘要", draft_bylines: [{ id: 7, is_guest: false }] });
    expect(String(draft.draft_body)).toContain("https://cdn/2.png");
    expect(String(draft.draft_body)).not.toContain("qp-asset");
    expect(calls.some((call) => /publish/.test(call.path))).toBe(false);
  });
});

describe("zhihu writer", () => {
  const job: PageJob = { target: "zhihu", title: "标题", summary: "", html: "<p>正文</p>", cover: "", text: "", topics: [], cards: [], images: [] };
  const refused = JSON.stringify({ error: { message: "没有对应的权限", code: 403 } });
  const serve = () => {
    const calls: { url: string; method: string; body: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method ?? "GET", body: String(init.body ?? "") });
      const denied = url.endsWith("/articles/drafts");
      return { ok: !denied, status: denied ? 403 : 200, json: async () => ({ id: "me" }), text: async () => (denied ? refused : "") };
    });
    return calls;
  };
  const writePage = (onTitle: (field: HTMLTextAreaElement) => void) => {
    window.history.replaceState(null, "", "/write");
    document.body.innerHTML = '<textarea placeholder="请输入标题（最多 100 个字）"></textarea><footer></footer>';
    const field = document.querySelector("textarea")!;
    field.addEventListener("input", () => onTitle(field));
  };
  afterEach(() => { vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

  it("lets Zhihu's own editor make the draft when the direct request is refused, then fills that draft", async () => {
    const calls = serve();
    let typed = "";
    writePage((field) => { typed = field.value; window.history.replaceState(null, "", "/p/123/edit"); });
    const messages: PageMessage[] = [];
    await zhihu(job, pictures, (message) => messages.push(message as PageMessage), { cancel: false });
    expect(typed).toBe("标题");
    expect(messages.at(-1)).toMatchObject({ type: "done", summary: { remoteId: "123" } });
    expect(calls.find((call) => call.method === "PATCH")).toMatchObject({ url: "https://zhuanlan.zhihu.com/api/articles/123/draft", body: expect.stringContaining("正文") });
  });

  it("says in plain Chinese that the account is limited when the editor cannot save either", async () => {
    serve();
    writePage(() => { document.querySelector("footer")!.textContent = "尝试保存时发生错误：没有对应的权限"; });
    const messages: PageMessage[] = [];
    await zhihu(job, pictures, (message) => messages.push(message as PageMessage), { cancel: false });
    const last = messages.at(-1)!;
    expect(last).toMatchObject({ type: "error", error: expect.stringContaining("不让这个账号保存文章草稿") });
    expect(JSON.stringify(last)).toContain("（没有对应的权限）");
  });

  it("creates no draft when Zhihu's picture server cannot be reached", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      calls.push(url);
      if (url.includes("zhimg.com")) throw new TypeError("Failed to fetch");
      return { ok: true, status: 200, json: async () => ({ id: "me", upload_file: { state: 0, image_id: "1", object_key: "k" }, upload_token: { access_id: "a", access_key: "b", access_token: "c" } }) };
    });
    const messages: PageMessage[] = [];
    await zhihu({ ...job, html: '<p><img src="qp-asset://a"></p>' }, pictures, (message) => messages.push(message as PageMessage), { cancel: false });
    expect(messages.at(-1)).toMatchObject({ type: "error", error: expect.stringContaining("连不上知乎的图片服务器") });
    expect(calls.some((url) => url.endsWith("/articles/drafts"))).toBe(false);
  });

  it("does not replace a title that is already there", async () => {
    writePage(() => {});
    document.querySelector("textarea")!.value = "我写的";
    await expect(draftFromEditor("标题", "403", () => {})).rejects.toThrow("已经写了标题");
  });
});
