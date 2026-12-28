// Чистый модуль с общими для формы и сервера вариантами входа.
export const entryModels = {
  impulse: "Импульс — откат — поглощение",
  doubleExtreme: "Дважды обновлён Хай/Лой — откат",
  engulfing: "Свечное поглощение — уровень",
  trendline: "Третья реакция от наклонки",
} as const;

export const entryChecks = {
  impulseCandles: "Импульсные свечи в начале импульса",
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

export function allowsEntry(tpPercent: number): boolean {
  return Number.isInteger(tpPercent) && tpPercent >= 70 && tpPercent <= 100 && tpPercent % 10 === 0;
}

// В БД попадают только проверенные поля. SL всегда равен 100 − TP.
export function parseAssessment(value: unknown): EntryAssessment | null {
  if (!value || typeof value !== "object") return null;
  const { day, model, tpPercent, checks, riskUsd, riskAccepted, outlook } = value as EntryAssessment;
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      typeof model !== "string" || !Object.hasOwn(entryModels, model) || !allowsEntry(tpPercent) ||
      !Number.isFinite(riskUsd) || riskUsd <= 0 || riskAccepted !== true || outlook !== "scenario" ||
      !checks || typeof checks.impulseCandles !== "boolean" ||
      typeof checks.pullback !== "boolean" || typeof checks.noImbalance !== "boolean") return null;
  const { impulseCandles, pullback, noImbalance } = checks;
  return { day, model, tpPercent, riskUsd, riskAccepted, outlook, checks: { impulseCandles, pullback, noImbalance } };
}
