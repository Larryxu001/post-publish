// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { copyableArticle } from "../src/external/copy-article";

const picture = { data: new TextEncoder().encode("img").buffer as ArrayBuffer, mime: "image/png" };

it("embeds every picture where it belongs and leaves no marker behind", () => {
  const result = copyableArticle('<h2>A</h2><p>one<img src="qp-asset://a">two</p><img src="qp-asset://a">', (id) => (id === "a" ? picture : undefined));
  const image = '<p><img src="data:image/png;base64,aW1n"></p>';
  expect(result.html).toBe(`<h2>A</h2><p>one</p>${image}<p>two</p>${image}`);
  expect(result.images).toBe(2);
  expect(result.text).not.toContain("QPIMG");
});

it("refuses to copy an article with a picture missing", () => {
  expect(() => copyableArticle('<img src="qp-asset://gone">', () => undefined)).toThrow("没有准备好");
});
