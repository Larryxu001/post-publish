import { report } from "./rich-editor";
import { Stopped, type PageJob, type Picture, type Post, type RunState } from "./types";
import { text } from "../text";

interface Node { type: string; attrs?: Record<string, unknown>; content?: Node[] }

async function api(path: string, method: string, body?: BodyInit, json = false): Promise<Record<string, unknown>> {
  const response = await fetch(`/api/v1${path}`, { method, credentials: "include", headers: json ? { "content-type": "application/json" } : undefined, body });
  if (response.status === 401 || response.status === 403) throw new Error(`Substack 拒绝了请求（${response.status}），请在这个窗口里重新登录`);
  if (!response.ok) throw new Error(`Substack 返回错误 ${response.status}：${(await response.text().catch(() => "")).slice(0, 160)}`);
  return await response.json() as Record<string, unknown>;
}

async function upload(picture: Picture): Promise<{ url: string; width: number; height: number }> {
  const address = `data:${picture.mime};base64,${picture.base64}`;
  const result = await api("/image", "POST", new URLSearchParams({ image: address }));
  if (!result.url) throw new Error("Substack 没有返回图片地址");
  const size = await new Promise<{ width: number; height: number }>((resolve) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => resolve({ width: 1456, height: 819 });
    image.src = text(result.url);
  });
  return { url: text(result.url), ...size };
}

function placeImages(node: Node, uploaded: ReadonlyMap<string, { url: string; width: number; height: number; picture: Picture }>): void {
  if (node.type === "image2" && node.attrs) {
    const found = uploaded.get(String(node.attrs.src));
    if (!found) throw new Error("有一张图片没有上传成功");
    Object.assign(node.attrs, { src: found.url, width: found.width, height: found.height, bytes: found.picture.bytes, type: found.picture.mime });
  }
  for (const child of node.content ?? []) placeImages(child, uploaded);
}

export async function run(job: PageJob, pictures: Map<string, Picture>, post: Post, state: RunState): Promise<void> {
  const say = (text: string) => post({ type: "progress", text });
  const check = () => { if (state.cancel) throw new Stopped("已停止"); };
  try {
    const profile = await api("/user/profile/self", "GET");
    if (!profile.id) throw new Error("没有读到 Substack 账号，请重新登录");
    const uploaded = new Map<string, { url: string; width: number; height: number; picture: Picture }>();
    const wanted = new Set(job.images.concat(job.cover ? [job.cover] : []));
    for (const source of wanted) {
      check();
      say(`正在上传图片 ${uploaded.size + 1}/${wanted.size}…`);
      const picture = pictures.get(source);
      if (!picture) throw new Error("有图片没有准备好，已停止");
      uploaded.set(source, { ...(await upload(picture)), picture });
    }
    check();
    say("正在创建 Substack 草稿…");
    const doc = job.doc as Node;
    placeImages(doc, uploaded);
    const draft = await api("/drafts", "POST", JSON.stringify({
      draft_title: job.title, draft_subtitle: job.summary, draft_podcast_url: null, draft_podcast_duration: null,
      draft_body: JSON.stringify(doc), section_chosen: true, draft_section_id: null,
      draft_bylines: [{ id: Number(profile.id), is_guest: false }], audience: "everyone", type: "newsletter",
    }), true);
    if (!draft.id) throw new Error("Substack 没有返回草稿编号，请先看看草稿列表再重试");
    let note = "";
    const cover = job.cover ? uploaded.get(job.cover) : undefined;
    if (cover) {
      const saved = await api(`/drafts/${text(draft.id)}`, "PUT", JSON.stringify({ cover_image: cover.url }), true).catch(() => null);
      if (saved?.cover_image !== cover.url) note = "封面没能确认是否设上，请在文章设置里检查。";
    }
    post({ type: "done", summary: { url: `${location.origin}/publish/post/${text(draft.id)}`, remoteId: text(draft.id) }, message: `草稿已写入 Substack。${note}检查后再发布。` });
  } catch (error) { report(error, post); }
}
