import type { App } from "obsidian";

export function isSecretId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9-]{1,64}$/.test(value);
}

/** Account IDs remain unchanged; only new/previously invalid storage keys use this name. */
export function connectionSecretId(connectionId: string): string {
  const candidate = `pp-wechat-secret-${connectionId.replaceAll(":", "-")}`;
  if (isSecretId(candidate)) return candidate;
  // Stable naming for malformed/oversized imported IDs, not a credential hash.
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(connectionId)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return `pp-wechat-secret-${hash.toString(16).padStart(16, "0")}`;
}

/** Where the token of the person's own relay is kept for one account. */
export function inviteSecretIdFor(connectionId: string): string {
  return connectionSecretId(connectionId).replace(/^pp-wechat-secret-/, "media-publish-relay-");
}

export function optionalSecret(app: App, id: string | undefined): string {
  return isSecretId(id) ? app.secretStorage.getSecret(id) ?? "" : "";
}
