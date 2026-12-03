//! Документальное имя первым в окне сверки имени — «Какому имени из
//! справочника соответствует…» (спека 2026-12-03-dokumentalnye-imena, Роман
//! 03.12.2026: на «Фетис» — «Феоктист», на «Сафон» — «Софоний», с комментарием
//! из базы имён). Подсказку при наборе не трогает (Роман 03.12.2026: «только в
//! окне»). База — та же `db/name_synonyms.csv`, что у «Поиска»
//! (`search/synonyms.rs`); берутся только разговорные, простонародные и
//! народные формы: «старая церковная» там — обратная связь («Иоанн → Иван»),
//! это книжное написание, его не подменяем.
//!
//! «О» и «а» не различаются (аканье: «Сафон» — «Софон»), если словарь не знает
//! набранного. Копия правила — в шиме стенда (`docNames`): правишь одно — правь
//! другое.

use std::sync::OnceLock;

use crate::statement;
use crate::text::normalize_name;

const LINKS: &str = include_str!("../../../db/name_synonyms.csv");

/// Документальное имя и комментарий: «Феоктист», «Фетис — простонародная форма».
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocName {
    pub name: String,
    pub female: bool,
    pub comment: String,
}

struct Form {
    female: bool,
    form: String,
    key: String,
    documental: String,
    kind: String,
}

/// Ключ сравнения: нормализованное слово без различия «о» и «а».
fn key(norm: &str) -> String {
    norm.replace('о', "а")
}

fn capital(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        Some(f) => f.to_uppercase().chain(c).collect(),
        None => String::new(),
    }
}

fn forms() -> &'static [Form] {
    static ONE: OnceLock<Vec<Form>> = OnceLock::new();
    ONE.get_or_init(|| {
        LINKS.lines().skip(1).filter_map(|line| {
            let f: Vec<&str> = line.split(',').collect();
            if f.len() < 4 || f[3].trim() == "старая церковная" {
                return None;
            }
            let (form, documental) = (normalize_name(f[1]), normalize_name(f[2]));
            if form.is_empty() || documental.is_empty() || form == documental {
                return None;
            }
            Some(Form { female: f[0] == "Ж", key: key(&form), form, documental, kind: f[3].trim().to_string() })
        }).collect()
    })
}

fn hint(f: &Form) -> DocName {
    DocName { name: capital(&f.documental), female: f.female,
              comment: format!("{} — {} форма", capital(&f.form), f.kind) }
}

fn gender_ok(f: &Form, female: Option<bool>) -> bool {
    female.is_none_or(|w| w == f.female)
}

/// Документальные имена для слова целиком — окну сверки имени. «О» и «а» не
/// различаются, только если словарь не знает имени, начинающегося с набранного
/// (`known` ложно), — иначе «Иван» дал бы «Ивон» (Иона).
pub fn for_word(word: &str, female: Option<bool>, known: impl Fn(&str) -> bool) -> Vec<DocName> {
    let t = normalize_name(word.trim());
    if t.is_empty() {
        return Vec::new();
    }
    let loose = !known(&t);
    let k = key(&t);
    let found: Vec<&Form> = forms().iter()
        .filter(|f| gender_ok(f, female) && (f.form == t || (loose && f.key == k)))
        .collect();
    pick(found, usize::MAX)
}

