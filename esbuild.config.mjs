import esbuild from "esbuild";
import process from "node:process";
import { readFileSync } from "node:fs";

const production = process.argv[2] === "production";

/** `import script from "page-script"`: everything in src/page bundled into one string that runs inside a platform's page. */
const pageScript = {
  name: "page-script",
  setup(build) {
    build.onResolve({ filter: /^page-script$/ }, () => ({ path: "page-script", namespace: "page-script" }));
    build.onLoad({ filter: /.*/, namespace: "page-script" }, async () => {
      const result = await esbuild.build({ entryPoints: ["src/page/entry.ts"], bundle: true, write: false, metafile: true, format: "iife", target: "es2022", charset: "ascii", minify: production });
      return { contents: result.outputFiles[0].text, loader: "text", watchFiles: Object.keys(result.metafile.inputs).map((file) => new URL(file, import.meta.url).pathname.replace(/^\/(\w:)/, "$1")) };
    });
  },
};

const context = await esbuild.context({
  banner: { js: `/*! highlight.js\n${readFileSync(new URL("./node_modules/highlight.js/LICENSE", import.meta.url), "utf8")}*/\n/*! Bundled font subset (Zhuque Fangsong), SIL Open Font License 1.1\n${readFileSync(new URL("./fonts/OFL.txt", import.meta.url), "utf8").replaceAll("*/", "* /")}*/` },
  loader: { ".woff2": "base64" },
  entryPoints: ["src/main.ts"],
  bundle: true,
  plugins: [pageScript],
  external: ["obsidian", "electron", "@codemirror/state", "@codemirror/view"],
  format: "cjs",
  target: "es2022",
  logLevel: "info",
  sourcemap: production ? false : "inline",
  minify: production,
  outfile: "main.js",
});

if (production) {
  await context.rebuild();
  await context.dispose();
} else {
  await context.watch();
}
