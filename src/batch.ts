import type { BridgeStatus } from "./bridge/protocol";
import type { PublishRun } from "./session/run";

export type BatchState = "waiting" | "running" | "done" | "error" | "cancelled";

/** A platform whose text and pictures are ready; nothing has left this computer yet. */
export interface BatchPrepared {
  /** Things the person should know although sending goes on, such as text that was cut. */
  notes: string[];
  start(say: (text: string) => void): PublishRun;
  dispose(): void;
}

export interface BatchOptions<Id extends string> {
  prepare(id: Id, say: (text: string) => void): Promise<BatchPrepared>;
  onState(id: Id, state: BatchState, text: string, url?: string): void;
}

export interface Batch { done: Promise<Record<"done" | "error" | "cancelled", number>>; cancel(): void }

/** Writes to the platforms one after another. One that fails never keeps the next from running; stopping ends the current one and skips the rest. */
export function startBatch<Id extends string>(ids: readonly Id[], options: BatchOptions<Id>): Batch {
  let stopped = false;
  let current: PublishRun | null = null;
  const one = async (id: Id): Promise<BridgeStatus & { notes?: string[] }> => {
    const skipped: BridgeStatus = { state: "cancelled", text: "已停止，没有发送" };
    if (stopped) return skipped;
    const say = (text: string) => options.onState(id, "running", text);
    let prepared: BatchPrepared | null = null;
    try {
      say("正在准备…");
      prepared = await options.prepare(id, say);
      if (stopped) return skipped;
      current = prepared.start(say);
      const status = await current.done;
      // Only a run inside a platform's page says something when it is stopped, and only that can leave half a draft behind.
      if (status.state === "cancelled") return status.text ? { state: "cancelled", text: "已停止，平台里可能留下写到一半的草稿" } : skipped;
      return { ...status, notes: prepared.notes };
    } catch (error) {
      return { state: "error", error: { message: error instanceof Error ? error.message : String(error) } };
    } finally { current = null; prepared?.dispose(); }
  };
  const work = async () => {
    const counts = { done: 0, error: 0, cancelled: 0 };
    for (const id of ids) options.onState(id, "waiting", "排队中");
    for (const id of ids) {
      const status = await one(id);
      const state = status.state === "done" || status.state === "cancelled" ? status.state : "error";
      counts[state]++;
      const text = state === "error" ? status.error?.message ?? "未知原因" : [status.text, ...(status.notes ?? [])].filter(Boolean).join(" ");
      options.onState(id, state, text, status.url);
    }
    return counts;
  };
  return { done: work(), cancel: () => { stopped = true; current?.cancel(); } };
}
