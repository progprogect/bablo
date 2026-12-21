export type Block = {
  kind: "title" | "subtitle" | "text" | "bullets" | "numbers" | "note" | "divider" | "image";
  text: string;
  image?: string;
};
export type Guide = { common: Block[]; days: Block[][] }; // 0 — воскресенье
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