/// Есть ли в словаре имя или вариант, начинающийся с `norm` (блок `name_known`).
fn known_in(conn: &rusqlite::Connection, norm: &str, female: Option<bool>) -> Result<bool, String> {
    let gender = female.map(|f| if f { "Ж" } else { "М" });
    let pattern = format!("{}%", norm.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
    conn.query_row(&statement("name_known")?, rusqlite::named_params! { ":prefix": pattern, ":gender": gender }, |r| r.get(0))
        .map_err(|e| e.to_string())
}

/// `for_word` со словарём прихода — окну сверки имени.
pub fn resolve(conn: &rusqlite::Connection, word: &str, female: Option<bool>) -> Result<Vec<DocName>, String> {
    let t = normalize_name(word.trim());
    if t.is_empty() {
        return Ok(Vec::new());
    }
    let known = known_in(conn, &t, female)?;
    let mut out = Vec::new();
    for d in for_word(word, female, |_| known) {
        if headword(conn, &normalize_name(&d.name), d.female)? {
            out.push(d);
        }
    }
    Ok(out)
}

/// Есть ли документальное имя в словаре заголовочным (блок `name_headword`):
/// иначе выбор открыл бы окно сверки снова — уже на «Наассон».
fn headword(conn: &rusqlite::Connection, norm: &str, female: bool) -> Result<bool, String> {
    conn.query_row(&statement("name_headword")?,
                   rusqlite::named_params! { ":norm": norm, ":gender": if female { "Ж" } else { "М" } }, |r| r.get(0))
        .map_err(|e| e.to_string())
}

/// Одно документальное имя — одной строкой, не больше `most`.
fn pick(found: Vec<&Form>, most: usize) -> Vec<DocName> {
    let mut out: Vec<DocName> = Vec::new();
    for f in found {
        let h = hint(f);
        if !out.iter().any(|o| o.name == h.name && o.female == h.female) {
            out.push(h);
        }
        if out.len() == most {
            break;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Начала имён словаря для проверки «о»/«а» — кусок настоящего словаря.
    fn known(t: &str) -> bool {
        ["иван", "иона", "аким", "софон", "софоний", "мария", "ульяна", "иоанн", "феоктист", "фетинья"].iter().any(|n| n.starts_with(t))
    }

    fn names(v: &[DocName]) -> Vec<&str> {
        v.iter().map(|d| d.name.as_str()).collect()
    }

    #[test]
    fn whole_word() {
        assert_eq!(names(&for_word("Фетис", Some(false), known)), vec!["Феоктист"]);
        assert_eq!(names(&for_word("Сафон", None, known)), vec!["Софоний"]);
        assert!(for_word("Фети", Some(false), known).is_empty(), "начало слова — не форма");
        assert!(for_word("Иоанн", Some(false), known).is_empty(), "старая церковная — книжное, не подменяем");
        assert_eq!(for_word("Фетис", Some(false), known)[0].comment, "Фетис — простонародная форма");
        assert!(for_word("Фетис", Some(true), known).is_empty(), "женщине — не мужское");
        assert_eq!(names(&for_word("Аким", Some(false), known)), vec!["Иаким"], "Роман: и Аким; «Акимфий» — не набирали");
        assert_eq!(names(&for_word("Ульяна", Some(true), known)), vec!["Юлиана", "Юлиания"], "два имени — две строки");
        assert!(for_word("Иван", Some(false), known).is_empty(), "словарь знает «Иван» — не «Ивон» (Иона)");
        assert_eq!(names(&for_word("Ивон", Some(false), known)), vec!["Иона"], "набранное буква в букву — находит");
    }

    /// Со словарём поставки: блок name_known исполняет настоящий SQLite.
    #[test]
    fn with_seed_dictionary() {
        let seed = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест документальных имён пропущен");
            return;
        }
        let conn = rusqlite::Connection::open_with_flags(&seed, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let first = |t: &str, f: bool| resolve(&conn, t, Some(f)).unwrap().first().map(|d| d.name.clone());
        assert_eq!(first("Фетис", false).as_deref(), Some("Феоктист"));
        assert_eq!(first("Сафон", false).as_deref(), Some("Софоний"), "в словаре нет «сафон…» — по аканью");
        assert_eq!(first("Иван", false), None, "словарь знает «Иван» — «о» и «а» различаются");
        assert_eq!(first("Аким", false).as_deref(), Some("Иаким"));
        assert_eq!(first("Насон", false), None, "«Наассона» в словаре нет — не предлагаем (ревьюер 03.12)");
        for (t, f) in [("Федор", false), ("Лука", false), ("Лев", false), ("Иван", false), ("Мария", true)] {
            assert_eq!(first(t, f), None, "«{t}» — книжное имя, без документальной строки");
        }
    }
}
