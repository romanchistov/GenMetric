//! «Запомненные написания имён и отчеств» (задача 15, 26.11.2026, спека
//! 2026-11-26-zapomnennye-napisaniya): соответствия окна сверки
//! (`name_alias`) — посмотреть и удалить. «Изменить» — то же `alias_save`,
//! что и окно сверки при наборе.
//!
//! Соответствия общие для всех приходов (`parish_sync.sql`, шаг 4), поэтому
//! удаление оставляет отметку в общем файле (`common.name_alias_removed`):
//! без неё сверка вернула бы соответствие из общего файла или из другого
//! прихода. Набранные записи не меняются.

use rusqlite::Connection;
use serde::Serialize;

use crate::statement;

#[derive(Debug, Serialize, PartialEq)]
pub struct Alias {
    /// "name" или "patr".
    pub kind: String,
    /// Как в документе.
    pub form: String,
    pub form_norm: String,
    /// Слово словаря; пусто — «это не отчество» (или «новое имя» старых баз).
    pub target: Option<String>,
    /// Пол «нового имени» (цели нет, пол задан) — «Изменить» его сохраняет
    /// (Бэклог р. 3 п. 34б).
    pub gender: Option<String>,
    /// «Как в книге» (п. 140): в записи — написание, `target` — к какому
    /// словарному имени отнесено (или само написание).
    pub book: bool,
}

