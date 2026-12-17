import { prepareRelayImage } from "./image-upload";
import { requestUrl, type RequestUrlParam } from "obsidian";

export interface WechatAccount { id: string; name: string; }

export interface WechatDraftRequest {
  account_id: string;
  title: string;
  content_html: string;
  author?: string;
  digest?: string;
  content_source_url?: string;
  cover_image_url?: string;
  thumb_media_id?: string;
  /** WeChat 1:1 crop, normalized against thumb_media_id's image. */
  pic_crop_1_1?: string;
  need_open_comment?: boolean;
  publish_now: false;
}

export interface WechatDraftResult {
  media_id: string;
  account: WechatAccount;
}

export function normalizeBridgeUrl(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  // People often type only the IP or the domain.
  let url: URL;
  try { url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`); }
  catch { throw new Error("服务器地址不正确，应为 https://服务器IP 或域名"); }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname))) {
    throw new Error("服务器地址必须使用 https（本机调试可用 http://localhost）");
  }
  return url.toString().replace(/\/+$/, "");
}

/** Client for qmblog's WeChat bridge (tools/wechat-bridge). Uses requestUrl, so it works on mobile without CORS. */
export class WechatBridgeClient {
  private readonly baseUrl: string;

  constructor(baseUrl: string, private readonly token: string) {
    this.baseUrl = normalizeBridgeUrl(baseUrl);
    if (!this.baseUrl) throw new Error("尚未设置公众号 Bridge 地址");
    if (!token) throw new Error("尚未设置公众号 Bridge 访问令牌");
  }

  private async call<T>(path: string, init: Omit<RequestUrlParam, "url"> = {}): Promise<T> {
    const response = await requestUrl({
      ...init,
      url: `${this.baseUrl}${path}`,
      headers: { Authorization: `Bearer ${this.token}`, ...(init.headers ?? {}) },
      throw: false,
    });
    let payload: unknown = null;
    try { payload = response.json; } catch { payload = null; }
    if (response.status < 200 || response.status >= 300) {
      const message = payload && typeof payload === "object" && typeof (payload as { error?: unknown }).error === "string"
        ? (payload as { error: string }).error
        : `HTTP ${response.status}`;
      if (response.status === 413) throw new Error("图片或请求内容超过 Bridge 服务器上限，请压缩图片，或联系维护者提高上传上限。");
      throw new Error(response.status === 401 ? "Bridge 访问令牌无效" : message);
    }
    return payload as T;
  }

  async listAccounts(): Promise<WechatAccount[]> {
    const payload = await this.call<{ accounts?: WechatAccount[] }>("/v1/accounts");
    return (payload.accounts ?? []).filter((item) => item && typeof item.id === "string" && typeof item.name === "string");
  }

  async uploadImage(accountId: string, kind: "content" | "cover", fileName: string, contentType: string, data: ArrayBuffer): Promise<{ url?: string; media_id?: string }> {
    const prepared = await prepareRelayImage(fileName, contentType, data);
    const query = new URLSearchParams({ account_id: accountId, kind, filename: prepared.name });
    return this.call(`/v1/wechat/images?${query.toString()}`, { method: "POST", contentType: prepared.type, body: prepared.data });
  }

  async createDraft(body: WechatDraftRequest): Promise<WechatDraftResult> {
    const result = await this.call<WechatDraftResult>("/v1/wechat/publish", {
      method: "POST",
      contentType: "application/json",
      body: JSON.stringify({ ...body, publish_now: false }),
    });
    if (!result?.media_id) throw new Error("Bridge 没有返回草稿 media_id");
    return result;
  }

  async getDraft(_accountId: string, _mediaId: string): Promise<{ title: string }> {
    throw new Error("当前自建 Bridge 尚不支持更新草稿，请选择新建草稿");
  }

  async updateDraft(_mediaId: string, _body: WechatDraftRequest): Promise<WechatDraftResult> {
    throw new Error("当前自建 Bridge 尚不支持更新草稿，请选择新建草稿");
  }
}
