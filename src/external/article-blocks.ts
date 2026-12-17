import { ZHIHU_IMAGE_SCHEME } from "./schemes";

const BLOCK = new Set(["p", "div", "section", "article", "ul", "ol", "blockquote", "pre", "table", "figure", "h1", "h2", "h3", "h4", "h5", "h6", "hr"]);
const tag = (node: Node) => (node.nodeType === 1 ? (node as Element).tagName.toLowerCase() : "");
const isBlock = (node: Node) => BLOCK.has(tag(node));
const isBlank = (node: Node) => !node.textContent?.replace(/[\s\u00a0]/g, "") && !(node.nodeType === 1 && ((node as Element).matches("img,hr") || (node as Element).querySelector("img,hr")));

/** Wrappers go, loose text becomes paragraphs, so the article is a flat list of real blocks. */
function flatten(parent: Element, out: Element[]): void {
  const doc = parent.ownerDocument;
  let loose: Element | null = null;
  for (const node of Array.from(parent.childNodes)) {
    if (isBlock(node)) {
      loose = null;
      const element = node as Element;
      if (["div", "section", "article", "figure"].includes(tag(node))) flatten(element, out);
      else out.push(element);
    } else if (tag(node) === "figcaption") {
      loose = null;
      const caption = doc.createElement("p");
      caption.append(...Array.from(node.childNodes));
      out.push(caption);
    } else {
      if (!loose) { loose = doc.createElement("p"); out.push(loose); }
      loose.append(node);
    }
  }
}

/** Moves everything in `root` that comes before `node` into a copy of `root`, keeping bold text and links around it intact. */
function takeBefore(root: Element, node: Node): Element {
  let taken: Element | null = null;
  for (let current = node; current !== root; current = current.parentNode!) {
    const shell = current.parentNode!.cloneNode(false) as Element;
    while (current.parentNode!.firstChild !== current) shell.append(current.parentNode!.firstChild!);
    if (taken) shell.append(taken);
    taken = shell;
  }
  return taken!;
}

/** Splits a paragraph around its pictures; pictures inside lists, quotes and tables move right below that block. */
function liftImages(block: Element): Element[] {
  const images = Array.from(block.querySelectorAll("img"));
  if (!images.length) return [block];
  if (tag(block) !== "p") { images.forEach((image) => image.remove()); return isBlank(block) ? images : [block, ...images]; }
  const result: Element[] = [];
  const rest = block;
  for (const image of images) {
    const before = takeBefore(rest, image);
    if (!isBlank(before)) result.push(before);
    image.remove();
    result.push(image);
  }
  if (!isBlank(rest)) result.push(rest);
  return result;
}

/** The article as top-level blocks; every picture is its own block, in the order of the note. */
export function articleBlocks(html: string): Element[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script,style,link,iframe,input").forEach((node) => node.remove());
  const flat: Element[] = [];
  flatten(doc.body, flat);
  return flat.flatMap(liftImages).filter((block) => !isBlank(block));
}

export interface MarkedArticle { html: string; text: string; images: { marker: string; source: string }[] }

/** For editors that are filled by pasting: plain HTML with one marker paragraph where each picture goes. */
export function markedArticle(html: string, seed = Math.random().toString(36).slice(2, 7)): MarkedArticle {
  const images: MarkedArticle["images"] = [];
  const texts: string[] = [];
  const parts = articleBlocks(html).map((block) => {
    if (tag(block) === "img") {
      const marker = `QPIMG${seed}N${images.length}E`;
      images.push({ marker, source: block.getAttribute("src") ?? "" });
      return `<p>${marker}</p>`;
    }
    for (const node of [block, ...Array.from(block.querySelectorAll("*"))]) {
      const href = tag(node) === "a" ? node.getAttribute("href") : null;
      for (const attribute of Array.from(node.attributes)) node.removeAttribute(attribute.name);
      if (href && /^https?:/i.test(href)) node.setAttribute("href", href);
    }
    for (const paragraph of Array.from(block.querySelectorAll("li > p"))) paragraph.replaceWith(...Array.from(paragraph.childNodes));
    texts.push(block.textContent?.trim() ?? "");
    return /^h[1-6]$/.test(tag(block)) ? `<h2>${block.innerHTML}</h2>` : block.outerHTML;
  });
  return { html: parts.join(""), text: texts.join("\n\n"), images };
}

/**
 * Binance refuses to save an article with a link to another site ("[20027] Unsupported link"). Such links become plain text;
 * a written-out address loses its https:// so that the editor does not turn it into a link again.
 */
