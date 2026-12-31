import { getDb } from "../db/client.js";
import { preparation } from "../db/schema.js";
import { preparationStatus, type DayConfig } from "./logic.js";

export async function readPreparationStatus(config: DayConfig, now = new Date()) {
  const { guide, checkedDay, version } = preparation;
  const [row] = await getDb().select({ guide, checkedDay, version }).from(preparation);
  if (!row) throw new Error("Не удалось загрузить подготовку");
  return preparationStatus(row, config, now);
}
