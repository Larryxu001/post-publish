// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { setRequestUrlHandler } from "./obsidian-stub";
import { WechatDirectClient } from "../src/direct-client";
import { WechatTransportRouter } from "../src/transport-router";
import { WechatRelayClient, relayEgressIps } from "../src/relay-client";
import type { WechatPublishSettings } from "../src/types";

afterEach(() => setRequestUrlHandler(async () => { throw new Error("unexpected request"); }));

describe("WeChat direct transport", () => {
  it.each(["create", "update"])("keeps the selected 1:1 share crop in the native %s article", async (action) => {
    let article: Record<string, unknown> | undefined;
    setRequestUrlHandler(async (options) => {
      const url = String(options.url);
      if (url.endsWith("/stable_token")) return { status: 200, json: { access_token: "token", expires_in: 7200 } };
      const payload = JSON.parse(String(options.body)) as { articles: Record<string, unknown> | Array<Record<string, unknown>> };
      article = Array.isArray(payload.articles) ? payload.articles[0] : payload.articles;
      if (url.includes("/draft/")) return { status: 200, json: { media_id: "draft-qa", errcode: 0 } };
      throw new Error("unexpected request");
    });
    const client = new WechatDirectClient({ id: "direct:1", name: "QA" }, "wx-test", "secret");
    const body = { account_id: "direct:1", title: "test", content_html: "<p>test</p>", thumb_media_id: "cover", pic_crop_1_1: "0.574444_0_1_1", publish_now: false as const };
    if (action === "create") await client.createDraft(body); else await client.updateDraft("draft-qa", body);
    expect(article).toMatchObject({ thumb_media_id: "cover", pic_crop_1_1: body.pic_crop_1_1 });
  });

  it("does not add a square crop to legacy native articles", async () => {
    let article: Record<string, unknown> | undefined;
    setRequestUrlHandler(async (options) => {
      if (String(options.url).endsWith("/stable_token")) return { status: 200, json: { access_token: "token", expires_in: 7200 } };
      article = (JSON.parse(String(options.body)) as { articles: Array<Record<string, unknown>> }).articles[0];
      return { status: 200, json: { media_id: "draft-qa", errcode: 0 } };
    });
    await new WechatDirectClient({ id: "direct:1", name: "QA" }, "wx-test", "secret").createDraft({ account_id: "direct:1", title: "test", content_html: "<p>test</p>", thumb_media_id: "cover", publish_now: false });
    expect(article).not.toHaveProperty("pic_crop_1_1");
  });

  it.each(["create", "update"])("accepts already-uploaded HTTP WeChat images for %s", async (action) => {
    const calls: string[] = [];
    setRequestUrlHandler(async (options) => {
      const url = String(options.url); calls.push(url);
      if (url.endsWith("/stable_token")) return { status: 200, json: { access_token: "token", expires_in: 7200 } };
      if (url.includes("/draft/")) return { status: 200, json: { media_id: "draft-qa", errcode: 0 } };
      throw new Error("unexpected reupload");
    });
    const client = new WechatDirectClient({ id: "direct:1", name: "QA" }, "wx-test", "secret");
    const body = { account_id: "direct:1", title: "test", content_html: '<img src="http://mmbiz.qpic.cn/a/0">', thumb_media_id: "cover", publish_now: false as const };
    const result = action === "create" ? await client.createDraft(body) : await client.updateDraft("draft-qa", body);
    expect(result.media_id).toBe("draft-qa");
    expect(calls).toHaveLength(2);
  });

  it("refreshes an expired token once and retries the same read-only request", async () => {
    const urls: string[] = [];
    setRequestUrlHandler(async (options) => {
      const url = String(options.url);
      urls.push(url);
      if (url.endsWith("/stable_token")) return { status: 200, json: { access_token: urls.filter((item) => item.endsWith("/stable_token")).length === 1 ? "old" : "new", expires_in: 7200 } };
      if (url.includes("get_api_domain_ip") && url.includes("old")) return { status: 200, json: { errcode: 40001 } };
      return { status: 200, json: { ip_list: ["1.2.3.4"] } };
    });
    await new WechatDirectClient({ id: "direct:1", name: "测试号" }, "wx-test", "secret-value").testConnection();
    expect(urls.filter((url) => url.endsWith("/stable_token"))).toHaveLength(2);
    expect(urls.filter((url) => url.includes("get_api_domain_ip"))).toHaveLength(2);
    expect(urls.join(" ")).not.toContain("secret-value");
  });

  it("explains the IP whitelist error without recommending an open whitelist", async () => {
    setRequestUrlHandler(async (options) => String(options.url).endsWith("/stable_token")
      ? { status: 200, json: { access_token: "token", expires_in: 7200 } }
      : { status: 200, json: { errcode: 40164, errmsg: "invalid ip 11.22.33.44" } });
    await expect(new WechatDirectClient({ id: "direct:1", name: "测试号" }, "wx-test", "secret").testConnection())
      .rejects.toThrow("11.22.33.44");
  });

  it("rejects body images that cannot be uploaded through the direct transport", async () => {
    const client = new WechatDirectClient({ id: "direct:1", name: "测试号" }, "wx-test", "secret");
    for (const src of ["http://example.com/pic.jpg", "http://mmbiz.qpic.cn.evil.test/a", "http://mmbiz.qpic.cn@evil.test/a", "data:image/png;base64,AAAA", "app://local/image.png"]) {
      await expect(client.createDraft({ account_id: "direct:1", title: "测试", content_html: `<img src="${src}">`, thumb_media_id: "cover", publish_now: false }))
        .rejects.toThrow("正文图片必须使用公网 HTTPS");
    }
  });

  it("checks and updates the recorded draft without calling draft/add", async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    setRequestUrlHandler(async (options) => {
      const url = String(options.url);
      calls.push({ url, body: typeof options.body === "string" ? options.body : undefined });
      if (url.endsWith("/stable_token")) return { status: 200, json: { access_token: "token", expires_in: 7200 } };
      if (url.includes("/draft/get")) return { status: 200, json: { news_item: [{ title: "旧标题" }] } };
      if (url.includes("/draft/update")) return { status: 200, json: { errcode: 0 } };
      throw new Error("unexpected request");
    });
    const client = new WechatDirectClient({ id: "direct:1", name: "测试号" }, "wx-test", "secret");
    expect(await client.getDraft("direct:1", "draft-1")).toEqual({ title: "旧标题" });
    expect((await client.updateDraft("draft-1", { account_id: "direct:1", title: "新标题", content_html: "<p>正文</p>", thumb_media_id: "cover", publish_now: false })).media_id).toBe("draft-1");
    expect(calls.some(({ url }) => url.includes("/draft/add"))).toBe(false);
    const update = calls.find(({ url }) => url.includes("/draft/update"));
    expect(JSON.parse(update?.body ?? "{}")).toMatchObject({ media_id: "draft-1", index: 0, articles: { title: "新标题" } });
  });
});

