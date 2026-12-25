import assert from "node:assert/strict";
import test from "node:test";
import { ANNOTATION_ESCAPE_CONFIRMATION_MS, resolveAnnotationEscape } from "../app/annotation-escape";
import { convertClipboardContent, parseMarkdownBlocks, safeLinkHref } from "../app/markdown";

const fixture = `# Review plan

A paragraph with **bold**, *emphasis*, \`inline code\`, ~~old text~~, and an [external link](https://example.com).

- [x] First bullet
  - Nested bullet
- Second bullet

3. Inspect the result
4. Improve the result

> A quoted **recommendation**.

\`\`\`js
const total = rows.filter(Boolean).length;
\`\`\`

| Item | Status | Score |
| :--- | :----: | ----: |
| Copy \\| paste | **Ready** | 9 |
| Link | [Docs](https://example.com/docs) | 10 |

##### Fifth level
###### Sixth level`;

test("parses common Codex Markdown into structured reading blocks", () => {
  const blocks = parseMarkdownBlocks(fixture);
  const kinds = blocks.map((block) => block.kind);

  assert.equal(blocks[0].kind, "heading");
  assert.equal(blocks[0].level, 1);
  assert.ok(kinds.includes("bullet"));
  assert.ok(kinds.includes("numbered"));
  assert.ok(kinds.includes("quote"));
  assert.ok(kinds.includes("code"));
  assert.ok(kinds.includes("table"));
  assert.deepEqual(
    blocks.filter((block) => block.kind === "heading").slice(-2).map((block) => block.level),
    [5, 6],
  );

  const paragraph = blocks.find((block) => block.kind === "paragraph");
  assert.ok(paragraph);
  assert.deepEqual(
    new Set(paragraph.styles.map((style) => style.type)),
    new Set(["strong", "emphasis", "code", "delete", "link"]),
  );
  assert.equal(paragraph.styles.find((style) => style.type === "link")?.href, "https://example.com");

  const bullets = blocks.filter((block) => block.kind === "bullet");
  assert.equal(bullets[0].checked, true);
  assert.equal(bullets[1].depth, 1);
  assert.equal(blocks.find((block) => block.kind === "code")?.codeLanguage, "js");

  const table = blocks.find((block) => block.kind === "table");
  assert.equal(table?.tableRows?.length, 3);
  assert.deepEqual(table?.tableAlignments, ["left", "center", "right"]);
  assert.ok(table?.text.includes("Copy | paste"));
});

test("prefers Markdown copied with the Codex copy button", () => {
  const result = convertClipboardContent("## Heading\n\n- Item", "<div><h2>Heading</h2><ul><li>Item</li></ul></div>");
  assert.equal(result.source, "markdown");
  assert.equal(result.text, "## Heading\n\n- Item");
});

test("removes Codex-only annotation directives from new and previously saved reader text", () => {
  const directive = ':codex-annotation{index="1"}';
  const pasted = convertClipboardContent(`Before\n\n${directive} 对 Adaptive Theory 的理解\n\nAfter`, "");
  assert.doesNotMatch(pasted.text, /codex-annotation/);
  assert.match(pasted.text, /对 Adaptive Theory 的理解/);

  const rendered = parseMarkdownBlocks(`Before\n\n${directive} 对 Adaptive Theory 的理解`);
  assert.equal(rendered[1]?.text, "对 Adaptive Theory 的理解");
  assert.ok(rendered.every((block) => !block.text.includes("codex-annotation")));
});

test("keeps Codex annotation labels visually distinct without making them clickable", () => {
  const [block] = parseMarkdownBlocks('Checked. :codex-annotation{index="2"} Annotation 2');
  const annotationLabel = block.styles.find((style) => style.type === "link");

  assert.equal(block.text, "Checked. Annotation 2");
  assert.deepEqual(annotationLabel, {
    start: "Checked. ".length,
    end: "Checked. Annotation 2".length,
    type: "link",
    href: undefined,
    title: null,
  });
});

test("normalizes visual Codex bullets when a response is selected instead of copied", () => {
  const result = convertClipboardContent(
    "1. Obsidian：三端都有完整副本\n\nWindows、Mac、手机都保存完整 Obsidian 库。\n\n• Mac 与手机仍可直接同步；\n• Windows 不是必经中转站；\n• Windows 和 Mac 均开启 Syncthing 文件版本保留。",
    "",
  );

  assert.equal(result.source, "markdown");
  assert.match(result.text, /^- Mac 与手机仍可直接同步；$/m);
  assert.equal(parseMarkdownBlocks(result.text).filter((block) => block.kind === "bullet").length, 3);
});

