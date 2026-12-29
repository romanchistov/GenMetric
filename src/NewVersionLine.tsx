/**
 * «Вышла версия 1.3 · Что нового · Скачать» на «Делах» (Александр, Роман
 * 29.12.2026: «достаточно первого шага»). Скачивает и ставит человек сам.
 * Наружу уходит только запрос номера последней версии, один раз за запуск.
 */
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { report } from "./errors";
import { isNewer, LATEST_URL } from "./newversion";

/** Один ответ на запуск: вкладку «Дела» открывают много раз. */
let asked: Promise<string | null> | null = null;

async function ask(): Promise<string | null> {
  const { app_version } = await invoke<{ app_version: string }>("db_info");
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 10_000);
  try {
    const answer = await fetch(LATEST_URL, { signal: stop.signal, credentials: "omit", referrerPolicy: "no-referrer" });
    const tag = answer.ok ? String((await answer.json())?.tag_name ?? "") : "";
    return isNewer(tag, app_version) ? tag : null;
  } catch {
    // Нет интернета или GitHub не ответил — это не поломка программы, набору не
    // мешает, и говорить человеку нечего (решение в спеке, п. 4).
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export default function NewVersionLine() {
  const [tag, setTag] = useState<string | null>(null);
  useEffect(() => {
    asked ??= ask().catch((e) => { report("Не удалось узнать номер своей версии", e); return null; });
    let here = true;
    void asked.then((t) => { if (here) setTag(t); });
    return () => { here = false; };
  }, []);
  if (!tag) return null;
  const open = (file: boolean) => {
    invoke("open_release", { tag, file }).catch((e) => report("Не удалось открыть страницу новой версии", e));
  };
  return (
    <p className="copyline newversion" data-new-version={tag}>
      <span>Вышла версия <b>{tag.replace(/^v/, "")}</b></span>
      <button type="button" className="linkish" data-new-version-page onClick={() => open(false)}>Что нового</button>
      <button type="button" className="linkish" data-new-version-file onClick={() => open(true)}>Скачать</button>
    </p>
  );
}
