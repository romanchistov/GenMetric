/**
 * Слова «как в книге» для пометки в подсказке полей ИОФ (Бэклог р. 3
 * п. 140, Роман 15.12.2026: «серые»; Олег: слово не из словаря «надо как-то
 * помечать», иначе его подхватят все набирающие прихода). Порядок подсказки
 * не меняется — по частоте, как у всех слов.
 *
 * Перечень перечитывается после «Оставить как в книге» и правки в
 * «Запомненных написаниях» (`bookWordsChanged`) и сам — раз в полминуты.
 */
import { invoke } from "@tauri-apps/api/core";
import { report } from "./errors";

let cache: Promise<Set<string>> | null = null;
let readAt = 0;
/** Сверка, слияние и другой приход меняют перечень без «Оставить как в
 *  книге» — поэтому он перечитывается и сам, не чаще раза в полминуты. */
const FRESH_MS = 30_000;

/** Ключ сравнения: вид («name»/«patr») и слово без регистра, «ё» и конечного «ъ». */
export const bookKey = (kind: string, word: string) =>
  `${kind}|${word.trim().toLowerCase().replace(/ё/g, "е").replace(/ъ$/, "")}`;

export function bookWords(): Promise<Set<string>> {
  if (!cache || Date.now() - readAt > FRESH_MS) {
    readAt = Date.now();
    cache = invoke<[string, string][]>("alias_book_words")
      .then((rows) => new Set(rows.map(([kind, form]) => bookKey(kind, form))))
      // Пометка — подсказка, не данные: без неё подсказка работает как раньше,
      // но о сбое человек узнаёт.
      .catch((e) => { report("Не удалось прочитать слова «как в книге»", e); return new Set<string>(); });
  }
  return cache;
}

export function bookWordsChanged(): void {
  cache = null;
}
