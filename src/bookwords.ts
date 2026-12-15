/**
 * Слова «как в книге» для пометки в подсказке полей ИОФ (Бэклог р. 3
 * п. 140, Роман 15.12.2026: «серые»; Олег: слово не из словаря «надо как-то
 * помечать», иначе его подхватят все набирающие прихода). Порядок подсказки
 * не меняется — по частоте, как у всех слов.
 *
 * Перечень читается один раз и перечитывается после «Оставить как в книге»
 * и правки в «Запомненных написаниях» (`bookWordsChanged`).
 */
import { invoke } from "@tauri-apps/api/core";
import { report } from "./errors";

let cache: Promise<Set<string>> | null = null;

/** Ключ сравнения: вид («name»/«patr») и слово без регистра, «ё» и конечного «ъ». */
export const bookKey = (kind: string, word: string) =>
  `${kind}|${word.trim().toLowerCase().replace(/ё/g, "е").replace(/ъ$/, "")}`;

export function bookWords(): Promise<Set<string>> {
  if (!cache) {
    cache = invoke<[string, string][]>("alias_book_words")
      .then((rows) => new Set(rows.map(([kind, form]) => bookKey(kind, form))))
      // Пометка — подсказка, не данные: без неё подсказка работает как раньше,
      // но о сбое человек узнаёт (перечень читается один раз).
      .catch((e) => { report("Не удалось прочитать слова «как в книге»", e); return new Set<string>(); });
  }
  return cache;
}

export function bookWordsChanged(): void {
  cache = null;
}
