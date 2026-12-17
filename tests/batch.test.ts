import { describe, expect, it, vi } from "vitest";
import { type BatchPrepared, startBatch } from "../src/batch";
import type { BridgeStatus } from "../src/bridge/protocol";

const ready = (status: BridgeStatus | Promise<BridgeStatus>, extra: Partial<BatchPrepared> = {}): BatchPrepared =>
  ({ notes: [], dispose: vi.fn(), start: () => ({ done: Promise.resolve(status), cancel: vi.fn() }), ...extra });

describe("startBatch", () => {
  it("writes to one platform at a time, in order", async () => {
    const log: string[] = [];
    const { done } = startBatch(["a", "b"], {
      prepare: async (id) => { log.push(`prepare ${id}`); return ready(new Promise((resolve) => setTimeout(() => { log.push(`end ${id}`); resolve({ state: "done" }); }, 5))); },
      onState: () => {},
    });
    expect(await done).toEqual({ done: 2, error: 0, cancelled: 0 });
    expect(log).toEqual(["prepare a", "end a", "prepare b", "end b"]);
  });

  it("carries on after a platform fails, whether while preparing or while writing", async () => {
    const states: string[] = [];
    const broken = ready({ state: "error", error: { message: "平台改版" } });
    const { done } = startBatch(["a", "b", "c"], {
      prepare: async (id) => { if (id === "a") throw new Error("没有标题"); return id === "b" ? broken : ready({ state: "done", text: "写好了" }, { notes: ["图片只取了前 4 张。"] }); },
      onState: (id, state, text) => { if (state !== "waiting" && state !== "running") states.push(`${id} ${state} ${text}`); },
    });
    expect(await done).toEqual({ done: 1, error: 2, cancelled: 0 });
    expect(states).toEqual(["a error 没有标题", "b error 平台改版", "c done 写好了 图片只取了前 4 张。"]);
    expect(broken.dispose).toHaveBeenCalled();
  });

  it("stops the current platform and never starts the rest", async () => {
    let finish!: (status: BridgeStatus) => void;
    const prepare = vi.fn(async () => ready({ state: "done" }, { start: () => ({ done: new Promise<BridgeStatus>((resolve) => { finish = resolve; }), cancel: () => finish({ state: "cancelled", text: "已取消" }) }) }));
    const batch = startBatch(["a", "b"], { prepare, onState: () => {} });
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    batch.cancel();
    expect(await batch.done).toEqual({ done: 0, error: 0, cancelled: 2 });
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it("does not send what finished preparing after the stop", async () => {
    let give!: (prepared: BatchPrepared) => void;
    const batch = startBatch(["a"], { prepare: () => new Promise((resolve) => { give = resolve; }), onState: () => {} });
    const start = vi.fn();
    batch.cancel();
    give(ready({ state: "done" }, { start }));
    expect((await batch.done).cancelled).toBe(1);
    expect(start).not.toHaveBeenCalled();
  });
});
