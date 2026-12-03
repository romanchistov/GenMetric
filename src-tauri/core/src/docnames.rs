//! Документальное имя первым в подсказке (спека 2026-12-03-dokumentalnye-imena,
//! Роман 03.12.2026: на «Фетис» — «Феоктист», на «Сафон» — «Софоний», с
//! комментарием из базы имён). База — та же `db/name_synonyms.csv`, что у
//! «Поиска» (`search/synonyms.rs`); берутся только разговорные,
//! простонародные и народные формы: «старая церковная» там — обратная связь
//! («Иоанн → Иван»), это книжное написание, его не подменяем.
//!
//! «О» и «а» не различаются (аканье: «Сафон» — «Софон»). Копия правила — в
//! шиме стенда (`docNames`): правишь одно — правь другое.

use std::sync::OnceLock;

use crate::statement;
use crate::text::normalize_name;

const LINKS: &str = include_str!("../../../db/name_synonyms.csv");

/// С какой длины набранного предлагается документальное имя: на одну-две
/// буквы под формы подходит половина базы.
pub const DOC_FROM: usize = 3;
/// Не больше строк документальных имён на одно набранное.
pub const DOC_SHOWN: usize = 3;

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

/// Документальные имена для начала слова, набранного в поле ИОФ. Пусто,
/// если набрано меньше `DOC_FROM` букв или документальное имя само
/// начинается с набранного («Мар» — Мария и так в подсказке). Первыми —
/// форма, набранная целиком, дальше — короче; одно имя — одной строкой.
///
/// `known` — есть ли в словаре имя, начинающееся с набранного: тогда
/// «о» и «а» различаются. Иначе «Иван» через «Ивон» давал бы «Иону»; «Сафон»
/// в словаре не начинает ни одно имя — и находит «Софон».
pub fn for_prefix(typed: &str, female: Option<bool>, known: impl Fn(&str) -> bool) -> Vec<DocName> {
    let t = normalize_name(typed.trim());
    if t.chars().count() < DOC_FROM {
        return Vec::new();
    }
    let loose = !known(&t);
    let k = key(&t);
    let mut found: Vec<&Form> = forms().iter()
        .filter(|f| gender_ok(f, female) && !f.documental.starts_with(&t)
                    && (f.form.starts_with(&t) || (loose && f.key.starts_with(&k))))
        .collect();
    // Набранное — форма целиком («Аким»): только её имена, без длинных
    // («Акимфий» → «Иакинф»): подсказка шире набранного уводит не туда.
    let whole = |f: &&Form| f.form == t || (loose && f.key == k);
    if found.iter().any(whole) {
        found.retain(whole);
    }
    found.sort_by_key(|f| (f.form != t && f.key != k, f.form.chars().count(), f.form.clone()));
    pick(found, DOC_SHOWN)
}

/// Документальные имена для слова целиком — окну сверки имени; «о» и «а» —
/// как в `for_prefix`.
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
fn known_in(conn: &rusqlite::Connection, norm: &str) -> Result<bool, String> {
    let pattern = format!("{}%", norm.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
    conn.query_row(&statement("name_known")?, rusqlite::named_params! { ":prefix": pattern }, |r| r.get(0))
        .map_err(|e| e.to_string())
}

/// `for_prefix` со словарём прихода — подсказке поля ИОФ.
pub fn suggest(conn: &rusqlite::Connection, typed: &str, female: Option<bool>) -> Result<Vec<DocName>, String> {
    let t = normalize_name(typed.trim());
    if t.chars().count() < DOC_FROM {
        return Ok(Vec::new());
    }
    let known = known_in(conn, &t)?;
    Ok(for_prefix(typed, female, |_| known))
}

/// `for_word` со словарём прихода — окну сверки имени.
pub fn resolve(conn: &rusqlite::Connection, word: &str, female: Option<bool>) -> Result<Vec<DocName>, String> {
    let t = normalize_name(word.trim());
    if t.is_empty() {
        return Ok(Vec::new());
    }
    let known = known_in(conn, &t)?;
    Ok(for_word(word, female, |_| known))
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
    fn documental_first() {
        let fetis = for_prefix("Фетис", Some(false), known);
        assert_eq!(fetis.first().map(|d| d.name.as_str()), Some("Феоктист"), "Роман: на «Фетис» — Феоктист");
        assert_eq!(fetis[0].comment, "Фетис — простонародная форма");
        assert_eq!(names(&for_prefix("фет", Some(false), known)).first(), Some(&"Феоктист"), "с трёх букв");
        assert_eq!(names(&for_prefix("Сафон", Some(false), known)), vec!["Софоний"], "аканье: Сафон — Софон");
        assert_eq!(for_prefix("Сафон", Some(false), known)[0].comment, "Софон — разговорная форма");
        assert!(for_prefix("Фетис", Some(true), known).is_empty(), "женщине — не мужское");
        assert_eq!(names(&for_prefix("Аким", Some(false), known)), vec!["Иаким"], "Роман: и Аким; «Акимфий» — не набирали");
        assert!(names(&for_prefix("Аки", Some(false), known)).len() > 1, "начало слова — все подходящие");
        assert_eq!(names(&for_prefix("Ульяна", Some(true), known)), vec!["Юлиана", "Юлиания"], "два имени — две строки");
        assert!(for_prefix("Иоанн", Some(false), known).is_empty(), "старая церковная — книжное, не подменяем");
        assert!(for_prefix("Мар", Some(true), known).is_empty(), "Мария сама начинается с «Мар»");
        assert_eq!(names(&for_prefix("Марь", Some(true), known)).first(), Some(&"Мария"), "Марья — первой, полная форма");
        assert!(for_prefix("Фе", Some(false), known).is_empty(), "две буквы — рано");
        assert!(for_prefix("Иван", Some(false), known).is_empty(), "обычное имя — как было: «Ивон» (Иона) не по аканью");
        assert_eq!(names(&for_prefix("Ивон", Some(false), known)), vec!["Иона"], "набранное буква в букву — находит");
        assert!(for_prefix("ф", None, known).is_empty());
        assert!(for_prefix("Фетис", None, known).iter().all(|d| !d.female), "пол неизвестен — какие есть");
        assert!(for_prefix("Ап", Some(false), known).len() <= DOC_SHOWN);
        assert!(for_prefix("Апа", Some(false), known).len() <= DOC_SHOWN);
    }

    #[test]
    fn whole_word() {
        assert_eq!(names(&for_word("Фетис", Some(false), known)), vec!["Феоктист"]);
        assert_eq!(names(&for_word("Сафон", None, known)), vec!["Софоний"]);
        assert!(for_word("Фети", Some(false), known).is_empty(), "начало слова — не форма");
        assert!(for_word("Иоанн", Some(false), known).is_empty());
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
        let first = |t: &str, f: bool| suggest(&conn, t, Some(f)).unwrap().first().map(|d| d.name.clone());
        assert_eq!(first("Фетис", false).as_deref(), Some("Феоктист"));
        assert_eq!(first("Сафон", false).as_deref(), Some("Софоний"), "в словаре нет «сафон…» — по аканью");
        assert_eq!(first("Иван", false), None, "словарь знает «Иван» — «о» и «а» различаются");
        assert_eq!(resolve(&conn, "Сафон", Some(false)).unwrap().first().map(|d| d.name.as_str()), Some("Софоний"));
        assert!(suggest(&conn, "Фе", Some(false)).unwrap().is_empty());
    }
}
