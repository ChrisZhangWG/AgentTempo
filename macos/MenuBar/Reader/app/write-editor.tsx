import { useLayoutEffect, useRef, type RefObject } from "react";
import { Compartment, EditorState, Transaction, type Range } from "@codemirror/state";
import { EditorView, Decoration, WidgetType, ViewPlugin, keymap, placeholder, type ViewUpdate } from "@codemirror/view";
import { history, historyKeymap, defaultKeymap } from "@codemirror/commands";
import { markdownLanguage, markdownKeymap } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";

class Marker extends WidgetType {
  constructor(readonly label: string) { super(); }
  eq(other: Marker) { return other.label === this.label; }
  toDOM() {
    const node = document.createElement("span");
    node.className = "md-marker";
    node.textContent = this.label;
    return node;
  }
}

// Decorations only change presentation. The document, undo history and
// clipboard always contain the original Markdown, including its delimiters.
export function formatMarkdown(state: EditorState, start: number, end: number) {
  const ranges: Range<Decoration>[] = [];
  const { doc } = state;
  const cursor = state.selection.main;
  const lineClass = (pos: number, name: string, style = "") =>
    ranges.push(Decoration.line({attributes: {class: name, style}}).range(doc.lineAt(pos).from));
  const mark = (a: number, b: number, name: string) => {
    if (a < b) ranges.push(Decoration.mark({class: name}).range(a, b));
  };
  function marker(a: number, b: number, label?: string) {
    if (a >= b || doc.lineAt(a).to < b) return;
    if (cursor.empty && cursor.head > a && cursor.head < b) {
      mark(a, b, "md-muted");
      return;
    }
    ranges.push(Decoration.replace({widget: label ? new Marker(label) : undefined}).range(a, b));
  }
  syntaxTree(state).iterate({from:start, to:end, enter(node) {
    const {from, to, name} = node;
    const line = doc.lineAt(from);
    if (/^ATXHeading[1-6]$/.test(name)) {
      const prefix = line.text.slice(from-line.from).match(/^#{1,6}[ \t]+/)?.[0];
      if (prefix && from+prefix.length < to) {
        lineClass(from, "md-heading md-h"+name.slice(-1));
        marker(from, from+prefix.length);
      }
    } else if (name === "ListMark") {
      const bullet = node.node.parent?.parent?.name === "BulletList";
      const task = bullet && /^\s+\[[ xX]\]\s/.test(line.text.slice(to-line.from));
      const width = from-line.from+(bullet ? 1.5 : to-from+1);
      lineClass(from,"md-item","--indent:"+width+"ch");
      if (bullet) {
        const after = to + (line.text[to-line.from]===" " ? 1 : 0);
        marker(from,after,task ? undefined : "•");
      }
      else mark(from,to,"md-number");
    } else if (name === "TaskMarker") {
      marker(from,to+(line.text[to-line.from]===" " ? 1 : 0),doc.sliceString(from,to)==="[ ]" ? "☐" : "☑");
    } else if (name === "QuoteMark") {
      lineClass(from,"md-quote");
      marker(from,to);
    } else if (name === "Link") {
      const close = node.node.getChildren("LinkMark")[1];
      if (close && close.from>from+1 && line.to>=to) {
        mark(from+1,close.from,"md-link");
        marker(from,from+1);
        marker(close.from,to);
      }
    } else if (name === "StrongEmphasis" || name === "Emphasis" || name === "Strikethrough" || name === "InlineCode") {
      const first=node.node.firstChild,last=node.node.lastChild;
      if (first && last && first.to<last.from) {
        mark(first.to,last.from,"md-"+name);
        marker(from,first.to);
        marker(last.from,to);
      }
    } else if (name === "CodeText" || name === "CodeBlock" || name === "FencedCode") {
      mark(from,to,"md-code");
      return false;
    }
  }});
  return Decoration.set(ranges,true);
}
const display = ViewPlugin.fromClass(class {
  decorations;
  constructor(view: EditorView) { this.decorations=formatMarkdown(view.state,view.viewport.from,view.viewport.to); }
  update(u: ViewUpdate) {
    if (u.docChanged || u.selectionSet || u.viewportChanged || syntaxTree(u.startState)!==syntaxTree(u.state))
      this.decorations=formatMarkdown(u.state,u.view.viewport.from,u.view.viewport.to);
  }
}, {decorations:v=>v.decorations});

const presentation = new Compartment();
type Props = {
  editor: RefObject<EditorView|null>;
  value: string;
  change: (text:string)=>void;
  copy: ()=>void;
  source: boolean;
};
export function WriteEditor(props: Props) {
  const host=useRef<HTMLDivElement>(null);
  const latest=useRef(props);
  latest.current=props;

  useLayoutEffect(()=>{
    const view=new EditorView({
      parent:host.current!,
      doc:latest.current.value,
      extensions:[
        markdownLanguage, history(), EditorView.lineWrapping,
        EditorView.contentAttributes.of({"aria-label":"Prompt draft",spellcheck:"true",lang:"en"}),
        placeholder("Start with the context.\n\nDescribe your goal, constraints, and the result you need."),
        keymap.of([
          {key:"Mod-Enter",run:()=>{latest.current.copy();return true;}},
          {key:"Ctrl-Enter",run:()=>{latest.current.copy();return true;}},
          ...markdownKeymap,...historyKeymap,...defaultKeymap
        ]),
        presentation.of(display),
        EditorView.updateListener.of(u=>{
          if (u.docChanged && !u.transactions.some(t=>t.annotation(Transaction.remote)))
            latest.current.change(u.state.doc.toString());
        })
      ]
    });
    latest.current.editor.current=view;
    return ()=>{view.destroy();latest.current.editor.current=null;};
  },[]);
  useLayoutEffect(()=>{
    const view=props.editor.current;
    if (view && view.state.doc.toString()!==props.value)
      view.dispatch({changes:{from:0,to:view.state.doc.length,insert:props.value},
        annotations:[Transaction.remote.of(true),Transaction.addToHistory.of(false)]});
  },[props.value,props.editor]);
  useLayoutEffect(()=>{
    const view=props.editor.current;
    if (!view) return;
    view.dispatch({effects:[presentation.reconfigure(props.source ? [] : display),view.scrollSnapshot()]});
  },[props.source,props.editor]);
  return <div className="writing-textarea" ref={host}/>;
}
