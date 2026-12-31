import type { Block, TextStyle } from "../../../../shared/preparation";

export const classes = {
  bold: "font-extrabold", italic: "italic", accent: "text-accent",
  yellow: "bg-amber-200", green: "bg-emerald-200", blue: "bg-sky-200", pink: "bg-pink-200",
};
type Run = { text: string; styles: TextStyle[] };

// Документы, созданные до визуального редактора, содержат маркеры прямо в тексте.
function legacy(text: string, styles: TextStyle[] = []): Run[] {
  return text.split(/(\*\*[\s\S]+?\*\*|==[\s\S]+?==|_[^_]+_)/g).flatMap((part, i) => {
    if (!(i % 2)) return [{ text: part, styles }];
    const style = part.startsWith("**") ? "bold" : part.startsWith("==") ? "accent" : "italic";
    const size = style === "italic" ? 1 : 2;
    return legacy(part.slice(size, -size), [...styles, style]);
  });
}

// Один разбор для просмотра, списков и редактора. HTML из документа не используется.
export function lines({ text, spans }: Block): Run[][] {
  const runs: Run[] = [];
  let start = 0;
  if (spans) {
    for (const { from, to, styles } of spans) {
      if (start < from) runs.push({ text: text.slice(start, from), styles: [] });
      runs.push({ text: text.slice(from, to), styles });
      start = to;
    }
    runs.push({ text: text.slice(start), styles: [] });
  } else {
    runs.push(...legacy(text));
  }
  const result: Run[][] = [[]];
  for (const run of runs) {
    run.text.split("\n").forEach((part, i) => {
      if (i) result.push([]);
      if (part) result[result.length - 1]!.push({ text: part, styles: run.styles });
    });
  }
  return result;
}
