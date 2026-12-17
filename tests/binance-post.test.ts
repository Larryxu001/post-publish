// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { binancePostText, startBinancePost } from "../src/binance-post";
import { checkWeiboPost } from "../src/external/limits";
import { setRequestUrlHandler } from "./obsidian-stub";

type Call = { url: string; method: string; headers?: Record<string, string>; body: unknown };
const ok = (data: unknown) => ({ status: 200, text: JSON.stringify({ code: "000000", data }) });
const picture = { data: new ArrayBuffer(4), mime: "image/png", name: "a.png" };

function server(publish: () => unknown) {
  const calls: Call[] = [];
  let polls = 0;
  setRequestUrlHandler(async (options) => {
    const call = options as unknown as Call;
    calls.push(call);
    if (call.url.endsWith("/image/presignedUrl")) return ok({ presignedUrl: "https://store.example/put?sig=1", fileTicket: "t" });
    if (call.url.startsWith("https://store.example")) return { status: 200, text: "" };
    if (call.url.endsWith("/image/imageStatus")) return ok(polls++ ? { status: 1, imageUrl: "https://img/1.png" } : { status: 0 });
    return publish();
  });
  return { calls, posts: () => calls.filter((call) => call.url.endsWith("/content/add")) };
}

describe("Binance short posts", () => {
  it("uploads pictures, publishes once and keeps the key away from the storage server", async () => {
    const { calls, posts } = server(() => ok({ id: 9, shareLink: "https://www.binance.com/square/post/9" }));
    const status = await startBinancePost({ text: "hi $BTC", pictures: [picture] }, "KEY", () => undefined, 1).done;
    expect(status).toMatchObject({ state: "done", url: "https://www.binance.com/square/post/9" });
    expect(posts()).toHaveLength(1);
    expect(JSON.parse(posts()[0]!.body as string)).toEqual({ contentType: 1, bodyTextOnly: "hi $BTC", imageList: ["https://img/1.png"] });
    expect(JSON.stringify(calls.find((call) => call.url.startsWith("https://store.example")))).not.toContain("KEY");
  });

  it("explains a refusal and never claims failure when the answer was lost", async () => {
    server(() => ({ status: 200, text: JSON.stringify({ code: "220003", message: "x" }) }));
    expect((await startBinancePost({ text: "a", pictures: [] }, "K", () => undefined).done).error?.message).toContain("API Key");
    for (const lost of [() => ({ status: 504, text: "" }), () => { throw new Error("net"); }]) {
      server(lost);
      const status = await startBinancePost({ text: "a", pictures: [] }, "K", () => undefined).done;
      expect(status.text).toContain("可能已经发出去了");
      expect(status.url).toBeUndefined();
    }
  });

  it("publishes nothing once stopped", async () => {
    const { posts } = server(() => ok({}));
    const run = startBinancePost({ text: "a", pictures: [picture] }, "K", () => undefined, 1);
    run.cancel();
    expect((await run.done).state).toBe("cancelled");
    expect(posts()).toHaveLength(0);
  });

  it("writes topics Binance's way and allows four pictures", () => {
    expect(binancePostText(" 正文 ", ["BTC", "教程"])).toBe("正文\n\n#BTC #教程");
    expect(checkWeiboPost({ text: "a", topics: [], images: 4 }, "binance-post")).toEqual([]);
    expect(checkWeiboPost({ text: "a", topics: [], images: 5 }, "binance-post")[0]?.message).toContain("币安短文最多 4 张");
  });
});
