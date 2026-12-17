/** Turns a value read from outside (JSON, frontmatter) into text; objects and missing values become "". */
export function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  return "";
}