describe("mixed account routing", () => {
  it("keeps existing Bridge accounts while adding a separately keyed direct account", async () => {
    setRequestUrlHandler(async (options) => {
      if (String(options.url).endsWith("/v1/accounts")) return { status: 200, json: { accounts: [{ id: "old", name: "原有账号" }] } };
      throw new Error("unexpected request");
    });
    const settings: WechatPublishSettings = { bridgeUrl: "https://bridge.example.com", secretId: "bridge-token", defaultAccountId: "old", themeId: "pp-podcast", articleStyle: {}, noteStyles: {}, cover: { background: "paper", font: "sans" }, author: "", openComment: true, recordInNote: true, connections: [{ id: "direct:new", name: "新账号", mode: "direct", appId: "wx-new", appSecretId: "new-secret" }] };
    const app = { secretStorage: { getSecret: (id: string) => ({ "bridge-token": "bridge-key", "new-secret": "app-secret" })[id] ?? "" } } as never;
    const router = new WechatTransportRouter(app, settings);
    expect(await router.listAccounts()).toEqual([{ id: "old", name: "原有账号" }, { id: "direct:new", name: "新账号" }]);
    expect(router.errors).toEqual([]);
  });
});

describe("invited relay", () => {
  it.each(["create", "update"])("retains square crop coordinates in the relay %s payload", async (action) => {
    let captured: Record<string, unknown> | undefined;
    setRequestUrlHandler(async (options) => {
      captured = JSON.parse(String(options.body)) as Record<string, unknown>;
      return { status: 200, json: { media_id: "draft-1" } };
    });
    const client = new WechatRelayClient({ id: "relay:1", name: "QA" }, "wx-test", "secret", "invite", "https://relay.example.com");
    const body = { account_id: "relay:1", title: "test", content_html: "<p>test</p>", thumb_media_id: "cover", pic_crop_1_1: "0_0_0.425556_1", publish_now: false as const };
    if (action === "create") await client.createDraft(body); else await client.updateDraft("draft-1", body);
    expect(captured).toMatchObject({ pic_crop_1_1: body.pic_crop_1_1, publish_now: false });
    if (action === "update") expect(captured?.existing_media_id).toBe("draft-1");
  });

  it.each([
    [401, "Relay authentication failed or quota reached", "中转未授权"],
    [503, "Relay is not configured", "尚未配置完成"],
    [404, "Not found", "版本过旧"],
  ])("explains relay infrastructure HTTP %s without blaming the AppSecret", async (status, error, expected) => {
    setRequestUrlHandler(async (options) => String(options.url).endsWith("/v2/egress-ip")
      ? { status: 200, json: { ips: ["8.8.8.8"] } } : { status, json: { error } });
    const client = new WechatRelayClient({ id: "relay:1", name: "我的号" }, "wx-test", "secret-value", "post-publish", "https://relay.example.com");
    await expect(client.testConnection()).rejects.toThrow(expected);
  });

  it.each([
    [40164, "API 白名单"], [40125, "AppID 或 AppSecret 无效"], [48001, "接口的权限"], [45001, "请压缩图片后重试"],
  ])("preserves the specific WeChat error %s from the relay", async (errcode, expected) => {
    setRequestUrlHandler(async () => ({ status: 502, json: { error: `WeChat rejected request errcode=${errcode}` } }));
    const client = new WechatRelayClient({ id: "relay:1", name: "我的号" }, "wx-test", "secret-value", "post-publish", "https://relay.example.com");
    await expect(client.getDraft("relay:1", "draft-1")).rejects.toThrow(expected);
  });

  it("never falls back to another relay's IP", async () => {
    setRequestUrlHandler(async () => ({ status: 401, json: { error: "Relay authentication failed" } }));
    await expect(relayEgressIps("https://another-relay.example")).rejects.toThrow("HTTP 401");
  });
  it("handles an HTML proxy error without trying to parse JSON", async () => {
    setRequestUrlHandler(async () => ({ status: 503, get json() { throw new SyntaxError("not JSON"); } }));
    const client = new WechatRelayClient({ id: "relay:1", name: "我的号" }, "wx-test", "secret-value", "post-publish", "https://relay.example.com");
    await expect(client.getDraft("relay:1", "draft-1")).rejects.toThrow("尚未配置完成");
  });

  it("redacts credentials if an upstream error accidentally echoes them", async () => {
    setRequestUrlHandler(async () => ({ status: 502, json: { error: "Unexpected secret-value wx-test private-invite" } }));
    const client = new WechatRelayClient({ id: "relay:1", name: "我的号" }, "wx-test", "secret-value", "private-invite", "https://relay.example.com");
    await expect(client.getDraft("relay:1", "draft-1")).rejects.toThrow("Unexpected [已隐藏] [已隐藏] [已隐藏]");
  });

  it("sends nothing for a relay connection without its own token", async () => {
    let auth = "";
    setRequestUrlHandler(async (options) => {
      if (String(options.url).endsWith("/v2/egress-ip")) return { status: 200, json: { ips: ["8.8.8.8"] } };
      auth = String((options.headers as Record<string, string> | undefined)?.Authorization ?? "");
      return { status: 200, json: { ok: true } };
    });
    const settings: WechatPublishSettings = { bridgeUrl: "", secretId: "", defaultAccountId: "relay:1", themeId: "pp-podcast", articleStyle: {}, noteStyles: {}, cover: { background: "paper", font: "sans" }, author: "", openComment: true, recordInNote: true, connections: [{ id: "relay:1", name: "我的号", mode: "relay", appId: "wx-test", appSecretId: "app-secret", relayUrl: "https://relay.example.com" }] };
    const app = { secretStorage: { getSecret: (id: string) => {
      if (!/^[a-z0-9-]{1,64}$/.test(id)) throw new Error("Invalid secret ID");
      return id === "app-secret" ? "secret-value" : "";
    } } } as never;
    const router = new WechatTransportRouter(app, settings);
    await router.listAccounts();
    expect(router.errors.join()).toContain("中转令牌");
    expect(() => router.getDraft("relay:1", "draft-1")).toThrow("请先连接");
    expect(auth).toBe("");
  });

  it("distinguishes a short burst limit from the daily quota", async () => {
    setRequestUrlHandler(async () => ({ status: 429, json: { error: "中转请求过于频繁，请稍后再试" } }));
    const client = new WechatRelayClient({ id: "relay:1", name: "我的号" }, "wx-test", "secret-value", "post-publish", "https://relay.example.com");
    await expect(client.getDraft("relay:1", "draft-1")).rejects.toThrow("请求过于频繁");
  });
  it("shows the fixed egress IP before checking WeChat and updates a known draft", async () => {
    const paths: string[] = [];
    let egressHeaders: unknown;
    setRequestUrlHandler(async (options) => {
      const url = String(options.url);
      paths.push(new URL(url).pathname);
      if (url.endsWith("/v2/egress-ip")) { egressHeaders = options.headers; return { status: 200, json: { ips: ["8.8.8.8"] } }; }
      if (url.endsWith("/v2/wechat/check")) return { status: 200, json: { ok: true } };
      if (url.endsWith("/v2/wechat/draft/get")) return { status: 200, json: { title: "旧标题" } };
      if (url.endsWith("/v2/wechat/draft")) return { status: 200, json: { media_id: "draft-1" } };
      throw new Error("unexpected request");
    });
    const client = new WechatRelayClient({ id: "relay:1", name: "我的号" }, "wx-test", "app-secret", "invite", "https://relay.example.com");
    expect(await client.getEgressIps()).toEqual(["8.8.8.8"]);
    expect(paths).toEqual(["/v2/egress-ip"]);
    expect(egressHeaders).toBeUndefined();
    expect(await client.testConnection()).toEqual(["8.8.8.8"]);
    expect(await client.getDraft("relay:1", "draft-1")).toEqual({ title: "旧标题" });
    expect((await client.updateDraft("draft-1", { account_id: "relay:1", title: "新标题", content_html: "<p>正文</p>", thumb_media_id: "cover", publish_now: false })).media_id).toBe("draft-1");
    expect(paths).not.toContain("/cgi-bin/freepublish/submit");
  });
});


describe("image size proxy errors", () => {
  it("explains an HTML 413 proxy response", async () => {
    setRequestUrlHandler(async () => ({ status: 413, get json() { throw new SyntaxError("HTML body"); } }));
    const client = new WechatRelayClient({ id: "relay:1", name: "测试" }, "wx-test", "secret-value", "invite", "https://relay.example.com");
    await expect(client.uploadImage("relay:1", "content", "image.png", "image/png", new ArrayBuffer(10))).rejects.toThrow("图片或请求内容超过中转服务器上限");
  });
});
