import { useEffect, useRef, useState } from "react";
import type { Guide, Preparation } from "../../../../shared/preparation";
import { checkGuide, loadGuide, saveGuide } from "./api";
import { EditBlocks, ReadBlock } from "./Blocks";

const days = ["Воскресенье", "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота"];
const primary = "w-full rounded-2xl bg-accent px-4 py-4 font-medium text-white disabled:opacity-50";
const message = (e: unknown) => e instanceof Error ? e.message : "Не удалось загрузить подготовку";

export function PreparationSettings() {
  const [open, setOpen] = useState(false);
  return <>
    <button className="flex items-center justify-between rounded-2xl border border-line bg-card p-4 text-left font-medium text-ink shadow-sm"
      onClick={() => setOpen(true)}>Подготовка к торговле <span className="text-xl text-muted">›</span></button>
    {open && <PreparationSheet close={() => setOpen(false)} />}
  </>;
}

export function PreparationSheet({ close }: { close: () => void }) {
  const [doc, setDoc] = useState<Preparation>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let alive = true;
    setError("");
    loadGuide().then(result => { if (alive) setDoc(result); })
      .catch(e => { if (alive) setError(message(e)); });
    return () => { alive = false; };
  }, [attempt]);
  return <section role="dialog" aria-modal="true" aria-label="Подготовка к торговле"
    className="fixed inset-0 z-50 flex flex-col bg-surface text-ink"
    style={{ paddingTop: "env(safe-area-inset-top)" }}>
    {doc ? <DocumentView doc={doc} close={close} reload={() => { setDoc(undefined); retry(n => n + 1); }} /> :
      <div className="m-auto p-6 text-center text-muted">
        {error || "Загрузка…"}
        {error && <button className={primary + " mt-4"} onClick={() => retry(n => n + 1)}>Повторить</button>}
        <button className="p-4 text-accent" onClick={close}>Закрыть</button>
      </div>}
  </section>;
}

