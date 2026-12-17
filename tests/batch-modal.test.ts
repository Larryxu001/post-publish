// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, TFile } from "obsidian";
import { DEFAULT_SETTINGS } from "../src/defaults";
import type PostPublishPlugin from "../src/main";

const host = vi.hoisted(() => ({ prepare: vi.fn(), confirm: true, log: [] as string[] }));
vi.mock("obsidian", () => ({
  Component: class { load(): void {} unload(): void {} },
  Notice: class {},
  setIcon: () => {},
  Modal: class {
    constructor(public app: unknown) {}
    modalEl = document.createElement("div");
    contentEl = this.modalEl.appendChild(document.createElement("div"));
    setTitle(): void {}
    onOpen(): void {}
    onClose(): void {}
    open(): void { document.body.append(this.modalEl); this.onOpen(); }
    close(): void { this.onClose(); this.modalEl.remove(); }
  },
}));
vi.mock("../src/accessible-name", () => ({ setName: () => {} }));
vi.mock("../src/secret-storage", () => ({ optionalSecret: () => "key" }));
vi.mock("../src/session/accounts", () => ({ savedAccount: (_app: unknown, id: string) => (id === "x" ? { name: "larry" } : null) }));
vi.mock("../src/session/page-window", () => ({ windowAvailable: () => true }));
vi.mock("../src/binance-post", () => ({ BINANCE_KEY_ID: "key" }));
vi.mock("../src/binance-post-confirm", () => ({ BinancePostConfirm: class { constructor(_app: unknown, _post: unknown, private answer: (yes: boolean) => void) {} open(): void { host.log.push("ask"); this.answer(host.confirm); } } }));
vi.mock("../src/batch-send", async () => {
  const limits: Record<string, number> = { xhs: 20, "weibo-article": 32, zhihu: 100 };
  return { TITLE_LIMIT: limits, batchTitle: (_f: unknown, name: string) => name, titleTooLong: (title: string, id: string) => id in limits && title.length > limits[id]!, prepareTarget: host.prepare };
});

import { BatchPublishModal } from "../src/batch-modal";

type ElementOptions = { cls?: string; text?: string; href?: string; attr?: Record<string, string> };
const define = (name: string, value: unknown) => Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value });

beforeEach(() => {
  define("createEl", function (this: HTMLElement, tag: string, options: ElementOptions = {}) {
    const el = document.createElement(tag);
    if (options.cls) el.className = options.cls;
    if (options.text) el.textContent = options.text;
    for (const [key, value] of Object.entries(options.attr ?? {})) el.setAttribute(key, value);
    this.append(el);
    return el;
  });
  define("createDiv", function (this: HTMLElement, options?: ElementOptions) { return this.createEl("div", options); });
  define("createSpan", function (this: HTMLElement, options?: ElementOptions) { return this.createEl("span", options); });
  define("addClass", function (this: HTMLElement, ...names: string[]) { this.classList.add(...names); });
  define("toggleClass", function (this: HTMLElement, name: string, on: boolean) { this.classList.toggle(name, on); });
  define("setText", function (this: HTMLElement, text: string) { this.textContent = text; });
  define("empty", function (this: HTMLElement) { this.replaceChildren(); });
  host.log = [];
  host.confirm = true;
  host.prepare.mockReset();
  host.prepare.mockImplementation(async (context: { confirmPost(post: object): Promise<boolean> }, id: string) => {
    if (id === "binance-post" && !(await context.confirmPost({}))) throw new Error("你没有确认，所以没有发布");
    return { notes: [], dispose: () => {}, start: () => { host.log.push(`send ${id}`); return { done: Promise.resolve({ state: "done", text: "写好了" }), cancel: () => {} }; } };
  });
});
afterEach(() => document.body.replaceChildren());

