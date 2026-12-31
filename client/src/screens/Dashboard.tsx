import { PreparationSheet } from "./preparation/PreparationSheet";
import { useEffect, useRef, useState } from "react";
import { ApiError, getDashboard, getRiskSnapshot } from "../api/client";
import { subscribeToEvents } from "../api/sse";
import type { ActiveTradeView, DashboardResponse } from "../api/types";
import { AssetTabs } from "../components/AssetTabs";
import { EntryFlow } from "./dashboard/EntryFlow";
import { TradeForm } from "./dashboard/TradeForm";
import { ActiveTradeCard } from "./dashboard/ActiveTradeCard";
import { ExternalPositionsPanel } from "./dashboard/ExternalPositionsPanel";
import { BlockedPanel, LockCountdown, pickEffectiveLock } from "./dashboard/BlockedPanel";
import { DayNotices } from "./dashboard/DayNotices";
import { AssetSlBlockedPanel } from "./dashboard/AssetSlBlockedPanel";
import { LevelIndicator } from "./dashboard/LevelIndicator";
import { ProtectDepositButton } from "./dashboard/ProtectDepositButton";
import { SelfDayOffButtons } from "./dashboard/SelfDayOffButtons";
import { WithdrawalRequiredPanel } from "./dashboard/WithdrawalRequiredPanel";
import { RiskTreeSheet } from "./dashboard/RiskTreeSheet";

// Только закрытие дня по итогам сделок. Короткие паузы и расписание оставляют подсказки.
const TRADE_DAY_LOCKS = new Set([
  "tuesday_limit", "daily_loss", "daily_stop_losses", "daily_take_profits", "daily_mixed_outcomes",
  "first_strong_tp", "weekday_off_plan_close", "first_stop_closes_day", "take_streak", "edge_stops",
]);

const LEVEL_UP_GLOW_MS = 2500;

