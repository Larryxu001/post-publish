import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
export default defineConfig({ test: { maxWorkers: 2, setupFiles: ["tests/setup-globals.ts"] }, resolve: { alias: { "page-script": fileURLToPath(new URL("./tests/page-script-stub.ts", import.meta.url)), obsidian: fileURLToPath(new URL("./tests/obsidian-stub.ts", import.meta.url)) } } });