function open(targets: string[], basename = "短标题") {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.external.batchTargets = targets;
  settings.wechat.bridgeUrl = "https://example.com";
  const plugin = { settings, saveSettings: vi.fn(async () => {}), openPublish: vi.fn() };
  const app = { metadataCache: { getFileCache: () => null } };
  const modal = new BatchPublishModal(app as unknown as App, { basename } as TFile, plugin as unknown as PostPublishPlugin);
  modal.open();
  return { modal, plugin };
}
const row = (label: string) => [...document.querySelectorAll<HTMLElement>(".qp-batch-row")].find((el) => el.querySelector(".qp-batch-name")!.textContent === label)!;
const box = (label: string) => row(label).querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const send = () => document.querySelector<HTMLButtonElement>(".mod-cta")!;
const status = () => document.querySelector(".pp-wechat-status")!.textContent;
const finished = () => vi.waitFor(() => expect(status()).toMatch(/完成/));

describe("BatchPublishModal", () => {
  it("starts with signed-in platforms and never with the one that publishes at once", () => {
    open([]);
    expect([box("公众号").checked, box("X 文章").checked, box("知乎").checked, box("币安短文").checked]).toEqual([true, true, false, false]);
  });

  it("sends to every ticked platform and remembers the choice", async () => {
    const { plugin } = open(["wechat", "zhihu"]);
    expect(send().textContent).toBe("发送到 2 个平台");
    send().click();
    await finished();
    expect(host.log).toEqual(["send wechat", "send zhihu"]);
    expect(plugin.settings.external.batchTargets).toEqual(["wechat", "zhihu"]);
    expect(row("知乎").dataset.state).toBe("done");
  });

  it("leaves only the failed platform ticked, so a second press repeats just that one", async () => {
    const works = host.prepare.getMockImplementation()!;
    let broken = true;
    host.prepare.mockImplementation(async (...args: unknown[]) => { if (args[1] === "wechat" && broken) throw new Error("IP 不在白名单"); return works(...args) as unknown; });
    open(["wechat", "zhihu"]);
    send().click();
    await finished();
    expect(row("公众号").textContent).toContain("IP 不在白名单");
    expect([box("公众号").checked, box("知乎").checked]).toEqual([true, false]);
    broken = false;
    send().click();
    await vi.waitFor(() => expect(row("公众号").dataset.state).toBe("done"));
    expect(host.log).toEqual(["send zhihu", "send wechat"]);
  });

  it("asks about the public post before anything is sent", async () => {
    open(["wechat", "binance-post"]);
    send().click();
    await finished();
    expect(host.log).toEqual(["ask", "send wechat", "send binance-post"]);
  });

  it("never sends the public post without a yes, and still does the others", async () => {
    host.confirm = false;
    open(["wechat", "binance-post"]);
    send().click();
    await finished();
    expect(host.log).toEqual(["ask", "send wechat"]);
    expect(row("币安短文").dataset.state).toBe("error");
  });

  it("wants a shorter title instead of cutting it", () => {
    open(["xhs"], "这是一个比小红书允许的二十个字还要长出不少的文章标题");
    expect(send().disabled).toBe(true);
    const input = row("小红书").querySelector<HTMLInputElement>(".qp-batch-title input")!;
    input.value = "短一点";
    input.dispatchEvent(new Event("input"));
    expect(send().disabled).toBe(false);
  });

  it("does not close halfway, except when the plugin is switched off", async () => {
    const works = host.prepare.getMockImplementation()!;
    let finish!: (status: object) => void;
    host.prepare.mockImplementation(async (...args: unknown[]) => ({ ...(await works(...args) as object), start: () => ({ done: new Promise((resolve) => { finish = resolve; }), cancel: () => finish({ state: "cancelled" }) }) }));
    const { modal } = open(["wechat"]);
    send().click();
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    modal.close();
    expect(document.querySelector(".qp-batch-row")).not.toBeNull();
    modal.shutdown();
    expect(document.querySelector(".qp-batch-row")).toBeNull();
  });
});
