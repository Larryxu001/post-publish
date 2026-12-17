// Checks that a note can be published by Post Publish. Reads only. Usage: node check-note.mjs <note.md>
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const path = resolve(process.argv[2] ?? "");
const errors = [], warnings = [];
if (!process.argv[2] || !existsSync(path) || !path.endsWith(".md")) { console.error("用法：node check-note.mjs <笔记.md>"); process.exit(2); }

let vault = dirname(path);
while (!existsSync(join(vault, ".obsidian")) && dirname(vault) !== vault) vault = dirname(vault);
if (!existsSync(join(vault, ".obsidian"))) { console.error("错误：这篇笔记不在 Obsidian 知识库里，插件看不到它"); process.exit(1); }

const files = new Map();
const walk = (folder) => {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = join(folder, entry.name);
    if (entry.isDirectory()) walk(full);
    else { const key = entry.name.toLowerCase(); files.set(key, [...(files.get(key) ?? []), full]); }
  }
};
walk(vault);

const source = readFileSync(path, "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n");
const front = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(source);
const property = (...names) => {
  for (const name of names) {
    const value = new RegExp(`^${name}:[ \\t]*(.+)$`, "m").exec(front?.[1] ?? "")?.[1].trim().replace(/^(["'])(.*)\1$/, "$2");
    if (value) return value;
  }
  return "";
};
// Code samples may show image syntax that is not an image.
const body = source.slice(front?.[0].length ?? 0).replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, "").replace(/`[^`\n]*`/g, "");

function locate(link) {
  let name = link.split("|")[0].split("#")[0].trim().replace(/^<|>$/g, "");
  try { name = decodeURIComponent(name); } catch { /* keep as written */ }
  for (const base of [dirname(path), vault]) { const full = join(base, name); if (existsSync(full) && statSync(full).isFile()) return full; }
  const found = files.get(basename(name).toLowerCase()) ?? [];
  if (found.length > 1) warnings.push(`知识库里有 ${found.length} 个「${basename(name)}」，可能取错图，请改成唯一的文件名`);
  return found[0] ?? null;
}

function dimensions(file) {
  const data = readFileSync(file);
  if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47) return [data.readUInt32BE(16), data.readUInt32BE(20)];
  if (data[0] === 0xff && data[1] === 0xd8) {
    for (let at = 2; at + 9 < data.length;) {
      if (data[at] !== 0xff) { at++; continue; }
      const marker = data[at + 1];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return [data.readUInt16BE(at + 7), data.readUInt16BE(at + 5)];
      at += 2 + data.readUInt16BE(at + 2);
    }
  }
  return null;
}

const title = property("title", "标题");
if (!front) warnings.push("没有笔记属性（开头的 --- 区块）");
if (!title) warnings.push("没有 title，会用文件名当标题");
const heading = /^#\s+(.+)$/m.exec(body)?.[1].trim();
if (heading) (heading === title ? errors : warnings).push(heading === title ? "正文重复了一级标题，发布后标题会出现两次" : `正文有一级标题「${heading}」，建议改成二级`);

const cover = property("cover", "封面", "image").replace(/^!?\[\[(.+?)\]\]$/, "$1");
if (!cover) warnings.push("没有 cover，需要在发布窗口里选封面");
else if (!/^https?:/i.test(cover)) {
  const file = locate(cover);
  if (!file) errors.push(`找不到封面：${cover}`);
  else { const size = dimensions(file); if (size && Math.abs(size[0] / size[1] / 2.5 - 1) > 0.02) warnings.push(`封面是 ${size[0]}×${size[1]}，不是 X 用的 5:2，发布时会裁切`); }
}

let pictures = 0;
for (const match of body.matchAll(/!\[\[([^\]]+)\]\]|!\[[^\]]*\]\((<[^>]+>|[^)\s]+)[^)]*\)/g)) {
  const link = match[1] ?? match[2];
  pictures++;
  if (/^data:/i.test(link)) errors.push("有图片是 base64 内嵌的，请另存为文件再引用");
  else if (/^https?:/i.test(link)) warnings.push(`有网络图片，发布时需要能访问：${link.slice(0, 80)}`);
  else if (!locate(link)) errors.push(`找不到图片：${link}`);
}
if (/<(img|table|div)\b/i.test(body)) warnings.push("正文里有 HTML 标签，部分平台会丢失");
if (pictures > 25) warnings.push(`有 ${pictures} 张图片，X 文章超过 25 张容易失败`);
if (/【待补充/.test(body)) warnings.push("还有【待补充】没有填");
const digest = property("digest", "摘要", "description", "summary");
if ([...digest].length > 44) warnings.push(`摘要 ${[...digest].length} 字，微博长文只取前 44 字`);

for (const item of errors) console.log(`错误：${item}`);
for (const item of new Set(warnings)) console.log(`提醒：${item}`);
console.log(`${errors.length ? "还不能发布" : "可以发布"}：${pictures} 张图片，标题 ${[...(title || basename(path, ".md"))].length} 字`);
process.exit(errors.length ? 1 : 0);
