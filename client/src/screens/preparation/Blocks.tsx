import { useLayoutEffect, useRef, useState } from "react";
import type { Block } from "../../../../shared/preparation";
import { imageUrl, uploadImage } from "./api";

const labels = {
  text: "Текст", title: "Заголовок", subtitle: "Подзаголовок", image: "Скриншоты",
  bullets: "Список", numbers: "Нумерация", note: "Заметка", divider: "Разделитель",
};
const styles = {
  text: "leading-relaxed", title: "text-2xl font-semibold", subtitle: "text-lg font-semibold",
  note: "rounded-xl border border-highlight-line bg-highlight p-3",
  image: "mt-2 text-sm text-muted", bullets: "", numbers: "", divider: "",
};
const formats = [["**", "Жирный"], ["_", "Курсив"], ["==", "Цвет"]] as const;

// Храним текст, без пользовательского HTML.
function formatted(s: string) {
  return s.split(/(\*\*[\s\S]+?\*\*|==[\s\S]+?==|_[^_]+_)/g).map((part, i) => {
    if (!(i % 2)) return part;
    if (part.startsWith("**")) return <strong className="font-extrabold" key={i}>{formatted(part.slice(2, -2))}</strong>;
    if (part.startsWith("==")) return <span key={i} className="text-accent">{formatted(part.slice(2, -2))}</span>;
    return <em key={i}>{formatted(part.slice(1, -1))}</em>;
  });
}

export function ReadBlock({ block, zoom, loaded }: {
  block: Block; zoom: (url: string) => void; loaded: (id: string, ok: boolean) => void;
}) {
  const { kind, text, image } = block;
  if (kind === "divider") return <hr className="my-6 border-line" />;
  if (kind === "image" && image) {
    const url = imageUrl(image);
    return <figure className="my-4">
      <button className="block w-full cursor-zoom-in" onClick={() => zoom(url)} aria-label="Увеличить скриншот">
        <img src={url} alt={text || "Скриншот"} className="w-full rounded-xl"
          onLoad={() => loaded(image, true)} onError={() => loaded(image, false)} />
      </button>
      {text && <figcaption className={styles.image}>{formatted(text)}</figcaption>}
    </figure>;
  }
  if (!text.trim()) return null;
  if (kind === "bullets" || kind === "numbers") {
    const List = kind === "bullets" ? "ul" : "ol";
    return <List className={kind === "bullets" ? "list-disc pl-6" : "list-decimal pl-6"}>
      {text.split("\n").filter(Boolean).map((line, i) => <li key={i}>{formatted(line)}</li>)}
    </List>;
  }
  const Tag = kind === "title" ? "h2" : kind === "subtitle" ? "h3" : "p";
  return <Tag className={"my-3 whitespace-pre-wrap " + styles[kind]}>{formatted(text)}</Tag>;
}

function Field({ block, update }: { block: Block; update: (text: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const selection = useRef<[number, number] | null>(null);
  const [active, setActive] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.style.height = "auto";
    el.style.height = el.scrollHeight + "px";
    if (selection.current) {
      el.focus();
      el.setSelectionRange(...selection.current);
      selection.current = null;
    }
  }, [block.text, block.kind]);
  const list = block.kind === "numbers" || block.kind === "bullets";
  function wrap(mark: string) {
    const el = ref.current!;
    let start = el.selectionStart, end = el.selectionEnd;
    const value = el.value;
    // Без выделения оформляем весь непустой блок. В пустом оставляем курсор между маркерами.
    if (start === end && value) {
      start = 0;
      end = value.length;
    }
    const selected = value.slice(start, end);
    const lines = list ? selected.split("\n") : [selected];
    const remove = lines.every(line => line.startsWith(mark) && line.endsWith(mark) && line.length >= 2 * mark.length);
    const result = lines.map(line => remove ? line.slice(mark.length, -mark.length) :
      line || !selected ? mark + line + mark : "").join("\n");
    const cursor = start + mark.length;
    selection.current = selected ? [start, start + result.length] : [cursor, cursor];
    update(value.slice(0, start) + result + value.slice(end));
  }
  const label = block.kind === "image" ? "Подпись" : labels[block.kind];
  const preview = /\*\*|==|_[^_]+_/.test(block.text);
  return <div className="relative" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setActive(false); }}>
    <textarea ref={ref} value={block.text} rows={1} aria-label={label}
      placeholder={list ? label + " · каждый пункт с новой строки" : label}
      className={"block min-h-10 w-full resize-none appearance-none overflow-hidden rounded-xl border border-line bg-card px-3 py-2 outline-none focus:border-accent " +
        (block.kind === "image" ? "mt-2 text-base" : styles[block.kind])}
      onFocus={() => setActive(true)} onChange={e => update(e.target.value)} />
    {preview && <div className="mt-2 whitespace-pre-wrap break-words border-l-2 border-accent/30 pl-3">
      <span className="block text-xs text-muted">Предпросмотр</span>
      {formatted(block.text)}
    </div>}
    {active && <div className="absolute right-0 top-full z-10 flex h-10 items-center gap-1 bg-surface text-xs text-accent">
      {formats.map(([mark, name]) => <button key={mark} type="button" className={"rounded-lg bg-accent/10 px-2 py-2 " + (mark === "**" ? "font-bold" : mark === "_" ? "italic" : "")}
        onPointerDown={e => e.preventDefault()} onClick={() => wrap(mark)}>{name}</button>)}
    </div>}
  </div>;
}

