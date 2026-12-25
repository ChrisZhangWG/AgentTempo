import { Marked, Lexer, type Token, type Tokens } from "marked";
import { decodeHTML } from "entities";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

import { formula } from "./math";

const readerLexer = new Marked({
  gfm: true, breaks: true,
  extensions: [{
    name: "formula", level: "inline",
    start(src) { return src.search(/\\[([]|\$\$/); },
    tokenizer(src) {
      const match = /^(?:\\\[([\s\S]*?)\\\]|\\\(([^\n]*?)\\\)|\$\$([\s\S]*?)\$\$)/.exec(src);
      if (!match) return;
      const display = match[2] === undefined;
      const result = formula(match[1] ?? match[2] ?? match[3], display);
      return { type: "formula", raw: match[0], text: match[0], display, ...result };
    },
  }],
});

export type MarkdownStyle = {
  start: number;
  end: number;
  type: "strong" | "emphasis" | "code" | "link" | "delete" | "math" | "display";
  mathML?: string;
  href?: string;
  title?: string | null;
};

export type MarkdownTableCell = {
  start: number;
  end: number;
};

export type MarkdownBlock = {
  kind: "paragraph" | "heading" | "quote" | "bullet" | "numbered" | "code" | "rule" | "table" | "document";
  text: string;
  styles: MarkdownStyle[];
  level?: number;
  marker?: string;
  depth?: number;
  checked?: boolean;
  quoteDepth?: number;
  codeLanguage?: string;
  tableRows?: MarkdownTableCell[][];
  tableAlignments?: Array<"left" | "center" | "right">;
  headingId?: string;
  listContinuation?: boolean;
};

export type ClipboardConversion = {
  text: string;
  source: "markdown" | "rich" | "plain";
};

// Codex can attach this rendering-only marker to a response when it carries
// an inline review annotation. It is not part of the response content, so it
// must never appear in the reader, including in drafts saved before this fix.
const CODEX_ANNOTATION_DIRECTIVE = /:codex-annotation\{\s*index\s*=\s*"[^"\r\n]+"\s*\}[\t ]*/g;
const CODEX_ANNOTATION_LABEL = /:codex-annotation\{\s*index\s*=\s*"([^"\r\n]+)"\s*\}[\t ]*(Annotation[\t ]+\d+)/gi;

export function stripCodexPresentationDirectives(value: string) {
  return value
    // Codex shows these labels as warm accent links. Still Reader does not
    // need their private destination, but it should retain the visual cue.
    // An intentionally non-navigable URL keeps the existing inline-link style
    // while safeLinkHref() prevents the rendered text from becoming an anchor.
    .replace(CODEX_ANNOTATION_LABEL, (_match, index: string, label: string) => `[${label}](codex-annotation:${index})`)
    .replace(CODEX_ANNOTATION_DIRECTIVE, "")
    .replace(/^[\t ]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n");
}

function stripHtml(value: string) {
  return decodeHTML(value
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " "));
}

export function safeLinkHref(value?: string) {
  if (!value) return undefined;
  const href = value.trim();
  if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href) || /^#[\p{L}\p{N}_-]+$/u.test(href)) return href;
  return undefined;
}

function flattenInlineTokens(tokens: Token[]) {
  const styles: MarkdownStyle[] = [];
  let text = "";

  const append = (value: string) => {
    text += value;
  };

  const walk = (items: Token[]) => {
    for (const token of items) {
      const nested = "tokens" in token && Array.isArray(token.tokens) ? token.tokens : undefined;

      if (token.type === "formula") {
        const start = text.length;
        append(token.text);
        if (token.mathML) styles.push({ start, end: text.length, type: token.display ? "display" : "math", mathML: token.mathML });
      } else if (token.type === "br") {
        append("\n");
      } else if (token.type === "codespan") {
        const start = text.length;
        append(token.text);
        styles.push({ start, end: text.length, type: "code" });
      } else if (token.type === "strong" || token.type === "em" || token.type === "del" || token.type === "link") {
        const start = text.length;
        if (nested?.length) walk(nested);
        else append("text" in token ? String(token.text) : "");
        const type = token.type === "em"
          ? "emphasis"
          : token.type === "del"
            ? "delete"
            : token.type;
        styles.push({
          start,
          end: text.length,
          type,
          href: token.type === "link" ? safeLinkHref(token.href) : undefined,
          title: token.type === "link" ? token.title : undefined,
        });
      } else if (token.type === "image") {
        const start = text.length;
        append(token.text ? `[Image: ${token.text}]` : "[Image]");
        const href = safeLinkHref(token.href);
        if (href) styles.push({ start, end: text.length, type: "link", href, title: token.title });
      } else if (token.type === "html") {
        append(stripHtml(token.text));
      } else if (nested?.length) {
        walk(nested);
      } else if ("text" in token && typeof token.text === "string") {
        append(decodeHTML(token.text));
      }
    }
  };

  walk(tokens);
  return { text, styles };
}