function DocumentView({ doc, close, reload }: { doc: Preparation; close: () => void; reload: () => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(doc.draft ?? doc.guide);
  const [day, selectDay] = useState(doc.weekday);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [savedDraft, setSavedDraft] = useState(doc.draft);
  const [zoom, setZoom] = useState("");
  const [large, setLarge] = useState(false);
  const [photos, setPhotos] = useState<Record<string, boolean>>({});
  const scroll = useRef<HTMLDivElement>(null);
  const revision = useRef(doc.revision);
  const pending = useRef(Promise.resolve());
  const timer = useRef<number | undefined>(undefined);
  const position = "preparation:" + doc.day + ":" + doc.version;
  const today = doc.guide.days[doc.weekday]!;
  const blocks = [...today, ...doc.guide.common];
  const images = blocks.flatMap(b => b.image ? [b.image] : []);
  const ready = images.every(id => photos[id]);
  const broken = images.some(id => photos[id] === false);
  const empty = !blocks.some(b => b.kind !== "divider" && (b.image || b.text.trim()));

  useEffect(() => {
    if (ready && !editing && doc.required && scroll.current) {
      scroll.current.scrollTop = Number(sessionStorage.getItem(position)) || 0;
    }
  }, [ready, editing, doc.required, position]);
  useEffect(() => () => clearTimeout(timer.current), []);

  // Записи черновика идут последовательно. Публикация ждёт последнюю начатую запись.
  function change(next: Guide) {
    setDraft(next);

    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      pending.current = pending.current.then(async () => {
        const result = await saveGuide("draft", revision.current, next);
        revision.current = result.revision;
        setSavedDraft(next);
      }).catch(e => setError(message(e)));
    }, 800);
  }

  async function finish(action: "publish" | "discard" | "check") {
    clearTimeout(timer.current);
    setBusy(true);
    setError("");
    try {
      await pending.current;
      if (action === "check") {
        await checkGuide(doc);
        sessionStorage.removeItem(position);
        close();
      } else {
        await saveGuide(action, revision.current, draft);
        reload();
      }
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }
  const header = "flex w-full max-w-xl items-center justify-between self-center px-4 text-sm text-accent [&>button]:min-h-12";
  return <>
    <div className={header}>
      {editing ? <>
        <button disabled={busy} onClick={() => finish("discard")}>Отмена</button>
        <span className="text-xs text-muted">{busy ? "Подожди…" : savedDraft === draft ? "Черновик сохранён" : "Правка"}</span>
        <button className="font-medium" disabled={busy} onClick={() => finish("publish")}>Сохранить</button>
      </> : <>
        <button disabled={busy} onClick={close}>Закрыть</button>
        <h1 className="font-medium text-ink">Подготовка</h1>
        <button disabled={busy} onClick={() => setEditing(true)}>Изменить</button>
      </>}
    </div>
    {error && <div role="alert" className="bg-red-50 px-4 py-2 text-center text-sm text-negative">
      {error} <button className="p-1 text-accent" onClick={reload}>Перечитать</button>
    </div>}
    <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-line"
      onScroll={e => { if (!editing && doc.required && ready && !busy) sessionStorage.setItem(position, String(e.currentTarget.scrollTop)); }}>
      <div className="mx-auto max-w-xl break-words px-5 pb-[calc(2rem+env(safe-area-inset-bottom))] pt-5">
        {editing ? <fieldset disabled={busy} className="min-w-0">
          <legend className="mb-3 text-sm font-medium text-muted">Правила дня</legend>
          <div className="grid grid-cols-7 rounded-2xl border border-line bg-card p-1">
            {[1,2,3,4,5,6,0].map((n, i) => <button key={n} aria-label={days[n]} aria-pressed={day === n}
              className={"rounded-xl py-3 text-sm font-medium " + (day === n ? "bg-accent text-white" : "text-muted")}
              onClick={() => selectDay(n)}>{["Пн","Вт","Ср","Чт","Пт","Сб","Вс"][i]}</button>)}
          </div>
          <h2 className="mt-4 text-xl font-semibold">{days[day]}</h2>
          <EditBlocks key={day} blocks={draft.days[day]!} uploading={setBusy} fail={setError}
            change={list => change({ ...draft, days: draft.days.map((d, n) => n === day ? list : d) })} />
          <h2 className="mt-6 text-xl font-semibold">На каждый день</h2>
          <EditBlocks blocks={draft.common} change={common => change({ ...draft, common })} uploading={setBusy} fail={setError} />
          <p className="mt-5 text-sm text-muted">«Сохранить» обновит подготовку. «Отмена» удалит правки черновика.</p>
        </fieldset> : <>
          {doc.draft && <button className="mb-5 text-sm text-accent" onClick={() => setEditing(true)}>Продолжить черновик →</button>}
          <h2 className="mb-4 text-2xl font-semibold">{days[doc.weekday]}</h2>
          {empty ? <div className="text-muted">
            <p>Пока нет материалов на этот день. Добавь правила, заметки и примеры сделок.</p>
            {!doc.draft && <button className={primary + " mt-6"} onClick={() => setEditing(true)}>Добавить материалы</button>}
          </div> : blocks.map((block, i) => <ReadBlock key={i} block={block}
            zoom={url => { setLarge(false); setZoom(url); }}
            loaded={(id, ok) => setPhotos(prev => ({ ...prev, [id]: ok }))} />)}
          {broken && <button onClick={reload} className="py-4 text-accent">Загрузить скриншоты повторно</button>}
          {doc.required && <button className={primary + " mt-6"} disabled={busy || !ready}
            onClick={() => finish("check")}>{broken ? "Скриншот недоступен" : !ready ? "Загрузка…" : "✓ Проверено"}</button>}
        </>}
      </div>
    </div>
    {zoom && <div className="fixed inset-0 z-50 flex flex-col bg-ink text-white" style={{ paddingTop: "env(safe-area-inset-top)" }}>
      <div className="flex justify-between px-5 py-4">
        <button onClick={() => setLarge(!large)}>{large ? "Вписать" : "Увеличить"}</button>
        <button onClick={() => setZoom("")}>Закрыть</button>
      </div>
      <div className="flex flex-1 overflow-auto">
        <img alt="Скриншот" src={zoom} className={large ? "m-auto w-[220%] max-w-none shrink-0" : "m-auto max-h-full object-contain"}
          onClick={() => setLarge(!large)} />
      </div>
    </div>}
  </>;
}
