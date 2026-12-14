/** Только ручная замена уже выставленного TP. Отсчёт всегда от открытия. */
export function canChangeTp(openedAt: Date, nowMs: number): boolean {
  const age = nowMs - openedAt.getTime();
  return age >= 0 && age < 15 * 60_000;
}
