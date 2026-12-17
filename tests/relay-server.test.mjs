import { afterEach, expect, it } from "vitest";
import { createRelay } from "../server/relay.mjs";

const TOKEN = "t".repeat(32);
let server;
afterEach(() => new Promise((done) => server.close(done)));

async function start(answers) {
  const calls = [];
  server = createRelay({ token: TOKEN, egressIps: ["1.2.3.4"], publicCode: "media-publish", fetch: async (url, init) => {
    const path = new URL(url).pathname;
    calls.push({ path, init });
    const answer = answers[path];
    return { json: async () => (typeof answer === "function" ? answer() : answer) };
  } });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { authorization: `Bearer ${TOKEN}`, "x-post-publish-appid": "wx12345678", "x-post-publish-appsecret": "secret" };
  return { calls, go: (path, init = {}) => fetch(base + path, { ...init, headers: { ...headers, ...init.headers } }) };
}
const TOKEN_OK = { access_token: "a", expires_in: 7200 };

it("shows its IP openly but needs the token for everything else", async () => {
  const { go, calls } = await start({});
  expect(await (await go("/v2/egress-ip", { headers: { authorization: "" } })).json()).toEqual({ ips: ["1.2.3.4"] });
  expect((await go("/v2/wechat/check", { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
  expect((await go("/nope")).status).toBe(404);
  expect(calls).toHaveLength(0);
});

it("accepts the public code as often as it is used", async () => {
  const { go } = await start({ "/cgi-bin/stable_token": TOKEN_OK, "/cgi-bin/get_api_domain_ip": {} });
  for (let count = 0; count < 130; count++) expect((await go("/v2/wechat/check", { headers: { authorization: "Bearer media-publish" } })).status).toBe(200);
});

it("refreshes an expired access token once and creates a draft", async () => {
  let first = true;
  const { go, calls } = await start({ "/cgi-bin/stable_token": TOKEN_OK, "/cgi-bin/draft/add": () => { if (first) { first = false; return { errcode: 42001 }; } return { media_id: "m1" }; } });
  const body = JSON.stringify({ title: "t", content_html: "<p>x</p>", thumb_media_id: "c", publish_now: false });
  expect(await (await go("/v2/wechat/draft", { method: "POST", body })).json()).toEqual({ media_id: "m1" });
  expect(calls.map((call) => call.path)).toEqual(["/cgi-bin/stable_token", "/cgi-bin/draft/add", "/cgi-bin/stable_token", "/cgi-bin/draft/add"]);
  expect((await go("/v2/wechat/draft", { method: "POST", body: body.replace("false", "true") })).status).toBe(400);
});

it("forwards pictures and passes on only WeChat's error code", async () => {
  const { go } = await start({ "/cgi-bin/stable_token": TOKEN_OK, "/cgi-bin/media/uploadimg": { url: "https://mmbiz.qpic.cn/1" }, "/cgi-bin/get_api_domain_ip": { errcode: 48001, errmsg: "private detail" } });
  expect(await (await go("/v2/wechat/images?kind=content&filename=a.png", { method: "POST", headers: { "content-type": "image/png" }, body: "png" })).json()).toEqual({ url: "https://mmbiz.qpic.cn/1" });
  const failed = await go("/v2/wechat/check");
  expect(failed.status).toBe(502);
  expect(await failed.json()).toEqual({ error: "WeChat rejected request errcode=48001" });
});
