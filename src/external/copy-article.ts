import { markedArticle } from "./article-blocks";
import { ZHIHU_IMAGE_SCHEME } from "./schemes";

/** Only editors seen to keep embedded pictures on paste. X drops every one of them, so it must stay out. */
export const COPY_TARGETS: readonly string[] = ["weibo-article"];

export interface CopyPicture { data: ArrayBuffer; mime: string }

function base64(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

/** The article as plain, unstyled HTML with every picture embedded, ready to be pasted into another editor in one go. */
export function copyableArticle(html: string, picture: (id: string) => CopyPicture | undefined): { html: string; text: string; images: number } {
  const marked = markedArticle(html);
  const urls = new Map<string, string>();
  let out = marked.html;
  for (const { marker, source } of marked.images) {
    let url = urls.get(source);
    if (!url) {
      const asset = source.startsWith(ZHIHU_IMAGE_SCHEME) ? picture(source.slice(ZHIHU_IMAGE_SCHEME.length)) : undefined;
      if (!asset) throw new Error("有图片没有准备好，请重新打开发布窗口再试");
      url = `data:${asset.mime};base64,${base64(asset.data)}`;
      urls.set(source, url);
    }
    out = out.replace(`<p>${marker}</p>`, () => `<p><img src="${url}"></p>`);
  }
  return { html: out, text: marked.text, images: marked.images.length };
}
