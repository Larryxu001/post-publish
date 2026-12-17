// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { markedArticle, substackDoc, withoutOutsideLinks } from "../src/external/article-blocks";

const HTML = `<h2>步骤一</h2><p>打开 <a href="https://apple.com" class="x">官网</a>，<strong>点支持</strong><img src="qp-asset://a" alt="首页">然后继续</p>
<div><ul><li>甲<ul><li>乙</li></ul></li><li><p>丙</p><img src="qp-asset://b"></li></ul></div><figure><img src="qp-asset://a"><figcaption>说明</figcaption></figure><pre><code>a
  b</code></pre><hr>`;

describe("article for paste-driven editors", () => {
  it("keeps order, gives every picture its own marker and strips attributes", () => {
    const marked = markedArticle(HTML, "t");
    expect(marked.images).toEqual([{ marker: "QPIMGtN0E", source: "qp-asset://a" }, { marker: "QPIMGtN1E", source: "qp-asset://b" }, { marker: "QPIMGtN2E", source: "qp-asset://a" }]);
    expect(marked.html).toContain('<p>打开 <a href="https://apple.com">官网</a>，<strong>点支持</strong></p><p>QPIMGtN0E</p><p>然后继续</p>');
    expect(marked.html).not.toContain("<img");
    expect(marked.html.indexOf("QPIMGtN1E")).toBeGreaterThan(marked.html.indexOf("丙"));
    expect(marked.html).toContain("说明");
  });
});

describe("links Binance refuses", () => {
  it("turns outside links into text and keeps Binance's own", () => {
    const { html, removed } = withoutOutsideLinks('<p>打开 <a href="https://www.apple.com/a/">https://www.apple.com/a/</a>，<a href="https://apple.com"><strong>官网</strong></a>，<a href="https://www.binance.com/x">币安</a>，<a href="https://binance.com.evil.io">假</a> http://b.cn/c</p>');
    expect(removed).toBe(3);
    expect(html).toBe('<p>打开 www.apple.com/a/，<strong>官网</strong>，<a href="https://www.binance.com/x">币安</a>，假 b.cn/c</p>');
  });
});

describe("substack document", () => {
  it("builds nested nodes and lists each picture once", () => {
    const { doc, images } = substackDoc(HTML);
    expect(images).toEqual(["qp-asset://a", "qp-asset://b"]);
    expect(doc.content!.map((node) => node.type)).toEqual(["heading", "paragraph", "captionedImage", "paragraph", "bullet_list", "captionedImage", "captionedImage", "paragraph", "codeBlock", "horizontal_rule"]);
    expect(doc.content![1]!.content).toEqual([
      { type: "text", text: "打开 " }, { type: "text", text: "官网", marks: [{ type: "link", attrs: { href: "https://apple.com" } }] }, { type: "text", text: "，" }, { type: "text", text: "点支持", marks: [{ type: "strong" }] },
    ]);
    expect(doc.content![4]!.content![0]!.content!.map((node) => node.type)).toEqual(["paragraph", "bullet_list"]);
    expect(doc.content![8]!.content![0]!.text).toBe("a\n  b");
  });
});
