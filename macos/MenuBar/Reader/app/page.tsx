"use client";

import { WriteEditor } from "./write-editor";
import type { EditorView } from "@codemirror/view";
import { store, native } from "../bridge";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { resolveAnnotationEscape } from "./annotation-escape";
import { orderMarksByPosition } from "./mark-order";
import { useAnnotationPosition } from "./use-annotation-position";
import { useSpeechReading } from "./use-speech-reading";
import { convertClipboardContent, parseMarkdownBlocks, safeLinkHref, type MarkdownBlock } from "./markdown";

type Theme = "paper" | "linen" | "night";
type FocusMode = "all" | "paragraph" | "sentence";
type MarkType = "highlight" | "annotation";
type WorkspaceMode = "read" | "write";
type FontStyle = "serif" | "sans" | "georgia" | "dejavu";

type MarkSegment = {
  paragraphIndex: number;
  start: number;
  end: number;
};

type ReadingMark = {
  id: string;
  type: MarkType;
  quote: string;
  note?: string;
  segments: MarkSegment[];
  createdAt: number;
};

type PendingSelection = {
  quote: string;
  segments: MarkSegment[];
  toolbar: { left: number; top: number; height: number };
};

const STORAGE_KEY = "still-reader-draft";
const WRITING_STORAGE_KEY = "still-reader-writing-draft";
const PREFS_KEY = "still-reader-preferences";
const MARKS_KEY = "still-reader-marks";
const MARKS_SCHEMA_VERSION = 2;
const CJK_RUN_PATTERN = /([\u2e80-\u2fff\u3000-\u303f\u31c0-\u31ef\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]+)/g;
const CJK_CHARACTER_PATTERN = /[\u2e80-\u2fff\u3000-\u303f\u31c0-\u31ef\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;

function typesetReadingText(value: string) {
  return value.split(CJK_RUN_PATTERN).filter(Boolean).map((run, index) =>
    CJK_CHARACTER_PATTERN.test(run)
      ? <span className="cjk-text" lang="zh-Hans" key={`${index}-${run}`}>{run}</span>
      : run,
  );
}

function sentenceRanges(paragraph: string) {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
    return Array.from(segmenter.segment(paragraph), (item) => ({
      text: item.segment,
      start: item.index,
      end: item.index + item.segment.length,
    }));
  }

  const matches = paragraph.matchAll(/[^.!?。！？]+[.!?。！？]+[\])}'\"]*|.+$/g);
  return Array.from(matches, (match) => ({
    text: match[0],
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
}

function paragraphElement(node: Node | null) {
  if (!node) return null;
  const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement;
  return element?.closest<HTMLElement>("[data-paragraph-index]") ?? null;
}

function offsetInside(root: HTMLElement, node: Node, offset: number) {
  const range = document.createRange();
  range.selectNodeContents(root);
  range.setEnd(node, offset);
  return range.toString().length;
}

function markClass(types: MarkType[]) {
  return [
    types.includes("highlight") ? "marked-highlight" : "",
    types.includes("annotation") ? "marked-annotation" : "",
  ].filter(Boolean).join(" ");
}

const paths={...{board:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',book:'M12 6Q8 3 2 5v15q6-2 10 1 4-3 10-1V5Q16 3 12 6v15',doc:'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h6',pen:'M4 18 16 6l1 1L5 19zM18 4l1-1 1 1-1 1zM3 21l1-2 1 1z',copy:'M6 16H5.5A2.5 2.5 0 0 1 3 13.5v-8A2.5 2.5 0 0 1 5.5 3h8A2.5 2.5 0 0 1 16 5.5V6M11 8h7a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-7a3 3 0 0 1-3-3v-7a3 3 0 0 1 3-3Z',sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1 1m14 14 1 1M4 20l1-1M19 5l1-1',moon:'M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z',leaf:'M6 18C0 4 15 6 21 3c-2 5 0 20-15 15ZM3 21l11-11',expand:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',exit:'M9 3v6H3m12-6v6h6M3 15h6v6m6 0v-6h6',search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',done:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M8 12l3 3 5-6',run:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 6v6l4 2'},trash:'M3 6h18M9 6V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V6M5.5 6l.8 13a2 2 0 0 0 2 2h7.4a2 2 0 0 0 2-2l.8-13M10 10v7m4-7v7',paste:'M8.5 5H7a2.5 2.5 0 0 0-2.5 2.5V19A2.5 2.5 0 0 0 7 21.5h10a2.5 2.5 0 0 0 2.5-2.5V7.5A2.5 2.5 0 0 0 17 5h-1.5M10.5 2.5h3a2 2 0 0 1 0 4h-3a2 2 0 0 1 0-4ZM9 12h6m-6 4h4',comment:'M8 18l-4.5 3 1-5A8 8 0 0 1 3 11C3 6.5 6.8 3 12 3s9 3.5 9 8-3.8 8-9 8a10 10 0 0 1-4-1ZM9 11h6m-3-3v6',notes:'M7 3h10a2.5 2.5 0 0 1 2.5 2.5v13A2.5 2.5 0 0 1 17 21H7a2.5 2.5 0 0 1-2.5-2.5v-13A2.5 2.5 0 0 1 7 3ZM8.5 3v18M12 8h4m-4 4h3'}
function Icon({name}: {name: keyof typeof paths}){return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]}/></svg>}
export default function Home() {
  const [text, setText] = useState("");
  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>(()=>window.name==="write" ? "write" : "read");
  const [writingText, setWritingText] = useState("");
  const [writingFeedback, setWritingFeedback] = useState("");
  const [writingCopied, setWritingCopied] = useState(false);
  const [theme, setTheme] = useState<Theme>("linen");
  const [focusMode, setFocusMode] = useState<FocusMode>("all");
  const [fontSize, setFontSize] = useState(22);
  const [writerFontSize, setWriterFontSize] = useState(23);
  const [fontStyle, setFontStyle] = useState<FontStyle>("dejavu");
  const [activeParagraph, setActiveParagraph] = useState(0);
  const [activeSentence, setActiveSentence] = useState(0);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [voiceSettingsOpen, setVoiceSettingsOpen] = useState(false);
  const [immersiveMode, setImmersiveMode] = useState(false);
  const [marks, setMarks] = useState<ReadingMark[]>([]);
  const [pendingSelection, setPendingSelection] = useState<PendingSelection | null>(null);
  const [readingCursor, setReadingCursor] = useState<{ paragraphIndex: number; offset: number } | null>(null);
  const [annotationOpen, setAnnotationOpen] = useState(false);
  const [generalCommentPosition, setGeneralCommentPosition] = useState<{ left: number; top: number } | null>(null);
  const [annotationDraft, setAnnotationDraft] = useState("");
  const [editingAnnotationId, setEditingAnnotationId] = useState<string | null>(null);
  const [editingAnnotationDraft, setEditingAnnotationDraft] = useState("");
  const [editingAnnotationPosition, setEditingAnnotationPosition] = useState<{ left: number; top: number } | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [pasteFeedback, setPasteFeedback] = useState("");
  const pasteButtonRef = useRef<HTMLButtonElement>(null);
  const [sourceMode,setSourceMode]=useState(false);
  const writerRef = useRef<EditorView>(null);
  const readerRef = useRef<HTMLElement>(null);
  const readingCursorRef = useRef<{ paragraphIndex: number; offset: number } | null>(null);
  const speech = useSpeechReading();
  const selectionFrameRef = useRef<number | null>(null);
  const clickTimerRef = useRef<number | null>(null);
  const notesToggleTimerRef = useRef<number | null>(null);
  const pasteFeedbackTimerRef = useRef<number | null>(null);
  const annotationOpenRef = useRef(false);
  const annotationEscapeAtRef = useRef(0);
  const annotationCopyShortcutAtRef = useRef(0);
  const annotationPopoverRef = useAnnotationPosition(
    workspaceMode === "read"
      ? (annotationOpen ? generalCommentPosition ?? pendingSelection?.toolbar ?? null : editingAnnotationPosition)
      : null,
  );

  useLayoutEffect(() => {
    const draft = store.getItem(STORAGE_KEY) ?? "";
    const writingDraft = store.getItem(WRITING_STORAGE_KEY) ?? "";
    const savedPrefs = store.getItem(PREFS_KEY);
    const savedMarks = store.getItem(MARKS_KEY);

    if (draft) setText(draft);
    if (writingDraft) setWritingText(writingDraft);
    if (savedPrefs) {
      try {
        const prefs = JSON.parse(savedPrefs);
        if (["paper", "linen", "night"].includes(prefs.theme)) setTheme(prefs.theme);
        if (["all", "paragraph", "sentence"].includes(prefs.focusMode)) setFocusMode(prefs.focusMode);
        if (["serif", "sans", "georgia", "dejavu"].includes(prefs.fontStyle)) setFontStyle(prefs.fontStyle as FontStyle);
        if (typeof prefs.fontSize === "number") setFontSize(prefs.fontSize);
        if (Number.isFinite(prefs.writerFontSize) && prefs.writerFontSize >= 14 && prefs.writerFontSize <= 24) setWriterFontSize(prefs.writerFontSize);
      } catch {
        // Keep defaults when local preferences are malformed.
      }
    }
    if (savedMarks) {
      try {
        const saved = JSON.parse(savedMarks);
        if (saved.schemaVersion === MARKS_SCHEMA_VERSION && saved.text === draft && Array.isArray(saved.marks)) {
          setMarks(saved.marks);
        }
      } catch {
        // Ignore malformed local marks.
      }
    }

    // Keep legacy percentages intact for rollback. Null follows the viewport and text size.
    try {
      const saved=JSON.parse(store.getItem("still-reader-measures-v2") || "null")
      const valid=(n:unknown)=>typeof n==="number" && n>0 && n<=92 ? n : null
      setWidths({read:valid(saved?.read),write:valid(saved?.write)})
    } catch {}
    setHydrated(true);

  }, []);

  useEffect(() => {
    if (!hydrated) return;
    store.setItem(STORAGE_KEY, text);
  }, [hydrated, text]);

  useEffect(() => {
    if (!hydrated) return;
    store.setItem(WRITING_STORAGE_KEY, writingText);
  }, [hydrated, writingText]);

  useEffect(() => {
    if (!hydrated) return;
    store.setItem(
      PREFS_KEY,
      JSON.stringify({ theme, focusMode, fontSize, fontStyle, writerFontSize }),
    );
  }, [hydrated, theme, focusMode, fontSize, fontStyle, writerFontSize]);

  useEffect(() => {
    if (!hydrated) return;
    store.setItem(MARKS_KEY, JSON.stringify({ schemaVersion: MARKS_SCHEMA_VERSION, text, marks }));
  }, [hydrated, text, marks]);

  useEffect(() => () => {
    if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
    if (notesToggleTimerRef.current !== null) window.clearTimeout(notesToggleTimerRef.current);
    if (pasteFeedbackTimerRef.current !== null) window.clearTimeout(pasteFeedbackTimerRef.current);
  }, []);

  // Do not parse a large reading draft on a direct launch into Write.
  const [readOpened, setReadOpened] = useState(workspaceMode === "read");
  const readingSource = readOpened || workspaceMode === "read" ? text : "";
  const blocks = useMemo(() => parseMarkdownBlocks(readingSource), [readingSource]);
  const paragraphs = useMemo(() => blocks.map((block) => block.text), [blocks]);

  useEffect(() => {
    if (!speech.current) return;
    const target = readerRef.current?.querySelector<HTMLElement>(".speech-current");
    if (!target) return;
    const rect = target.getBoundingClientRect();
    if (rect.top < 70 || rect.bottom > window.innerHeight - 100) target.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [speech.current]);

  function startVoiceReading(selection?: MarkSegment[]) {
    const cursor = readingCursorRef.current ?? { paragraphIndex: 0, offset: 0 };
    const ranges = selection ?? paragraphs.flatMap((paragraph, paragraphIndex) =>
      paragraphIndex < cursor.paragraphIndex ? [] : [{ paragraphIndex, start: paragraphIndex === cursor.paragraphIndex ? cursor.offset : 0, end: paragraph.length }],
    );
    speech.play(paragraphs, ranges, Boolean(selection));
    clearNativeSelection();
  }

  // Put the temporary label outside reflowing text. Only a fresh click can
  // show it; hiding it must never clear the playback position.
  const cursorHintRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!readingCursor) return;
    const marker = readerRef.current?.querySelector(".reading-cursor-marker");
    const hint = cursorHintRef.current;
    if (!marker || !hint) return;
    const rect = marker.getBoundingClientRect();
    const left = Math.max(6, Math.min(rect.left - 2, window.innerWidth - hint.offsetWidth - 6));
    const above = rect.top - hint.offsetHeight - 3;
    hint.style.left = left + "px";
    hint.style.top = (above < 60 ? rect.bottom + 3 : above) + "px";
    hint.style.visibility = "visible";
    function hide() {
      if (hint) hint.style.visibility = "hidden";
      window.clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, hide, true);
    }
    const events = ["pointerdown", "scroll", "resize", "blur", "at-suspend", "keydown"];
    const timer = window.setTimeout(hide, 1100);
    for (const event of events) window.addEventListener(event, hide, true);
    return hide;
  }, [readingCursor]);

  function rememberReadingCursor(event: ReactMouseEvent<HTMLElement>) {
    if (event.detail !== 1 || !window.getSelection()?.isCollapsed) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("button, a")) return;
    const paragraph = target?.closest<HTMLElement>("[data-paragraph-index]");
    if (!paragraph || !readerRef.current?.contains(paragraph)) return;
    const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
    if (!range || !paragraph.contains(range.startContainer)) return;
    readingCursorRef.current = { paragraphIndex: Number(paragraph.dataset.paragraphIndex), offset: offsetInside(paragraph, range.startContainer, range.startOffset) };
    setReadingCursor(readingCursorRef.current);
  }

  const orderedMarks = useMemo(() => orderMarksByPosition(marks), [marks]);
  const orderedAnnotations = useMemo(() => orderedMarks.filter((mark) => mark.type === "annotation"), [orderedMarks]);
  const annotationCount = orderedAnnotations.length;
  const highlightCount = marks.filter((mark) => mark.type === "highlight").length;
  const pendingHighlight = pendingSelection
    ? marks.find((mark) => mark.type === "highlight" && selectionMatchesMark(mark, pendingSelection))
    : undefined;
  const writingWords = writingText.trim() ? writingText.trim().split(/\s+/).length : 0;
  const writingCharacters = Array.from(writingText).length;

  function showPasteFeedback(message: string) {
    setPasteFeedback(message);
    if (pasteFeedbackTimerRef.current !== null) window.clearTimeout(pasteFeedbackTimerRef.current);
    pasteFeedbackTimerRef.current = window.setTimeout(() => setPasteFeedback(""), 2600);
  }

  function replaceReadingText(nextText: string) {
    // Every explicit import starts a fresh reading session, even for identical text.
    speech.stop();
    readingCursorRef.current = null;
    setReadingCursor(null);
    setActiveParagraph(0);setActiveSentence(0);
    setText(nextText);
    setMarks([]);
    setPendingSelection(null);
    setAnnotationDraft("");
    annotationOpenRef.current = false;
    setAnnotationOpen(false);
    setGeneralCommentPosition(null);
    closeAnnotationEditor();
    setNotesOpen(false);
    setCopied(false);
  }

  function loadClipboardContent(plainText: string, html: string) {
    if (!plainText && !html) {
      showPasteFeedback("No readable text was found in the clipboard");
      return;
    }
    const converted = convertClipboardContent(plainText, html);
    replaceReadingText(converted.text);
    requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "instant" }));
    showPasteFeedback(
      converted.source === "rich" ? "Rich formatting restored from the clipboard"
        : converted.source === "markdown" ? "Codex Markdown formatting detected"
          : "Clipboard text loaded",
    );
  }

  useEffect(() => {
    function handleReaderPaste(event: ClipboardEvent) {
      if (document.querySelector(".workspace-board") || workspaceMode !== "read" || !event.clipboardData) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return;
      event.preventDefault();
      loadClipboardContent(event.clipboardData.getData("text/plain"), event.clipboardData.getData("text/html"));
    }
    document.addEventListener("paste", handleReaderPaste);
    return () => document.removeEventListener("paste", handleReaderPaste);
  });

  async function pasteFromClipboard() {
    try {
      const { plainText, html } = await native("paste");
      loadClipboardContent(plainText, html);
    } catch {
      showPasteFeedback("Clipboard access was unavailable — copy text and try again");
    }
  }

  function clearReadingData() {
    if (!text && !marks.length) return;
    replaceReadingText("");
    showPasteFeedback("Text cleared");

  }

  function switchWorkspaceMode(mode: WorkspaceMode) {
    if (mode !== "read") speech.stop();
    closeAnnotationEditor();
    if (mode === "read") setReadOpened(true);
    setWorkspaceMode(mode);
    setAnnotationOpen(false); annotationOpenRef.current=false;
    setWritingFeedback("");

  }

  async function copyWriting() {
    if (!writingText.trim()) return;

    try {
      await native("copy", writingText);
    } catch {
      const view=writerRef.current;
      view?.focus();
      if(view)view.dispatch({selection:{anchor:0,head:view.state.doc.length}});
      if (!document.execCommand("copy")) {
        setWritingFeedback("Select the draft and copy it manually");
        return;
      }
    }

    setWritingCopied(true);
    setWritingFeedback("Prompt copied — ready to paste into AI");
    window.setTimeout(() => setWritingCopied(false), 2400);
  }

  function updateImmersiveMode(active: boolean) {
    setImmersiveMode(active);

  }

  function toggleImmersiveMode() {
    updateImmersiveMode(!immersiveMode);
  }

  function clearNativeSelection() {
    window.getSelection()?.removeAllRanges();
    setPendingSelection(null);
  }

  function readSelection() {
    const selection = window.getSelection();
    const reader = readerRef.current;
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed || !reader) {
      if (!annotationOpenRef.current) setPendingSelection(null);
      return;
    }

    const range = selection.getRangeAt(0);
    if (!reader.contains(range.commonAncestorContainer)) {
      if (!annotationOpenRef.current) setPendingSelection(null);
      return;
    }

    const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);

    const startParagraph = paragraphElement(range.startContainer);
    const endParagraph = paragraphElement(range.endContainer);
    if (!startParagraph || !endParagraph) return;

    const startIndex = Number(startParagraph.dataset.paragraphIndex);
    const endIndex = Number(endParagraph.dataset.paragraphIndex);
    const segments: MarkSegment[] = [];

    for (let paragraphIndex = startIndex; paragraphIndex <= endIndex; paragraphIndex += 1) {
      const element = reader.querySelector<HTMLElement>(`[data-paragraph-index="${paragraphIndex}"]`);
      const paragraphText = paragraphs[paragraphIndex];
      if (!element || paragraphText === undefined) continue;

      const start = paragraphIndex === startIndex
        ? offsetInside(element, range.startContainer, range.startOffset)
        : 0;
      const end = paragraphIndex === endIndex
        ? offsetInside(element, range.endContainer, range.endOffset)
        : paragraphText.length;

      if (end > start) segments.push({ paragraphIndex, start, end });
    }

    const endRect = rects[rects.length - 1] ?? range.getBoundingClientRect();
    const toolbarHeight = 32;
    const startRect = rects[0] ?? endRect;
    const lower = endRect.bottom+8;
    const upper = startRect.top-toolbarHeight-8;
    const below = lower+toolbarHeight < window.innerHeight-72;
    const anchor = below?endRect:startRect;
    const left = Math.min(window.innerWidth-55,Math.max(55,(anchor.left+anchor.right)/2));
    const top = below ? lower : Math.max(62,upper);
    if (segments.length) {
      setPendingSelection({ quote: range.toString().trim(), segments, toolbar: { left, top, height: toolbarHeight } });
    }
  }

  useEffect(() => {
    const finishSelection = () => {
      if (selectionFrameRef.current !== null) cancelAnimationFrame(selectionFrameRef.current);
      selectionFrameRef.current = requestAnimationFrame(() => {
        readSelection();
        selectionFrameRef.current = null;
      });
    };
    document.addEventListener("pointerup", finishSelection);
    document.addEventListener("keyup", finishSelection);
    window.addEventListener("scroll", finishSelection, { passive: true });
    window.addEventListener("resize", finishSelection);
    return () => {
      document.removeEventListener("pointerup", finishSelection);
      document.removeEventListener("keyup", finishSelection);
      window.removeEventListener("scroll", finishSelection);
      window.removeEventListener("resize", finishSelection);
      if (selectionFrameRef.current !== null) cancelAnimationFrame(selectionFrameRef.current);
    };
  }, [paragraphs]);

  useEffect(() => {
    function handleParentMessage(event: MessageEvent) {
      if (event.data?.type === "immersive-reset") setImmersiveMode(false);
    }

    window.addEventListener("message", handleParentMessage);
    return () => window.removeEventListener("message", handleParentMessage);
  }, []);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if(event.isComposing)return
      if(document.querySelector(".workspace-board"))return;
      if (event.key === "Escape") {
        if (annotationOpen || editingAnnotationId) {
          const result = resolveAnnotationEscape(
            annotationOpen ? annotationDraft.length > 0 : editingAnnotationDraft.length > 0,
            annotationEscapeAtRef.current,
            Date.now(),
          );
          annotationEscapeAtRef.current = result.nextEscapeAt;
          if (result.shouldClose) {
            if (annotationOpen) closeAnnotationComposer();
            else closeAnnotationEditor();
          }
          event.preventDefault();
          event.stopPropagation();
        }
        else if (notesOpen) setNotesOpen(false);
        else if (immersiveMode) updateImmersiveMode(false);
        return;
      }
      if (event.target instanceof HTMLElement && event.target.closest("textarea, input, select, [contenteditable]")) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key.toLowerCase() === "f" && event.shiftKey && !annotationOpen) {
        event.preventDefault();
        if (document.fullscreenElement) document.exitFullscreen?.().catch(() => undefined);
        else document.documentElement.requestFullscreen?.().catch(() => undefined);
      }
      if (["1", "2", "3"].includes(event.key) && !annotationOpen) {
        setFocusMode(({ "1": "all", "2": "paragraph", "3": "sentence" } as const)[event.key as "1" | "2" | "3"]);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [annotationOpen, annotationDraft, editingAnnotationId, editingAnnotationDraft, notesOpen, immersiveMode]);

  useEffect(() => {
    function handleAnnotationCopyShortcut(event: KeyboardEvent) {
      if(document.querySelector(".workspace-board"))return;
      const isEnter = event.key === "Enter" || event.code === "Enter" || event.code === "NumpadEnter" || event.keyCode === 13;
      // This must remain available after an annotation is saved and its editor
      // has closed. Keep Write mode's own Cmd/Ctrl+Enter shortcut for copying
      // the prompt draft, but otherwise let the reader copy annotations from
      // anywhere in Read mode.
      if (workspaceMode !== "read" || !isEnter || !(event.metaKey || event.ctrlKey)) return;

      event.preventDefault();
      event.stopPropagation();
      // Some embedded browser shells consume Cmd/Ctrl+Enter on keydown but
      // still deliver keyup to the focused iframe. Handle both phases, while
      // treating the pair as a single shortcut.
      const now = Date.now();
      if (now - annotationCopyShortcutAtRef.current < 400) return;
      annotationCopyShortcutAtRef.current = now;
      void copyForCodex();
    }

    document.addEventListener("keydown", handleAnnotationCopyShortcut, true);
    window.addEventListener("keyup", handleAnnotationCopyShortcut, true);
    return () => {
      document.removeEventListener("keydown", handleAnnotationCopyShortcut, true);
      window.removeEventListener("keyup", handleAnnotationCopyShortcut, true);
    };
  }, [marks, workspaceMode]);

  function scheduleReadingFocus(paragraphIndex: number, sentenceIndex: number, event: ReactMouseEvent<HTMLElement>) {
    if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
    if (event.detail !== 1 || !window.getSelection()?.isCollapsed) return;

    clickTimerRef.current = window.setTimeout(() => {
      setActiveParagraph(paragraphIndex);
      setActiveSentence(sentenceIndex);
      clickTimerRef.current = null;
    }, 220);
  }

  function handleReaderMouseDown(event: ReactMouseEvent<HTMLElement>) {
    if (event.detail === 1 && !annotationOpenRef.current) setPendingSelection(null);
    if (event.detail > 1 && clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    if (event.detail !== 3) return;

    const target = event.target instanceof Element ? event.target : null;
    const paragraph = target?.closest<HTMLElement>("[data-paragraph-index]");
    if (!paragraph || !readerRef.current?.contains(paragraph)) return;

    event.preventDefault();
    if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    requestAnimationFrame(readSelection);
  }

  function addMark(type: MarkType, note?: string) {
    if (!pendingSelection && !generalCommentPosition) return;
    if (generalCommentPosition && (type !== "annotation" || !note?.trim())) return;
    const newMark: ReadingMark = {
      id: crypto.randomUUID(),
      type,
      quote: generalCommentPosition ? "" : pendingSelection!.quote,
      note: note?.trim(),
      segments: generalCommentPosition ? [] : pendingSelection!.segments,
      createdAt: Date.now(),
    };
    setMarks((current) => [...current, newMark]);
    annotationOpenRef.current = false;
    setAnnotationOpen(false);
    setGeneralCommentPosition(null);
    setAnnotationDraft("");
    clearNativeSelection();
  }

  function selectionMatchesMark(mark: ReadingMark, selection: PendingSelection) {
    return mark.quote === selection.quote
      && mark.segments.length === selection.segments.length
      && mark.segments.every((segment, index) => {
        const selectedSegment = selection.segments[index];
        return segment.paragraphIndex === selectedSegment.paragraphIndex
          && segment.start === selectedSegment.start
          && segment.end === selectedSegment.end;
      });
  }

  function toggleHighlight() {
    if (!pendingSelection) return;
    if (pendingHighlight) {
      setMarks((current) => current.filter((mark) => mark.id !== pendingHighlight.id));
      clearNativeSelection();
      return;
    }
    addMark("highlight");
  }

  function openGeneralComment(anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    openAnnotationComposer();
    setPendingSelection(null);
    setGeneralCommentPosition({ left: (rect.left + rect.right) / 2, top: rect.top < 90 ? rect.bottom + 18 : rect.top - 280 });
  }

  function openAnnotationComposer() {
    setGeneralCommentPosition(null);
    closeAnnotationEditor();
    annotationEscapeAtRef.current = 0;
    annotationOpenRef.current = true;
    setAnnotationDraft("");
    setNotesOpen(false);
    setAnnotationOpen(true);
    window.getSelection()?.removeAllRanges();
  }

  function closeAnnotationComposer() {
    annotationEscapeAtRef.current = 0;
    annotationOpenRef.current = false;
    setAnnotationOpen(false);
    setGeneralCommentPosition(null);
    setAnnotationDraft("");
    clearNativeSelection();
  }

  function startEditingAnnotation(mark: ReadingMark, anchor: HTMLElement) {
    const rect = anchor.getBoundingClientRect();
    const left = (rect.left + rect.right) / 2;
    const top = rect.bottom + 10;

    if (annotationOpen) closeAnnotationComposer();
    annotationEscapeAtRef.current = 0;
    setNotesOpen(false);
    setEditingAnnotationId(mark.id);
    setEditingAnnotationDraft(mark.note ?? "");
    setEditingAnnotationPosition({ left, top });
  }

  useEffect(() => {
    function handleSelectionAnnotationShortcut(event: KeyboardEvent) {
      if (workspaceMode !== "read" || event.key !== "Enter" || event.repeat || event.isComposing
        || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey
        || annotationOpen || editingAnnotationId || !pendingSelection) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, button, [contenteditable]:not([contenteditable='false'])")) return;
      if (!window.getSelection() || window.getSelection()?.isCollapsed) return;

      event.preventDefault();
      const existing = marks.find((mark) => mark.type === "annotation" && selectionMatchesMark(mark, pendingSelection));
      if (existing) {
        annotationEscapeAtRef.current = 0;
        setNotesOpen(false);
        setEditingAnnotationId(existing.id);
        setEditingAnnotationDraft(existing.note ?? "");
        setEditingAnnotationPosition({ left: pendingSelection.toolbar.left, top: pendingSelection.toolbar.top });
        clearNativeSelection();
      } else {
        openAnnotationComposer();
      }
    }
    document.addEventListener("keydown", handleSelectionAnnotationShortcut);
    return () => document.removeEventListener("keydown", handleSelectionAnnotationShortcut);
  });

  function closeAnnotationEditor() {
    annotationEscapeAtRef.current = 0;
    setEditingAnnotationId(null);
    setEditingAnnotationDraft("");
    setEditingAnnotationPosition(null);
  }

  function saveAnnotationEdit() {
    if (!editingAnnotationId) return;
    const note = editingAnnotationDraft.trim();
    if (!note && marks.find((mark) => mark.id === editingAnnotationId)?.segments.length === 0) return;
    setMarks((current) => current.map((mark) => mark.id === editingAnnotationId ? { ...mark, note: note || undefined } : mark));
    closeAnnotationEditor();
  }

  function deleteMark(markId: string) {
    setMarks((current) => current.filter((mark) => mark.id !== markId));
    if (editingAnnotationId === markId) {
      closeAnnotationEditor();
    }
  }

  async function copyForCodex(sourceMarks = marks) {
    // Highlights are private reading aids. Only explicit annotations belong in
    // the Codex handoff, together with the passage each annotation refers to.
    const codexAnnotations = orderMarksByPosition(sourceMarks.filter((mark) => mark.type === "annotation"));
    if (!codexAnnotations.length) {
      showPasteFeedback("Save an annotation before copying");
      return;
    }

    const content = [
      "# Reading annotations",
      "",
      ...codexAnnotations.flatMap((mark, index) => [
        `## ${mark.segments.length ? "Annotation" : "General comment"} ${index + 1}`,
        "",
        ...(mark.segments.length ? ["> " + mark.quote.replace(/\n+/g, " "), ""] : []),
        mark.note ?? "",
        "",
      ]),
    ].join("\n");

    let didCopy = false;
    try {
      await native("copy", content);
      didCopy = true;
    } catch {
      const fallback = document.createElement("textarea");
      fallback.value = content;
      fallback.setAttribute("readonly", "");
      fallback.style.position = "fixed";
      fallback.style.opacity = "0";
      fallback.style.pointerEvents = "none";
      document.body.appendChild(fallback);
      fallback.select();
      didCopy = document.execCommand("copy");
      fallback.remove();
    }

    if (!didCopy) {
      setCopied(false);
      showPasteFeedback("Clipboard access was unavailable — annotations were not copied");
      return;
    }

    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  }

  async function copyDocumentBlock(value: string) {
    try {
      await native("copy", value);
      showPasteFeedback("Document copied to the clipboard");
    } catch {
      showPasteFeedback("Clipboard access was unavailable — document was not copied");
    }
  }

  function downloadDocumentBlock(value: string) {
    native("download", value).catch(() => showPasteFeedback("Could not save document"));
  }

  function editDocumentBlock(value: string) {
    setWritingText(value);
    navigate("write");
    requestAnimationFrame(() => writerRef.current?.focus());
  }

  function handleNotesToggle(event: ReactMouseEvent<HTMLButtonElement>) {
    if (notesToggleTimerRef.current !== null) {
      window.clearTimeout(notesToggleTimerRef.current);
      notesToggleTimerRef.current = null;
    }

    if (event.detail > 1) {
      if (annotationOpen) closeAnnotationComposer();
      void copyForCodex();
      return;
    }

    notesToggleTimerRef.current = window.setTimeout(() => {
      if (annotationOpen) closeAnnotationComposer();
      setNotesOpen((open) => !open);
      notesToggleTimerRef.current = null;
    }, 260);
  }

  function renderParagraph(
    block: MarkdownBlock,
    paragraphIndex: number,
    rangeStart = 0,
    rangeEnd = block.text.length,
  ) {
    const paragraph = block.text;
    const sentences = sentenceRanges(paragraph);
    const relevant = marks.flatMap((mark) =>
      mark.segments
        .filter((segment) => segment.paragraphIndex === paragraphIndex)
        .map((segment) => ({ ...segment, mark })),
    );
    const pendingSegments = annotationOpen && pendingSelection
      ? pendingSelection.segments.filter((segment) => segment.paragraphIndex === paragraphIndex)
      : [];
    const boundaries = new Set<number>([0, paragraph.length]);
    sentences.forEach((sentence) => {
      boundaries.add(sentence.start);
      boundaries.add(sentence.end);
    });
    relevant.forEach((item) => {
      boundaries.add(item.start);
      boundaries.add(item.end);
    });
    pendingSegments.forEach((segment) => {
      boundaries.add(segment.start);
      boundaries.add(segment.end);
    });
    if (speech.current?.paragraphIndex === paragraphIndex) {
      boundaries.add(speech.current.start);
      boundaries.add(speech.current.end);
    }
    const speechScope = speech.scope.filter((segment) => segment.paragraphIndex === paragraphIndex);
    speechScope.forEach((segment) => { boundaries.add(segment.start); boundaries.add(segment.end); });
    if (readingCursor?.paragraphIndex === paragraphIndex) boundaries.add(readingCursor.offset);
    block.styles.forEach((style) => {
      boundaries.add(style.start);
      boundaries.add(style.end);
    });

    // A cursor or sentence boundary inside a fraction must not duplicate it.
    for (const style of block.styles) {
      if (style.mathML) for (const point of boundaries) {
        if (point > style.start && point < style.end) boundaries.delete(point);
      }
    }
    boundaries.add(rangeStart);
    boundaries.add(rangeEnd);
    const points = Array.from(boundaries)
      .filter((point) => point >= rangeStart && point <= rangeEnd)
      .sort((a, b) => a - b);
    return points.slice(0, -1).map((start, index) => {
      const end = points[index + 1];
      const sentenceIndex = Math.max(0, sentences.findIndex((sentence) => start >= sentence.start && start < sentence.end));
      const activeMarks = relevant.filter((item) => start >= item.start && end <= item.end).map((item) => item.mark);
      const types = Array.from(new Set(activeMarks.map((mark) => mark.type)));
      const paragraphIsActive = activeParagraph === paragraphIndex;
      const sentenceIsDimmed = focusMode === "sentence" && (!paragraphIsActive || sentenceIndex !== activeSentence);
      const annotation = activeMarks.find((mark) => mark.type === "annotation");
      const endingAnnotations = activeMarks.filter((mark, markIndex, collection) => {
        if (mark.type !== "annotation" || collection.findIndex((item) => item.id === mark.id) !== markIndex) return false;
        const finalSegment = mark.segments.at(-1);
        return finalSegment?.paragraphIndex === paragraphIndex && finalSegment.end === end;
      });
      const isPendingAnnotation = pendingSegments.some((segment) => start >= segment.start && end <= segment.end);
      const isSpeaking = speech.current?.paragraphIndex === paragraphIndex && start >= speech.current.start && end <= speech.current.end;
      const inSpeechScope = speechScope.some((segment) => start >= segment.start && end <= segment.end);
      const activeStyles = block.styles.filter((style) => start >= style.start && end <= style.end);
      const inlineStyles = activeStyles.map((style) => `markdown-inline-${style.type}`);
      const linkStyle = activeStyles.find((style) => style.type === "link");
      const linkHref = safeLinkHref(linkStyle?.href);
      const className = `sentence ${sentenceIsDimmed && !isSpeaking && !inSpeechScope ? "is-dimmed" : ""} ${markClass(types)} ${isPendingAnnotation ? "pending-annotation-selection" : ""} ${inSpeechScope ? "speech-scope" : ""} ${isSpeaking ? "speech-current" : ""} ${inlineStyles.join(" ")}`;
      const math = activeStyles.find(style => style.mathML);
      const content = math?.mathML
        ? <span dangerouslySetInnerHTML={{ __html: math.mathML }} />
        : typesetReadingText(paragraph.slice(start, end));
      const cursorBefore = speech.status === "idle" && readingCursor?.paragraphIndex === paragraphIndex && readingCursor.offset === start;
      const cursorAfter = speech.status === "idle" && readingCursor?.paragraphIndex === paragraphIndex && readingCursor.offset === paragraph.length && end === paragraph.length;
      const cursorMarker = <span className="reading-cursor-marker" aria-label="Reading starts here" title="Reading starts here" />;
      const handleClick = (event: ReactMouseEvent<HTMLElement>) => {
        event.stopPropagation();
        if (!window.getSelection()?.isCollapsed) {
          if (linkHref) event.preventDefault();
          return;
        }
        scheduleReadingFocus(paragraphIndex, sentenceIndex, event);
      };
      const annotationBubbles = endingAnnotations.map((mark) => {
        const number = orderedAnnotations.findIndex((item) => item.id === mark.id) + 1;
        return (
          <span className="annotation-bubble-anchor" key={mark.id}>
            <button
              type="button"
              className="annotation-bubble"
              data-annotation-number={number}
              aria-label={`Edit annotation ${number}`}
              title={`Edit annotation ${number}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                startEditingAnnotation(mark, event.currentTarget);
              }}
            />
          </span>
        );
      });

      if (linkHref) {
        return (
          <Fragment key={`${start}-${end}`}>
            {cursorBefore && cursorMarker}
            <a
              className={className}
              href={linkHref}
              target={linkHref.startsWith("#") ? undefined : "_blank"}
              rel={linkHref.startsWith("#") ? undefined : "noreferrer"}
              onClick={handleClick}
              title={annotation?.note ?? linkStyle?.title ?? undefined}
            >
              {content}
            </a>
            {cursorAfter && cursorMarker}
            {annotationBubbles}
          </Fragment>
        );
      }

      return (
        <Fragment key={`${start}-${end}`}>
          {cursorBefore && cursorMarker}
          <span
            className={className}
            onClick={handleClick}
            title={annotation?.note}
          >
            {content}
          </span>
          {cursorAfter && cursorMarker}
          {annotationBubbles}
        </Fragment>
      );
    });
  }

  // Document cards are a separate surface from the reader. In particular they
  // must not inherit the large reading type or the reader's highlight state.
  function renderDocumentInline(block: MarkdownBlock, rangeStart = 0, rangeEnd = block.text.length) {
    const boundaries = new Set<number>([rangeStart, rangeEnd]);
    block.styles.forEach((style) => {
      if (style.start >= rangeStart && style.start <= rangeEnd) boundaries.add(style.start);
      if (style.end >= rangeStart && style.end <= rangeEnd) boundaries.add(style.end);
    });
    const points = Array.from(boundaries).sort((a, b) => a - b);

    return points.slice(0, -1).map((start, index) => {
      const end = points[index + 1];
      const styles = block.styles.filter((style) => start >= style.start && end <= style.end);
      const link = styles.find((style) => style.type === "link");
      const className = styles.map((style) => `markdown-inline-${style.type}`).join(" ");
      const math = styles.find(style => style.mathML);
      const content = math?.mathML
        ? <span dangerouslySetInnerHTML={{ __html: math.mathML }} />
        : typesetReadingText(block.text.slice(start, end));
      const key = `${start}-${end}`;
      const href = safeLinkHref(link?.href);
      return href
        ? <a className={className} href={href} key={key} target="_blank" rel="noreferrer">{content}</a>
        : <span className={className} key={key}>{content}</span>;
    });
  }

  function renderDocumentContent(value: string) {
    return parseMarkdownBlocks(value).map((item, index) => {
      const key = `${index}-${item.kind}-${item.text.slice(0, 16)}`;
      const inline = renderDocumentInline(item);
      if (item.kind === "heading") return <h3 key={key}>{inline}</h3>;
      if (item.kind === "quote") return <blockquote key={key}>{inline}</blockquote>;
      if (item.kind === "code") return <pre key={key}><code>{item.text}</code></pre>;
      if (item.kind === "rule") return <hr key={key} />;
      if (item.kind === "bullet") return <p className="document-list-item" key={key}>• {inline}</p>;
      if (item.kind === "numbered") return <p className="document-list-item" key={key}>{item.marker} {inline}</p>;
      if (item.kind === "table" && item.tableRows) {
        return <div className="document-table" key={key}><table><tbody>
          {item.tableRows.map((row, rowIndex) => <tr key={rowIndex}>
            {row.map((cell, columnIndex) => {
              const Cell = rowIndex === 0 ? "th" : "td";
              return <Cell key={columnIndex}>{renderDocumentInline(item, cell.start, cell.end)}</Cell>;
            })}
          </tr>)}
        </tbody></table></div>;
      }
      return <p key={key}>{inline}</p>;
    });
  }

  function renderMarkdownBlock(block: MarkdownBlock, paragraphIndex: number) {
    const className = `reading-block markdown-${block.kind} ${block.quoteDepth ? "is-quoted" : ""} ${block.listContinuation ? "is-list-continuation" : ""} ${focusMode !== "all" && activeParagraph !== paragraphIndex && speech.current?.paragraphIndex !== paragraphIndex && !speech.scope.some((range) => range.paragraphIndex === paragraphIndex) ? "is-dimmed" : ""}`;
    const content = renderParagraph(block, paragraphIndex);
    const handleClick = (event: ReactMouseEvent<HTMLElement>) => {
      scheduleReadingFocus(paragraphIndex, 0, event);
    };
    const key = `${paragraphIndex}-${block.kind}-${block.text.slice(0, 20)}`;
    const commonProps = {
      key,
      "data-paragraph-index": paragraphIndex,
      className,
      onClick: handleClick,
      id: block.kind === "heading" ? block.headingId : undefined,
    };

    if (block.kind === "heading") {
      if (block.level === 1) return <h1 {...commonProps}>{content}</h1>;
      if (block.level === 2) return <h2 {...commonProps}>{content}</h2>;
      if (block.level === 3) return <h3 {...commonProps}>{content}</h3>;
      if (block.level === 4) return <h4 {...commonProps}>{content}</h4>;
      if (block.level === 5) return <h5 {...commonProps}>{content}</h5>;
      return <h6 {...commonProps}>{content}</h6>;
    }
    if (block.kind === "quote") return <blockquote {...commonProps}>{content}</blockquote>;
    if (block.kind === "bullet" || block.kind === "numbered") return <div {...commonProps}>{content}</div>;
    if (block.kind === "code") return <pre {...commonProps} data-language={block.codeLanguage}><code>{content}</code></pre>;
    if (block.kind === "rule") return <hr {...commonProps} />;
    if (block.kind === "document") {
      return (
        <section {...commonProps} aria-label="Codex document">
          <header className="document-block-toolbar">
            <button type="button" onClick={(event) => { event.stopPropagation(); editDocumentBlock(block.text); }}>
              <span aria-hidden="true">✎</span> Edit
            </button>
            <div>
              <button type="button" onClick={(event) => { event.stopPropagation(); void copyDocumentBlock(block.text); }} aria-label="Copy document" title="Copy document">
                <span aria-hidden="true">⧉</span>
              </button>
              <button type="button" onClick={(event) => { event.stopPropagation(); downloadDocumentBlock(block.text); }} aria-label="Download document" title="Download document">
                <span aria-hidden="true">⇩</span>
              </button>
            </div>
          </header>
          <div className="document-block-content">{renderDocumentContent(block.text)}</div>
        </section>
      );
    }
    if (block.kind === "table" && block.tableRows) {
      return (
        <div {...commonProps} role="region" aria-label="Markdown table" tabIndex={0}>
          <table>
            <thead>
              <tr>
                {block.tableRows[0].map((cell, columnIndex) => (
                  <th key={columnIndex} style={{ textAlign: block.tableAlignments?.[columnIndex] ?? "left" }}>
                    {renderParagraph(block, paragraphIndex, cell.start, cell.end)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.tableRows.slice(1).map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, columnIndex) => (
                    <td key={columnIndex} style={{ textAlign: block.tableAlignments?.[columnIndex] ?? "left" }}>
                      {renderParagraph(block, paragraphIndex, cell.start, cell.end)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    return <p {...commonProps}>{content}</p>;
  }

  type ListTreeNode = {
    block: MarkdownBlock;
    paragraphIndex: number;
    parts: ListTreePart[];
  };

  type ListTreePart =
    | { kind: "block"; block: MarkdownBlock; paragraphIndex: number }
    | { kind: "node"; node: ListTreeNode };

  function buildListTree(items: Array<{ block: MarkdownBlock; paragraphIndex: number }>) {
    const roots: ListTreeNode[] = [];
    const stack: ListTreeNode[] = [];

    items.forEach((item) => {
      const requestedDepth = Math.max(0, item.block.depth ?? 0);
      if (item.block.listContinuation) {
        const owner = stack[Math.min(requestedDepth, Math.max(0, stack.length - 1))];
        owner?.parts.push({ kind: "block", ...item });
        return;
      }

      const node: ListTreeNode = { ...item, parts: [] };
      const depth = Math.min(requestedDepth, stack.length);

      if (depth === 0) roots.push(node);
      else stack[depth - 1].parts.push({ kind: "node", node });

      stack[depth] = node;
      stack.length = depth + 1;
    });

    return roots;
  }

  function renderListParts(parts: ListTreePart[], keyPrefix: string) {
    const rendered = [];
    let index = 0;

    while (index < parts.length) {
      const part = parts[index];
      if (part.kind === "block") {
        rendered.push(renderMarkdownBlock(part.block, part.paragraphIndex));
        index += 1;
        continue;
      }

      const childNodes: ListTreeNode[] = [];
      while (index < parts.length && parts[index].kind === "node") {
        childNodes.push((parts[index] as Extract<ListTreePart, { kind: "node" }>).node);
        index += 1;
      }
      rendered.push(...renderListNodes(childNodes, `${keyPrefix}-${index}`));
    }

    return rendered;
  }

  function renderListNodes(nodes: ListTreeNode[], keyPrefix: string) {
    const groups: ListTreeNode[][] = [];
    nodes.forEach((node) => {
      const current = groups.at(-1);
      if (!current || current[0].block.kind !== node.block.kind) groups.push([node]);
      else current.push(node);
    });

    return groups.map((group, groupIndex) => {
      const ordered = group[0].block.kind === "numbered";
      const ListTag = ordered ? "ol" : "ul";
      const start = ordered ? Number.parseInt(group[0].block.marker ?? "1", 10) : undefined;

      return (
        <ListTag className={`markdown-list ${ordered ? "is-ordered" : "is-unordered"}`} start={start} key={`${keyPrefix}-${groupIndex}`}>
          {group.map((node) => {
            const { block, paragraphIndex } = node;
            const className = `reading-block markdown-${block.kind} ${block.quoteDepth ? "is-quoted" : ""} ${focusMode !== "all" && activeParagraph !== paragraphIndex && speech.current?.paragraphIndex !== paragraphIndex && !speech.scope.some((range) => range.paragraphIndex === paragraphIndex) ? "is-dimmed" : ""}`;
            return (
              <li key={`${paragraphIndex}-${block.text.slice(0, 18)}`}>
                <div
                  data-paragraph-index={paragraphIndex}
                  className={className}
                  onClick={(event) => scheduleReadingFocus(paragraphIndex, 0, event)}
                >
                  {block.checked !== undefined && (
                    <span className={`task-box ${block.checked ? "is-checked" : ""}`} aria-label={block.checked ? "Completed task" : "Open task"} role="img" />
                  )}
                  {renderParagraph(block, paragraphIndex)}
                </div>
                {node.parts.length > 0 && renderListParts(node.parts, `${keyPrefix}-${paragraphIndex}`)}
              </li>
            );
          })}
        </ListTag>
      );
    });
  }

  function renderReadingBlocks() {
    const rendered = [];
    let index = 0;

    while (index < blocks.length) {
      const block = blocks[index];
      if (block.kind !== "bullet" && block.kind !== "numbered") {
        rendered.push(renderMarkdownBlock(block, index));
        index += 1;
        continue;
      }

      const listItems: Array<{ block: MarkdownBlock; paragraphIndex: number }> = [];
      while (index < blocks.length && (
        blocks[index].kind === "bullet"
        || blocks[index].kind === "numbered"
        || blocks[index].listContinuation
      )) {
        listItems.push({ block: blocks[index], paragraphIndex: index });
        index += 1;
      }
      rendered.push(...renderListNodes(buildListTree(listItems), `list-${listItems[0].paragraphIndex}`));
    }

    return rendered;
  }

  useEffect(() => {
    const suspend = () => { speech.stop(); window.dispatchEvent(new Event("sage-clear")) }
    window.addEventListener("at-suspend", suspend)
    return () => window.removeEventListener("at-suspend", suspend)
  }, [speech.stop])
  const board = false
  const [undo,setUndo] = useState("")
  const [preview,setPreview] = useState(true)
  const [widths,setWidths] = useState<Record<WorkspaceMode,number|null>>({read:null,write:null})
  const [viewport,setViewport]=useState(()=>window.innerWidth)
  const [resizing,setResizing] = useState(false)
  const pos=useRef({read:0,write:0,board:0})
  const drag=useRef<{x:number,w:number,original:number|null,space:number}|null>(null)
  const rightPanel=notesOpen && workspaceMode==="read" && !board
  const writing=workspaceMode==="write"
  const size=writing ? writerFontSize : fontSize
  const autoWidth=Math.min(88,3400*size/Math.max(1,viewport))
  const minWidth=Math.min(40,36000/Math.max(1,viewport))
  const width=Math.max(minWidth,widths[workspaceMode] ?? autoWidth)
  useLayoutEffect(()=>{
    const resize=()=>setViewport(window.innerWidth)
    let timeout=0
    function scroll(event:Event){
      const target=event.target
      const el=target instanceof HTMLElement ? target : document.documentElement
      if(el!==document.documentElement && !el.matches(".cm-scroller"))return
      const root=document.documentElement
      const height=el.clientHeight
      const range=el.scrollHeight-height
      const track=Math.max(0,window.innerHeight-98)
      const thumb=Math.max(28,track*height/Math.max(1,el.scrollHeight))
      const top=Math.max(0,Math.min(1,el.scrollTop/Math.max(1,range)))*(track-thumb)
      root.style.setProperty("--scroll-thumb",range>0?thumb+"px":"0px")
      root.style.setProperty("--scroll-offset",top+"px")
      root.classList.add("reader-scrolling")
      clearTimeout(timeout)
      timeout=window.setTimeout(()=>document.documentElement.classList.remove("reader-scrolling"),650)
    }
    window.addEventListener("resize",resize)
    window.addEventListener("scroll",scroll,true)
    return ()=>{
      window.removeEventListener("resize",resize)
      window.removeEventListener("scroll",scroll,true)
      clearTimeout(timeout)
      document.documentElement.classList.remove("reader-scrolling")
    }
  },[])
  function setWidth(w:number|null){
    const v=w===null ? null : Math.max(minWidth,Math.min(92,w))
    setWidths(prev=>({...prev,[workspaceMode]:v}))
  }
  function cancelResize(cancel=false){
    if(!drag.current)return
    if(cancel)setWidth(drag.current.original)
    drag.current=null;setResizing(false)
  }
  function navigate(next:"board"|"read"|"write"){
    const before=board?"board":workspaceMode
    if(next===before)return
    pos.current[before]=before==="write"?writerRef.current?.scrollDOM.scrollTop||0:window.scrollY
    if(next==="board"){ speech.stop(); parent.dispatchEvent(new Event("at-board")); return }
    switchWorkspaceMode(next)
    setPendingSelection(null);setVoiceSettingsOpen(false);setControlsOpen(false)
  }
  // Restore focus and scroll together before the new content paints.
  const previousMode=useRef(workspaceMode)
  useLayoutEffect(()=>{
    if(previousMode.current===workspaceMode)return
    previousMode.current=workspaceMode
    if(workspaceMode==="write"){
      writerRef.current?.focus()
      if(writerRef.current)writerRef.current.scrollDOM.scrollTop=pos.current.write
      window.scrollTo(0,0)
    }else{
      pasteButtonRef.current?.focus({preventScroll:true})
      window.scrollTo(0,pos.current.read)
    }
  },[workspaceMode])
  useEffect(()=>{
    const stop=()=>cancelResize(true)
    function keys(e:KeyboardEvent){
      if(e.isComposing)return
      if(e.key==="Escape"){
        if(drag.current || voiceSettingsOpen || controlsOpen){
          e.preventDefault();e.stopImmediatePropagation()
          cancelResize(true);setVoiceSettingsOpen(false);setControlsOpen(false)
        }
      }else if((e.metaKey||e.ctrlKey)&&["1","2"].includes(e.key)){
        e.preventDefault();navigate(e.key==="1"?"board":workspaceMode)
      }
    }
    window.addEventListener("keydown",keys,true);window.addEventListener("blur",stop)
    return ()=>{window.removeEventListener("keydown",keys,true);window.removeEventListener("blur",stop)}
  },[board,workspaceMode,voiceSettingsOpen,controlsOpen])
  useEffect(()=>{const timer=setTimeout(()=>setPreview(false),4400);return ()=>clearTimeout(timer)},[])
  useEffect(()=>{if(hydrated&&!resizing)store.setItem('still-reader-measures-v2',JSON.stringify(widths))},[widths,hydrated,resizing])
  const themes=<div className="palette">{(["paper","linen","night"] as const).map((t,i)=><button key={t} title={t} aria-label={t+" theme"} aria-pressed={theme===t} onClick={()=>setTheme(t)}><Icon name={(["sun","leaf","moon"] as const)[i]}/></button>)}</div>
  return (
    <main data-loaded={hydrated ? "true" : undefined} style={{"--span":(rightPanel && widths.read===null ? Math.min(88,3400*size/Math.max(1,viewport-Math.min(385,Math.max(315,viewport*.28)))) : width)+"%"} as CSSProperties} className={`reader-shell theme-${board?'night':theme} font-${fontStyle} workspace-${board?'board':workspaceMode} ${rightPanel?'with-notes':''} ${pendingSelection?'has-selection':''} ${immersiveMode?'immersed':''} ${resizing?'sizing':''}`}>
      <header className="chrome">
        <div className="brand"><b>AgentTempo</b><small className="save-label" /></div>
        <>
        <nav className="routes" aria-label="Workspace">
          <button onClick={()=>navigate("board")} title="Board · ⌘1"><Icon name="board"/>Board</button>
          {(["read","write"] as const).map(m=><button key={m} data-workspace={m} aria-pressed={m===workspaceMode} onClick={()=>navigate(m)}><Icon name={m==="read"?"book":"pen"}/>{m==="read"?"Read":"Write"}</button>)}
        </nav>
        <button className="board-find" aria-label="Search projects and sessions" title="Search projects and sessions · ⌘F" onClick={()=>{speech.stop();void native("find")}}><Icon name="search"/></button>
        <div className="actions">
          {writing?<><button onClick={()=>{setWritingText(undo);setUndo(writingText)}} disabled={!writingText&&!undo}>{undo?"Undo":"Clear"}</button>
          <button className="solid" onClick={copyWriting} disabled={!writingText.trim()}><Icon name="copy"/>{writingCopied?"Copied":"Copy prompt"}</button></>:<>
          <button aria-label="Clear reading text" title="Clear reading text" disabled={!text && !marks.length} onClick={clearReadingData}><Icon name="trash"/></button>
          <button title="Copy text" aria-label="Copy reading text" disabled={!text} onClick={()=>copyDocumentBlock(text)}><Icon name="copy"/></button>
          <button ref={pasteButtonRef} onClick={()=>void pasteFromClipboard()} aria-label="Paste clipboard" title="Paste · ⌘V"><Icon name="paste"/><span>Paste</span></button>
          <span className="sep"/>
          <button title="Add general comment" aria-label="Add general comment" onClick={e=>openGeneralComment(e.currentTarget)}><Icon name="comment"/></button>
          <button className="nb" title="Click for notes · Double-click to copy annotations" onClick={handleNotesToggle} aria-expanded={notesOpen} aria-label="Reading notes"><Icon name="notes"/><span>Notes</span>{annotationCount>0&&<b>{annotationCount}</b>}</button>
          </>}
          {themes}
          <button title="Immersive mode" aria-label="Enter immersive mode" onClick={toggleImmersiveMode}><Icon name="expand"/></button>
        </div></>
      </header>
      <>
      {immersiveMode&&<button aria-label="Exit immersive mode" className="exit" onClick={toggleImmersiveMode}><Icon name="exit"/></button>}
      {[1,-1].map(side=><div key={side} role="slider" aria-label={side===1?"Right margin":"Left margin"} aria-valuenow={Math.round(width)} aria-valuemin={Math.round(minWidth)} aria-valuemax={92} tabIndex={0} className={"grip "+(side===1?"east":"west")} aria-valuetext={(widths[workspaceMode]===null?"Auto · ":"")+Math.round(width)+"%"} aria-description="Drag or use arrow keys. Double-click or press Home for automatic width."
        onPointerDown={e=>{if(e.button!==0)return;e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);drag.current={x:e.clientX,w:width,original:widths[workspaceMode],space:window.innerWidth};setResizing(true)}}
        onPointerMove={e=>{if(drag.current)setWidth(drag.current.w+side*(e.clientX-drag.current.x)*200/drag.current.space)}}
        onDoubleClick={()=>setWidth(null)} onPointerUp={()=>cancelResize()} onPointerCancel={()=>cancelResize(true)} onLostPointerCapture={()=>cancelResize()}
        onKeyDown={e=>{if(["ArrowLeft","ArrowRight","Home"].includes(e.key)){e.preventDefault();setWidth(e.key==="Home"?null:width+side*(e.key==="ArrowRight"?2:-2))}}}/>)}
      {resizing&&<output className="percent">{Math.round(width)}%</output>}
      {(copied||pasteFeedback)&&<div role="status" className="toast">{copied?"Annotations copied":pasteFeedback}</div>}
      {workspaceMode === "read" && <>
      {speech.status === "idle" && !pendingSelection && (
        <span className="reading-cursor-hint" ref={cursorHintRef} aria-hidden="true">Listen from here</span>
      )}
      <article
        ref={readerRef}
        className="reading-column"
        style={{ "--reader-size": `${fontSize}px` } as React.CSSProperties}
        aria-label="Reading text"
        onMouseDown={handleReaderMouseDown}
        onClickCapture={rememberReadingCursor}
      >
        {blocks.length
          ? renderReadingBlocks()
          : <p className="reader-empty">Paste text to start reading.</p>}
      </article>
      </>}

      {hydrated && workspaceMode === "write" && <section className="writing-column" style={{ "--writer-size": `${writerFontSize}px` } as React.CSSProperties} aria-label="Prompt writing workspace">
        <WriteEditor source={sourceMode} editor={writerRef} value={writingText} copy={copyWriting}
          change={value=>{setUndo("");setWritingText(value)}}/>
        <footer className="writing-footer">
          <div className="draft-options"><button className="md-source" type="button" aria-pressed={sourceMode}
            title="Show Markdown source" onClick={()=>{setSourceMode(!sourceMode);writerRef.current?.focus()}}>Source</button>
          <span className="writing-count">{writingWords} words · {writingCharacters} characters</span></div>
          <div className="writing-size-controls" role="group" aria-label="Writing text size">
            <button type="button" onClick={() => setWriterFontSize((size) => Math.max(14, size - 1))} disabled={writerFontSize <= 14} aria-label="Decrease writing text size">A−</button>
            <span aria-live="polite">{writerFontSize} px</span>
            <button type="button" onClick={() => setWriterFontSize((size) => Math.min(24, size + 1))} disabled={writerFontSize >= 24} aria-label="Increase writing text size">A+</button>
          </div>
          <span className="writing-feedback" aria-live="polite">{writingFeedback || "⌘ / Ctrl Enter to copy"}</span>
        </footer>
      </section>}

      {workspaceMode === "read" && pendingSelection && !annotationOpen && (
        <div
          className="selection-quick-action"
          style={{
            left: pendingSelection.toolbar.left,
            top: pendingSelection.toolbar.top,
            "--selection-toolbar-height": `${pendingSelection.toolbar.height}px`,
          } as CSSProperties}
          onMouseDown={(event) => event.preventDefault()}
          role="toolbar"
          aria-label="Selection actions"
        >
          <button
            type="button"
            className="selection-icon-button"
            onClick={() => startVoiceReading(pendingSelection.segments)}
            aria-label="Read selected text aloud"
            title="Read selection aloud"
          >
            <svg className="speech-play-icon" aria-hidden="true" viewBox="0 0 16 16" focusable="false"><path d="M4.5 2.7 13 8l-8.5 5.3z" /></svg>
          </button>
          <button
            type="button"
            className="selection-icon-button"
            onClick={toggleHighlight}
            aria-label={pendingHighlight ? "Remove highlight" : "Highlight selection"}
            title={pendingHighlight ? "Remove highlight" : "Highlight"}
          >
            <span className={`highlight-swatch ${pendingHighlight ? "is-active" : ""}`} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="selection-icon-button"
            onClick={openAnnotationComposer}
            aria-label="Add annotation"
            title="Add annotation"
          >
            <span className="annotation-glyph" aria-hidden="true">+</span>
          </button>
        </div>
      )}

      {workspaceMode === "read" && annotationOpen && (generalCommentPosition || pendingSelection) && (
        <form
          ref={annotationPopoverRef}
          className="annotation-composer"
          style={{ left: generalCommentPosition?.left ?? pendingSelection?.toolbar.left, top: generalCommentPosition?.top ?? pendingSelection?.toolbar.top }}
          onSubmit={(event) => {
            event.preventDefault();
            addMark("annotation", annotationDraft);
          }}
          role="dialog"
          aria-label={generalCommentPosition ? "Add general comment" : "Add annotation"}
        >
          <span className="annotation-context-label">{generalCommentPosition ? "General comment" : "Selected text"}</span>
          {!generalCommentPosition && <blockquote>{pendingSelection!.quote}</blockquote>}
          <div className="annotation-composer-input">
            <textarea
              id="annotation-comment"
              autoFocus
              value={annotationDraft}
              onChange={(event) => setAnnotationDraft(event.target.value)}
              placeholder="Write your note…"
              aria-label="Annotation comment"
              rows={3}
              onKeyDown={(event) => {
                const isEnter = event.key === "Enter" || event.code === "Enter" || event.code === "NumpadEnter" || event.nativeEvent.keyCode === 13;
                if (event.defaultPrevented || !isEnter) return;
                if (event.metaKey || event.ctrlKey) {
                  event.preventDefault();
                  void copyForCodex();
                  return;
                }
                if (event.nativeEvent.isComposing) return;
                if (!event.shiftKey && !event.altKey) {
                  event.preventDefault();
                  addMark("annotation", annotationDraft);
                }
              }}
            />
          </div>
          <p className="annotation-shortcuts" aria-live="polite">{copied ? "Copied all annotations" : "Enter saves · Esc twice cancels"}</p>
          <footer>
            <button type="button" className="annotation-copy" onClick={() => void copyForCodex()} disabled={!annotationCount} title="Copy all annotations · ⌘ / Ctrl Enter">Copy all</button>
            <button type="button" onClick={closeAnnotationComposer}>Cancel</button>
            <button type="submit" className="annotation-submit" aria-label="Save annotation" disabled={Boolean(generalCommentPosition) && !annotationDraft.trim()}>Save note <span aria-hidden="true">↵</span></button>
          </footer>
        </form>
      )}

      {workspaceMode === "read" && editingAnnotationId && editingAnnotationPosition && (() => {
        const annotation = marks.find((mark) => mark.id === editingAnnotationId);
        if (!annotation) return null;
        return (
          <form
            ref={annotationPopoverRef}
            className="annotation-composer annotation-editor"
            style={{ left: editingAnnotationPosition.left, top: editingAnnotationPosition.top }}
            onSubmit={(event) => {
              event.preventDefault();
              saveAnnotationEdit();
            }}
            role="dialog"
            aria-label="Edit annotation"
          >
            <span className="annotation-context-label">{annotation.segments.length ? "Selected text" : "General comment"}</span>
            {annotation.segments.length > 0 && <blockquote>{annotation.quote}</blockquote>}
            <div className="annotation-composer-input">
              <textarea
                autoFocus
                value={editingAnnotationDraft}
                onChange={(event) => setEditingAnnotationDraft(event.target.value)}
                placeholder="Write your note…"
                aria-label="Edit annotation comment"
                rows={3}
                onKeyDown={(event) => {
                  const isEnter = event.key === "Enter" || event.code === "Enter" || event.code === "NumpadEnter" || event.nativeEvent.keyCode === 13;
                  if (event.defaultPrevented || !isEnter) return;
                  if (event.metaKey || event.ctrlKey) {
                    event.preventDefault();
                    void copyForCodex();
                    return;
                  }
                  if (event.nativeEvent.isComposing) return;
                  if (!event.shiftKey && !event.altKey) {
                    event.preventDefault();
                    saveAnnotationEdit();
                  }
                }}
              />
            </div>
            <p className="annotation-shortcuts" aria-live="polite">{copied ? "Copied all annotations" : "Enter saves · Esc twice cancels"}</p>
            <footer>
              <button type="button" className="annotation-editor-delete" onClick={() => deleteMark(annotation.id)}>Delete</button>
              <button type="button" className="annotation-copy" onClick={() => void copyForCodex()} disabled={!annotationCount} title="Copy all annotations · ⌘ / Ctrl Enter">Copy all</button>
              <button type="button" onClick={closeAnnotationEditor}>Cancel</button>
              <button type="submit" className="annotation-submit" aria-label="Save annotation" disabled={!annotation.segments.length && !editingAnnotationDraft.trim()}>Save note <span aria-hidden="true">↵</span></button>
            </footer>
          </form>
        );
      })()}

      {workspaceMode === "read" && notesOpen && <aside className="notes-panel is-open" aria-label="Reading notes">
        <header className="notes-header">
          <div>
            <p>Reading notes</p>
            <span>{annotationCount} for Codex · {highlightCount} personal highlights</span>
          </div>
          <button type="button" onClick={() => setNotesOpen(false)} aria-label="Close reading notes">×</button>
        </header>

        <button type="button" onClick={(event) => openGeneralComment(event.currentTarget)}>+ General comment</button>

        <div className="notes-list">
          {!marks.length && (
            <div className="empty-notes">
              <p>Add a general comment, or select a passage to highlight it or leave feedback for Codex.</p>
            </div>
          )}
          {orderedMarks.map((mark) => (
            <article className={`note-card note-${mark.type}`} key={mark.id}>
              <div className="note-number">{mark.type === "annotation" ? `${mark.segments.length ? "Annotation" : "General comment"} ${orderedAnnotations.findIndex((item) => item.id === mark.id) + 1}` : "Personal highlight"}</div>
              {mark.segments.length > 0 && <blockquote>{mark.quote}</blockquote>}
              <>
                {mark.note && <p>{mark.note}</p>}
                <div className="note-card-actions">
                  {mark.type === "annotation" && <button type="button" onClick={(event) => startEditingAnnotation(mark, event.currentTarget)}>Edit</button>}
                  <button type="button" className="note-delete-button" onClick={() => deleteMark(mark.id)}>{mark.type === "annotation" ? "Delete" : "Remove"}</button>
                </div>
              </>
            </article>
          ))}
        </div>

        <footer className="notes-footer">
          <p>Annotations and general comments are copied. Personal highlights stay in Still Reader.</p>
          <button type="button" disabled={!annotationCount} onClick={() => void copyForCodex()}>
            {copied ? "Annotations copied — paste into Codex" : "Copy annotations for Codex"}
          </button>
        </footer>
      </aside>}

      {workspaceMode === "read" && <div className={`dock-wrap ${preview||voiceSettingsOpen||controlsOpen||speech.status!=="idle"||speech.error?"shown":""}`}>
        <button className="nub" aria-label="Reading settings" aria-expanded={controlsOpen} title="Keep reading controls visible" onClick={e=>{setControlsOpen(!controlsOpen);setVoiceSettingsOpen(false);setPreview(false);e.currentTarget.blur()}}><span/></button>
        <nav className="reader-dock is-open" aria-label="Reading toolbar">
        <div className="dock-controls">
          {workspaceMode === "read" && <div className="segmented" aria-label="Focus mode">
            {(["all", "paragraph", "sentence"] as FocusMode[]).map((mode) => (
              <button type="button" key={mode} className={focusMode === mode ? "active" : ""} aria-pressed={focusMode === mode} onClick={() => setFocusMode(mode)}>
                {mode === "all" ? "All" : mode === "paragraph" ? "Paragraph" : "Sentence"}
              </button>
            ))}
          </div>}

        </div>
        <div className="quick-size-controls" aria-label="Text size">
          <button type="button" onClick={() => setFontSize((size) => Math.max(20, size - 2))} aria-label="Decrease text size">A−</button>
          <span>{fontSize}</span>
          <button type="button" onClick={() => setFontSize((size) => Math.min(44, size + 2))} aria-label="Increase text size">A+</button>
        </div>

        {speech.status === "idle" ? <button
          type="button" className="speech-toggle" disabled={!text.trim()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => startVoiceReading(pendingSelection?.segments)}
          aria-label="Read aloud" title="Read aloud from the clicked position, or read the selected text"
        ><svg className="speech-play-icon" aria-hidden="true" viewBox="0 0 16 16" focusable="false"><path d="M4.5 2.7 13 8l-8.5 5.3z" /></svg><span>Listen</span></button> : <>
          <button type="button" className="speech-toggle" onClick={speech.togglePause}
            aria-label={speech.status === "paused" ? "Resume reading" : "Pause reading"}>
            {speech.status === "paused" ? <svg className="speech-play-icon" aria-hidden="true" viewBox="0 0 16 16" focusable="false"><path d="M4.5 2.7 13 8l-8.5 5.3z" /></svg> : <span aria-hidden="true">Ⅱ</span>}
            <span>{speech.status === "paused" ? "Resume" : "Pause"}</span>
          </button>
          <button type="button" className="speech-stop" onClick={speech.stop} aria-label="Stop reading" title="Stop reading">■</button>
        </>}
        <button type="button" className="speech-settings-toggle" aria-label="Voice settings" aria-expanded={voiceSettingsOpen}
          onClick={() => setVoiceSettingsOpen((open) => !open)} title="Choose a reading voice">Voice</button>
        {voiceSettingsOpen && <div className="speech-settings">
          <label htmlFor="speech-voice">Reading voice</label>
          <select id="speech-voice" value={speech.voiceId} onChange={(event) => {speech.stop(); speech.chooseVoice(event.target.value)}}>
            <option value="device">System · Automatic</option>
              {speech.voices.map(v=><option value={"local:"+v.voiceURI} key={v.voiceURI}>{v.name} · {v.lang}</option>)}
              <option disabled={!speech.online} value="zh-CN-YunyangNeural">Yunyang · 云扬</option>
            <option disabled={!speech.online} value="zh-CN-XiaoxiaoNeural">Xiaoxiao · 晓晓</option>
          </select>
          <label htmlFor="speech-rate">Speed · {speech.rate}×</label>
          <input id="speech-rate" type="range" min="0.5" max="2" step="0.1" value={speech.rate}
            onChange={e => speech.changeRate(Number(e.target.value))}/>
          <p>{speech.online ? "Yunyang and Xiaoxiao send the passage to Microsoft when you press Listen. System voices stay on this device." : "Local voices only."}</p>
        </div>}
        {speech.error && <button className="speech-error" onClick={speech.dismiss}>{speech.error} ×</button>}

        </nav></div>}
      </>
    </main>
  );
}
