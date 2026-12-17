import { describe, expect, it } from "vitest";
import { normalizeBridgeUrl } from "../src/bridge-client";
import { WechatRelayClient } from "../src/relay-client";

describe("server address", () => {
  it("adds https when only an IP or a domain was typed", () => {
    expect(normalizeBridgeUrl("203.0.113.7")).toBe("https://203.0.113.7");
    expect(normalizeBridgeUrl(" relay.example.com:8443/ ")).toBe("https://relay.example.com:8443");
    expect(normalizeBridgeUrl("http://localhost:8787")).toBe("http://localhost:8787");
  });
  it("refuses plain http and nonsense in words people understand", () => {
    expect(() => normalizeBridgeUrl("http://203.0.113.7")).toThrow("https");
    expect(() => normalizeBridgeUrl("a b")).toThrow("服务器地址不正确");
  });
  it("names the fields that are still empty", () => {
    expect(() => new WechatRelayClient({ id: "1", name: "n" } as never, "wx1", "s", "", "203.0.113.7")).toThrow("还没填写：中转令牌");
  });
});