function inlineFromSource(source: string) {
  return flattenInlineTokens(Lexer.lexInline(source, { ...readerLexer.defaults }));
}

function parseMarkdownSegment(source: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const headingIds = new Map<string, number>();

  const uniqueHeadingId = (value: string) => {
    const base = value
      .normalize("NFKD")
      .toLocaleLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .trim()
      .replace(/[\s_]+/g, "-")
      .replace(/-+/g, "-") || "section";
    const count = (headingIds.get(base) ?? 0) + 1;
    headingIds.set(base, count);
    return count === 1 ? base : `${base}-${count}`;
  };

  const addInlineBlock = (
    kind: MarkdownBlock["kind"],
    tokens: Token[],
    extras: Omit<MarkdownBlock, "kind" | "text" | "styles"> = {},
  ) => {
    const parsed = flattenInlineTokens(tokens);
    if (parsed.text || kind === "rule" || kind === "bullet" || kind === "numbered") {
      const block = { kind, ...parsed, ...extras };
      blocks.push(block);
      return block;
    }
    return undefined;
  };

  const addList = (list: Tokens.List, depth: number, quoteDepth: number) => {
    const start = typeof list.start === "number" ? list.start : 1;

    list.items.forEach((item, itemIndex) => {
      const contentTokens = item.tokens.filter((token) => token.type !== "checkbox" && token.type !== "space");
      let primaryAdded = false;

      const addPrimary = (token?: Token) => {
        const primaryInline = token && "tokens" in token && Array.isArray(token.tokens)
          ? token.tokens
          : token?.type === "code"
            ? [{ type: "codespan", raw: token.raw, text: token.text } as Tokens.Codespan]
            : Lexer.lexInline(token && "text" in token
              ? String(token.text).replace(/^\[[ xX]\]\s*/, "")
              : "", { ...readerLexer.defaults });

        addInlineBlock(list.ordered ? "numbered" : "bullet", primaryInline, {
          marker: list.ordered ? `${start + itemIndex}.` : undefined,
          depth,
          checked: item.task ? Boolean(item.checked) : undefined,
          quoteDepth,
        });
        primaryAdded = true;
      };

      for (const token of contentTokens) {
        if (token.type === "list") {
          if (!primaryAdded) addPrimary();
          addList(token as Tokens.List, depth + 1, quoteDepth);
          continue;
        }

        if (!primaryAdded) {
          addPrimary(token);
          continue;
        }

        if (token.type === "code") {
          blocks.push({
            kind: "code",
            text: token.text,
            styles: [],
            codeLanguage: token.lang,
            depth,
            quoteDepth,
            listContinuation: true,
          });
        } else if (token.type === "blockquote") {
          walkBlocks((token as Tokens.Blockquote).tokens, quoteDepth + 1, { depth, listContinuation: true });
        } else {
          const inline = "tokens" in token && Array.isArray(token.tokens)
            ? token.tokens
            : Lexer.lexInline("text" in token ? String(token.text) : token.raw, { ...readerLexer.defaults });
          addInlineBlock("paragraph", inline, { depth, quoteDepth, listContinuation: true });
        }
      }

      if (!primaryAdded) addPrimary();
    });
  };

  const addTable = (
    table: Tokens.Table,
    quoteDepth: number,
    extras: Pick<MarkdownBlock, "depth" | "listContinuation"> = {},
  ) => {
    const rows = [table.header, ...table.rows];
    const tableRows: MarkdownTableCell[][] = [];
    const styles: MarkdownStyle[] = [];
    let text = "";

    rows.forEach((row) => {
      const cells: MarkdownTableCell[] = [];
      row.forEach((cell) => {
        const parsed = flattenInlineTokens(cell.tokens);
        const start = text.length;
        text += parsed.text;
        const end = text.length;
        styles.push(...parsed.styles.map((style) => ({
          ...style,
          start: style.start + start,
          end: style.end + start,
        })));
        cells.push({ start, end });
      });
      tableRows.push(cells);
    });

    blocks.push({
      kind: "table",
      text,
      styles,
      tableRows,
      tableAlignments: table.align.map((alignment) => alignment ?? "left"),
      quoteDepth,
      ...extras,
    });
  };

  const walkBlocks = (
    tokens: Token[],
    quoteDepth = 0,
    extras: Pick<MarkdownBlock, "depth" | "listContinuation"> = {},
  ) => {
    for (const token of tokens) {
      if (token.type === "space" || token.type === "def") continue;

      if (token.type === "heading") {
        const heading = token as Tokens.Heading;
        const block = addInlineBlock("heading", heading.tokens, { level: heading.depth, quoteDepth, ...extras });
        if (block) block.headingId = uniqueHeadingId(block.text);
      } else if (token.type === "paragraph") {
        const paragraph = token as Tokens.Paragraph;
        addInlineBlock(quoteDepth ? "quote" : "paragraph", paragraph.tokens, { quoteDepth, ...extras });
      } else if (token.type === "text") {
        const inline = token.tokens?.length ? token.tokens : Lexer.lexInline(token.text, { ...readerLexer.defaults });
        addInlineBlock(quoteDepth ? "quote" : "paragraph", inline, { quoteDepth, ...extras });
      } else if (token.type === "blockquote") {
        walkBlocks((token as Tokens.Blockquote).tokens, quoteDepth + 1, extras);
      } else if (token.type === "list") {
        const depth = extras.listContinuation ? (extras.depth ?? 0) + 1 : 0;
        addList(token as Tokens.List, depth, quoteDepth);
      } else if (token.type === "code") {
        blocks.push({
          kind: "code",
          text: token.text,
          styles: [],
          codeLanguage: token.lang,
          quoteDepth,
          ...extras,
        });
      } else if (token.type === "hr") {
        blocks.push({ kind: "rule", text: "", styles: [], quoteDepth, ...extras });
      } else if (token.type === "table") {
        addTable(token as Tokens.Table, quoteDepth, extras);
      } else if (token.type === "html") {
        const text = stripHtml(token.text).trim();
        if (text) {
          const parsed = inlineFromSource(text);
          blocks.push({ kind: quoteDepth ? "quote" : "paragraph", ...parsed, quoteDepth, ...extras });
        }
      }
    }
  };

  walkBlocks(Lexer.lex(stripCodexPresentationDirectives(source).replace(/\r\n?/g, "\n"), { ...readerLexer.defaults }));
  return blocks;
}

