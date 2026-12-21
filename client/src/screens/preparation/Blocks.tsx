import { Fragment, lazy, Suspense, useRef, useState } from "react";
import type { Block } from "../../../../shared/preparation";
import { imageUrl, uploadImage } from "./api";
import { classes, lines } from "./textStyles";

const RichField = lazy(() => import("./RichField"));

const labels = {
  text: "Текст", title: "Заголовок", subtitle: "Подзаголовок", image: "Скриншоты",
  bullets: "Список", numbers: "Нумерация", note: "Заметка", divider: "Разделитель",
};
const styles = {
  text: "leading-relaxed", title: "text-2xl font-semibold", subtitle: "text-lg font-semibold",
  note: "rounded-xl border border-highlight-line bg-highlight p-3",
  image: "mt-2 text-sm text-muted", bullets: "", numbers: "", divider: "",
};
export function ReadBlock({ block, zoom, loaded }: {
  block: Block; zoom: (url: string) => void; loaded: (id: string, ok: boolean) => void;
}) {
  const { kind, text, image } = block;
  if (kind === "divider") return <hr className="my-6 border-line" />;
  const rows = lines(block).map((line, i) => <Fragment key={i}>
    {line.map((run, j) => <span key={j} className={run.styles.map(k => classes[k]).join(" ")}>{run.text}</span>)}
  </Fragment>);
  const content = rows.map((row, i) => <Fragment key={i}>{i > 0 && <br />}{row}</Fragment>);
  if (kind === "image" && image) {
    const url = imageUrl(image);
    return <figure className="my-4">
      <button className="block w-full cursor-zoom-in" onClick={() => zoom(url)} aria-label="Увеличить скриншот">
        <img src={url} alt={text || "Скриншот"} className="w-full rounded-xl"
          onLoad={() => loaded(image, true)} onError={() => loaded(image, false)} />
      </button>
      {text && <figcaption className={styles.image}>{content}</figcaption>}
    </figure>;
  }
  if (!text.trim()) return null;
  if (kind === "bullets" || kind === "numbers") {
    const List = kind === "bullets" ? "ul" : "ol";
    return <List className={kind === "bullets" ? "list-disc pl-6" : "list-decimal pl-6"}>
      {rows.map((row, i) => <li key={i}>{row}</li>)}
    </List>;
  }
  const Tag = kind === "title" ? "h2" : kind === "subtitle" ? "h3" : "p";
  return <Tag className={"my-3 whitespace-pre-wrap " + styles[kind]}>{content}</Tag>;
}

export function EditBlocks({ blocks, change, uploading, fail }: {
  blocks: Block[]; change: (blocks: Block[]) => void; uploading: (busy: boolean) => void;
  fail: (message: string) => void;
}) {
  // После перестановки блоков редактор должен получить содержимое нового блока.
  const [layout, setLayout] = useState(0);
  const [menu, setMenu] = useState<{ index: number; add: boolean } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const target = useRef({ index: 0, replace: false });
  function splice(index: number, count: number, ...items: Block[]) {
    const next = blocks.slice();
    next.splice(index, count, ...items);
    setLayout(n => n + 1);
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
        items.push(replace ? { ...blocks[index]!, image: id } : { kind: "image", image: id, text: "", spans: [] });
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
        <button key={kind} onClick={() => kind === "image" ? choose(index, false) : splice(index, 0, { kind, text: "", spans: [] })}>{labels[kind]}</button>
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
            <Suspense fallback={<div className="p-2 text-muted">Загрузка…</div>}>
              <RichField key={layout} block={block}
                label={block.kind === "image" ? "Подпись" : labels[block.kind]}
                className={block.kind === "image" ? "text-base" : styles[block.kind]}
                update={value => change(blocks.map((b, n) => n === index ? { ...b, ...value } : b))} />
            </Suspense>}
        </div>
      </div>}
    </div>)}
  </>;
}