fn s(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Написания соответствий — с заглавной (Бэклог р. 3 п. 143, Олег 15.12.2026:
/// «кондратей» в «Запомненных написаниях» и в подсказке). Новое пишет так
/// `alias_save`; прежние приводит сверка прихода (`parish::sync`) — в
/// приходе и, если подключён, в общем файле. `lower`/`upper` SQLite
/// кириллицы не знает — поэтому здесь, в Rust. Возвращает число исправленных.
pub fn capitalize(conn: &Connection) -> Result<usize, String> {
    let mut fixed = 0;
    let schemas: &[&str] = if crate::parish::has_common(conn) { &["main", "common"] } else { &["main"] };
    for db in schemas {
        let rows: Vec<(i64, String)> = {
            let mut st = conn.prepare(&format!("SELECT rowid, form FROM {db}.name_alias")).map_err(s)?;
            let it = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(s)?;
            it.collect::<Result<_, _>>().map_err(s)?
        };
        for (id, form) in rows {
            let good = crate::text::title_case(form.trim());
            if good != form {
                // «Как в книге» прежнего вида (цель = написание) — и цель,
                // иначе пометка `alias_book_words` пропала бы (ревьюер 15.12.2026).
                fixed += conn.execute(&format!("UPDATE {db}.name_alias SET form = ?1,
                    target = CASE WHEN target = form THEN ?1 ELSE target END WHERE rowid = ?2"),
                    rusqlite::params![good, id]).map_err(s)?;
            }
        }
    }
    Ok(fixed)
}

pub fn list(conn: &Connection) -> Result<Vec<Alias>, String> {
    let mut stmt = conn.prepare(&statement("alias_list")?).map_err(s)?;
    let rows = stmt
        .query_map([], |r| Ok(Alias { kind: r.get(0)?, form: r.get(1)?, form_norm: r.get(2)?, target: r.get(3)?, gender: r.get(4)?,
                                          book: r.get::<_, Option<i64>>(5)? == Some(1) }))
        .map_err(s)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(s)
}

/// Удалить соответствие и отметить удаление в общем файле; без общего файла
/// — отказ. Сверку зовёт вызывающий (команда окна `alias_remove` — сама, с ответом окну).
pub fn remove(conn: &Connection, kind: &str, form_norm: &str) -> Result<(), String> {
    if kind != "name" && kind != "patr" {
        return Err(format!("Неизвестный вид соответствия: {kind}"));
    }
    // Без общего файла отметку некуда положить, и сверка потом вернула бы
    // соответствие — честнее отказать (ревьюер 26.11.2026).
    if !crate::parish::has_common(conn) {
        return Err("Общий файл приходов сейчас недоступен — удалить соответствие можно, когда приходы снова откроются.".into());
    }
    let args = rusqlite::named_params! { ":kind": kind, ":form_norm": form_norm };
    conn.execute(&statement("alias_removed_mark")?, args).map_err(s)?;
    conn.execute(&statement("alias_remove")?, args).map_err(s)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parish;
    use crate::text::normalize_name;
    use std::path::{Path, PathBuf};

    fn seed() -> Option<PathBuf> {
        let p = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        p.exists().then_some(p)
    }

    fn save(conn: &Connection, kind: &str, form: &str, target: Option<&str>) {
        conn.execute(&statement("alias_save").unwrap(), rusqlite::named_params! {
            ":kind": kind, ":form": form, ":form_norm": normalize_name(form),
            ":target": target, ":gender": None::<String>,
        }).unwrap();
    }

    fn target(conn: &Connection, kind: &str, form: &str) -> Option<Option<String>> {
        list(conn).unwrap().into_iter()
            .find(|a| a.kind == kind && a.form_norm == normalize_name(form))
            .map(|a| a.target)
    }

    /// П. 143 (Олег 15.12.2026): прежние строчные написания сверка прихода
    /// приводит к заглавной — и в приходе, и в общем файле; слова «как в
    /// книге» (`alias_book_words`) читаются этим же Rust.
    #[test]
    fn capitalized_on_sync() {
        let Some(seed) = seed() else {
            crate::seed_missing("тест заглавной пропущен");
            return;
        };
        let dir = std::env::temp_dir().join(format!("genmetric-aliases-cap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let a = parish::open_current(&dir, &seed).unwrap();
        // Как было до п. 143: написание строчное, в приходе и в общем файле.
        a.conn.execute("INSERT INTO name_alias (kind, form, form_norm, target) VALUES ('name', 'кондратей', 'кондратей', 'Кондратий')", []).unwrap();
        a.conn.execute("INSERT INTO common.name_alias (kind, form, form_norm, target, created_at)
                        SELECT kind, form, form_norm, target, created_at FROM name_alias WHERE form_norm = 'кондратей'", []).unwrap();
        a.conn.execute("INSERT INTO name_alias (kind, form, form_norm, target, book) VALUES ('name', 'Кирей', 'кирей', 'Кириак', 1)", []).unwrap();
        a.conn.execute("INSERT INTO name_alias (kind, form, form_norm, target) VALUES ('patr', 'фетисонов', 'фетисонов', 'фетисонов')", []).unwrap();
        parish::sync(&a.conn).unwrap();
        let forms: Vec<String> = ["main", "common"].iter().map(|db| a.conn.query_row(
            &format!("SELECT form FROM {db}.name_alias WHERE form_norm = 'кондратей'"), [], |r| r.get(0)).unwrap()).collect();
        assert_eq!(forms, vec!["Кондратей", "Кондратей"]);
        let words: Vec<(String, String)> = {
            let mut st = a.conn.prepare(&statement("alias_book_words").unwrap()).unwrap();
            st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(Result::unwrap).collect()
        };
        assert_eq!(words, vec![("name".to_string(), "Кирей".to_string()), ("patr".to_string(), "Фетисонов".to_string())],
                   "связь и прежнее строчное «как в книге» — да, обычное соответствие — нет");
        drop(a);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Задача 15: удалённое в одном приходе не возвращается сверкой ни в нём,
    /// ни в другом приходе; изменённое доходит до другого; решение после
    /// удаления остаётся.
    #[test]
    fn remove_survives_sync() {
        let Some(seed) = seed() else {
            crate::seed_missing("тест запомненных написаний пропущен");
            return;
        };
        let dir = std::env::temp_dir().join(format!("genmetric-aliases-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let a = parish::open_current(&dir, &seed).unwrap();
        save(&a.conn, "patr", "Ивлиева", Some("Иулиева"));
        save(&a.conn, "name", "Пилагия", Some("Пелагея"));
        save(&a.conn, "patr", "Кесарев", None);
        parish::sync(&a.conn).unwrap();
        assert_eq!(target(&a.conn, "patr", "Ивлиева"), Some(Some("Иулиева".into())));
        assert_eq!(target(&a.conn, "patr", "Кесарев"), Some(None), "«это не отчество» — в списке");
        let a_id = a.id;
        drop(a);

        let b_id = parish::create(&dir, &seed, "Второй").unwrap();
        let b = parish::open(&dir, &seed, b_id).unwrap();
        assert_eq!(target(&b.conn, "name", "Пилагия"), Some(Some("Пелагея".into())), "сверка принесла в Б");
        // Изменение в Б — новее, доходит до А (время — с секундами: прежнее
        // решение отодвигаем, как в db/test_parish.py).
        b.conn.execute("UPDATE common.name_alias SET created_at = datetime('now', '-1 hour')", []).unwrap();
        save(&b.conn, "patr", "Ивлиева", Some("Иоилева"));
        // В Б удалено.
        remove(&b.conn, "name", &normalize_name("Пилагия")).unwrap();
        parish::sync(&b.conn).unwrap();
        assert_eq!(target(&b.conn, "name", "Пилагия"), None, "удалено в Б");
        drop(b);

        let a = parish::open(&dir, &seed, a_id).unwrap();
        assert_eq!(target(&a.conn, "name", "Пилагия"), None, "сверка убрала удалённое и в А");
        assert_eq!(target(&a.conn, "patr", "Ивлиева"), Some(Some("Иоилева".into())), "изменение из Б — в А");
        let common: i64 = a.conn.query_row(
            "SELECT count(*) FROM common.name_alias WHERE form_norm = ?1", [normalize_name("Пилагия")], |r| r.get(0)).unwrap();
        assert_eq!(common, 0, "и в общем файле нет");

        // Решение, принятое позже удаления, остаётся.
        a.conn.execute("UPDATE common.name_alias_removed SET removed_at = datetime('now', '-1 minute')", []).unwrap();
        save(&a.conn, "name", "Пилагия", Some("Пелагия"));
        parish::sync(&a.conn).unwrap();
        assert_eq!(target(&a.conn, "name", "Пилагия"), Some(Some("Пелагия".into())), "новое решение после удаления");
        drop(a);
        let b = parish::open(&dir, &seed, b_id).unwrap();
        assert_eq!(target(&b.conn, "name", "Пилагия"), Some(Some("Пелагия".into())), "и в Б");

        // «Удалить» и сразу снова «Запомнить» — в одну секунду (п. 34а):
        // время с долями секунды, новое решение сверка не сносит.
        remove(&b.conn, "patr", &normalize_name("Кесарев")).unwrap();
        save(&b.conn, "patr", "Кесарев", Some("Кесариевич"));
        parish::sync(&b.conn).unwrap();
        assert_eq!(target(&b.conn, "patr", "Кесарев"), Some(Some("Кесариевич".into())), "запомнили сразу после удаления — осталось");
        // Пол «нового имени» — в списке (п. 34б): «Изменить» его сохраняет.
        b.conn.execute(&statement("alias_save").unwrap(), rusqlite::named_params! {
            ":kind": "name", ":form": "Ксанфия", ":form_norm": normalize_name("Ксанфия"), ":target": None::<String>, ":gender": "Ж",
        }).unwrap();
        assert_eq!(list(&b.conn).unwrap().into_iter().find(|a| a.form == "Ксанфия").and_then(|a| a.gender).as_deref(), Some("Ж"));

        assert!(remove(&b.conn, "fam", "x").is_err(), "неизвестный вид — отказ");
        let alone = Connection::open_in_memory().unwrap();
        assert!(remove(&alone, "name", "x").unwrap_err().contains("недоступен"), "без общего файла — отказ, а не тихое удаление");
        drop(b);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
