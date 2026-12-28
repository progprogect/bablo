import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, pauseTradingRequest } from "../../api/client";
import type { RiskLock } from "../../api/types";
import { allowsEntry, entryChecks, entryModels, type EntryAssessment } from "../../../../server/src/risk/entryAssessment";

const emptyChecks = { impulseCandles: false, pullback: false, noImbalance: false };
const choice = "rounded-2xl border border-line bg-card px-3 py-4 text-sm font-medium text-ink shadow-sm active:bg-accent/10";
const question = "text-center text-lg font-semibold leading-snug text-ink";
const back = "self-center px-5 py-2 text-sm text-muted";

function Probability({ tp, change }: { tp: number; change: (value: number) => void }) {
  const sl = 100 - tp;
  return (
    <div className="rounded-2xl border border-line bg-card px-4 py-3 shadow-sm">
      <div className="flex items-center justify-between text-lg font-semibold tabular-nums">
        <span className="text-red-600">SL {sl}%</span>
        <span className="text-emerald-600">TP {tp}%</span>
      </div>
      <div className="relative mx-1 flex h-11 items-center rounded-xl focus-within:ring-2 focus-within:ring-accent/30">
        <div className="absolute inset-x-0 h-2 rounded-full bg-gradient-to-r from-red-400 via-slate-200 to-emerald-500" />
        <div className="absolute h-6 w-6 -translate-x-1/2 rounded-full border-[3px] border-accent bg-white shadow-sm"
          style={{ left: tp + "%" }} />
        <input type="range" min={0} max={100} step={10} value={tp}
          aria-label="Вероятность TP" aria-valuetext={`TP ${tp}%, SL ${sl}%`}
          onChange={event => change(event.currentTarget.valueAsNumber)}
          className="absolute -left-2 h-11 w-[calc(100%+1rem)] cursor-pointer opacity-0" />
      </div>
      <div className="relative mx-1 h-4 text-[11px] tabular-nums text-muted" aria-hidden="true">
        {Array.from({ length: 11 }, (_, i) => <span key={i} className="absolute -translate-x-1/2"
          style={{ left: i * 10 + "%" }}>{i * 10}</span>)}
      </div>
    </div>
  );
}

type Props = {
  day: string;
  riskUsd: number;
  onPaused: (lock: RiskLock) => void;
  children: (assessment: EntryAssessment, cancel: () => void) => ReactNode;
};

export function EntryFlow({ day, riskUsd, onPaused, children }: Props) {
  const [step, setStep] = useState(1);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    panel.current?.scrollIntoView({ block: "nearest" });
  }, [step]);
  const [model, setModel] = useState<keyof typeof entryModels>("impulse");
  const [tp, setTp] = useState(50);
  const [checks, setChecks] = useState<EntryAssessment["checks"]>(emptyChecks);
  const [pausing, setPausing] = useState(false);
  const [error, setError] = useState("");

  function reset() {
    setStep(1);
    setTp(50);
    setChecks(emptyChecks);
    setError("");
  }

  async function pause() {
    setPausing(true);
    setError("");
    try {
      onPaused(await pauseTradingRequest("regret"));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Не удалось подтвердить паузу. Повтори попытку.");
      setPausing(false);
    }
  }

  return <>
    <div ref={panel} className="mx-4 flex scroll-my-3 flex-col gap-3">
      <div className="mb-1 flex gap-1.5" role="progressbar" aria-label="Оценка входа"
        aria-valuemin={1} aria-valuemax={5} aria-valuenow={step}>
        {[1, 2, 3, 4, 5].map(n => <span key={n} className={"h-1 flex-1 rounded-full " +
          (n <= step ? "bg-accent" : "bg-slate-200")} />)}
      </div>
      {step === 1 && <>
        <h2 className={question}>Выбери модель входа</h2>
        {(Object.keys(entryModels) as (keyof typeof entryModels)[]).map(id => (
          <button key={id} className={choice} onClick={() => { setModel(id); setStep(2); }}>{entryModels[id]}</button>
        ))}
      </>}
      {step === 2 && <fieldset disabled={pausing} className="flex min-w-0 flex-col gap-3">
        <p className="text-center text-sm text-muted">{entryModels[model]}</p>
        <h2 className={question}>Какая вероятность выигрыша этой ТВХ и сетапа?</h2>
        <Probability tp={tp} change={setTp} />
        <div className="rounded-2xl border border-line bg-card px-3 shadow-sm">
          {(Object.keys(entryChecks) as (keyof typeof entryChecks)[]).map(id => (
            <label key={id} className="flex min-h-12 cursor-pointer items-center gap-3 border-b border-line py-2 text-sm last:border-0">
              <input type="checkbox" className="peer sr-only" checked={checks[id]}
                onChange={e => setChecks({ ...checks, [id]: e.currentTarget.checked })} />
              <span aria-hidden="true" className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-slate-300 text-transparent peer-checked:border-accent peer-checked:bg-accent peer-checked:text-white peer-focus-visible:ring-2">✓</span>
              <span>{entryChecks[id]}</span>
            </label>
          ))}
        </div>
        <p className="text-center text-sm text-muted">Условие входа — SL до 30% включительно</p>
        <button disabled={!allowsEntry(tp)} onClick={() => setStep(3)}
          className="rounded-2xl bg-accent py-4 font-medium text-white disabled:opacity-40">Открыть сделку</button>
        <button onClick={pause} className="rounded-2xl border border-highlight-line bg-highlight py-3 font-medium text-amber-800">
          {pausing ? "Ставлю паузу…" : <>
            <span>Я уже сожалею</span>
            <span className="ml-2 text-xs font-normal">Пауза 2 ч</span>
          </>}
        </button>
        {error && <p role="alert" className="text-center text-sm text-negative">{error}</p>}
        <button className={back} onClick={reset}>Назад</button>
      </fieldset>}
      {step === 3 && <>
        <h2 className={question + " my-3"}>Ты готова потерять
          <span className="my-2 block text-3xl tabular-nums">{riskUsd.toLocaleString("ru-RU")} $</span>
          именно за эту ставку?
        </h2>
        <button className={choice} onClick={() => setStep(4)}>Да, могу спать спокойно</button>
        <button className={choice} onClick={reset}>Нет, я не готова к стопу</button>
        <button className={back} onClick={() => setStep(2)}>Назад</button>
      </>}
      {step === 4 && <>
        <h2 className={question + " my-3"}>Каковы будут последствия решения через 10 минут?</h2>
        <button className={choice} onClick={() => setStep(5)}>Какой-то сценарий событий</button>
        <button className={choice} onClick={reset}>Сожаление</button>
        <button className={back} onClick={() => setStep(3)}>Назад</button>
      </>}
    </div>
    {step === 5 && children({ day, model, tpPercent: tp, checks, riskUsd, riskAccepted: true, outlook: "scenario" }, reset)}
  </>;
}