export function withoutOutsideLinks(html: string): { html: string; removed: number } {
  const root = new DOMParser().parseFromString(html, "text/html").body;
  const own = (address: string) => { try { return /(^|\.)binance\.com$/i.test(new URL(address).hostname); } catch { return false; } };
  let removed = 0;
  for (const link of Array.from(root.querySelectorAll("a[href]"))) {
    const href = link.getAttribute("href") ?? "";
    if (!/^https?:/i.test(href) || own(href)) continue;
    removed++;
    link.replaceWith(...Array.from(link.childNodes));
  }
  const walker = root.ownerDocument.createTreeWalker(root, 4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? "";
    const plain = text.replace(/https?:\/\/[\w.-]+/gi, (address) => own(address) ? address : address.replace(/^https?:\/\//i, ""));
    if (plain !== text) node.textContent = plain;
  }
  return { html: root.innerHTML, removed };
}

// ---------- Substack ----------

export interface DocNode { type: string; attrs?: Record<string, unknown>; content?: DocNode[]; text?: string; marks?: DocNode[] }

const MARKS: Record<string, string> = { strong: "strong", b: "strong", em: "em", i: "em", code: "code", del: "strikethrough", s: "strikethrough" };

function inline(node: Node, marks: DocNode[]): DocNode[] {
  if (node.nodeType === 3) {
    const text = (node.textContent ?? "").replace(/\s+/g, " ");
    return text ? [{ type: "text", text, ...(marks.length ? { marks } : {}) }] : [];
  }
  if (node.nodeType !== 1) return [];
  const name = tag(node);
  if (name === "br") return [{ type: "text", text: " " }];
  let next = marks;
  const href = name === "a" ? (node as Element).getAttribute("href") : null;
  if (href && /^https?:/i.test(href)) next = [...marks, { type: "link", attrs: { href } }];
  else if (MARKS[name] && !marks.some((mark) => mark.type === MARKS[name])) next = [...marks, { type: MARKS[name] }];
  return Array.from(node.childNodes).flatMap((child) => inline(child, next));
}

/** A line break starts a new paragraph, because Substack's document has no certain line-break node. */
function paragraphs(nodes: Node[]): DocNode[] {
  const lines: Node[][] = [[]];
  for (const node of nodes) if (tag(node) === "br") lines.push([]); else lines[lines.length - 1]!.push(node);
  return lines.map((line) => line.flatMap((node) => inline(node, []))).map((content) => {
    if (content[0]?.text) content[0].text = content[0].text.trimStart();
    return content.filter((item) => item.text);
  }).filter((content) => content.length).map((content) => ({ type: "paragraph", content }));
}

function list(element: Element): DocNode {
  const items = Array.from(element.children).filter((child) => tag(child) === "li").map((item) => {
    const content: DocNode[] = [];
    let loose: Node[] = [];
    const flush = () => { content.push(...paragraphs(loose)); loose = []; };
    for (const child of Array.from(item.childNodes)) {
      if (isBlock(child)) { flush(); content.push(...blockNodes(child as Element)); } else loose.push(child);
    }
    flush();
    if (content[0]?.type !== "paragraph") content.unshift({ type: "paragraph", content: [] });
    return { type: "list_item", content };
  });
  return { type: tag(element) === "ol" ? "ordered_list" : "bullet_list", content: items };
}

function blockNodes(element: Element): DocNode[] {
  const name = tag(element);
  if (name === "img") {
    return [{ type: "captionedImage", content: [{ type: "image2", attrs: {
      src: element.getAttribute("src"), srcNoWatermark: null, fullscreen: false, imageSize: "normal", height: 819, width: 1456, resizeWidth: 728,
      bytes: null, alt: element.getAttribute("alt") || null, title: null, type: null, href: null, belowTheFold: false, topImage: false,
      internalRedirect: null, isProcessing: false, align: null, offset: false,
    } }] }];
  }
  if (/^h[1-6]$/.test(name)) return [{ type: "heading", attrs: { level: Math.max(2, Number(name[1])) }, content: Array.from(element.childNodes).flatMap((child) => inline(child, [])) }];
  if (name === "ul" || name === "ol") return [list(element)];
  if (name === "hr") return [{ type: "horizontal_rule" }];
  if (name === "pre") return [{ type: "codeBlock", content: [{ type: "text", text: (element.textContent ?? "").replace(/\n$/, "") || " " }] }];
  if (name === "blockquote") {
    const inner: Element[] = [];
    flatten(element, inner);
    const content = inner.flatMap(blockNodes);
    return content.length ? [{ type: "blockquote", content }] : [];
  }
  if (name === "table") {
    return Array.from(element.querySelectorAll("tr")).map((row) => Array.from(row.children).map((cell) => cell.textContent?.replace(/\s+/g, " ").trim()).join(" | "))
      .filter((line) => line.replace(/[|\s]/g, "")).map((text) => ({ type: "paragraph", content: [{ type: "text", text }] }));
  }
  return paragraphs(Array.from(element.childNodes));
}

/** Substack's own document format (ProseMirror JSON), pictures still addressed as `qp-asset://id`. */
export function substackDoc(html: string): { doc: DocNode; images: string[] } {
  const blocks = articleBlocks(html);
  const images = blocks.filter((block) => tag(block) === "img").map((image) => image.getAttribute("src") ?? "").filter((source) => source.startsWith(ZHIHU_IMAGE_SCHEME));
  return { doc: { type: "doc", attrs: { schemaVersion: "v1" }, content: blocks.flatMap(blockNodes) }, images: [...new Set(images)] };
}
