import { expect, it } from "vitest";
import { PROBES } from "../src/session/probes";

const ask = (href: string, cookie: string) => {
  const url = new URL(href);
  return new Function("location", "document", `return ${PROBES.x}`)({ hostname: url.hostname, pathname: url.pathname }, { cookie, querySelector: () => null }) as Promise<string>;
};

it("tells X's sign-in state from the account cookie", async () => {
  expect(await ask("https://x.com/compose/articles", "lang=zh; twid=u%3D123")).toBe("ready");
  expect(await ask("https://x.com/home", "twid=u%3D123")).toBe("away");
  expect(await ask("https://x.com/compose/articles", "guest_id=1")).toBe("login");
  expect(await ask("https://notx.com/compose/articles", "twid=u%3D123")).toBe("login");
});
