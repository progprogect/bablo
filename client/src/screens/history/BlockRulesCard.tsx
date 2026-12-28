import { BlockedMark } from "../../components/BlockedMark";

/**
 * Шпаргалка «когда блокируется торговля» («История» → «Настройки», запрос
 * пользователя от 02.10.2026). Правил стало много (docs/RISK_ENGINE.md), и держать их в
 * голове перед входом — лишняя работа: карточка показывает расклады дня так же, как
 * гистограмма часов показывает закрытые часы, — тем же замком.
 *
 * Это справка, а не состояние: ничего не грузит с сервера и ничем не управляет. Поэтому
 * тексты статичные — при изменении правил их надо править здесь вместе с risk/limits.ts.
 */

/** «day» — не исход сделки, а сам день (выходной, правило #19): нейтральный серый чип. */
type Outcome = "tp" | "sl" | "day";

type Scenario = {
  /** Последовательность закрытых сделок дня — слева направо по времени. */
  chips: { outcome: Outcome; label: string }[];
  /** Что это значит: короткая причина, без «торговля возобновится» — таймер и так на дашборде. */
  note: string;
  /** Закрывает ли расклад кнопку. */
  blocked: boolean;
};

function scenario(outcome: Outcome, label: string, note = "стоп торговля", blocked = true): Scenario {
  return { chips: [{ outcome, label }], note, blocked };
}

const stop = scenario("sl", "Стоп");
const take = scenario("tp", "Тейк любого R");
const firstFullTake = scenario("tp", "Тейк 2R первым");
const otherTake = scenario("tp", "Другой тейк", "торгуем дальше", false);
const dayOff = scenario("day", "Весь день", "выходной, сделок нет");

const stopRows = [
  scenario("sl", "Один стоп", "час паузы", false),
  scenario("sl", "Два стопа подряд"),
];

const week: { day: string; rows: Scenario[]; hint?: string }[] = [
  { day: "Понедельник", rows: [take, stop, scenario("day", "Вне плана")],
    hint: "Вне плана — сделка закрыта вручную, мимо тейка и стопа." },
  { day: "Вторник", rows: [
    scenario("tp", "Пн в плюс", "одна сделка", false),
    scenario("day", "Пн без прибыли", "выходной"),
  ], hint: "После первой сделки торговля закрывается при любом результате. WLD по вторникам недоступен." },
  { day: "Среда", rows: [scenario("tp", "Тейк любого R", "торгуем дальше", false), ...stopRows] },
  { day: "Четверг", rows: [
    {
      chips: [{ outcome: "tp", label: "1-й: 2R/3R" }, { outcome: "sl", label: "2-й: стоп" }],
      note: "стоп торговля",
      blocked: true,
    },
    scenario("tp", "Два тейка подряд 2R/3R"),
    otherTake,
    ...stopRows,
  ],
    hint: "Тейк 2R или 3R и затем стоп закрывают день только в первых двух сделках. На четверг выходной за серию не назначается." },
  { day: "Пятница", rows: [dayOff] },
  { day: "Суббота", rows: [firstFullTake, otherTake, stop] },
  {
    day: "Воскресенье",
    rows: [scenario("day", "Среда или четверг в минусе", "выходной"), take, stop],
    hint: "Если хотя бы один из этих дней недели завершился в минусе, в воскресенье отдыхаем. Иначе первый тейк или стоп закрывает день.",
  },
];

const CHIP_STYLES: Record<Outcome, string> = {
  tp: "bg-emerald-50 text-emerald-600",
  sl: "bg-red-50 text-red-600",
  day: "bg-surface text-slate-500",
};

/**
 * Правило #20 (запрос пользователя от 17.11.2026): пятый тейк подряд закрывает день и
 * даёт выходной. Серия идёт сквозь дни, обрывает её только стоп; после выходного
 * считается заново.
 */
const TAKE_STREAK_SCENARIOS: Scenario[] = [
  {
    chips: [{ outcome: "tp", label: "5 тейков подряд" }],
    note: "день закрыт, завтра выходной",
    blocked: true,
  },
];

