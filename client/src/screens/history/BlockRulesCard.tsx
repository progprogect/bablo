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

/**
 * Расклады одного торгового дня (правила #4, #15). Тейк день не закрывает (правила #3,
 * #5 и #6 отменены 25.10.2026) — с 06.11.2026 об этом говорит первая строка блока, а не
 * приписка под ним: расклад читается быстрее строкой, как и все остальные. В ПН и СБ
 * строка про один стоп не действует: там день закрывает уже первый стоп, см.
 * WEEKDAY_SCENARIOS и SATURDAY_SCENARIOS; в ВС день закрывает стоп ПЕРВОЙ сделкой
 * (FIRST_STOP_SCENARIOS) — так же устроена вернувшаяся в торговлю пятница; вторник —
 * выходной целиком.
 */
const DAY_SCENARIOS: Scenario[] = [
  {
    // Первой строкой (просьба пользователя от 06.11.2026): раньше про тейки говорила
    // приписка под блоком, но расклад читается быстрее строкой — как и все остальные.
    chips: [{ outcome: "tp", label: "Тейк" }],
    note: "торгуем дальше",
    blocked: false,
  },
  {
    // Правило #22 (18.11.2026, узкий возврат отменённого #6): полный тейк ПЕРВОЙ сделкой
    // закрывает день. Вторая и дальше — обычные тейки, строка выше.
    // Исключение ЧТ (просьба пользователя от 05.12.2026) — прямо в строке, как у стопа
    // ниже: в четверг после полного тейка можно открыть ещё одну сделку. Суббота была
    // исключением 05.12–08.12.2026 и вернулась под правило.
    chips: [{ outcome: "tp", label: "Тейк 2R первым" }],
    note: "стоп торговля (кроме ЧТ)",
    blocked: true,
  },
  {
    chips: [{ outcome: "sl", label: "Стоп" }],
    // Исключения — прямо в строке (просьба пользователя от 06.11.2026). Выходных дней
    // тут нет потому, что торговли в них нет вовсе: про вторник и пятницу говорит блок
    // «Вторник и пятница» ниже. Вторник ушёл отсюда 08.12.2026 вместе с выходным.
    note: "час паузы, торгуем дальше (кроме ПН и СБ)",
    blocked: false,
  },
  {
    // Размер тейка здесь не важен: стоп после любого тейка закрывает день (правило #15).
    chips: [
      { outcome: "tp", label: "Тейк" },
      { outcome: "sl", label: "Стоп" },
    ],
    note: "стоп торговля",
    blocked: true,
  },
  {
    chips: [
      { outcome: "sl", label: "Стоп" },
      { outcome: "tp", label: "Тейк" },
    ],
    note: "стоп торговля",
    blocked: true,
  },
];

/**
 * Правило #16 (10.10.2026, тейк добавлен 25.10.2026): день закрывает ЛЮБОЙ первый
 * результат — и стоп, и тейк. Начало недели худшее время настаивать: отыгрываться после
 * стопа нечем, а прибыль забирается сразу.
 *
 * В блоке остался один понедельник: пятница стала выходным 06.11.2026, вторник — вслед
 * за ней 08.12.2026 (просьба пользователя от 07.12.2026), и правило #16 для обоих
 * недостижимо — см. DAY_OFF_SCENARIOS. Вторник успел побыть в этом блоке ровно сутки,
 * с 07.12.2026; в коде правило для него осталось и заработает само, если выходной снимут.
 *
 * Строки — по триггеру, а не по дню недели (правка 10.10.2026): слева триггер, справа
 * результат, как во всех остальных раскладах.
 */
const WEEKDAY_SCENARIOS: Scenario[] = [
  { chips: [{ outcome: "tp", label: "Тейк" }], note: "стоп торговля", blocked: true },
  { chips: [{ outcome: "sl", label: "Стоп" }], note: "стоп торговля", blocked: true },
  // Правило #24 (просьба пользователя от 07.12.2026): закрытие мимо своих SL/TP в такой
  // день — тоже результат. Чип нейтральный: это не исход сделки, а способ её закрыть.
  { chips: [{ outcome: "day", label: "Вне плана" }], note: "стоп торговля", blocked: true },
];

/**
 * Правило #19: выходной день недели — торговля закрыта весь день. Закрывает его не стоп
 * и не тейк, а календарь, поэтому и чип нейтральный, без красного и зелёного.
 *
 * Сейчас в блоке один вторник (с 08.12.2026). Пятница была выходной 06.11–06.12.2026 и
 * 07.12.2026 вернулась в торговлю с правилом #23 — см. FIRST_STOP_SCENARIOS.
 */
const DAY_OFF_SCENARIOS: Scenario[] = [
  { chips: [{ outcome: "day", label: "Весь день" }], note: "выходной, сделок нет", blocked: true },
];