export function EditBlocks({ blocks, change, uploading, fail }: {
  blocks: Block[]; change: (blocks: Block[]) => void; uploading: (busy: boolean) => void;
  fail: (message: string) => void;
}) {
  const [menu, setMenu] = useState<{ index: number; add: boolean } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const target = useRef({ index: 0, replace: false });
  function splice(index: number, count: number, ...items: Block[]) {
    const next = blocks.slice();
    next.splice(index, count, ...items);
    change(next);
    setMenu(null);
  }
  function choose(index: number, replace: boolean) {
    target.current = { index, replace };
    file.current!.multiple = !replace;
    file.current!.click();
    setMenu(null);
  }
  async function upload(files: File[]) {
    if (!files.length) return;
    const { index, replace } = target.current;
    uploading(true);
    const items: Block[] = [];
    try {
      for (const f of files) {
        const { id } = await uploadImage(f);
        items.push({ kind: "image", image: id, text: replace ? blocks[index]!.text : "" });
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : "Не удалось загрузить фото");
    } finally {
      if (items.length) splice(index, replace ? 1 : 0, ...items);
      uploading(false);
    }
  }
  function actions({ index, add }: NonNullable<typeof menu>) {
    const b = blocks[index];
    const move = (offset: number) => {
      const first = Math.min(index, index + offset);
      splice(first, 2, blocks[first + 1]!, blocks[first]!);
    };
    return <div className="my-2 grid grid-cols-2 gap-1 rounded-2xl border border-line bg-card p-2 text-sm text-accent shadow-sm [&>button]:rounded-xl [&>button]:bg-surface [&>button]:py-3">
      {add ? (Object.keys(labels) as Block["kind"][]).map(kind =>
        <button key={kind} onClick={() => kind === "image" ? choose(index, false) : splice(index, 0, { kind, text: "" })}>{labels[kind]}</button>
      ) : b && <>
        {index > 0 && <button onClick={() => move(-1)}>Выше</button>}
        {index < blocks.length - 1 && <button onClick={() => move(1)}>Ниже</button>}
        {b.image && <button onClick={() => choose(index, true)}>Заменить</button>}
        <button onClick={() => splice(index, 0, { ...b })}>Дублировать</button>
        <button className="text-negative" onClick={() => splice(index, 1)}>Удалить</button>
      </>}
      <button className="text-muted" onClick={() => setMenu(null)}>Закрыть</button>
    </div>;
  }
  return <>
    <input hidden ref={file} type="file" accept="image/*" onChange={e => {
      void upload(Array.from(e.target.files ?? [])); e.target.value = "";
    }} />
    {[...blocks, null].map((block, index) => <div key={index}>
      <div className="flex items-center gap-2">
        <button aria-label="Вставить блок" className="flex h-10 items-center gap-2 text-sm text-accent"
          onClick={() => setMenu({ index, add: true })}>
          <span className="w-8 text-xl">+</span>{!blocks.length && "Добавить"}
        </button>
        <span className="h-px flex-1 bg-line" />
      </div>
      {menu?.index === index && actions(menu)}
      {block && <div className="flex items-start gap-2">
        <button aria-label="Действия с блоком" className="h-10 w-8 text-xl text-muted" onClick={() => setMenu({ index, add: false })}>⠿</button>
        <div className="min-w-0 flex-1">
          {block.image && <img alt="Скриншот" className="mb-2 rounded-xl" src={imageUrl(block.image)} />}
          {block.kind === "divider" ? <hr className="my-5 border-muted" /> :
            <Field block={block} update={text => splice(index, 1, { ...block, text })} />}
        </div>
      </div>}
    </div>)}
  </>;
}
