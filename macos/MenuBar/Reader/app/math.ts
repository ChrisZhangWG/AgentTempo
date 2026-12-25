import katex from "katex";
import { decodeHTML } from "entities";

// WKWebView renders native MathML, so we need neither a font bundle nor a CDN.
// Only the parser's generated markup is trusted. Keep the visible text in
// lockstep with DOM Range offsets used by annotations and speech.
export function formula(tex: string, display: boolean) {
  if (!tex.trim() || tex.length > 4096) return;
  try {
    const mathML = katex.renderToString(tex.trim(), {
      output: "mathml", displayMode: display, throwOnError: true,
      trust: false, maxExpand: 300, maxSize: 12, strict: "ignore",
    })
      // WebKit can drop the enlarged summation glyph with system math fonts.
      .replaceAll("<mo>∑</mo>", '<mo largeop="false">∑</mo>')
      .replace(/<annotation\b[^>]*>[\s\S]*?<\/annotation>/g, "");
    const text = decodeHTML(mathML.replace(/<[^>]+>/g, ""));
    if (text) return { text, mathML };
  } catch {
    // Preserve the source for invalid or unsupported TeX.
  }
}
