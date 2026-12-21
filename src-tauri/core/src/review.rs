//! Список на сверку снимает уже исправленное (с 21.12.2026, Олег, Роман,
//! Бэклог р. 3 п. 200, спека 2026-12-21-sprint-z2): строка имени или
//! отчества после импорта сделана, если слова в записи больше нет (поправили
//! запись, «Найти и заменить») или слово теперь известно — словарь или
//! соответствие окна сверки (любое, и «Это не отчество»). Роман: «Само при
//! открытии» — без кнопки; зовут `review_list` и `review_count`.

use rusqlite::{named_params, Connection};

use crate::records::patr_spelling;
use crate::statement;
use crate::text::normalize_name;

/// Слово строки списка — первое в кавычках «…» («имени «Пискарь» нет в
/// словаре — «…»»).
pub fn word_of(text: &str) -> Option<&str> {
    let a = text.find('«')? + '«'.len_utf8();
    let b = a + text[a..].find('»')?;
    Some(&text[a..b]).filter(|w| !w.trim().is_empty())
}

/// Отмечает сделанными исправленные строки имён и отчеств; число отмеченных.
pub fn prune_fixed(conn: &Connection) -> Result<usize, String> {
    let s = |e: rusqlite::Error| e.to_string();
    let open: Vec<(i64, String, String, i64)> = {
        let mut st = conn.prepare(&statement("review_open_words")?).map_err(s)?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).map_err(s)?;
        rows.collect::<Result<_, _>>().map_err(s)?
    };
    if open.is_empty() {
        return Ok(0);
    }
    let mut words = conn.prepare(&statement("review_entry_words")?).map_err(s)?;
    let mut known = conn.prepare(&statement("review_word_known")?).map_err(s)?;
    let mut done = conn.prepare(&statement("review_done")?).map_err(s)?;
    let mut n = 0;
    for (id, kind, text, entry) in open {
        let Some(word) = word_of(&text) else { continue };
        let w = normalize_name(word);
        let patr = kind == "patronymic";
        let other = if patr { patr_spelling(&w) } else { w.clone() };
        let fields: Vec<(Option<String>, Option<String>)> = words
            .query_map(named_params! { ":entry": entry }, |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(s)?
            .collect::<Result<_, _>>()
            .map_err(s)?;
        let in_entry = fields.iter().any(|(first, p)| {
            let f = if patr { p } else { first };
            f.as_deref().is_some_and(|v| normalize_name(v) == w)
        });
        let fixed = !in_entry
            || known
                .query_row(named_params! { ":kind": kind, ":w": w, ":o": other }, |r| r.get::<_, i64>(0))
                .map_err(s)?
                != 0;
        if fixed {
            done.execute(named_params! { ":id": id, ":done": 1 }).map_err(s)?;
            n += 1;
        }
    }
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn word_from_text() {
        assert_eq!(word_of("Отец: имени «Пискарь» нет в словаре — «Пискарь Иванов»"), Some("Пискарь"));
        assert_eq!(word_of("Мать: отчества «Кесаревна» нет в словаре — перенесено как в файле: «…»"), Some("Кесаревна"));
        assert_eq!(word_of("без кавычек"), None);
        assert_eq!(word_of("«»"), None);
    }

    #[test]
    fn prunes_only_fixed() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE review_item (id INTEGER PRIMARY KEY, kind TEXT, text TEXT, entry_id INTEGER,
                                       done INTEGER NOT NULL DEFAULT 0, kept TEXT);
             CREATE TABLE person_mention (entry_id INTEGER, role_code TEXT, first_name TEXT, patronymic TEXT, surname TEXT);
             CREATE TABLE name_form (kind TEXT, form_norm TEXT);
             CREATE TABLE name_alias (kind TEXT, form TEXT, form_norm TEXT, target TEXT);
             INSERT INTO name_form VALUES ('name', 'иван'), ('name', 'кесарь'), ('patr_m', 'кесаревич');
             INSERT INTO person_mention (entry_id, role_code, first_name, patronymic, surname) VALUES
               (901, 'father', 'Пискарь', 'Иванов', 'Тестов'),
               (902, 'father', 'Кесарь', 'Иванов', 'Тестов'),
               (903, 'father', 'Иван', 'Кесаревичъ', 'Тестов');
             INSERT INTO review_item (id, kind, text, entry_id) VALUES
               (1, 'name', 'Отец: имени «Пискарь» нет в словаре — «Пискарь Иванов Тестов»', 901),
               (2, 'name', 'Отец: имени «Пискарь» нет в словаре — «Пискарь Иванов Тестов»', 902),
               (3, 'patronymic', 'Отец: отчества «Пискаревич» нет в словаре — «…»', 903),
               (4, 'patronymic', 'Отец: отчества «Кесаревичъ» нет в словаре — «…»', 903),
               (5, 'skipped', 'строка «Пискарь» пропущена', 901),
               (6, 'name', 'Отец: имени «Иван» нет в словаре — «…»', 903);",
        ).unwrap();
        // Ещё не сверено — остаётся; слова нет — сделано; слово известно — сделано;
        // другие виды строк не трогаются.
        let open = |c: &Connection| -> Vec<i64> {
            let mut st = c.prepare("SELECT id FROM review_item WHERE done = 0 ORDER BY id").unwrap();
            st.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect()
        };
        assert_eq!(prune_fixed(&conn).unwrap(), 4);
        let left = open(&conn);
        assert_eq!(left, vec![1, 5]);
        // Соответствие окна сверки — слово решено.
        conn.execute("INSERT INTO name_alias (kind, form, form_norm, target) VALUES ('name', 'Пискарь', 'пискарь', 'Кесарь')", []).unwrap();
        prune_fixed(&conn).unwrap();
        assert_eq!(open(&conn), vec![5]);
    }

    /// На копии настоящей базы: `GENMETRIC_REVIEW_DB=/путь cargo test -p
    /// genmetric-core review_real -- --ignored --nocapture` (файл копируется).
    #[test]
    #[ignore]
    fn review_real() {
        let src = std::env::var("GENMETRIC_REVIEW_DB").expect("GENMETRIC_REVIEW_DB");
        let path = std::env::temp_dir().join(format!("genmetric-review-{}.sqlite", std::process::id()));
        std::fs::copy(&src, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let open = |c: &Connection| -> i64 {
            c.query_row("SELECT count(*) FROM review_item WHERE done = 0 AND kind IN ('name', 'patronymic')", [], |r| r.get(0)).unwrap()
        };
        let before = open(&conn);
        let t = std::time::Instant::now();
        let n = prune_fixed(&conn).unwrap();
        println!("открытых строк имён и отчеств {before}, снято {n}, осталось {}, {:?}", open(&conn), t.elapsed());
        drop(conn);
        let _ = std::fs::remove_file(&path);
    }
}
