import { useState } from "react";
import { ApiError, selfDayOffRequest, type SelfDayOffKind } from "../../api/client";

/**
 * «Валерьянка» и «Гулять» (docs/RISK_ENGINE.md, правило #25; просьба пользователя от
 * 10.12.2026): круглые кнопки на главном экране, которыми пользователь сама закрывает себе
 * торговлю.
 *
 * - «Валерьянка» — до 17:00 на весь текущий торговый день, с 17:00 — ещё и на весь
 *   завтрашний. Крупная, с кустиком цветов (валериана цветёт розовыми зонтиками).
 * - «Гулять» — на весь текущий торговый день. Под Валерьянкой и чуть меньше её.
 *
 * Стоят слева, не по центру, — так просила пользователь. Кнопка — только сам круг:
 * блокировку снять нельзя, а подтверждения нет (её выбор), поэтому подпись рядом не
 * нажимается — случайное касание текста ничего не закроет.
 *
 * Срок считает сервер (`buildSelfDayOffBlock`): время устройства может не совпадать с
 * таймзоной риск-плана. Подписи поэтому описывают правило, а не конкретную дату.
 */
export function SelfDayOffButtons({ onLocked }: { onLocked: () => void }) {
  const [saving, setSaving] = useState<SelfDayOffKind | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function lock(kind: SelfDayOffKind) {
    if (saving) return;
    setError(null);
    setSaving(kind);
    try {
      await selfDayOffRequest(kind);
      onLocked();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось закрыть торговлю");
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="flex flex-col items-start gap-3 px-6">
      <div className="flex items-center gap-4">
        <button
          type="button"
          aria-label="Валерьянка: закрыть торговлю на сегодня, с 17:00 — и на завтра"
          disabled={saving !== null}
          onClick={() => lock("valerian")}
          className="flex h-24 w-24 shrink-0 items-center justify-center rounded-full border border-violet-200 bg-violet-50 shadow-sm transition active:scale-95 disabled:opacity-60"
        >
          <FlowerBushIcon className="h-16 w-16" />
        </button>
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium text-ink">Валерьянка</span>
          <span className="text-[11px] leading-tight text-slate-500">
            {saving === "valerian" ? "Закрываю торговлю…" : "Сегодня без сделок, с 17:00 — и завтра"}
          </span>
        </div>
      </div>

      <div className="flex items-center gap-4">
        {/* Центр меньшего круга — под центром Валерьянки: (h-24 − h-20) / 2 = ml-2. */}
        <button
          type="button"
          aria-label="Гулять: закрыть торговлю на сегодня"
          disabled={saving !== null}
          onClick={() => lock("walk")}
          className="ml-2 flex h-20 w-20 shrink-0 items-center justify-center rounded-full border border-emerald-200 bg-emerald-50 shadow-sm transition active:scale-95 disabled:opacity-60"
        >
          <FootprintsIcon className="h-11 w-11" />
        </button>
        <div className="ml-2 flex flex-col gap-0.5">
          <span className="text-sm font-medium text-ink">Гулять</span>
          <span className="text-[11px] leading-tight text-slate-500">
            {saving === "walk" ? "Закрываю торговлю…" : "Сегодня без сделок"}
          </span>
        </div>
      </div>

      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

/** Цветущий кустик: круглая шапка листвы и пять цветков на ней (валериана цветёт розовым). */
function FlowerBushIcon({ className }: { className?: string }) {
  const flowers = [
    { x: 20, y: 30, petal: "#f2a7c9" },
    { x: 32, y: 22, petal: "#d6a4ea" },
    { x: 44, y: 30, petal: "#f2a7c9" },
    { x: 26, y: 41, petal: "#fbd3e4" },
    { x: 39, y: 40, petal: "#d6a4ea" },
  ];
  const petalAngles = [0, 72, 144, 216, 288];
  return (
    // Рамка подрезана по рисунку (x 8–56, y 16–53), чтобы кустик заполнял круг кнопки.
    <svg viewBox="5 13 54 44" className={className} aria-hidden="true">
      <circle cx="19" cy="42" r="11" fill="#74b382" />
      <circle cx="45" cy="42" r="11" fill="#74b382" />
      <circle cx="32" cy="35" r="15" fill="#8cc897" />
      <rect x="10" y="42" width="44" height="11" rx="5.5" fill="#74b382" />
      <ellipse cx="25" cy="30" rx="4" ry="2.4" fill="#a3d6ad" transform="rotate(-30 25 30)" />
      <ellipse cx="42" cy="47" rx="3.6" ry="2" fill="#8cc897" transform="rotate(20 42 47)" />
      {flowers.map((flower) => (
        <g key={`${flower.x}-${flower.y}`}>
          {petalAngles.map((angle) => {
            const rad = (angle * Math.PI) / 180;
            return (
              <circle
                key={angle}
                cx={flower.x + 3.1 * Math.sin(rad)}
                cy={flower.y - 3.1 * Math.cos(rad)}
                r="2.6"
                fill={flower.petal}
              />
            );
          })}
          <circle cx={flower.x} cy={flower.y} r="1.7" fill="#fff1a8" />
        </g>
      ))}
    </svg>
  );
}

/** Два следа — «пойти погулять». Контур по мотивам иконки footprints из Lucide (ISC). */
function FootprintsIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="#bfe3c8"
      stroke="#4f8f5f"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 16v-2.38C4 11.5 2.97 10.5 3 8c.03-2.72 1.49-6 4.5-6C9.37 2 10 3.8 10 5.5c0 3.11-2 5.66-2 8.68V16a2 2 0 1 1-4 0Z" />
      <path d="M20 20v-2.38c0-2.12 1.03-3.12 1-5.62-.03-2.72-1.49-6-4.5-6C14.63 6 14 7.8 14 9.5c0 3.11 2 5.66 2 8.68V20a2 2 0 1 0 4 0Z" />
      <path d="M16 17h4" fill="none" />
      <path d="M4 13h4" fill="none" />
    </svg>
  );
}