/**
 * Правило #17 (запрос пользователя от 06.11.2026): в субботу день закрывает один стоп, а
 * тейки — нет. Вторник жил здесь же с 03.12.2026 и ушёл к понедельнику 07.12.2026, так
 * что суббота снова одна.
 *
 * Строка про тейк здесь не лишняя: прямо над ней такая же строка «Понедельника» стоит с
 * замком, и без явного «торгуем дальше» суббота читалась бы так же.
 *
 * Тейк 2R первой сделкой (правило #22) в субботу снова закрывает день — просьба
 * пользователя от 09.12.2026 (05.12–08.12.2026 суббота была исключением). Строка
 * повторяет «За день» намеренно: суббота только что сменила правило, и без своей строки
 * «Тейк → торгуем дальше» читалось бы как «любой тейк».
 */
const SATURDAY_SCENARIOS: Scenario[] = [
  // Тейк первым (просьба пользователя от 06.11.2026): порядок тот же, что в «За день», —
  // сначала что НЕ закрывает день, потом что закрывает.
  { chips: [{ outcome: "tp", label: "Тейк" }], note: "торгуем дальше", blocked: false },
  { chips: [{ outcome: "tp", label: "Тейк 2R первым" }], note: "стоп торговля", blocked: true },
  { chips: [{ outcome: "sl", label: "Стоп" }], note: "стоп торговля", blocked: true },
];

/**
 * Правило #23: первая сделка дня закрыта стопом — день закрыт. Воскресенье с 22.11.2026,
 * пятница с 07.12.2026 (просьба пользователя: пятница вернулась в торговлю из выходных и
 * получила это же правило). Решает только первая сделка — этим дни отличаются от субботы,
 * где день закрывает любой стоп. Стоп второй или третьей сделкой живёт по обычным
 * правилам дня (час паузы / тейк+стоп).
 */
const FIRST_STOP_SCENARIOS: Scenario[] = [
  { chips: [{ outcome: "tp", label: "Тейк" }], note: "торгуем дальше", blocked: false },
  { chips: [{ outcome: "sl", label: "Стоп первым" }], note: "стоп торговля", blocked: true },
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

/**
 * Исключение четверга (просьба пользователя от 03.12.2026): выходной за серию — тейков
 * или стопов — на четверг не назначается, четверг торгуем всегда. Блок стоит последним,
 * после обеих «серий»: он ничего не закрывает, а снимает закрытие из двух блоков выше,
 * и читается только после них.
 */
const THURSDAY_SCENARIOS: Scenario[] = [
  {
    chips: [{ outcome: "day", label: "Выходной за серию" }],
    note: "в четверг не назначается",
    blocked: false,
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
          Замок — сделку сегодня уже не открыть. Безубытки в счёт не идут, ручные
          закрытия — только в понедельник.
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <p className="text-xs text-slate-500">За день</p>
        <ul className="flex flex-col">
          {DAY_SCENARIOS.map((scenario, index) => (
            <ScenarioRow key={index} scenario={scenario} />
          ))}
        </ul>
      </div>

      <div className="flex flex-col gap-1">
        <p className="text-xs text-slate-500">Вторник</p>
        <ul className="flex flex-col">
          {DAY_OFF_SCENARIOS.map((scenario, index) => (
            <ScenarioRow key={index} scenario={scenario} />
          ))}
        </ul>
      </div>

      <div className="flex flex-col gap-1">
        <p className="text-xs text-slate-500">Понедельник</p>
        <ul className="flex flex-col">
          {WEEKDAY_SCENARIOS.map((scenario, index) => (
            <ScenarioRow key={index} scenario={scenario} />
          ))}
        </ul>
        <p className="text-[11px] text-slate-400">
          Вне плана — закрыла сама, кнопкой или на бирже, мимо тейка и стопа. В этот день
          считается так же, как если бы сделка дошла до своего уровня.
        </p>
      </div>

      <div className="flex flex-col gap-1">
        <p className="text-xs text-slate-500">Суббота</p>
        <ul className="flex flex-col">
          {SATURDAY_SCENARIOS.map((scenario, index) => (
            <ScenarioRow key={index} scenario={scenario} />
          ))}
        </ul>
      </div>

      <div className="flex flex-col gap-1">
        <p className="text-xs text-slate-500">Пятница и воскресенье</p>
        <ul className="flex flex-col">
          {FIRST_STOP_SCENARIOS.map((scenario, index) => (
            <ScenarioRow key={index} scenario={scenario} />
          ))}
        </ul>
        <p className="text-[11px] text-slate-400">
          Решает первая сделка: стоп позже день не закрывает — действуют обычные правила дня.
        </p>
      </div>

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

      <div className="flex flex-col gap-1">
        <p className="text-xs text-slate-500">Четверг</p>
        <ul className="flex flex-col">
          {THURSDAY_SCENARIOS.map((scenario, index) => (
            <ScenarioRow key={index} scenario={scenario} />
          ))}
        </ul>
        <p className="text-[11px] text-slate-400">
          Четверг торгуем всегда — в нём чаще всего тейки. Сам день, в который сложилась
          серия, закрывается как обычно: исключение снимает только выходной.
        </p>
      </div>
    </section>
  );
}