/** Показываем equity как на BingX — без лишнего округления до 2 знаков. */
function formatFuturesEquity(value: string | null | undefined): string {
  if (!value) return "0.00";
  const n = Number(value);
  if (!Number.isFinite(n)) return "0.00";
  return n.toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

export function Dashboard() {
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preferredSymbol, setSelectedSymbol] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [livePrices, setLivePrices] = useState<Record<string, number>>({});
  const [preparing, setPreparing] = useState(false);
  const [treeOpen, setTreeOpen] = useState(false);
  const [justLeveledUp, setJustLeveledUp] = useState(false);
  const previousLevelRef = useRef<number | null>(null);
  /**
   * Номер последней загрузки дашборда. Ответ на устаревший запрос не применяется: иначе
   * медленное чтение, начатое ДО изменения сделки, приходило позже и затирало свежие
   * данные (баг 09.12.2026 — после открытия сделки снова появлялся шаг 2, хотя тейк уже
   * стоял на бирже). Локальное обновление сделки тоже сдвигает номер: прочитанное до
   * него знает о сделке меньше, чем ответ сервера на само изменение.
   */
  const loadSeqRef = useRef(0);

  useEffect(() => {
    loadDashboard();
  }, []);

  // Живая цена и сигнал на перезагрузку дашборда — без REST-поллинга (Этап 4).
  useEffect(() => {
    const unsubscribe = subscribeToEvents({
      onPrice: ({ symbol, price }) => {
        setLivePrices((current) => ({ ...current, [symbol]: price }));
      },
      onRefresh: ({ reason }) => {
        loadDashboard();
        if (reason === "lock.dismissed") {
          // Не ждём баланс и позиции биржи, чтобы убрать снятую блокировку.
          const seq = loadSeqRef.current;
          getRiskSnapshot().then(risk => {
            if (seq !== loadSeqRef.current) return;
            setData(current => current && {
              ...current, risk,
              notices: current.notices?.filter(n => n.id !== "day-off" ||
                risk.activeLocks.some(lock => lock.type === "weekday_day_off")),
            });
          }).catch(() => { /* Полный запрос выше остаётся резервным. */ });
        }
      },
    });
    window.addEventListener("focus", loadDashboard);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", loadDashboard);
    };
  }, []);

  const resetAt = data?.risk.preparation?.resetAt;
  useEffect(() => {
    if (!resetAt) return;
    const timeout = window.setTimeout(loadDashboard, Math.max(1000, Date.parse(resetAt) - Date.now() + 200));
    return () => clearTimeout(timeout);
  }, [resetAt]);

  function loadDashboard() {
    const seq = ++loadSeqRef.current;
    getDashboard()
      .then((response) => {
        if (seq !== loadSeqRef.current) return;
        setError(null);
        setData(response);

        const previousLevel = previousLevelRef.current;
        if (previousLevel !== null && response.risk.currentLevel > previousLevel) {
          setJustLeveledUp(true);
          setTimeout(() => setJustLeveledUp(false), LEVEL_UP_GLOW_MS);
        }
        previousLevelRef.current = response.risk.currentLevel;
      })
      .catch((err) => {
        if (seq !== loadSeqRef.current) return;
        setError(err instanceof ApiError ? err.message : "Не удалось загрузить дашборд");
      });
  }

  function handleTradeUpdated(activeTrade: ActiveTradeView) {
    // Загрузки, начатые до этого изменения, больше не применяются (см. loadSeqRef). Сервер
    // после каждого изменения сделки шлёт сигнал обновления, и следующая загрузка уже
    // прочитает новое состояние целиком.
    loadSeqRef.current += 1;
    setData((current) => (current ? { ...current, activeTrade } : current));
  }

  if (error) {
    return (
      <section className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-sm text-red-600">{error}</p>
        <button className="p-3 text-accent" onClick={loadDashboard}>Повторить</button>
      </section>
    );
  }

  if (!data) {
    return (
      <section className="flex flex-1 items-center justify-center px-6 text-sm text-slate-500">
        Загрузка…
      </section>
    );
  }

  const hasExternalPositions = data.externalPositions.length > 0;
  // Только глобальные локи скрывают форму. assetSlLocks — отдельная плашка, форма остаётся.
  const isBlocked = !data.activeTrade && !hasExternalPositions && data.risk.activeLocks.length > 0;
  const assetSlLocks = data.risk.assetSlLocks ?? [];
  const pendingWithdrawals = data.risk.pendingWithdrawals ?? [];
  const disabledSymbols = data.risk.disabledSymbols ?? [];
  const available = data.assets.filter(asset => !disabledSymbols.includes(asset.symbol));
  const selectedSymbol = available.find(asset => asset.symbol === preferredSymbol)?.symbol ?? available[0]?.symbol ?? null;
  const selectedAssetSlLock = selectedSymbol
    ? assetSlLocks.find((lock) => lock.symbol === selectedSymbol)
    : undefined;
  // Зона входа: ни открытой сделки, ни чужих позиций, ни долга по выводу прибыли. В ней
  // показывается либо плашка блокировки, либо (стоп по активу +) выбор актива и форма.
  const showEntryArea = !data.activeTrade && !hasExternalPositions && pendingWithdrawals.length === 0;

  const preparation = data.risk.preparation;
  const entryAvailable = showEntryArea && !isBlocked;
  const ready = entryAvailable && preparation && !preparation.required && Date.parse(preparation.resetAt) > Date.now();
  const intervention = data.risk.activeLocks.find(lock => lock.type === "intuitive_intervention");
  const effective = intervention ?? (showEntryArea ? pickEffectiveLock(data.risk.activeLocks) : null);
  const dayClosed = !!intervention || (showEntryArea && data.risk.activeLocks.some(lock => TRADE_DAY_LOCKS.has(lock.type)));
  const notices = dayClosed ? [] : data.notices ?? [];
  const dayOff = data.risk.activeLocks.find(lock => lock.type === "weekday_day_off");
  // Не теряем причину и срок более длинной блокировки или таймер при отсутствии уведомления.
  const inlineTimer = dayOff && notices.some(n => n.id === "day-off") &&
    (!effective || Date.parse(effective.until) <= Date.parse(dayOff.until));

  return (
    <section className="flex flex-1 flex-col gap-6 pt-10">
      <BalanceCard balance={data.balance} balanceError={data.balanceError} />

      <LevelIndicator
        currentLevel={data.risk.currentLevel}
        accumulatedR={data.risk.accumulatedR}
        requiredR={data.risk.requiredR}
        justLeveledUp={justLeveledUp}
        onOpen={() => setTreeOpen(true)}
      />

      <button
        className={entryAvailable && preparation?.required
          ? "mx-4 rounded-2xl bg-accent px-4 py-4 font-medium text-white"
          : "-my-4 self-center rounded-xl px-4 py-3 text-sm font-medium text-accent"}
        onClick={() => setPreparing(true)}
      >
        Онбординг
      </button>
      {preparing && <PreparationSheet close={() => { setPreparing(false); loadDashboard(); }} />}

      {/* Условия сегодняшнего дня — над всем, что касается входа: их читают до решения. */}
      <DayNotices
        notices={notices}
        dayOffTimer={inlineTimer && <LockCountdown until={dayOff.until} onExpired={loadDashboard} />}
      />

      {treeOpen && (
        <RiskTreeSheet
          currentLevel={data.risk.currentLevel}
          accumulatedR={data.risk.accumulatedR}
          onClose={() => setTreeOpen(false)}
        />
      )}

      {notice && <p className="px-6 text-center text-sm text-amber-700">{notice}</p>}

      {data.activeTrade && (
        <div className="flex flex-col gap-3">
          <ActiveTradeCard
            trade={data.activeTrade}
            livePrice={livePrices[data.activeTrade.symbol]}
            maxTpRatio={data.risk.maxTpRatio ?? null}
            onUpdated={handleTradeUpdated}
            onClosed={loadDashboard}
          />
          <p className="px-4 text-center text-base font-bold text-rose-600">
            Наблюдение за трекером - это тильт
          </p>
        </div>
      )}

      {hasExternalPositions && <ExternalPositionsPanel positions={data.externalPositions} />}

      {/* Вывод прибыли за пройденный уровень — блокировка не по таймеру, а по действию:
          показываем вместо формы отдельную панель с суммой и подтверждением. */}
      {!data.activeTrade && !hasExternalPositions && pendingWithdrawals.length > 0 && (
        <WithdrawalRequiredPanel pending={pendingWithdrawals} onResolved={loadDashboard} />
      )}

      {effective && !inlineTimer && (
        <BlockedPanel lock={effective} onExpired={loadDashboard} />
      )}

      {entryAvailable && !preparation && (
        <button className="mx-4 py-3 text-accent" onClick={loadDashboard}>Повторить загрузку подготовки</button>
      )}

      {ready && preparation && (
        <EntryFlow
          key={`${preparation.day}:${data.risk.currentLevel}:${data.risk.levelRiskUsd}`}
          day={preparation.day}
          riskUsd={data.risk.levelRiskUsd}
          onPaused={lock => {
            setData(current => current && {
              ...current, risk: { ...current.risk, activeLocks: [...current.risk.activeLocks, lock] },
            });
            loadDashboard();
          }}
        >
          {(assessment, cancel) => <>
            {assetSlLocks.length > 0 && <AssetSlBlockedPanel locks={assetSlLocks} onExpired={loadDashboard} />}
            <AssetTabs assets={data.assets} disabledSymbols={disabledSymbols} selected={selectedSymbol} onSelect={setSelectedSymbol} />
            {selectedSymbol && (
              <TradeForm
                key={selectedSymbol}
                assessment={assessment}
                onCancel={cancel}
                symbol={selectedSymbol}
                leverage={data.assets.find((a) => a.symbol === selectedSymbol)?.leverage ?? 1}
                // Минимум и максимум расстояния до стопа у каждого актива свои — в снапшоте
                // риска они пусты, подставляем из выбранного актива (14.11 и 31.12.2026).
                levelRiskUsd={data.risk.levelRiskUsd}
                currentLevel={data.risk.currentLevel}
                livePrice={livePrices[selectedSymbol]}
                stopDistance={
                  data.risk.stopDistance
                    ? {
                        ...data.risk.stopDistance,
                        minPct:
                          data.assets.find((a) => a.symbol === selectedSymbol)?.minStopPct ?? null,
                        maxPct:
                          data.assets.find((a) => a.symbol === selectedSymbol)?.maxStopPct ?? null,
                      }
                    : null
                }
                blockedReason={selectedAssetSlLock?.reason ?? null}
                onOpened={(result) => {
                  // Шорт открывается сразу с тейком 2R (08.12.2026): если он не встал,
                  // предупреждение важнее — карточка покажет шаг 2, и надо понимать, почему.
                  setNotice(result.tpWarning ?? result.slWarning);
                  handleTradeUpdated({
                    ...result.trade,
                    liquidationPrice: null,
                    unrealizedProfit: null,
                    positionFlat: false,
                  });
                }}
              />
            )}
            {/* Под формой открытия — добровольная пауза (docs/RISK_ENGINE.md, правило #13):
                выход для сомнения ровно там, где оно возникает. */}
            {selectedSymbol && <ProtectDepositButton onPaused={loadDashboard} />}
            {!selectedSymbol && <button className="text-sm text-accent" onClick={cancel}>Отмена</button>}
          </>}
        </EntryFlow>
      )}

      <SelfDayOffButtons onLocked={loadDashboard} />
    </section>
  );
}

function BalanceCard({
  balance,
  balanceError,
}: {
  balance: DashboardResponse["balance"];
  balanceError: string | null;
}) {
  if (balanceError) {
    return (
      <div className="mx-auto text-center">
        <p className="text-xs uppercase tracking-wide text-slate-500">Депозит</p>
        <p className="mt-1 text-sm text-slate-500">{balanceError}</p>
      </div>
    );
  }

  return (
    <div className="mx-auto text-center">
      <p className="text-xs uppercase tracking-wide text-slate-500">Депозит</p>
      <p className="mt-1 text-3xl font-semibold tabular-nums text-ink">
        {formatFuturesEquity(balance?.equity)}{" "}
        <span className="text-base text-slate-500">USDT</span>
      </p>
      <p className="mt-0.5 text-xs text-slate-400">Фьючерсный счёт · эквити BingX</p>
    </div>
  );
}
