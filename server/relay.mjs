// WeChat relay for Post Publish. Runs on your own server so that every WeChat API call leaves from one fixed IP.
// No dependencies: Node.js 18 or newer. It stores nothing and never logs credentials or articles.
import { createServer } from "node:http";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";

const API = "https://api.weixin.qq.com";
const TOKEN_ERRORS = new Set([40001, 40014, 42001]);
const MAX_IMAGE = 12 * 1024 * 1024;
const MAX_JSON = 4 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif"]);

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

const digest = (value) => createHash("sha256").update(value).digest();

async function readBody(request, limit) {
  const tooLarge = () => new HttpError(413, "Request is too large");
  if (Number(request.headers["content-length"] ?? 0) > limit) throw tooLarge();
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request) {
  try {
    const value = JSON.parse((await readBody(request, MAX_JSON)).toString("utf8"));
    if (value && typeof value === "object") return value;
  } catch (error) { if (error instanceof HttpError) throw error; }
  throw new HttpError(400, "Invalid JSON");
}

export function createRelay({ token, egressIps, publicCode = "", fetch: request = fetch }) {
  if (!token || token.length < 24) throw new Error("RELAY_TOKEN must be at least 24 characters long");
  // The public code is optional. It is no secret: whoever runs the relay for everyone ships it inside the plugin.
  const accepted = [token, publicCode].filter(Boolean).map(digest);
  /** Access tokens live in memory only, keyed by a hash so the secret itself is not kept. */
  const accessTokens = new Map();
  let failures = { start: 0, count: 0 };

  const authorize = (headers) => {
    const now = Date.now();
    if (now - failures.start > 60_000) failures = { start: now, count: 0 };
    const given = /^Bearer (.+)$/.exec(headers.authorization ?? "")?.[1] ?? "";
    if (!accepted.some((value) => timingSafeEqual(digest(given), value))) {
      failures.count++;
      throw new HttpError(failures.count > 30 ? 429 : 401, failures.count > 30 ? "中转请求过于频繁，请稍后再试" : "Relay authentication failed");
    }
    const appId = headers["x-post-publish-appid"] ?? "";
    const secret = headers["x-post-publish-appsecret"] ?? "";
    if (!/^wx[0-9a-zA-Z]{6,40}$/.test(appId) || !secret) throw new HttpError(400, "AppID or AppSecret is missing");
    return { appId, secret };
  };

  const wechat = async (url, init) => {
    let response;
    try { response = await request(url, { ...init, signal: AbortSignal.timeout(60_000) }); }
    catch { throw new HttpError(502, "Cannot reach api.weixin.qq.com"); }
    return response.json().catch(() => { throw new HttpError(502, "WeChat returned an unreadable answer"); });
  };
  const reject = (payload) => {
    // Only the code and the IP go back: WeChat's own message can echo request details.
    const ip = payload.errcode === 40164 ? /\b(?:\d{1,3}\.){3}\d{1,3}\b/.exec(payload.errmsg ?? "")?.[0] : "";
    return new HttpError(502, `WeChat rejected request errcode=${payload.errcode ?? "unknown"}${ip ? ` ip=${ip}` : ""}`);
  };

  const accessToken = async ({ appId, secret }, refresh) => {
    const key = digest(`${appId}:${secret}`).toString("hex");
    const cached = accessTokens.get(key);
    if (!refresh && cached && cached.expiresAt > Date.now() + 60_000) return cached.value;
    const payload = await wechat(`${API}/cgi-bin/stable_token`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ grant_type: "client_credential", appid: appId, secret, force_refresh: refresh }),
    });
    if (!payload.access_token) throw reject(payload);
    if (accessTokens.size > 200) accessTokens.clear();
    accessTokens.set(key, { value: payload.access_token, expiresAt: Date.now() + (payload.expires_in || 7200) * 1000 });
    return payload.access_token;
  };

  const call = async (account, path, init) => {
    for (let attempt = 0; ; attempt++) {
      const value = await accessToken(account, attempt > 0);
      const payload = await wechat(`${API}${path}${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(value)}`, init());
      if (TOKEN_ERRORS.has(payload.errcode) && attempt === 0) continue;
      if (payload.errcode) throw reject(payload);
      return payload;
    }
  };
  const postJson = (account, path, body) => call(account, path, () => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

  const routes = {
    "GET /v2/wechat/check": async (account) => { await call(account, "/cgi-bin/get_api_domain_ip", () => ({ method: "GET" })); return { ok: true }; },

    "POST /v2/wechat/images": async (account, incoming, url) => {
      const kind = url.searchParams.get("kind");
      if (kind !== "content" && kind !== "cover") throw new HttpError(400, "Unknown image kind");
      const type = String(incoming.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      if (!IMAGE_TYPES.has(type)) throw new HttpError(400, "Only JPEG, PNG and GIF images are accepted");
      const data = await readBody(incoming, MAX_IMAGE);
      if (!data.length) throw new HttpError(400, "Image is empty");
      const name = (url.searchParams.get("filename") || "image.jpg").replace(/[\r\n"\\/]/g, "_").slice(0, 120);
      const boundary = `media-publish-${randomUUID()}`;
      const body = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="media"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`), data, Buffer.from(`\r\n--${boundary}--\r\n`)]);
      const payload = await call(account, kind === "cover" ? "/cgi-bin/material/add_material?type=image" : "/cgi-bin/media/uploadimg",
        () => ({ method: "POST", headers: { "content-type": `multipart/form-data; boundary=${boundary}` }, body }));
      return { url: payload.url, media_id: payload.media_id };
    },

    "POST /v2/wechat/draft": async (account, incoming) => {
      const body = await readJson(incoming);
      if (body.publish_now !== false) throw new HttpError(400, "Only drafts are accepted");
      if (!body.title || !body.content_html) throw new HttpError(400, "Title and content are required");
      if (!body.thumb_media_id) throw new HttpError(400, "请为草稿添加封面");
      const article = {
        title: String(body.title), author: String(body.author ?? ""), digest: String(body.digest ?? ""), content: String(body.content_html),
        content_source_url: String(body.content_source_url ?? ""), thumb_media_id: String(body.thumb_media_id),
        ...(body.pic_crop_1_1 ? { pic_crop_1_1: String(body.pic_crop_1_1) } : {}),
        need_open_comment: body.need_open_comment ? 1 : 0, only_fans_can_comment: 0,
      };
      if (body.existing_media_id) {
        await postJson(account, "/cgi-bin/draft/update", { media_id: String(body.existing_media_id), index: 0, articles: article });
        return { media_id: String(body.existing_media_id) };
      }
      const payload = await postJson(account, "/cgi-bin/draft/add", { articles: [article] });
      if (!payload.media_id) throw new HttpError(502, "WeChat did not return a draft id");
      return { media_id: payload.media_id };
    },

    "POST /v2/wechat/draft/get": async (account, incoming) => {
      const { media_id } = await readJson(incoming);
      if (!media_id) throw new HttpError(400, "media_id is required");
      const payload = await postJson(account, "/cgi-bin/draft/get", { media_id: String(media_id) });
      return { title: payload.news_item?.[0]?.title ?? "" };
    },
  };

  return createServer(async (incoming, response) => {
    const send = (status, value) => {
      if (response.headersSent) return;
      response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...(status === 413 ? { connection: "close" } : {}) });
      response.end(JSON.stringify(value));
    };
    let path = "";
    try {
      const url = new URL(incoming.url ?? "/", "http://relay");
      path = url.pathname;
      if (incoming.method === "GET" && path === "/v2/egress-ip") {
        if (!egressIps.length) throw new HttpError(503, "EGRESS_IP is not set");
        send(200, { ips: egressIps });
        return;
      }
      const route = routes[`${incoming.method} ${path}`];
      if (!route) throw new HttpError(404, "Not found");
      send(200, await route(authorize(incoming.headers), incoming, url));
    } catch (error) {
      const known = error instanceof HttpError;
      if (!known) console.error(`${path}: ${error?.name ?? "Error"}`);
      send(known ? error.status : 500, { error: known ? error.message : "Relay failed" });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const egressIps = (process.env.EGRESS_IP ?? "").split(/[,\s]+/).filter(Boolean);
  const port = Number(process.env.PORT || 8787);
  // Only the HTTPS proxy on the same machine may reach it.
  createRelay({ token: process.env.RELAY_TOKEN ?? "", egressIps, publicCode: process.env.PUBLIC_CODE ?? "" }).listen(port, process.env.HOST || "127.0.0.1", () => console.log(`WeChat relay listening on ${port}`));
}
