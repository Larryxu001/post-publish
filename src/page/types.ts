/** What the plugin hands to the script that runs inside a platform's own page. */
export interface PageJob {
  target: string;
  title: string;
  summary: string;
  html: string;
  /** Sources of pictures, all in the form `qp-asset://<id>`; empty when there is none. */
  cover: string;
  text: string;
  topics: string[];
  cards: string[];
  images: string[];
  /** X / Binance: the article with one marker paragraph where each picture goes. */
  marked?: { html: string; text: string; images: { marker: string; source: string }[] };
  /** Binance: how many links to other sites became plain text. */
  unlinked?: number;
  /** Substack: the ProseMirror document, pictures still addressed as `qp-asset://<id>`. */
  doc?: unknown;
  /** Juejin: the article as Markdown, with the markers of `marked` where pictures go. */
  markdown?: string;
}

export interface Picture { base64: string; mime: string; fileName: string; bytes: number }

export type PageMessage =
  | { type: "progress"; text: string; attention?: boolean }
  | { type: "done"; summary: { url?: string; remoteId?: string }; message: string }
  | { type: "cancelled" }
  | { type: "error"; error: string };

export type Post = (message: unknown) => void;
export interface RunState { cancel: boolean }
export class Stopped extends Error { stopped = true; }

export const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export function fileOf(picture: Picture): File {
  return new File([Uint8Array.from(atob(picture.base64), (char) => char.charCodeAt(0))], picture.fileName, { type: picture.mime });
}

export async function waitFor<T>(find: () => T | null | undefined | false, timeoutMs: number, check: () => void, step = 200): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    check();
    const found = find();
    if (found) return found;
    if (Date.now() > deadline) return null;
    await sleep(step);
  }
}
