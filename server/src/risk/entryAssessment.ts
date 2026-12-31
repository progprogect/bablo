// Чистый модуль с общими для формы и сервера вариантами входа.
export const entryModels = {
  impulse: "Импульс — откат — поглощение",
  doubleExtreme: "Дважды обновлён Хай/Лой — откат",
  engulfing: "Свечное поглощение — уровень",
  trendline: "Третья реакция от наклонки",
} as const;

export const entryChecks = {
  impulseCandles: "Сильные свечи в начале импульса",
  pullback: "Откуп на откате свечами без мелких фитилей",
  noImbalance: "Под ОБ нет дисбаланса",
} as const;

export type EntryAssessment = {
  day: string;
  model: keyof typeof entryModels;
  tpPercent: number;
  checks: Record<keyof typeof entryChecks, boolean>;
  riskUsd: number;
  riskAccepted: true;
  outlook: "scenario";
};

export const REGRET_PAUSE_MINUTES = 15;

export function allowsEntry(tpPercent: number, checks: EntryAssessment["checks"]): boolean {
  return checks?.impulseCandles === true && checks.pullback === true && checks.noImbalance === true &&
    Number.isInteger(tpPercent) && tpPercent >= 70 && tpPercent <= 100 && tpPercent % 10 === 0;
}

// В БД попадают только проверенные поля. SL всегда равен 100 − TP.
export function parseAssessment(value: unknown): EntryAssessment | null {
  if (!value || typeof value !== "object") return null;
  const { day, model, tpPercent, checks, riskUsd, riskAccepted, outlook } = value as EntryAssessment;
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      typeof model !== "string" || !Object.hasOwn(entryModels, model) || !allowsEntry(tpPercent, checks) ||
      !Number.isFinite(riskUsd) || riskUsd <= 0 || riskAccepted !== true || outlook !== "scenario") return null;
  const { impulseCandles, pullback, noImbalance } = checks;
  return { day, model, tpPercent, riskUsd, riskAccepted, outlook, checks: { impulseCandles, pullback, noImbalance } };
}
