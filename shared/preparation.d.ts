export type TextStyle = "bold" | "italic" | "accent" | "yellow" | "green" | "blue" | "pink";
export type TextSpan = { from: number; to: number; styles: TextStyle[] };
export type Block = {
  kind: "title" | "subtitle" | "text" | "bullets" | "numbers" | "note" | "divider" | "image";
  text: string;
  /** UTF-16 offsets. Missing on legacy blocks with inline markers. */
  spans?: TextSpan[];
  image?: string;
};
// Пустой массив оставлен для совместимости с прежним клиентом.
export type Guide = { common: []; days: Block[][] }; // 0 — воскресенье
export type PreparationStatus = {
  day: string;
  weekday: number;
  resetAt: string;
  required: boolean;
  version: number;
};
export type Preparation = PreparationStatus & {
  guide: Guide;
  draft: Guide | null;
  revision: number;
};
