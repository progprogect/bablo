import { useLayoutEffect, useRef, useState } from "react";
import { Schema, type MarkSpec, type Node } from "prosemirror-model";
import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { baseKeymap, splitBlockKeepMarks, toggleMark } from "prosemirror-commands";
import { history, undo, redo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import "prosemirror-view/style/prosemirror.css";
import type { Block, TextSpan, TextStyle } from "../../../../shared/preparation";
import { classes, lines } from "./textStyles";

const colors = { yellow: "Жёлтый", green: "Зелёный", blue: "Голубой", pink: "Розовый" };
const commands = { bold: "Жирный", italic: "Курсив", accent: "Цвет" };

const marks: Record<string, MarkSpec> = {};
for (const [name, className] of Object.entries(classes)) {
  marks[name] = {
    ...(name in colors ? { group: "background", excludes: "background" } : {}),
    toDOM: () => ["span", { class: className }, 0],
    parseDOM: [{ tag: "span." + className }],
  };
}
const schema = new Schema({
  nodes: {
    doc: { content: "paragraph+" },
    paragraph: { content: "text*", toDOM: () => ["p", 0], parseDOM: [{ tag: "p" }] },
    text: { inline: true },
  }, marks,
});

function editorState(block: Block) {
  const paragraphs = lines(block).map(line => schema.node("paragraph", null,
    line.map(run => schema.text(run.text, run.styles.map(style => schema.mark(style))))));
  return EditorState.create({
    doc: schema.node("doc", null, paragraphs),
    plugins: [history(), keymap({
      "Mod-z": undo, "Mod-Shift-z": redo, "Mod-y": redo,
      "Mod-b": toggleMark(schema.marks.bold!), "Mod-i": toggleMark(schema.marks.italic!),
      "Shift-Enter": splitBlockKeepMarks, Enter: splitBlockKeepMarks,
    }), keymap(baseKeymap)],
  });
}

function serialize(doc: Node) {
  let text = "";
  const spans: TextSpan[] = [];
  doc.forEach((paragraph, _, i) => {
    if (i) text += "\n";
    paragraph.forEach(node => {
      const from = text.length;
      text += node.textContent;
      if (node.marks.length) spans.push({ from, to: text.length, styles: node.marks.map(m => m.type.name as TextStyle) });
    });
  });
  return { text, spans };
}

type Props = {
  block: Block;
  label: string;
  className: string;
  update: (value: ReturnType<typeof serialize>) => void;
};

export default function RichField({ block, label, className, update }: Props) {
  const mount = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const latest = useRef({ block, update });
  const [active, setActive] = useState(false);
  const [palette, setPalette] = useState(false);
  const [applied, setApplied] = useState<string[]>([]);

  useLayoutEffect(() => {
    latest.current = { block, update };
  });
  useLayoutEffect(() => {
    const editor = new EditorView(mount.current!, {
      state: editorState(latest.current.block),
      attributes: { role: "textbox", "aria-label": label, "aria-multiline": "true", class: "min-h-6 outline-none selection:bg-accent/20" },
      dispatchTransaction(tr) {
        const next = editor.state.apply(tr);
        editor.updateState(next);
        if (tr.docChanged) latest.current.update(serialize(next.doc));
        const { from, to, $from, empty } = next.selection;
        setApplied(Object.keys(classes).filter(k => empty
          ? (next.storedMarks ?? $from.marks()).some(mark => mark.type.name === k)
          : next.doc.rangeHasMark(from, to, schema.marks[k]!)));
      },
    });
    view.current = editor;
    return () => { editor.destroy(); view.current = null; };
  }, [label]);

  function apply(style: TextStyle | "clear") {
    const editor = view.current!;
    editor.focus();
    const original = editor.state.selection;
    const wholeBlock = original.empty && !!editor.state.doc.textContent;
    if (wholeBlock) {
      editor.dispatch(editor.state.tr.setSelection(TextSelection.between(
        editor.state.doc.resolve(1), editor.state.doc.resolve(editor.state.doc.content.size - 1))));
    }
    const { state, dispatch } = editor;
    if (style === "clear") {
      const { from, to } = state.selection;
      const tr = state.tr;
      for (const name of Object.keys(colors)) {
        if (from === to) tr.removeStoredMark(schema.marks[name]!);
        else tr.removeMark(from, to, schema.marks[name]!);
      }
      dispatch(tr);
    } else {
      toggleMark(schema.marks[style]!)(state, dispatch);
    }
    // После форматирования целого блока ввод продолжится с прежнего места.
    if (wholeBlock) {
      editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, original.from)));
    }
    setPalette(false);
  }

  const background = applied.find(name => name in colors) as TextStyle | undefined;
  return <div className="relative" onFocus={() => setActive(true)}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) { setActive(false); setPalette(false); } }}>
    <div className={"relative min-h-10 rounded-xl border border-line bg-card px-3 py-2 focus-within:border-accent " + className}>
      {!block.text && <span className="pointer-events-none absolute text-muted">{label}</span>}
      <div ref={mount} />
    </div>
    {active && <div role="toolbar" aria-label="Оформление текста"
      onPointerDown={e => e.preventDefault()}
      className="absolute right-0 top-full z-10 flex h-10 items-center gap-1 bg-surface text-xs text-accent [&>button]:min-h-9 [&>button]:rounded-lg [&>button]:px-2">
      {palette ? <>
        {Object.entries(colors).map(([name, title]) => <button key={name} aria-label={title} aria-pressed={applied.includes(name)}
          onClick={() => apply(name as TextStyle)}><span className={"block size-6 rounded-full " + classes[name as TextStyle] +
            (applied.includes(name) ? " ring-2 ring-accent" : "")} /></button>)}
        <button onClick={() => apply("clear")}>Без фона</button>
      </> : <>
        {Object.entries(commands).map(([name, title]) => <button key={name} aria-pressed={applied.includes(name)}
          className={(applied.includes(name) ? "bg-accent text-white " : "bg-accent/10 ") +
            (name === "bold" ? "font-bold" : name === "italic" ? "italic" : "")}
          onClick={() => apply(name as TextStyle)}>{title}</button>)}
        <button className={background ? classes[background] + " text-ink" : "bg-accent/10"}
          onClick={() => setPalette(true)}>Фон</button>
      </>}
    </div>}
  </div>;
}
