// Obsidian provides these globals at runtime; tests that run in a DOM get simple stand-ins.
const scope = globalThis as Record<string, unknown>;
if (typeof document !== "undefined") {
  scope.activeDocument ??= document;
  scope.activeWindow ??= window;
  scope.createEl ??= (tag: string) => document.createElement(tag);
}