// Codex writing blocks carry a distinct, editable card UI in the app. Keep
// their closing fence until after this pass: removing it first turns the
// whole response into ordinary prose and loses the card boundary.
const CODEX_DOCUMENT_BLOCK = /:::(?:writing(?:\{[^}\n]*\})?|still-reader-document)\s*\n([\s\S]*?)\n:::(?=\s*(?:\n|$))/g;

export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const normalized = stripCodexPresentationDirectives(source)
    .replace(/\r\n?/g, "\n");
  const blocks: MarkdownBlock[] = [];
  let cursor = 0;

  for (const match of normalized.matchAll(CODEX_DOCUMENT_BLOCK)) {
    const start = match.index ?? 0;
    if (start > cursor) blocks.push(...parseMarkdownSegment(normalized.slice(cursor, start)));

    const text = (match[1] ?? "").trim();
    if (text) blocks.push({ kind: "document", text, styles: [] });
    cursor = start + match[0].length;
  }

  if (cursor === 0) return parseMarkdownSegment(normalized);
  if (cursor < normalized.length) blocks.push(...parseMarkdownSegment(normalized.slice(cursor)));
  return blocks;
}

function looksLikeMarkdown(value: string) {
  return /(^|\n)\s{0,3}(#{1,6}\s|>|[-+*]\s|\d+[.)]\s|```|~~~)|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\[[^\]]+\]\([^)]+\)|(^|\n)\|.+\|\s*\n\|?\s*:?-{3,}/m.test(value);
}

function hasExplicitMarkdownSyntax(value: string) {
  // A numbered line alone is ambiguous: it may be an ordered-list item, or a
  // visual numbered heading from a selected Codex response. Let the HTML
  // version settle that case; preserve all other explicit Markdown directly.
  return /(^|\n)\s{0,3}(#{1,6}\s|>|[-+*]\s|```|~~~)|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\[[^\]]+\]\([^)]+\)|(^|\n)\|.+\|\s*\n\|?\s*:?-{3,}/m.test(value);
}

/**
 * Codex's selection clipboard is not always Markdown. Depending on whether a
 * response is copied with the copy button or selected in the UI, lists may
 * arrive as visual Unicode bullets. Convert only those unambiguous markers so
 * the normal Markdown parser can retain their hierarchy and task state.
 */
function normalizeVisualListMarkers(value: string) {
  return value
    .replace(/\u00a0/g, " ")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/^(\s*)[•◦▪‣⁃]\s+(.+)$/gm, "$1- $2")
    .replace(/^(\s*)☐\s+(.+)$/gm, "$1- [ ] $2")
    .replace(/^(\s*)[☑✓]\s+(.+)$/gm, "$1- [x] $2")
    .replace(/^(\s*)(\d+)、\s+(.+)$/gm, "$1$2. $3");
}

function promoteRichNumberedHeadings(value: string) {
  // A selected Codex heading can be represented as a standalone bold line by
  // the browser HTML clipboard. This narrow rule avoids changing normal bold
  // prose or ordered-list items.
  return value.replace(/^(\s*)\*\*((?:\d+)(?:\\?\.)\s+[^\n*]+)\*\*\s*$/gm, (_match, indent: string, heading: string) =>
    `${indent}## ${heading.replace(/\\\./g, ".")}`,
  );
}

function containsRichStructure(value: string) {
  return /<(article|section|div|h[1-6]|p|br|ul|ol|li|blockquote|pre|code|table|thead|tbody|tr|th|td|strong|b|em|i|del|s|a)\b/i.test(value);
}

function containsCodexWritingBlock(value: string) {
  return /<(?:article|section|div)\b[^>]*(?:data-writing-block|data-testid=["'][^"']*(?:writing|document)[^"']*["'])/i.test(value);
}

export function convertClipboardContent(plainText: string, html: string): ClipboardConversion {
  const normalizedPlain = normalizeVisualListMarkers(stripCodexPresentationDirectives(plainText.replace(/\r\n?/g, "\n")));

  // Only a standalone code selection should override Markdown-looking text.
  // A single code fence in a longer answer must not flatten all its tables.
  const codeOnly = /^\s*<pre\b[^>]*>\s*<code\b[^>]*>(?:(?!<\/code>)[\s\S])*<\/code>\s*<\/pre>\s*$/i.test(html.trim());

  // A selected Codex document card has both Markdown text and a richer HTML
  // shell. The HTML must win in this one case; otherwise its Edit / Copy /
  // Download identity is lost before the parser ever sees it.
  const hasCodexWritingCard = containsCodexWritingBlock(html);

  // The Codex copy button provides the original Markdown in text/plain. It is
  // more faithful than a rendered HTML conversion (notably for headings,
  // nested lists, tables, code fences, and links), so keep it when present.
  if (!codeOnly && !hasCodexWritingCard && (hasExplicitMarkdownSyntax(normalizedPlain) || /\\\[|\\\(|\$\$/.test(normalizedPlain))) {
    return { text: normalizedPlain, source: "markdown" };
  }

  if (!html || !containsRichStructure(html)) {
    return { text: normalizedPlain, source: "plain" };
  }

  try {
    const turndown = new TurndownService({
      bulletListMarker: "-",
      codeBlockStyle: "fenced",
      emDelimiter: "*",
      headingStyle: "atx",
      strongDelimiter: "**",
    });
    turndown.use(gfm);
    turndown.addRule("codex-math", {
      filter: (node) => ["katex", "katex-display"].some(name => node.classList?.contains(name))
        && !!node.querySelector('annotation[encoding="application/x-tex"]'),
      replacement: (_, node) => {
        const element = node as HTMLElement;
        const tex = element.querySelector('annotation[encoding="application/x-tex"]')?.textContent ?? "";
        return element.classList.contains("katex-display") ? `\n\n\\[\n${tex}\n\\]\n\n` : `\\(${tex}\\)`;
      },
    });
    // A selected Codex response includes the visible Edit / Copy controls in
    // its HTML. Preserve only the document body and add a private marker that
    // the reader can turn back into one card.
    turndown.addRule("codex-document-controls", {
      filter: "button",
      replacement: () => "",
    });
    turndown.addRule("codex-writing-block", {
      filter: (node) => (node.nodeName === "SECTION" || node.nodeName === "ARTICLE" || node.nodeName === "DIV")
        && ((node as HTMLElement).hasAttribute("data-writing-block")
          || /(?:writing|document)/i.test((node as HTMLElement).getAttribute("data-testid") ?? "")),
      replacement: (content) => `\n\n:::still-reader-document\n${content.trim()}\n:::\n\n`,
    });
    const markdown = promoteRichNumberedHeadings(stripCodexPresentationDirectives(normalizeVisualListMarkers(turndown
      .turndown(html)
      .replace(/^(\s*[-+*])\s{2,}/gm, "$1 ")
      .replace(/^(\s*\d+[.)])\s{2,}/gm, "$1 ")
      .replace(/\n{3,}/g, "\n\n")
      .trim())));
    if (markdown) return { text: markdown, source: "rich" };
  } catch {
    // Fall through to the browser-provided plain-text representation.
  }

  return { text: normalizedPlain, source: "plain" };
}
