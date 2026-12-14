import { build } from "vite";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("../..", import.meta.url)));
// Use the exact board components without a dev server, SSR or HMR client.
const result = await build({
  configFile: false, publicDir: false, logLevel: "error",
  build: {
    target: "safari18", write: false, cssCodeSplit: false,
    rollupOptions: { input: "macos/MenuBar/desktop.jsx", output: { format: "iife" } }
  }
});
const scripts = result.output.filter(item => item.type === "chunk");
const styles = result.output.filter(item => item.fileName.endsWith(".css"));
if (scripts.length !== 1 || styles.length !== 1) throw new Error("Unexpected desktop assets");
const css = styles[0].source.replaceAll(/\/fonts\/allo\/Allo-(Regular|SemiBold)\.woff2/g,
  path => "data:font/woff2;base64," + readFileSync("public" + path).toString("base64"));
const js = scripts[0].code.replaceAll(/<\/script/gi, "<\\/script");
writeFileSync(process.argv[2], `<!doctype html><html lang="en" class="desktop"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="icon" href="/favicon.svg"><title>AgentTempo</title><style>${css}</style></head>
<body id="studio-app" class="antialiased"><div id="root" style="display:contents"></div>
<script>${js}</script><script>${readFileSync('macos/MenuBar/Reader/host.js','utf8')}</script></body></html>`);
