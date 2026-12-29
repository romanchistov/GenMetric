/**
 * Строка «Копия: …» на «Делах» (Алекс 28.12.2026, Александр 29.12.2026,
 * п. 261): программа, закрываясь, сама кладёт копию прихода в выбранную
 * папку. Строка видна всегда — чтобы не забывали, что копия есть и где она.
 * Правила — `core/src/autocopy.rs`.
 */
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { report, warn } from "./errors";

type Shown = { folder: string | null; at: string | null; path: string | null; error: string | null };

export default function CopyLine() {
  const [copy, setCopy] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    invoke<Shown>("auto_copy_state").then(setCopy).catch((e) => report("Не удалось узнать о копии прихода", e));
  }, []);

  async function pick() {
    // Окно выбора открывает Rust; стенд и e2e подставляют путь.
    const hook = (window as unknown as { __pickCopyDir?: () => string | null }).__pickCopyDir;
    setBusy(true);
    try {
      const done = await invoke<Shown | null>("auto_copy_pick", { path: hook ? hook() : null });
      if (done) setCopy(done);
    } catch (e) {
      warn("Папка для копий не выбрана", String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!copy) return null;
  const link = (text: string, mark: string, act: () => void) => (
    <button type="button" className="linkish" data-copy={mark} disabled={busy} onClick={act}>{text}</button>
  );
  if (!copy.folder) {
    return (
      <p className="copyline" data-copy-line>
        <span>Копии прихода нет.</span>
        {link(busy ? "Копирую…" : "Выбрать папку для копий…", "pick", () => void pick())}
      </p>
    );
  }
  return (
    <p className={copy.error ? "copyline bad" : "copyline"} data-copy-line>
      <span>
        {copy.error && <>Копия не сделана: {copy.error}. </>}
        {copy.at ? <>{copy.error ? "Последняя" : "Копия"}: <b>{copy.at}</b>, {copy.folder}</>
                 : !copy.error && <>Копия будет при закрытии программы, {copy.folder}</>}
      </span>
      {copy.path && link("Показать в папке", "show", () => {
        invoke("reveal_path", { path: copy.path }).catch((e) => report("Не удалось показать копию", e));
      })}
      {link(busy ? "Копирую…" : "Другая папка…", "pick", () => void pick())}
      {link("Не копировать", "off", () => {
        invoke<Shown>("auto_copy_off").then(setCopy).catch((e) => report("Не удалось выключить копии", e));
      })}
    </p>
  );
}
