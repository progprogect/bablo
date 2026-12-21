import type { Block, Guide, PreparationStatus } from "../../../shared/preparation.js";
import { getNextResetAt, getTradingDayKey } from "../risk/tradingDay.js";

const kinds = new Set<Block["kind"]>(["title", "subtitle", "text", "bullets", "numbers", "note", "divider", "image"]);

const styles = new Set(["bold", "italic", "accent", "yellow", "green", "blue", "pink"]);

function validSpans({ spans, text }: Block) {
  if (spans === undefined) return true;
  if (!Array.isArray(spans)) return false;
  let end = 0;
  for (const span of spans) {
    if (!span || !Number.isInteger(span.from) || !Number.isInteger(span.to) ||
        span.from < end || span.to <= span.from || span.to > text.length ||
        !Array.isArray(span.styles) || !span.styles.every(style => styles.has(style))) return false;
    end = span.to;
  }
  return true;
}

function validBlock(value: unknown): value is Block {
  if (!value || typeof value !== "object") return false;
  const b = value as Block;
  return kinds.has(b.kind) && typeof b.text === "string" && !b.text.includes("\0") && validSpans(b) &&
    (b.kind === "image" ? typeof b.image === "string" && /^[a-f0-9-]{36}$/.test(b.image) : b.image === undefined);
}

export function validGuide(value: unknown): value is Guide {
  if (!value || typeof value !== "object") return false;
  const { common, days } = value as Guide;
  return Array.isArray(days) && days.length === 7 &&
    [common, ...days].every(list => Array.isArray(list) && list.every(validBlock));
}

export function imageIds(guide: Guide): string[] {
  return [...new Set([guide.common, ...guide.days].flat().flatMap(b => b.image ? [b.image] : []))];
}

export type DayConfig = { resetHour: number; tzOffsetMinutes: number };
export function preparationStatus(
  row: { guide: Guide; version: number; checkedDay: string | null },
  config: DayConfig, now: Date,
): PreparationStatus {
  const day = getTradingDayKey(now, config.resetHour, config.tzOffsetMinutes);
  const weekday = new Date(day).getUTCDay();
  const content = (b: Block) => b.kind === "image" || (b.kind !== "divider" && b.text.trim() !== "");
  const hasContent = row.guide.common.some(content) || !!row.guide.days[weekday]?.some(content);
  return {
    day, weekday, version: row.version,
    resetAt: getNextResetAt(now, config.resetHour, config.tzOffsetMinutes).toISOString(),
    required: hasContent && row.checkedDay !== day,
  };
}

export function canConfirm(status: PreparationStatus, input: { day?: string; version?: number }) {
  return status.required && status.day === input.day && status.version === input.version;
}