/**
 * Правило #21 (запрос пользователя от 17.11.2026, продолжение серии уточнено в тот же
 * день): крайняя сделка вчера и первая сегодня — обе по стопу → день закрыт и следующий
 * выходной. «Вчера» — последний день со сделками, а не календарный: выходной сделок не
 * содержит, поэтому если день ПОСЛЕ выходного снова начинается со стопа, правило видит
 * тот же стык (крайняя сделка последнего торгового дня — стоп) и срабатывает ещё раз:
 * день закрыт + ещё один выходной. Серию обрывает первая сделка не по стопу.
 */
const EDGE_STOPS_SCENARIOS: Scenario[] = [
  {
    chips: [
      { outcome: "sl", label: "Стоп вчера" },
      { outcome: "sl", label: "Стоп сегодня" },
    ],
    // Совсем коротко: две широкие плашки слева не оставляют места длинной подписи,
    // полная формулировка — в приписке под блоком.
    note: "выходной",
    blocked: true,
  },
  {
    chips: [{ outcome: "sl", label: "Стоп" }],
    note: "первый после выходного — снова выходной",
    blocked: true,
  },
];

function OutcomeChip({ outcome, label }: { outcome: Outcome; label: string }) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${CHIP_STYLES[outcome]}`}>
      {label}
    </span>
  );
}

function ScenarioRow({ scenario }: { scenario: Scenario }) {
  return (
    <li className="flex items-center gap-2 py-1">
      <span className="flex shrink-0 items-center gap-1">
        {scenario.chips.map((chip, index) => (
          <OutcomeChip key={index} outcome={chip.outcome} label={chip.label} />
        ))}
      </span>
      <span className="flex-1 text-right text-[11px] text-slate-500">{scenario.note}</span>
      <span className="w-3.5 shrink-0">{scenario.blocked ? <BlockedMark /> : null}</span>
    </li>
  );
}

export function BlockRulesCard() {
  return (
    <section className="flex flex-col gap-3 rounded-2xl border border-line bg-card p-4 shadow-sm">
      <div>
        <h2 className="text-sm font-medium text-ink">Когда блокируется торговля</h2>
        <p className="mt-0.5 text-xs text-slate-500">
          Замок — новых сделок до конца дня нет. В среду тейк и стоп в любом порядке
          не закрывают день. Дневной лимит убытка и правила серий сохраняются.
        </p>
      </div>

      <p className="text-xs text-slate-600">
        Интуитивное вмешательство — закрытие вручную или на бирже мимо SL/TP приложения.
        Торговля закрывается до конца текущего и на весь следующий торговый день без возможности досрочного снятия.
      </p>

      {week.map(({ day, rows, hint }) => (
        <div key={day} className="flex flex-col gap-1">
          <p className="text-xs text-slate-500">{day}</p>
          <ul className="flex flex-col">
            {rows.map((row, index) => <ScenarioRow key={index} scenario={row} />)}
          </ul>
          {hint && <p className="text-[11px] text-slate-400">{hint}</p>}
        </div>
      ))}

      <div className="flex flex-col gap-1">
        <p className="text-xs text-slate-500">Серия тейков</p>
        <ul className="flex flex-col">
          {TAKE_STREAK_SCENARIOS.map((scenario, index) => (
            <ScenarioRow key={index} scenario={scenario} />
          ))}
        </ul>
        <p className="text-[11px] text-slate-400">
          Подряд — без стопа между ними, дни не важны. После выходного серия заново.
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <p className="text-xs text-slate-500">Стопы на стыке дней</p>
        <ul className="flex flex-col">
          {EDGE_STOPS_SCENARIOS.map((scenario, index) => (
            <ScenarioRow key={index} scenario={scenario} />
          ))}
        </ul>
        <p className="text-[11px] text-slate-400">
          Крайняя сделка вчера и первая сегодня — обе по стопу: день закрыт, завтра выходной.
          Серия живёт, пока день открывается стопом, — обрывает её первая сделка не по стопу.
        </p>
      </div>

    </section>
  );
}