test("recovers a standalone numbered Codex heading from rich selection HTML", () => {
  const result = convertClipboardContent(
    "1. Obsidian：三端都有完整副本\nWindows、Mac、手机都保存完整 Obsidian 库。\nMac 与手机仍可直接同步；",
    "<div><p><strong>1. Obsidian：三端都有完整副本</strong></p><p>Windows、Mac、手机都保存完整 Obsidian 库。</p><div>• Mac 与手机仍可直接同步；</div></div>",
  );

  assert.equal(result.source, "rich");
  assert.match(result.text, /^## 1\. Obsidian：三端都有完整副本$/m);
  assert.match(result.text, /^- Mac 与手机仍可直接同步；$/m);
  assert.deepEqual(parseMarkdownBlocks(result.text).map((block) => block.kind), ["heading", "paragraph", "bullet"]);
});

test("restores Markdown structure from a manually copied rich response", () => {
  const result = convertClipboardContent(
    "Heading\nItem\nDone",
    "<h2>Heading</h2><ul><li>Item</li></ul><p><strong>Done</strong></p>",
  );

  assert.equal(result.source, "rich");
  assert.match(result.text, /^## Heading/m);
  assert.match(result.text, /^- Item/m);
  assert.match(result.text, /\*\*Done\*\*/);
});

test("does not activate unsafe link protocols", () => {
  assert.equal(safeLinkHref("javascript:alert(1)"), undefined);
  assert.equal(safeLinkHref("data:text/html,bad"), undefined);
  assert.equal(safeLinkHref("https://example.com"), "https://example.com");

  const blocks = parseMarkdownBlocks("[unsafe](javascript:alert(1)) and [safe](https://example.com)");
  const links = blocks[0].styles.filter((style) => style.type === "link");
  assert.equal(links[0].href, undefined);
  assert.equal(links[1].href, "https://example.com");
});

test("keeps loose list continuations and nested content with their owning item", () => {
  const blocks = parseMarkdownBlocks(`- First

  continuation

  - nested

  closing

- Next`);

  assert.deepEqual(
    blocks.map(({ kind, text, depth, listContinuation }) => ({ kind, text, depth, listContinuation: Boolean(listContinuation) })),
    [
      { kind: "bullet", text: "First", depth: 0, listContinuation: false },
      { kind: "paragraph", text: "continuation", depth: 0, listContinuation: true },
      { kind: "bullet", text: "nested", depth: 1, listContinuation: false },
      { kind: "paragraph", text: "closing", depth: 0, listContinuation: true },
      { kind: "bullet", text: "Next", depth: 0, listContinuation: false },
    ],
  );
  assert.ok(blocks.every((block) => block.kind === "rule" || block.text.trim()));
});

test("uses rich clipboard structure for code that resembles Markdown", () => {
  const result = convertClipboardContent(
    "# this is a code comment\n- this is output",
    "<pre><code># this is a code comment\n- this is output</code></pre>",
  );

  assert.equal(result.source, "rich");
  assert.match(result.text, /^```\n# this is a code comment\n- this is output\n```$/);
  assert.equal(parseMarkdownBlocks(result.text)[0].kind, "code");
});

test("decodes entities in prose while preserving literal inline code", () => {
  const [paragraph] = parseMarkdownBlocks("A &amp; B &copy; &#169; &#x1F600; and `&amp;`");
  assert.equal(paragraph.text, "A & B © © 😀 and &amp;");
  assert.equal(paragraph.styles.find((style) => style.type === "code")?.start, paragraph.text.indexOf("&amp;"));
});

test("creates stable duplicate-safe heading targets", () => {
  const blocks = parseMarkdownBlocks("## Details\n\n## Details\n\n## 中文 标题");
  assert.deepEqual(blocks.map((block) => block.headingId), ["details", "details-2", "中文-标题"]);
  assert.equal(safeLinkHref("#中文-标题"), "#中文-标题");
});

test("keeps a quoted nested list inside its outer list item", () => {
  const blocks = parseMarkdownBlocks(`- Outer

  > Context
  > - Quoted child

- Sibling`);

  assert.deepEqual(
    blocks.map(({ kind, text, depth, quoteDepth, listContinuation }) => ({
      kind,
      text,
      depth,
      quoteDepth,
      listContinuation: Boolean(listContinuation),
    })),
    [
      { kind: "bullet", text: "Outer", depth: 0, quoteDepth: 0, listContinuation: false },
      { kind: "quote", text: "Context", depth: 0, quoteDepth: 1, listContinuation: true },
      { kind: "bullet", text: "Quoted child", depth: 1, quoteDepth: 1, listContinuation: false },
      { kind: "bullet", text: "Sibling", depth: 0, quoteDepth: 0, listContinuation: false },
    ],
  );
});

test("renders Codex writing directives as editable document blocks", () => {
  const blocks = parseMarkdownBlocks(`Before

:::writing{variant="document" id="12345"}
First paragraph.

Second paragraph.
:::

After`);

  assert.deepEqual(blocks.map((block) => block.kind), ["paragraph", "document", "paragraph"]);
  assert.equal(blocks[1].text, "First paragraph.\n\nSecond paragraph.");
});

test("preserves a copied Codex editable document card", () => {
  const result = convertClipboardContent(
    "A revisable framework.\n\nA second paragraph.",
    '<section data-writing-block="true"><button aria-label="Edit">Edit</button><button aria-label="Copy">Copy</button><p>A revisable framework.</p><p>A second paragraph.</p></section>',
  );

  assert.equal(result.source, "rich");
  assert.match(result.text, /^:::still-reader-document/m);
  assert.equal(parseMarkdownBlocks(result.text)[0].kind, "document");
});

test("requires a double Escape to discard a new annotation draft", () => {
  const firstEscape = resolveAnnotationEscape(true, 0, 1_000);
  assert.deepEqual(firstEscape, { shouldClose: false, nextEscapeAt: 1_000 });

  const secondEscape = resolveAnnotationEscape(true, firstEscape.nextEscapeAt, 1_000 + ANNOTATION_ESCAPE_CONFIRMATION_MS - 1);
  assert.deepEqual(secondEscape, { shouldClose: true, nextEscapeAt: 0 });
});

test("requires a double Escape to discard an edited annotation draft", () => {
  const firstEscape = resolveAnnotationEscape(true, 0, 2_000);
  const lateEscape = resolveAnnotationEscape(true, firstEscape.nextEscapeAt, 2_000 + ANNOTATION_ESCAPE_CONFIRMATION_MS + 1);
  assert.deepEqual(lateEscape, { shouldClose: false, nextEscapeAt: 2_000 + ANNOTATION_ESCAPE_CONFIRMATION_MS + 1 });

  const secondEscape = resolveAnnotationEscape(true, lateEscape.nextEscapeAt, lateEscape.nextEscapeAt + 1);
  assert.deepEqual(secondEscape, { shouldClose: true, nextEscapeAt: 0 });
});

test("keeps a Codex document card when its plain-text fallback contains Markdown", () => {
  const result = convertClipboardContent(
    "**Recommendation**\n\nA revisable framework.",
    '<section data-writing-block="true"><button aria-label="Edit">Edit</button><button aria-label="Copy">Copy</button><p><strong>Recommendation</strong></p><p>A revisable framework.</p></section>',
  );

  assert.equal(result.source, "rich");
  assert.equal(parseMarkdownBlocks(result.text)[0].kind, "document");
});

test("mixed Codex copy keeps Markdown tables and diagrams even with HTML code", () => {
  const text = "# Plan\n\n```text\nA → B\n```\n\n|A|B|\n|---|---:|\n|1|2|";
  const html = "<h1>Plan</h1><pre><code>A → B</code></pre><table></table>";
  const converted = convertClipboardContent(text, html);
  assert.equal(converted.text, text);
  assert.deepEqual(parseMarkdownBlocks(converted.text).map(b => b.kind), ["heading", "code", "table"]);
});

test("math in prose, displays and tables preserves surrounding text offsets", () => {
  const [p, display, table, code] = parseMarkdownBlocks(String.raw`其中 \(H_i\) 是 **工时**。

\[
\frac{\sum_{j=1}^{K} F_j}{Q}
\]

| 参数 | 意义 |
|---|---|
| \(K\) | 数量 |

` + "`\\(K\\)`");
  assert.equal(p.text.slice(p.styles[1].start,p.styles[1].end), "工时");
  assert.match(p.styles[0].mathML!, /<msub>/);
  assert.match(display.styles[0].mathML!, /<mfrac>/);
  assert.doesNotMatch(display.styles[0].mathML!, /<annotation/);
  assert.equal(table.styles[0].type, "math");
  assert.equal(code.styles[0].type, "code");
});

test("invalid math stays readable and untrusted commands cannot create HTML links", () => {
  const bad = "\\(\\notARealCommand{1}\\)";
  assert.equal(parseMarkdownBlocks(bad)[0].text, bad);
  const link = parseMarkdownBlocks("\\(\\href{javascript:bad}{x}\\)")[0];
  assert.doesNotMatch(link.styles[0]?.mathML ?? "", /href=|<script|<a /i);
});
