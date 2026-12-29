//! Документы-списки с настраиваемыми колонками (схема 18, спека
//! 2026-12-09-dokumenty-spiski; Роман 09.12.2026: «Структуру необходимо
//! настраивать (указывать) перед началом индексации пользователем. Как бы
//! конструктор данных»).
//!
//! Дело-список — `arch_case` с `doc_kind = 'list'`; его колонки — JSON в
//! `arch_case.list_columns`; строка — `list_row` (один человек). Значения
//! колонок лежат в `list_row.vals` (id колонки → текст); человек из колонки
//! ФИО и возраст разобраны в отдельные поля строки — для поиска и выгрузки.
//! Записи метрик эти таблицы не трогают.
//!
//! ФИО в списках записано фамилией вперёд («Губарев Петр Сергеев»): разбор
//! переставляет фамилию в конец и зовёт обычный разбор ИОФ; два слова —
//! фамилия и имя (отметка «ИФ»), одно — только фамилия.

use std::collections::{BTreeMap, HashMap};

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::statement;

/// `arch_case.doc_kind` дела-списка.
pub const KIND_LIST: &str = "list";
/// Раздел вкладки «Список» — для дела вкладки и места скана (у метрик 1–3).
pub const SECTION: i64 = 4;

/// Виды колонок: известные (их понимает программа, у каждой — колонка
/// шаблона Familio для переписей) и свои (текст, число, да/нет).
pub const COLUMN_KINDS: &[&str] = &[
    "fio", "age", "sex", "estate", "occupation", "residence", "birthplace", "registry",
    "nationality", "language", "citizenship", "education", "kinship", "family_no",
    "confession", "note", "text", "number", "bool",
];

/// Виды, которых в деле может быть не больше одной колонки: из них
/// разбирается человек строки.
pub(crate) const SINGLE: &[&str] = &["fio", "age", "sex"];

/// Колонка дела-списка.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Column {
    /// Постоянный ключ колонки в `vals`: переименование и перестановка
    /// колонок набранное не теряют.
    pub id: String,
    pub kind: String,
    /// Название как в документе («Соц. положение»).
    pub title: String,
    /// Повторять значение из прошлой строки (поле после сохранения не
    /// очищается) — Роман 09.12.2026, значение «на всю страницу».
    #[serde(default)]
    pub repeat: bool,
}

/// Дело-список: колонки, наименование, год.
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct ListCase {
    pub is_list: bool,
    pub title: Option<String>,
    pub year: Option<i64>,
    pub columns: Vec<Column>,
    /// Село дела — НП строки, пока строк нет (п. 196).
    pub village: Option<String>,
    /// Губерния и уезд дела — в карточку нового пункта (п. 225).
    pub guberniya: Option<String>,
    pub uyezd: Option<String>,
}

fn e(err: rusqlite::Error) -> String {
    err.to_string()
}

fn nz(v: &Option<String>) -> Option<String> {
    v.as_deref().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string)
}

/// Колонки из JSON дела; пусто или испорчено — пустой перечень.
pub fn parse_columns(json: Option<&str>) -> Vec<Column> {
    json.and_then(|j| serde_json::from_str::<Vec<Column>>(j).ok()).unwrap_or_default()
}

/// Колонки дела для окна: испорченный JSON — ошибка, а не пустой перечень
/// (иначе «Готово» в окне «Колонки…» сохранило бы пустой поверх; ревьюер 09.12.2026).
fn columns_strict(json: Option<&str>) -> Result<Vec<Column>, String> {
    match json.map(str::trim).filter(|j| !j.is_empty()) {
        None => Ok(Vec::new()),
        Some(j) => serde_json::from_str(j).map_err(|e| format!("колонки дела испорчены ({e}) — пришлите файл прихода Роману")),
    }
}

/// Пункт переименовали или объединили (`old` → `new`): НП над строками и
/// колонки мест в значениях строк (схема 18; ревьюер 09.12.2026 — иначе
/// номер блока под новым названием начинался бы заново). Без транзакции.
pub fn rename_place(conn: &Connection, old: &str, new: &str) -> Result<(), String> {
    if old == new {
        return Ok(());
    }
    conn.execute(&statement("list_place_rename")?, rusqlite::named_params! { ":name": new, ":old_name": old }).map_err(e)?;
    let all: Vec<(i64, String, Option<String>)> = {
        let mut stmt = conn.prepare(&statement("list_rows_all")?).map_err(e)?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(e)?;
        rows.collect::<Result<_, _>>().map_err(e)?
    };
    for (id, vals, cols) in all {
        let mut v = parse_vals(&vals);
        let mut changed = false;
        for c in parse_columns(cols.as_deref()).iter().filter(|c| matches!(c.kind.as_str(), "residence" | "birthplace" | "registry")) {
            if let Some(x) = v.get_mut(&c.id).filter(|x| x.as_str() == old) {
                *x = new.to_string();
                changed = true;
            }
        }
        if changed {
            let json = serde_json::to_string(&v).map_err(|e| e.to_string())?;
            conn.execute(&statement("list_vals_set")?, rusqlite::named_params! { ":id": id, ":vals": json }).map_err(e)?;
        }
    }
    Ok(())
}

/// Дело-список по номеру. Дела нет — ошибка; дело-метрика — `is_list = false`.
pub fn case_get(conn: &Connection, arch: i64) -> Result<ListCase, String> {
    type Head = (Option<String>, Option<String>, Option<i64>, Option<String>, Option<String>, Option<String>, Option<String>);
    let row: Option<Head> = conn
        .query_row(&statement("list_case_get")?, rusqlite::named_params! { ":arch": arch },
                   |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?)))
        .optional().map_err(e)?;
    let (kind, title, year, columns, village, guberniya, uyezd) = row.ok_or_else(|| format!("Дела {arch} нет"))?;
    Ok(ListCase {
        is_list: kind.as_deref() == Some(KIND_LIST),
        title,
        year,
        columns: columns_strict(columns.as_deref())?,
        village: nz(&village),
        guberniya: nz(&guberniya),
        uyezd: nz(&uyezd),
    })
}

/// Проверка перечня колонок: известный вид, непустой и неповторяющийся id,
/// ФИО, возраст и пол — не больше одной колонки.
pub fn check_columns(columns: &[Column]) -> Result<(), String> {
    let mut ids = std::collections::HashSet::new();
    for c in columns {
        if !COLUMN_KINDS.contains(&c.kind.as_str()) {
            return Err(format!("Неизвестный вид колонки «{}»", c.kind));
        }
        if c.id.trim().is_empty() || !ids.insert(c.id.as_str()) {
            return Err(format!("У колонки «{}» нет своего ключа или он повторяется", c.title));
        }
    }
    for single in SINGLE {
        if columns.iter().filter(|c| c.kind == *single).count() > 1 {
            let title = columns.iter().find(|c| c.kind == *single).map(|c| c.title.as_str()).unwrap_or(single);
            return Err(format!("Колонка вида «{title}» может быть только одна"));
        }
    }
    Ok(())
}

/// Колонки, в которых у строк дела есть значения: убрать такую колонку
/// окно даёт только с вопросом.
pub fn columns_in_use(conn: &Connection, arch: i64) -> Result<Vec<String>, String> {
    let mut used = std::collections::BTreeSet::new();
    for row in rows(conn, arch)? {
        for (id, v) in row.vals {
            if !v.trim().is_empty() {
                used.insert(id);
            }
        }
    }
    Ok(used.into_iter().collect())
}

/// Сохранить колонки дела-списка. Убранные колонки со значениями остаются
/// в `vals` строк (их не видно и они не выгружаются), так что вернуть
/// колонку с тем же id — значит вернуть и набранное.
pub fn columns_set(conn: &Connection, arch: i64, columns: &[Column]) -> Result<(), String> {
    check_columns(columns)?;
    if !case_get(conn, arch)?.is_list {
        return Err("Колонки бывают только у дела-списка".into());
    }
    let json = serde_json::to_string(columns).map_err(|e| e.to_string())?;
    conn.execute(&statement("list_columns_set")?, rusqlite::named_params! { ":arch": arch, ":columns": json })
        .map_err(e)?;
    // Колонки ФИО, возраста или пола могли смениться — разбор строк заново.
    reparse(conn, arch)
}

/// Строк в каждом деле-списке.
pub fn counts(conn: &Connection) -> Result<HashMap<i64, i64>, String> {
    let mut stmt = conn.prepare(&statement("list_counts")?).map_err(e)?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))).map_err(e)?;
    rows.collect::<Result<HashMap<_, _>, _>>().map_err(e)
}

/// Строка списка, как её видит окно.
#[derive(Serialize, Debug, Clone, Default, PartialEq)]
pub struct Row {
    pub id: i64,
    pub place: Option<String>,
    pub block: Option<String>,
    pub no: Option<i64>,
    pub page: Option<String>,
    pub note: Option<String>,
    pub scan_file: Option<String>,
    pub vals: BTreeMap<String, String>,
    pub surname: Option<String>,
    pub first_name: Option<String>,
    pub patronymic: Option<String>,
    pub first_name_modern: Option<String>,
    pub patronymic_modern: Option<String>,
    pub gender: Option<String>,
    pub age_years: Option<i64>,
    pub age_months: Option<i64>,
    pub birth_year: Option<i64>,
}

/// Строки дела в порядке набора.
pub fn rows(conn: &Connection, arch: i64) -> Result<Vec<Row>, String> {
    let mut stmt = conn.prepare(&statement("list_rows")?).map_err(e)?;
    let out = stmt.query_map(rusqlite::named_params! { ":arch": arch }, read_row).map_err(e)?;
    out.collect::<Result<Vec<_>, _>>().map_err(e)
}

fn read_row(r: &rusqlite::Row) -> rusqlite::Result<Row> {
    let vals: String = r.get(7)?;
    Ok(Row {
        id: r.get(0)?, place: r.get(1)?, block: r.get(2)?, no: r.get(3)?, page: r.get(4)?,
        note: r.get(5)?, scan_file: r.get(6)?,
        vals: parse_vals(&vals),
        surname: r.get(8)?, first_name: r.get(9)?, patronymic: r.get(10)?,
        first_name_modern: r.get(11)?, patronymic_modern: r.get(12)?, gender: r.get(13)?,
        age_years: r.get(14)?, age_months: r.get(15)?, birth_year: r.get(16)?,
    })
}

/// Одна строка по номеру.
pub(crate) fn row_get(conn: &Connection, id: i64) -> Result<Option<Row>, String> {
    conn.query_row(&statement("list_row_get")?, rusqlite::named_params! { ":id": id }, read_row).optional().map_err(e)
}

/// Строка из окна.
#[derive(Deserialize, Debug, Clone, Default)]
pub struct RowInput {
    /// Нет — новая строка.
    pub id: Option<i64>,
    pub arch: i64,
    pub place: Option<String>,
    pub block: Option<String>,
    pub no: Option<i64>,
    pub page: Option<String>,
    pub note: Option<String>,
    /// Как у записи: поля нет — прежний файл остаётся; есть — пишется.
    #[serde(default, deserialize_with = "some_value")]
    pub scan_file: Option<Option<String>>,
    #[serde(default)]
    pub vals: BTreeMap<String, String>,
}

fn some_value<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

/// ИОФ из ФИО списка: фамилия первым словом — в конец. Второй ответ —
/// отметка «ИФ» (два слова — фамилия и имя). Одно слово — фамилия; разбор
/// тогда не нужен.
pub fn fio_to_iof(text: &str) -> Option<(String, bool)> {
    let words: Vec<&str> = text.split_whitespace().collect();
    match words.len() {
        0 | 1 => None,
        n => {
            let mut iof: Vec<&str> = words[1..].to_vec();
            iof.push(words[0]);
            Some((iof.join(" "), n == 2))
        }
    }
}

/// Пол из колонки «Пол»: «м», «муж.», «1» — мужской; «ж», «жен.», «2» —
/// женский; иное — не понят.
/// Значения строки из `list_row.vals` (п. 163, ревьюер 16.12.2026): разбор
/// как строк ронял строку целиком, если хоть одно значение — число или
/// «да/нет». Программа пишет только строки; прочее — на будущее и для
/// файлов, правленных руками: число и «да» — текстом («1» у «да»), «нет»
/// и пустое — без значения, вложенное — его JSON.
pub fn parse_vals(text: &str) -> BTreeMap<String, String> {
    let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(text) else {
        return BTreeMap::new();
    };
    map.into_iter().filter_map(|(k, v)| {
        let v = match v {
            serde_json::Value::String(s) => s,
            serde_json::Value::Number(n) => n.to_string(),
            serde_json::Value::Bool(true) => "1".to_string(),
            serde_json::Value::Bool(false) | serde_json::Value::Null => return None,
            other => other.to_string(),
        };
        Some((k, v))
    }).collect()
}

pub fn sex_of(text: &str) -> Option<&'static str> {
    let t = text.trim().to_lowercase();
    let t = t.trim_end_matches('.');
    match t {
        "м" | "муж" | "мужской" | "1" => Some("М"),
        "ж" | "жен" | "женский" | "2" => Some("Ж"),
        _ => None,
    }
}

/// Человек строки: что разобрано из колонок ФИО, возраста и пола.
#[derive(Debug, Default, PartialEq)]
struct Person {
    surname: Option<String>,
    first_name: Option<String>,
    patronymic: Option<String>,
    first_name_modern: Option<String>,
    patronymic_modern: Option<String>,
    gender: Option<String>,
    age_years: Option<i64>,
    age_months: Option<i64>,
    birth_year: Option<i64>,
}

fn person_of(conn: &Connection, columns: &[Column], vals: &BTreeMap<String, String>, year: Option<i64>)
    -> Result<Person, String>
{
    let val = |kind: &str| columns.iter().find(|c| c.kind == kind)
        .and_then(|c| vals.get(&c.id)).map(|v| v.trim()).filter(|v| !v.is_empty());
    let mut p = Person::default();
    if let Some(fio) = val("fio") {
        match fio_to_iof(fio) {
            None => p.surname = Some(fio.to_string()),
            Some((iof, two)) => {
                let parsed = crate::records::parse_iof_with(conn, &iof, two)?;
                p.surname = parsed.surname;
                p.first_name = parsed.first_name;
                p.patronymic = parsed.patronymic;
                p.first_name_modern = parsed.first_name_modern;
                p.patronymic_modern = parsed.patronymic_modern;
                p.gender = parsed.gender;
            }
        }
    }
    if let Some(sex) = val("sex").and_then(sex_of) {
        p.gender = Some(sex.to_string());
    }
    if let Some(age) = val("age").and_then(crate::age::parse_age) {
        p.age_years = age.years;
        p.age_months = age.months;
        p.birth_year = match (year, age.years) {
            (Some(y), Some(a)) => Some(y - a),
            _ => None,
        };
    }
    Ok(p)
}

/// Не название пункта, а отсылка («там же»), прочерк или адрес с запятой.
/// Копия — `notPlace` в `names.ts`.
fn not_place(name: &str) -> bool {
    let s = name.to_lowercase().replace('ё', "е").split_whitespace().collect::<Vec<_>>().join(" ");
    !s.chars().any(char::is_alphabetic) || s.contains(',')
        || ["там же", "то же", "тоже", "та же", "тот же"].contains(&s.trim_end_matches('.'))
}

/// Пункт — в справочник без подробностей. Не пункт (`not_place`) и «д. Горелое»
/// при известном «Горелое» не заводятся (агенты 24.12.2026).
fn place_add(conn: &Connection, name: &str) -> Result<(), String> {
    if not_place(name) {
        return Ok(());
    }
    let bare = crate::text::strip_place_type(name);
    let known = |n: &str| conn.query_row(&statement("place_find")?, rusqlite::named_params! { ":name_norm": crate::text::normalize(n) },
                                         |_| Ok(())).optional().map(|r| r.is_some()).map_err(e);
    if bare != name && !known(name)? && known(bare)? {
        return Ok(());
    }
    crate::records::place_id_for(conn, name).map(|_| ())
}

/// Пункт есть в справочнике — его написание; нет — заводится без
/// подробностей (`place_add`), они дописываются карточкой.
fn known_place(conn: &Connection, name: &str) -> Result<String, String> {
    place_add(conn, name)?;
    Ok(crate::records::place_spelling(conn, Some(name))?.unwrap_or_else(|| name.to_string()))
}

/// Отметка прихода: пункты прежних строк уже в справочнике.
pub const PLACES_DONE: &str = "list_places_done";

/// Пункты строк, набранных до п. 225, — в справочник: до того в списке новый
/// пункт не заводился. Один раз на приход (иначе вернулся бы пункт, который
/// человек сам убрал); сами строки не меняются. Без транзакции.
pub fn places_to_directory(conn: &Connection) -> Result<(), String> {
    let mut stmt = conn.prepare(&statement("list_rows_places")?).map_err(e)?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?)))
        .map_err(e)?.collect::<Result<Vec<_>, _>>().map_err(e)?;
    let mut seen = std::collections::HashSet::new();
    let mut names = Vec::new();
    for (place, vals, cols) in rows {
        let mut vals = parse_vals(&vals);
        let own = parse_columns(cols.as_deref()).into_iter().filter(|c| PLACE_KINDS.contains(&c.kind.as_str()))
            .filter_map(|c| vals.remove(&c.id)).collect::<Vec<_>>();
        for name in place.into_iter().chain(own) {
            let name = name.trim();
            if !crate::text::normalize(name).is_empty() && seen.insert(name.to_string()) {
                names.push(name.to_string());
            }
        }
    }
    // Сначала названия без типа: «д. Горелое» при «Горелое» — не второй пункт,
    // в каком бы порядке ни шли строки.
    names.sort_by_key(|n| crate::text::strip_place_type(n) != n.as_str());
    names.iter().try_for_each(|n| place_add(conn, n))
}

/// Сохранить строку. Возвращает её номер в базе.
pub fn row_save(conn: &Connection, input: &RowInput) -> Result<i64, String> {
    let case = case_get(conn, input.arch)?;
    if !case.is_list {
        return Err("Строку можно сохранить только в дело-список".into());
    }
    if let Some(id) = input.id {
        let arch: Option<i64> = conn.query_row(&statement("list_row_arch")?, rusqlite::named_params! { ":id": id },
                                               |r| r.get(0)).optional().map_err(e)?;
        if arch != Some(input.arch) {
            return Err("Строки нет в этом деле — возможно, её удалили".into());
        }
    }
    // Пустые значения не храним: «колонка с набранным» — только непустая.
    let mut vals: BTreeMap<String, String> = input.vals.iter()
        .filter(|(_, v)| !v.trim().is_empty())
        .map(|(k, v)| (k.clone(), v.trim().to_string()))
        .collect();
    // Пункты строки — в справочник, как у записи метрической книги: карточку
    // могли закрыть или не дождаться (Олег 23.12.2026, п. 225).
    let place = nz(&input.place).map(|p| known_place(conn, &p)).transpose()?;
    for c in case.columns.iter().filter(|c| PLACE_KINDS.contains(&c.kind.as_str())) {
        if let Some(v) = vals.get_mut(&c.id) {
            *v = known_place(conn, v)?;
        }
    }
    let p = person_of(conn, &case.columns, &vals, case.year)?;
    remember_values(conn, &case.columns, &vals)?;
    let json = serde_json::to_string(&vals).map_err(|e| e.to_string())?;
    let scan = input.scan_file.clone().flatten().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let params = rusqlite::named_params! {
        ":arch": input.arch, ":place": place, ":block": nz(&input.block), ":no": input.no,
        ":page": nz(&input.page), ":note": nz(&input.note), ":scan_file": scan, ":vals": json,
        ":surname": p.surname, ":first_name": p.first_name, ":patronymic": p.patronymic,
        ":first_name_modern": p.first_name_modern, ":patronymic_modern": p.patronymic_modern,
        ":gender": p.gender, ":age_years": p.age_years, ":age_months": p.age_months, ":birth_year": p.birth_year,
    };
    match input.id {
        None => {
            conn.execute(&statement("list_row_insert")?, params).map_err(e)?;
            Ok(conn.last_insert_rowid())
        }
        Some(id) => {
            let mut all: Vec<(&str, &dyn rusqlite::ToSql)> = params.to_vec();
            let keep = input.scan_file.is_none() as i64;
            all.push((":id", &id));
            all.push((":keep_scan", &keep));
            // :arch в запросе правки не участвует — убрать, иначе rusqlite
            // откажет «лишний параметр».
            all.retain(|(k, _)| *k != ":arch");
            conn.execute(&statement("list_row_update")?, all.as_slice()).map_err(e)?;
            Ok(id)
        }
    }
}

// ---------------------------------------------------------------------------
// Подсказки значений колонок (спринт И, 21.12.2026, Бэклог р. 1 п. 30, спека
// 2026-12-21-podskazki-v-spiske; Роман: «во всех полях кроме числовых …
// ранжировались по частоте … у мужчин только мужские варианты»).

/// Виды колонок с подсказкой значений; своя текстовая — по названию.
const VALUE_KINDS: [&str; 6] = ["estate", "occupation", "nationality", "language", "citizenship", "education"];

/// Ключ значений колонки: колонки с одним ключом во всех списках прихода
/// подсказывают друг другу. Своя текстовая — по названию (решение 2).
pub fn value_key(c: &Column) -> Option<String> {
    if VALUE_KINDS.contains(&c.kind.as_str()) {
        Some(c.kind.clone())
    } else if c.kind == "text" && !c.title.trim().is_empty() {
        Some(format!("text:{}", crate::text::normalize(&c.title)))
    } else {
        None
    }
}

/// Сохранение строки кладёт её значения в общий перечень `list:<ключ>`
/// (сверка приходов разносит его по всем приходам — решение 1).
pub fn remember_values(conn: &Connection, columns: &[Column], vals: &BTreeMap<String, String>) -> Result<(), String> {
    let mut kind_add = conn.prepare_cached(&statement("list_value_kind_add")?).map_err(e)?;
    let mut add = conn.prepare_cached(&statement("list_value_add")?).map_err(e)?;
    for c in columns {
        let (Some(key), Some(v)) = (value_key(c), vals.get(&c.id)) else { continue };
        let v = v.trim();
        if v.is_empty() {
            continue;
        }
        let kind = format!("list:{key}");
        kind_add.execute(rusqlite::named_params! { ":kind": kind, ":title": c.title.trim() }).map_err(e)?;
        add.execute(rusqlite::named_params! { ":kind": kind, ":value": v, ":value_norm": crate::text::normalize(v) })
            .map_err(e)?;
    }
    Ok(())
}

/// Значение для подсказки колонки списка: сколько раз набрано у мужчин, у
/// женщин и в строках без пола в этом приходе; `sex` — чьё оно, когда
/// частоты нет (звание метрик `rank_m`/`rank_f`).
#[derive(Serialize, Debug, Clone, PartialEq, Default)]
pub struct ValueHint {
    pub value: String,
    pub m: i64,
    pub f: i64,
    pub u: i64,
    pub sex: Option<String>,
}

/// Подходит ли значение к набранному: с начала или словом с начала
/// («кр» → «государственный крестьянин»). Ключи нормализованы.
fn value_matches(norm: &str, prefix: &str) -> bool {
    prefix.is_empty() || norm.starts_with(prefix) || norm.split([' ', '-']).any(|w| w.starts_with(prefix))
}

/// Кандидаты подсказки колонки `column` дела `arch`: значения этого ключа
/// во всех списках прихода со счётом по полу строки, потом общий перечень и
/// (у звания) звания метрик — без счёта. Одно значение — одна строка (по
/// нормализованному написанию; написание — самое частое).
pub fn value_hints(conn: &Connection, arch: i64, column: &str, prefix: &str) -> Result<Vec<ValueHint>, String> {
    let case = case_get(conn, arch)?;
    let Some(key) = case.columns.iter().find(|c| c.id == column).and_then(value_key) else { return Ok(Vec::new()) };
    let want = crate::text::normalize(prefix.trim());
    let mut by_norm: HashMap<String, (ValueHint, HashMap<String, i64>)> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    // Ключ — один раз на написание (normalize дорогой — грабля 19.11.2026).
    let mut norms: HashMap<String, String> = HashMap::new();
    let mut put = |value: &str, sex: Option<&str>, counted: bool, of: Option<&str>| {
        let norm = norms.entry(value.to_string()).or_insert_with(|| crate::text::normalize(value)).clone();
        if norm.is_empty() || !value_matches(&norm, &want) {
            return;
        }
        let slot = by_norm.entry(norm.clone()).or_insert_with(|| {
            order.push(norm.clone());
            (ValueHint { value: value.to_string(), ..Default::default() }, HashMap::new())
        });
        if counted {
            match sex {
                Some("М") => slot.0.m += 1,
                Some("Ж") => slot.0.f += 1,
                _ => slot.0.u += 1,
            }
            *slot.1.entry(value.to_string()).or_default() += 1;
        } else if slot.0.sex.is_none() && slot.0.m + slot.0.f + slot.0.u == 0 {
            slot.0.sex = of.map(str::to_string);
        }
    };
    {
        let mut st = conn.prepare(&statement("list_rows_values")?).map_err(e)?;
        let mut rows = st.query([]).map_err(e)?;
        let mut cols_of: HashMap<i64, Vec<String>> = HashMap::new();
        while let Some(r) = rows.next().map_err(e)? {
            let arch_id: i64 = r.get(0).map_err(e)?;
            if !cols_of.contains_key(&arch_id) {
                let json: Option<String> = r.get(3).map_err(e)?;
                let ids = parse_columns(json.as_deref()).into_iter()
                    .filter(|c| value_key(c).as_deref() == Some(key.as_str()))
                    .map(|c| c.id).collect();
                cols_of.insert(arch_id, ids);
            }
            let ids = &cols_of[&arch_id];
            if ids.is_empty() {
                continue;
            }
            let vals: Option<String> = r.get(1).map_err(e)?;
            let gender: Option<String> = r.get(2).map_err(e)?;
            let vals = parse_vals(vals.as_deref().unwrap_or("{}"));
            for id in ids {
                if let Some(v) = vals.get(id).map(|v| v.trim()).filter(|v| !v.is_empty()) {
                    put(v, gender.as_deref(), true, None);
                }
            }
        }
    }
    let mut extra = |kind: &str, of: Option<&str>| -> Result<(), String> {
        let mut st = conn.prepare_cached(&statement("list_value_lookup")?).map_err(e)?;
        let vals: Vec<String> = st.query_map(rusqlite::named_params! { ":kind": kind }, |r| r.get(0)).map_err(e)?
            .collect::<Result<_, _>>().map_err(e)?;
        for v in vals {
            put(&v, None, false, of);
        }
        Ok(())
    };
    extra(&format!("list:{key}"), None)?;
    if key == "estate" {
        extra("rank_m", Some("М"))?;
        extra("rank_f", Some("Ж"))?;
    }
    Ok(order.into_iter().map(|n| {
        let (mut h, spellings) = by_norm.remove(&n).unwrap();
        // Самое частое написание; при равенстве — то, что было раньше.
        let mut best = (h.value.clone(), spellings.get(&h.value).copied().unwrap_or(0));
        for (v, n) in spellings {
            if n > best.1 {
                best = (v, n);
            }
        }
        h.value = best.0;
        h
    }).collect())
}

/// Фамилии строк списков прихода с началом `prefix` и числом строк (п. 205,
/// Роман 21.12.2026: «в рамках одного прихода фамилии из мк и списков должны
/// подсказываться»). Пол известен — фамилия в форме этого пола (Роман
/// 21.12.2026: «Мужчине должен подсказываться мужской вариант»): «Аверина»
/// мужчине — «Аверин», «Аверин» женщине — «Аверина».
pub fn surname_counts(conn: &Connection, prefix: &str, gender: Option<&str>) -> Result<Vec<(String, i64)>, String> {
    let want = crate::text::normalize(prefix.trim());
    // Сначала дешёвый отбор по первой букве (в обоих регистрах), потом ключ.
    let first: String = want.chars().next().map(|c| {
        let up: String = c.to_uppercase().collect();
        let e = if c == 'е' { "ёЁ" } else { "" };
        format!("{c}{up}{e}")
    }).unwrap_or_default();
    let mut st = conn.prepare_cached(&statement("list_surname_counts")?).map_err(e)?;
    let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, i64>(2)?)))
        .map_err(e)?;
    let mut out: Vec<(String, i64)> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for row in rows {
        let (surname, _sex, n) = row.map_err(e)?;
        if !first.is_empty() && !surname.chars().next().is_some_and(|c| first.contains(c)) {
            continue;
        }
        let surname = match gender {
            Some("М") => crate::records::masculine_surname(&surname),
            Some("Ж") => crate::wife_surnames::feminine(&surname),
            _ => surname,
        };
        let norm = crate::text::normalize(&surname);
        if !norm.starts_with(&want) {
            continue;
        }
        match at.get(&norm) {
            Some(&i) => out[i].1 += n,
            None => {
                at.insert(norm, out.len());
                out.push((surname, n));
            }
        }
    }
    Ok(out)
}

/// Разобрать человека всех строк дела заново (сменились колонки).
pub(crate) fn reparse(conn: &Connection, arch: i64) -> Result<(), String> {
    for row in rows(conn, arch)? {
        row_save(conn, &RowInput {
            id: Some(row.id), arch, place: row.place, block: row.block, no: row.no, page: row.page,
            note: row.note, scan_file: None, vals: row.vals,
        })?;
    }
    Ok(())
}

/// Удалить строку. false — её уже нет. Память слияния остаётся без номера
/// («у вас удалено, у помощника есть»), строки сверки о ней — сделаны.
pub fn row_delete(conn: &Connection, id: i64) -> Result<bool, String> {
    let tx = conn.unchecked_transaction().map_err(e)?;
    tx.execute(&statement("list_row_delete_origin")?, rusqlite::named_params! { ":id": id }).map_err(e)?;
    tx.execute(&statement("list_row_delete_review")?, rusqlite::named_params! { ":id": id }).map_err(e)?;
    let gone = tx.execute(&statement("list_row_delete")?, rusqlite::named_params! { ":id": id }).map_err(e)? > 0;
    tx.commit().map_err(e)?;
    Ok(gone)
}

/// Номер новой строки — номер последней набранной строки + 1 (п. 133:
/// «Блока» нет, новая часть документа начинается с номера, набранного руками).
pub fn next_no(conn: &Connection, arch: i64) -> Result<i64, String> {
    conn.query_row(&statement("list_next_no")?, rusqlite::named_params! { ":arch": arch }, |r| r.get(0)).map_err(e)
}

/// Порядок показа и выгрузки — место в документе: страница («5» < «5об» <
/// «6», как в метрических книгах), внутри страницы — номер строки, без
/// номера — после, дальше — порядок ввода (Роман 17.12.2026, п. 174: внутри
/// страницы шёл порядок ввода, и «по книге» выглядело как «по вводу»). Номер
/// — только внутри страницы: на весь документ порядок «номер» перемешал бы
/// части с номерами от 1 (п. 133).
pub fn book_sorted(mut rows: Vec<Row>) -> Vec<Row> {
    rows.sort_by_cached_key(|r| (crate::book_order::page_key(r.page.as_deref()), r.no.is_none(), r.no, r.id));
    rows
}

/// Пустой шаблон листа «Список» (db/tools/make_list_template.py).
pub const LIST_TEMPLATE: &[u8] = include_bytes!("../../../db/export/list_template.xlsx");

/// Выгрузка дела-списка в Excel: колонки — как в документе; перед ними НП,
/// номер и страница, после — комментарий (прежний блок строки — в нём,
/// п. 133) и файл скана.
pub fn excel_bytes(conn: &Connection, arch: i64) -> Result<Vec<u8>, String> {
    let case = case_get(conn, arch)?;
    if !case.is_list {
        return Err("Это дело — не список".into());
    }
    let mut head: Vec<Option<String>> = ["НП", "№", "Стр."].iter().map(|s| Some(s.to_string())).collect();
    head.extend(case.columns.iter().map(|c| Some(c.title.clone())));
    head.push(Some("Комментарий".into()));
    head.push(Some("Скан".into()));
    let mut out = vec![head];
    for r in book_sorted(rows(conn, arch)?) {
        let mut line = vec![r.place.clone(), r.no.map(|n| n.to_string()), r.page.clone()];
        for c in &case.columns {
            let v = r.vals.get(&c.id).cloned();
            line.push(if c.kind == "bool" { v.filter(|v| v == "1").map(|_| "да".to_string()) } else { v });
        }
        let block = r.block.as_deref().map(str::trim).filter(|b| !b.is_empty()).map(|b| format!("Блок: {b}"));
        let note = [block, r.note.clone().filter(|n| !n.trim().is_empty())].into_iter().flatten().collect::<Vec<_>>().join("; ");
        line.push(Some(note).filter(|n| !n.is_empty()));
        line.push(r.scan_file.clone());
        out.push(line);
    }
    // Номер (колонка B) и числовые колонки — числами.
    let mut numeric = vec![2u32];
    for (i, c) in case.columns.iter().enumerate() {
        if matches!(c.kind.as_str(), "number" | "family_no") {
            numeric.push(4 + i as u32);
        }
    }
    let numeric: Vec<u32> = numeric.into_iter().filter(|col| {
        out.iter().skip(1).all(|row| row.get(*col as usize - 1).cloned().flatten()
            .is_none_or(|v| v.parse::<f64>().is_ok()))
    }).collect();
    crate::xlsx::fill_template(LIST_TEMPLATE, &[crate::xlsx::SheetRows { sheet: "Список".into(), first_row: 1, rows: out }],
                               &[], &[("Список", numeric)])
}

/// Шаблон Familio для переписей и списков (ver.2026-10c, прислал Роман
/// 09.12.2026: «можно» держать в репозитории): листы about, location,
/// PEREPIS. Ячейки согласия в образце пустые.
pub const PEREPIS_TEMPLATE: &[u8] = include_bytes!("../../../db/export/perepis_template.xlsx");

/// Карточка «Для Familio» списка — строки листа about шаблона переписей.
/// У него своя раскладка: подпись в A:B, ввод — в колонке D (D4–D9),
/// согласие — D29–D31 (именованное `CONSENT_OK`), а не B, как у метрик
/// (проверяющий 21.12.2026: согласие в B файл не открывало).
#[derive(Deserialize, Debug, Default)]
pub struct ListAbout {
    pub title: String,
    pub description: String,
    pub author: String,
    pub profile: String,
    pub telegram: String,
    /// Три флажка согласия с документами Familio — ставит человек.
    #[serde(default)]
    pub consent: bool,
}

/// Итог выгрузки списка: строк, пунктов, своих колонок справа.
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct ListExported {
    pub rows: usize,
    pub places: usize,
    pub extra: usize,
}

/// Колонка листа PEREPIS для вида колонки списка (спека
/// 2026-12-21-vygruzka-spiska-v-familio). ФИО, возраст и пол — из разбора
/// строки; свои колонки и вероисповедание — новыми колонками справа.
fn perepis_col(kind: &str) -> Option<u32> {
    Some(match kind {
        "family_no" => 10,   // J
        "estate" => 12,      // L
        "kinship" => 13,     // M
        "birthplace" => 23,  // W
        "registry" => 24,    // X
        "residence" => 25,   // Y
        "nationality" => 26, // Z
        "language" => 27,    // AA
        "citizenship" => 28, // AB
        "education" => 29,   // AC
        "occupation" => 33,  // AG
        "confession" => 38,  // AL «Был у исповеди и святого причастия» — флажок, «да»
        "note" => 39,        // AM
        _ => return None,
    })
}

/// Ячейки согласия шаблона переписей — их читает `CONSENT_OK`.
pub const PEREPIS_CONSENT: [&str; 3] = ["D29", "D30", "D31"];

/// Последняя колонка шаблона — AN «Комментарий наборщика»; свои — с AO.
const PEREPIS_LAST: u32 = 40;
pub(crate) const PLACE_KINDS: &[&str] = &["residence", "birthplace", "registry"];
/// Флажки списка — «1» в базе, «да» в файле.
const CHECK_KINDS: &[&str] = &["bool", "confession"];

/// «Костромская» → «Костромская губерния», как лист location у метрик.
fn with_word(v: Option<&str>, word: &str) -> Option<String> {
    let v = v.map(str::trim).filter(|v| !v.is_empty())?;
    Some(if v.contains(' ') { v.to_string() } else { format!("{v} {word}") })
}

/// Конец строки в `n` знаков — как RIGHT() формул шаблона.
fn right(s: &str, n: usize) -> String {
    let c: Vec<char> = s.chars().collect();
    c[c.len().saturating_sub(n)..].iter().collect()
}

/// Чистое название пункта: без комментария тёзки и приставки типа.
fn clean_place(name: &str, comment: &str) -> String {
    crate::text::strip_place_type(crate::text::place_clean(name, comment)).trim().to_string()
}

/// Пункты списка для выгрузки: строки листа location и чистое название
/// каждого набранного написания (для H, W, X, Y — то же, что в location).
struct PerepisPlaces {
    rows: Vec<Vec<Option<String>>>,
    clean: HashMap<String, String>,
}

impl PerepisPlaces {
    /// Чистое название набранного: по карточке (без пометки тёзки), иначе —
    /// без приставки типа.
    fn clean(&self, typed: &str) -> Option<String> {
        let t = typed.trim();
        if t.is_empty() {
            return None;
        }
        Some(self.clean.get(t).cloned().unwrap_or_else(|| clean_place(t, "")))
    }
}

/// Строки листа location: пункты списка по карточке (лучшая строка по
/// названию), без карточки — одно название. Карточка главнее голого
/// названия: «д. Горелое» без карточки не вытесняет «Горелое» с карточкой
/// (ревьюер 21.12.2026). Ключ — один раз на написание.
fn perepis_places(conn: &Connection, names: &[String]) -> Result<PerepisPlaces, String> {
    let mut order: Vec<(String, String)> = Vec::new();
    let mut typed_seen = std::collections::HashSet::new();
    let mut keys_seen = std::collections::HashSet::new();
    for n in names {
        let n = n.trim();
        if n.is_empty() || !typed_seen.insert(n.to_string()) {
            continue;
        }
        let key = crate::text::normalize(n);
        if !key.is_empty() {
            keys_seen.insert(key.clone());
            order.push((key, n.to_string()));
        }
    }
    let norms = serde_json::to_string(&keys_seen.iter().collect::<Vec<_>>()).map_err(|e| e.to_string())?;
    type Card = (String, Option<String>, Option<String>, Option<String>, Option<String>, Option<String>,
                 Option<String>, Option<String>, Option<String>, Option<i64>);
    let mut cards: HashMap<String, Card> = HashMap::new();
    let mut st = conn.prepare(&statement("perepis_places")?).map_err(e)?;
    let found = st.query_map(rusqlite::named_params! { ":norms": norms }, |r| Ok((
        r.get::<_, String>(0)?,
        (r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?, r.get(9)?, r.get(10)?),
    ))).map_err(e)?;
    for f in found {
        let (k, card) = f.map_err(e)?;
        cards.insert(k, card);
    }
    let mut clean: HashMap<String, String> = HashMap::new();
    let mut lines: Vec<(bool, Vec<Option<String>>)> = Vec::new();
    let mut done_keys = std::collections::HashSet::new();
    for (key, typed) in &order {
        let card = cards.get(key);
        let c = match card {
            Some((name, comment, ..)) => clean_place(name, comment.as_deref().unwrap_or("")),
            None => clean_place(typed, ""),
        };
        clean.insert(typed.clone(), c.clone());
        if !done_keys.insert(key.clone()) {
            continue;
        }
        lines.push(match card {
            Some((_, _, ty, gub, uy, vol, short, full, url, _)) => {
                let url = url.as_deref().map(str::trim).filter(|u| !u.is_empty()).map(str::to_string);
                (true, vec![Some(c.clone()), ty.clone(), with_word(gub.as_deref(), "губерния"),
                            with_word(uy.as_deref(), "уезд"), with_word(vol.as_deref(), "волость"), None,
                            nz(short).or(Some(c.clone())), nz(full).or(Some(c)),
                            url.clone(), url.as_deref().map(|u| right(u, 36)), url.as_deref().map(|u| right(u, 49))])
            }
            None => (false, vec![Some(c)]),
        });
    }
    // Голое название, которое уже есть с карточкой или раньше, — лишнее;
    // карточки разных тёзок остаются все.
    let carded: std::collections::HashSet<Option<String>> = lines.iter().filter(|(c, _)| *c).map(|(_, l)| l[0].clone()).collect();
    let mut plain_seen = std::collections::HashSet::new();
    let rows = lines.into_iter()
        .filter(|(c, l)| *c || (!carded.contains(&l[0]) && plain_seen.insert(l[0].clone())))
        .map(|(_, l)| l).collect();
    Ok(PerepisPlaces { rows, clean })
}

/// Файл Familio для дела-списка: лист PEREPIS (строки по книге), location,
/// about с согласием. Свои колонки — новыми колонками справа (Роман
/// 21.12.2026). Отдельно от команды — её проверяет тест крейта.
pub fn familio_bytes(conn: &Connection, arch: i64, about: &ListAbout) -> Result<(Vec<u8>, ListExported), String> {
    if !about.consent {
        return Err("нет согласия с документами Familio: отметьте три флажка — \
                    без них шаблон Familio не заполняется и файл не примут".into());
    }
    let case = case_get(conn, arch)?;
    if !case.is_list {
        return Err("Это дело — не список".into());
    }
    let row = crate::cases::list(conn)?.into_iter().find(|r| r.case.id == arch).ok_or_else(|| format!("Дела {arch} нет"))?;
    let reqs = &row.case;

    // Колонки: первая колонка вида — в колонку шаблона, остальное — справа.
    let mut placed: HashMap<u32, &Column> = HashMap::new();
    let mut extra: Vec<&Column> = Vec::new();
    for c in &case.columns {
        if matches!(c.kind.as_str(), "fio" | "age" | "sex") {
            continue;
        }
        match perepis_col(&c.kind) {
            Some(col) if !placed.contains_key(&col) => { placed.insert(col, c); }
            _ => extra.push(c),
        }
    }
    let family = case.columns.iter().find(|c| c.kind == "family_no").map(|c| c.id.clone());

    let rows = book_sorted(rows(conn, arch)?);
    // Сначала — все пункты списка: чистое название в строках то же, что на location.
    let place_cols: Vec<&String> = case.columns.iter().filter(|c| PLACE_KINDS.contains(&c.kind.as_str())).map(|c| &c.id).collect();
    let mut names: Vec<String> = reqs.village.iter().cloned().collect();
    for r in &rows {
        names.extend(r.place.iter().cloned());
        names.extend(place_cols.iter().filter_map(|id| r.vals.get(*id).cloned()));
    }
    let places = perepis_places(conn, &names)?;
    let village = reqs.village.as_deref().and_then(|v| places.clean(v));
    let mut in_family: HashMap<String, i64> = HashMap::new();
    let mut out = Vec::with_capacity(rows.len());
    for (i, r) in rows.iter().enumerate() {
        let mut line: Vec<Option<String>> = vec![None; (PEREPIS_LAST as usize) + extra.len()];
        let mut put = |col: u32, v: Option<String>| {
            if let Some(v) = v.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) {
                line[col as usize - 1] = Some(v);
            }
        };
        put(1, Some((i + 1).to_string()));
        put(2, reqs.archive.clone());
        put(3, reqs.fond.clone());
        put(4, reqs.opis.clone());
        put(5, reqs.delo.clone());
        put(6, r.page.clone());
        put(7, Some(row.shown.clone()));
        put(8, r.place.as_deref().and_then(|p| places.clean(p)).or_else(|| village.clone()));
        put(9, case.year.map(|y| y.to_string()));
        if let Some(f) = family.as_ref().and_then(|id| r.vals.get(id)).map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) {
            let n = in_family.entry(f).or_insert(0);
            *n += 1;
            put(11, Some(n.to_string()));
        }
        for (col, c) in &placed {
            let v = r.vals.get(&c.id).cloned();
            let v = if PLACE_KINDS.contains(&c.kind.as_str()) { v.and_then(|v| places.clean(&v)) }
                    else if CHECK_KINDS.contains(&c.kind.as_str()) { v.filter(|v| v == "1").map(|_| "да".to_string()) }
                    else { v };
            put(*col, v);
        }
        // Имя и отчество — современные, как в основных полях Familio у метрик;
        // написание книги — в авторском комментарии.
        let modern = |m: &Option<String>, b: &Option<String>| nz(m).or_else(|| nz(b)).filter(|v| v != "***");
        put(15, nz(&r.surname));
        put(16, modern(&r.first_name_modern, &r.first_name));
        put(17, modern(&r.patronymic_modern, &r.patronymic));
        put(19, match r.gender.as_deref() { Some("М") => Some("муж".into()), Some("Ж") => Some("жен".into()), _ => None });
        put(20, r.age_years.map(|v| v.to_string()));
        put(21, r.age_months.map(|v| v.to_string()));
        put(22, r.birth_year.map(|v| v.to_string()));
        let mut comment: Vec<String> = Vec::new();
        if let Some(n) = nz(&r.note) { comment.push(n); }
        if let Some(b) = nz(&r.block) { comment.push(format!("Блок: {b}")); }
        let differs = |m: &Option<String>, b: &Option<String>| match (nz(m), nz(b)) {
            (Some(m), Some(b)) if m != b && b != "***" => Some(b),
            _ => None,
        };
        if let Some(b) = differs(&r.first_name_modern, &r.first_name) { comment.push(format!("Имя в документе: {b}")); }
        if let Some(b) = differs(&r.patronymic_modern, &r.patronymic) { comment.push(format!("Отчество в документе: {b}")); }
        put(40, Some(comment.join("; ")));
        for (j, c) in extra.iter().enumerate() {
            let v = r.vals.get(&c.id).cloned();
            let v = if CHECK_KINDS.contains(&c.kind.as_str()) { v.filter(|v| v == "1").map(|_| "да".to_string()) }
                    else if PLACE_KINDS.contains(&c.kind.as_str()) { v.and_then(|v| places.clean(&v)) }
                    else { v };
            put(PEREPIS_LAST + 1 + j as u32, v);
        }
        out.push(line);
    }
    let counts = ListExported { rows: out.len(), places: places.rows.len(), extra: extra.len() };

    let cell = |sheet: &str, cell: String, value: &str| crate::xlsx::CellValue {
        sheet: sheet.into(), cell, value: value.trim().to_string(),
    };
    let years = case.year.map(|y| y.to_string()).unwrap_or_default();
    let description = if about.description.trim().is_empty() { &about.title } else { &about.description };
    // Пустое поле стирает пример образца (чужой автор, профиль, годы).
    let mut cells = vec![
        cell("about", "D4".into(), &about.title), cell("about", "D5".into(), description),
        cell("about", "E5".into(), &years), cell("about", "F5".into(), &years),
        cell("about", "D6".into(), &years), cell("about", "D7".into(), &about.author),
        cell("about", "D8".into(), &about.profile), cell("about", "D9".into(), &about.telegram),
    ];
    cells.extend(PEREPIS_CONSENT.iter().map(|c| cell("about", c.to_string(), crate::export::CONSENT_YES)));
    // Названия своих колонок — во второй строке шапки, как у колонок шаблона.
    for (j, c) in extra.iter().enumerate() {
        cells.push(cell("PEREPIS", format!("{}2", crate::xlsx::col_letters(PEREPIS_LAST + 1 + j as u32)), &c.title));
    }
    // Как у метрик: чистое число — числом в любой колонке (фонд, опись,
    // дело, лист — в образце числа; проверяющий 21.12.2026).
    let numeric = crate::export::all_columns();
    let bytes = crate::xlsx::fill_template(PEREPIS_TEMPLATE, &[
        crate::xlsx::SheetRows { sheet: "location".into(), first_row: 3, rows: places.rows },
        crate::xlsx::SheetRows { sheet: "PEREPIS".into(), first_row: 5, rows: out },
    ], &cells, &[("PEREPIS", numeric), ("location", Vec::new())])?;
    Ok((bytes, counts))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!("../../../db/schema.sql")).unwrap();
        conn
    }

    fn col(id: &str, kind: &str, title: &str) -> Column {
        Column { id: id.into(), kind: kind.into(), title: title.into(), repeat: false }
    }

    fn list_case(conn: &Connection, year: Option<i64>) -> i64 {
        let c = crate::cases::ArchCase {
            village: Some("Горелое".into()), doc_kind: Some(KIND_LIST.into()),
            list_title: Some("Список избирателей".into()), list_year: year, ..Default::default()
        };
        crate::cases::save(conn, &c, false).unwrap().id
    }

    fn vals(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn fio_surname_first() {
        assert_eq!(fio_to_iof("Губарев Петр Сергеевич"), Some(("Петр Сергеевич Губарев".into(), false)));
        assert_eq!(fio_to_iof("Губарев Петр"), Some(("Петр Губарев".into(), true)));
        assert_eq!(fio_to_iof("Губарев"), None);
        assert_eq!(fio_to_iof("  "), None);
    }

    /// Поле ФИО списка (этап 2б): подсказка — «фамилия первой», люди списков
    /// тоже; по имени первым словом не находится.
    #[test]
    fn people_for_fio_field() {
        use crate::records::{fio_order, fio_prefix_matches, list_people};
        assert_eq!(fio_order("Петр Сергеевич Губарев"), "Губарев Петр Сергеевич");
        assert_eq!(fio_order("Петр Губарев"), "Губарев Петр");
        assert_eq!(fio_order("Губарев"), "Губарев");
        assert!(fio_prefix_matches("Петр Сергеевич Губарев", &crate::text::normalize("губарев пе")));
        assert!(fio_prefix_matches("Петр Сергеевич Губарёв", &crate::text::normalize("Губарев  Петр")));
        assert!(!fio_prefix_matches("Петр Сергеевич Губарев", &crate::text::normalize("петр")));
        let conn = base();
        let arch = list_case(&conn, Some(1917));
        columns_set(&conn, arch, &[col("f", "fio", "ФИО"), col("s", "sex", "Пол")]).unwrap();
        for _ in 0..2 {
            row_save(&conn, &RowInput { arch, place: Some("Горелое".into()),
                                        vals: vals(&[("f", "Лапин Иван"), ("s", "м")]), ..Default::default() }).unwrap();
        }
        row_save(&conn, &RowInput { arch, place: Some("Горелое".into()), vals: vals(&[("f", "Лапина")]), ..Default::default() }).unwrap();
        let found = list_people(&conn, "лапин ив").unwrap();
        assert_eq!(found, vec![("Иван Лапин".to_string(), Some("Горелое".to_string()), Some("М".to_string()), 2, true)]);
        assert!(list_people(&conn, "иван").unwrap().is_empty(), "имя первым словом — не фамилия");
        assert_eq!(list_people(&conn, "лап").unwrap().len(), 2, "и строка из одной фамилии");
        // Отбор по первой букве — в запросе (п. 165): чужие фамилии до Rust
        // не доходят, «Ёлкин» находится и по «е», и по «Ё».
        row_save(&conn, &RowInput { arch, vals: vals(&[("f", "Ёлкин Петр")]), ..Default::default() }).unwrap();
        assert_eq!(crate::records::list_firsts(" лап"), Some("Лл".to_string()));
        assert_eq!(crate::records::list_firsts(""), None);
        let mut st = conn.prepare(&crate::statement("list_people_suggest").unwrap()).unwrap();
        let mut picked = |firsts: Option<String>| -> Vec<String> {
            st.query_map(rusqlite::named_params! { ":firsts": firsts }, |r| r.get::<_, String>(0)).unwrap().map(|r| r.unwrap()).collect()
        };
        assert_eq!(picked(crate::records::list_firsts("ел")), vec!["Ёлкин"]);
        assert_eq!(picked(crate::records::list_firsts("л")).len(), 2, "только «Лапин» и «Лапина»");
        assert_eq!(picked(None).len(), 3);
        drop(st);
        assert_eq!(list_people(&conn, "ёлкин п").unwrap().len(), 1);
        // Маска «Лапин ***» (Роман 18.12.2026, п. 195): строки списков —
        // Лапины с именем (строка из одной фамилии маске не подходит — как
        // в `person_suggest_mask`); «Лапин И***» — только на «И».
        let masked = |typed: &str| {
            let m = crate::lists::fio_to_iof(typed).and_then(|(iof, _)| crate::records::person_mask(&iof));
            crate::records::list_people_by(&conn, typed, m.as_ref()).unwrap().len()
        };
        assert_eq!(masked("Лапин ***"), 1);
        assert_eq!(masked("Лапин И***"), 1);
        assert_eq!(masked("Лапин П***"), 0);
        assert_eq!(masked("Ёлкин ***"), 1);
        row_save(&conn, &RowInput { arch, vals: vals(&[("f", "Лапина Анна ***")]), ..Default::default() }).unwrap();
        assert_eq!(masked("Лапин ***"), 2, "и после «***» на месте отчества");
        // Фамилия из строк списков — «была в приходе» (п. 194: подсказка
        // давала Лапина из списка, а отметка говорила «не было»).
        // Словаря отчеств в пробной базе нет — ИОФ без отчества.
        let new_of = |t: &str| crate::records::parse_iof_marked(&conn, t, false).unwrap().surname_new;
        assert!(crate::records::parse_iof_in(&conn, "Петр Лапин").unwrap().surname_new,
                "разбор импорта строки списков не читает (ревьюер 18.12.2026)");
        assert!(!new_of("Петр Лапин"));
        assert!(!new_of("Мария Лапина"), "и в другой форме");
        assert!(!new_of("Петр Елкин"), "«Ёлкин» строки — «е» набранного");
        assert!(new_of("Петр Лопин"));
        assert!(crate::records::like_match("аверина", "аверин%"));
        assert!(crate::records::like_match("федор", "ф%д%р"));
        assert!(!crate::records::like_match("федот", "ф%д%р"));
        assert!(crate::records::like_match("100%", "100\\%"));
        assert!(!crate::records::like_match("1000", "100\\%"));

        // Блок person_suggest_fio (ревьюер 16.12.2026): частые Иваны и
        // Ивановичи не вытесняют Иванова — фамилия отбирается до LIMIT.
        for (i, iof) in ["Иван Петров Сидоров", "Петр Иванов Сидоров", "Иван Иванов", "Иван"].iter().enumerate() {
            conn.execute("INSERT INTO person_index (iof, iof_norm, place, rank, gender, uses) VALUES (?1, ?2, 'Горелое', '', 'М', ?3)",
                         rusqlite::params![iof, crate::text::normalize(iof), 100 + i as i64]).unwrap();
        }
        for (iof, ns) in [("Петр Сергеев Иванов", 0), ("Ивана Иванов", 1), ("Петр Сергеевич Иванова", 0)] {
            conn.execute("INSERT INTO person_index (iof, iof_norm, place, rank, gender, uses, name_surname) VALUES (?1, ?2, 'Горелое', '', NULL, 1, ?3)",
                         rusqlite::params![iof, crate::text::normalize(iof), ns]).unwrap();
        }
        let fio = |sur: &str, name: Option<&str>| -> Vec<String> {
            let sql = crate::statement("person_suggest_fio").unwrap();
            let mut st = conn.prepare(&sql).unwrap();
            st.query_map(rusqlite::named_params! { ":sur": sur, ":name": name, ":limit": 10, ":gender": Option::<String>::None, ":place": Option::<String>::None },
                         |r| r.get::<_, String>(0)).unwrap().map(|r| r.unwrap()).collect()
        };
        let mut got = fio("иван%", None);
        got.sort();
        assert_eq!(got, vec!["Ивана Иванов", "Петр Сергеев Иванов", "Петр Сергеевич Иванова"], "по фамилии, «ИФ» — с отметкой, без шума из имён и отчеств");
        assert_eq!(fio("иванов", Some("пе%")), vec!["Петр Сергеев Иванов"], "фамилия целиком и начало имени");
    }

    /// Спринт И (Роман 21.12.2026): значения колонки — со счётом по полу
    /// строки, своя колонка — по названию в любом списке прихода, общий
    /// перечень и звания метрик — без счёта.
    #[test]
    fn value_hints_by_sex_and_title() {
        let conn = base();
        conn.execute_batch("INSERT INTO lookup (kind, value, value_norm) VALUES ('rank_f', 'солдатка', 'солдатка'),
                                                                              ('rank_m', 'солдат', 'солдат')").unwrap();
        let a = list_case(&conn, Some(1917));
        columns_set(&conn, a, &[col("s", "sex", "Пол"), col("e", "estate", "Сословие"), col("t", "text", "Уезд приписки")]).unwrap();
        let b = list_case(&conn, Some(1918));
        columns_set(&conn, b, &[col("x", "text", "уезд  приписки"), col("o", "occupation", "Занятие")]).unwrap();
        let row = |arch: i64, v: &[(&str, &str)]| {
            row_save(&conn, &RowInput { arch, vals: vals(v), ..Default::default() }).unwrap();
        };
        row(a, &[("s", "м"), ("e", "крестьянин"), ("t", "Тестовский")]);
        row(a, &[("s", "м"), ("e", "Крестьянин")]);
        row(a, &[("s", "ж"), ("e", "мещанка")]);
        row(a, &[("e", "государственный крестьянин")]);
        row(b, &[("x", "Тестовский"), ("o", "пахарь")]);
        let h = value_hints(&conn, a, "e", "кр").unwrap();
        let get = |v: &str| h.iter().find(|x| x.value == v).cloned();
        assert_eq!(get("крестьянин").map(|x| (x.m, x.f, x.u)), Some((2, 0, 0)), "{h:?}");
        assert_eq!(get("государственный крестьянин").map(|x| x.u), Some(1), "словом с начала: {h:?}");
        assert!(get("мещанка").is_none());
        let all = value_hints(&conn, a, "e", "").unwrap();
        assert_eq!(all.iter().find(|x| x.value == "мещанка").map(|x| x.f), Some(1));
        assert_eq!(all.iter().find(|x| x.value == "солдатка").and_then(|x| x.sex.clone()).as_deref(), Some("Ж"));
        // Своя колонка — по названию, из обоих списков; занятие в неё не идёт.
        let t = value_hints(&conn, b, "x", "те").unwrap();
        assert_eq!(t.iter().map(|x| (x.value.as_str(), x.u + x.m)).collect::<Vec<_>>(), vec![("Тестовский", 2)]);
        // Общий перечень: значение пришло из другого прихода — без счёта.
        conn.execute("INSERT INTO lookup (kind, value, value_norm, origin) VALUES ('list:occupation', 'пастух', 'пастух', 'user')", []).unwrap();
        let o = value_hints(&conn, b, "o", "па").unwrap();
        assert_eq!(o.iter().map(|x| (x.value.as_str(), x.u)).collect::<Vec<_>>(), vec![("пахарь", 1), ("пастух", 0)]);
        // Сохранение пополнило перечень, вид — в lookup_kind (сверка приходов).
        let n: i64 = conn.query_row("SELECT count(*) FROM lookup l JOIN lookup_kind k ON k.kind = l.kind
                                      WHERE l.kind = 'list:text:уезд приписки'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        // Колонка без подсказки — пусто.
        assert!(value_hints(&conn, a, "s", "").unwrap().is_empty());
    }

    /// Спринт К (Роман 21.12.2026): список — в шаблон Familio для переписей.
    #[test]
    fn familio_perepis_cells() {
        use crate::xlsx::read_sheet;
        let conn = base();
        conn.execute("INSERT INTO place (name, name_norm, np_type, guberniya, uyezd, volost, full_location, familio_url)
                      VALUES ('Горелое', 'горелое', 'д.', 'Костромская', 'Макарьевский', 'Тестовская', 'д. Горелое, Костромская губ.',
                              'https://familio.org/settlements/7bf8940e-49b2-4b5a-b02c-4c2e4fee962c')", []).unwrap();
        conn.execute("INSERT INTO place (name, name_norm, comment, np_type) VALUES ('Хмельное (Тестово)', ?1, 'Тестово', 'с.')",
                     [crate::text::normalize("Хмельное (Тестово)")]).unwrap();
        let a = list_case(&conn, Some(1917));
        conn.execute("UPDATE arch_case SET archive = 'ГА', fond = '9', opis = '1', delo = '99' WHERE id = ?1", [a]).unwrap();
        columns_set(&conn, a, &[col("f", "fio", "ФИО"), col("s", "sex", "Пол"), col("g", "age", "Возраст"),
                                col("e", "estate", "Сословие"), col("k", "kinship", "Родство"), col("n", "family_no", "№ семьи"),
                                col("t", "text", "Уезд приписки"), col("b", "bool", "Грамотен"), col("e2", "estate", "Звание прежде"),
                                col("r", "residence", "Где живёт"), col("c", "confession", "Исповедь"),
                                col("w", "birthplace", "Где родился")]).unwrap();
        let row = |no: i64, v: &[(&str, &str)], note: Option<&str>| {
            row_save(&conn, &RowInput { arch: a, no: Some(no), page: Some("3".into()), note: note.map(Into::into),
                                        vals: vals(v), ..Default::default() }).unwrap();
        };
        row(2, &[("f", "Тестова Анна Ивановна"), ("s", "ж"), ("g", "35"), ("k", "жена"), ("n", "1"),
                 ("r", "д. Горелое"), ("w", "Хмельное (Тестово)"), ("c", "1")], None);
        row(1, &[("f", "Тестов Иван Петров"), ("s", "м"), ("g", "40"), ("e", "крестьянин"), ("k", "глава"), ("n", "1"),
                 ("t", "Тестовский"), ("b", "1"), ("e2", "солдат"), ("r", "Заречье")], Some("исправлено"));
        let about = ListAbout { title: "Список избирателей Горелое 1917".into(), author: "Тестов".into(), consent: true, ..Default::default() };
        let (bytes, n) = familio_bytes(&conn, a, &about).unwrap();
        // Пункты: Горелое (карточка; «д. Горелое» — оно же), Заречье, Хмельное.
        assert_eq!(n, ListExported { rows: 2, places: 3, extra: 3 });
        // Посмотреть файл глазами или валидатором: GENMETRIC_EXPORT_OUT=папка.
        if let Some(dir) = std::env::var_os("GENMETRIC_EXPORT_OUT") {
            std::fs::write(std::path::Path::new(&dir).join("perepis.xlsx"), &bytes).unwrap();
        }
        let s = read_sheet(&bytes, "PEREPIS").unwrap();
        let at = |r: u32, c: &str| s.get(&r).and_then(|x| x.get(&crate::xlsx::col_index(c))).cloned().unwrap_or_default();
        // Шапка образца на месте, свои колонки — справа во второй строке.
        assert_eq!(at(2, "G"), "Наименование переписи");
        assert_eq!((at(2, "AO"), at(2, "AP"), at(2, "AQ")), ("Уезд приписки".into(), "Грамотен".into(), "Звание прежде".into()));
        // Первая строка — по книге (№ 1), реквизиты, разбор ФИО, пол, возраст;
        // «#» — ячейка числом.
        assert_eq!((at(5, "A"), at(5, "B"), at(5, "C"), at(5, "E"), at(5, "F")), ("#1".into(), "ГА".into(), "#9".into(), "#99".into(), "#3".into()));
        assert_eq!((at(5, "H"), at(5, "I"), at(5, "J"), at(5, "K")), ("Горелое".into(), "#1917".into(), "#1".into(), "#1".into()));
        assert_eq!((at(5, "L"), at(5, "M"), at(5, "O"), at(5, "P")), ("крестьянин".into(), "глава".into(), "Тестов".into(), "Иван".into()));
        assert_eq!((at(5, "S"), at(5, "T"), at(5, "V"), at(5, "Y")), ("муж".into(), "#40".into(), "#1877".into(), "Заречье".into()));
        assert_eq!((at(5, "AN"), at(5, "AO"), at(5, "AP"), at(5, "AQ")),
                   ("исправлено; Отчество в документе: Петров".into(), "Тестовский".into(), "да".into(), "солдат".into()));
        // Словаря в этой базе нет: отчество осовременено по окончанию (п. 241),
        // написание книги — в комментарии, как у словарных.
        assert_eq!(at(5, "Q"), "Петрович");
        assert!(!at(5, "G").is_empty(), "наименование — название дела");
        assert_eq!((at(6, "A"), at(6, "K"), at(6, "S"), at(6, "Q")), ("#2".into(), "#2".into(), "жен".into(), "Ивановна".into()));
        // Наружу — чистое название (без приставки и пометки тёзки); исповедь — в AL, «да».
        assert_eq!((at(6, "Y"), at(6, "W"), at(6, "AL")), ("Горелое".into(), "Хмельное".into(), "да".into()));
        assert_eq!(at(5, "AL"), "");
        // about и согласие; location — карточка и пункт без карточки.
        let ab = read_sheet(&bytes, "about").unwrap();
        // Ввод — в колонке D; пример образца (профиль, Telegram) стёрт.
        let d = |r: u32, c: u32| ab.get(&r).and_then(|x| x.get(&c)).cloned().unwrap_or_default();
        assert_eq!((d(4, 4), d(5, 4), d(6, 4), d(7, 4)), (about.title.clone(), about.title.clone(), "#1917".into(), "Тестов".into()));
        assert_eq!((d(5, 5), d(5, 6), d(8, 4), d(9, 4)), ("#1917".into(), "#1917".into(), String::new(), String::new()));
        assert!([29, 30, 31].iter().all(|r| d(*r, 4) == crate::export::CONSENT_YES), "согласие — D29–D31");
        assert!([29, 30, 31].iter().all(|r| d(*r, 2).is_empty()), "в B согласия нет");
        // Согласие ровно там, где его ищет именованное правило шаблона.
        let mut wb = String::new();
        std::io::Read::read_to_string(&mut zip::ZipArchive::new(std::io::Cursor::new(PEREPIS_TEMPLATE)).unwrap()
            .by_name("xl/workbook.xml").unwrap(), &mut wb).unwrap();
        assert!(PEREPIS_CONSENT.iter().all(|c| wb.contains(&format!("about!${}${}", &c[..1], &c[1..]))), "CONSENT_OK");
        let lo = read_sheet(&bytes, "location").unwrap();
        let l = |r: u32, c: u32| lo.get(&r).and_then(|x| x.get(&c)).cloned().unwrap_or_default();
        assert_eq!((l(3, 1), l(3, 2), l(3, 3), l(3, 5)), ("Горелое".into(), "д.".into(), "Костромская губерния".into(), "Тестовская волость".into()));
        assert_eq!((l(3, 10), l(3, 11)), ("7bf8940e-49b2-4b5a-b02c-4c2e4fee962c".into(), "/settlements/7bf8940e-49b2-4b5a-b02c-4c2e4fee962c".into()));
        assert_eq!(l(4, 1), "Заречье");
        assert_eq!((l(5, 1), l(5, 2)), ("Хмельное".into(), "с.".into()));
        assert!(lo.get(&6).is_none_or(|x| x.get(&1).is_none_or(|v| v.is_empty())), "«д. Горелое» — не отдельной строкой");
        // Без согласия и для дела-метрики — отказ.
        assert!(familio_bytes(&conn, a, &ListAbout { consent: false, ..Default::default() }).is_err());
        let mk = crate::cases::save(&conn, &crate::cases::ArchCase { village: Some("Горелое".into()), ..Default::default() }, false).unwrap().id;
        assert!(familio_bytes(&conn, mk, &about).unwrap_err().contains("не список"));
    }

    /// п. 205 (Роман 21.12.2026): фамилии строк списков — в подсказку фамилий.
    #[test]
    fn list_surnames_for_suggest() {
        let conn = base();
        let a = list_case(&conn, Some(1917));
        columns_set(&conn, a, &[col("f", "fio", "ФИО"), col("s", "sex", "Пол")]).unwrap();
        for (fio, sex) in [("Аверин Иван", "м"), ("Аверин Петр", "м"), ("Аверина Анна", "ж"), ("Авдеев", ""),
                           ("Тестова Ольга", "ж")] {
            row_save(&conn, &RowInput { arch: a, vals: vals(&[("f", fio), ("s", sex)]), ..Default::default() }).unwrap();
        }
        // Форма нужного пола: «Аверина» мужчине — «Аверин» (счёт вместе),
        // фамилия только женщин — мужчине мужской формой (Роман 21.12.2026).
        let mut m = surname_counts(&conn, "ав", Some("М")).unwrap();
        m.sort();
        assert_eq!(m, vec![("Авдеев".to_string(), 1), ("Аверин".to_string(), 3)]);
        assert_eq!(surname_counts(&conn, "тестов", Some("М")).unwrap(), vec![("Тестов".to_string(), 1)]);
        let f = surname_counts(&conn, "Авер", Some("Ж")).unwrap();
        assert_eq!(f, vec![("Аверина".to_string(), 3)]);
        assert_eq!(surname_counts(&conn, "ав", None).unwrap().len(), 3);
    }

    #[test]
    fn vals_not_only_strings() {
        let v = parse_vals(r#"{"f": "Лапин Иван", "a": 45, "c": true, "n": false, "z": null}"#);
        assert_eq!(v.get("f").map(String::as_str), Some("Лапин Иван"));
        assert_eq!(v.get("a").map(String::as_str), Some("45"), "число не роняет строку");
        assert_eq!(v.get("c").map(String::as_str), Some("1"));
        assert!(!v.contains_key("n") && !v.contains_key("z"));
        assert!(parse_vals("чепуха").is_empty());
    }

    #[test]
    fn sex_words() {
        assert_eq!(sex_of("м."), Some("М"));
        assert_eq!(sex_of("Жен"), Some("Ж"));
        assert_eq!(sex_of("2"), Some("Ж"));
        assert_eq!(sex_of("?"), None);
    }

    #[test]
    fn columns_checked() {
        assert!(check_columns(&[col("a", "fio", "ФИО"), col("b", "text", "Подпись")]).is_ok());
        assert!(check_columns(&[col("a", "fio", "ФИО"), col("b", "fio", "ФИО 2")]).is_err());
        assert!(check_columns(&[col("a", "text", "А"), col("a", "text", "Б")]).is_err());
        assert!(check_columns(&[col("a", "чепуха", "А")]).is_err());
    }

    #[test]
    fn list_case_titled_and_separate_from_metrics() {
        let conn = base();
        let id = list_case(&conn, Some(1917));
        let row = crate::cases::list(&conn).unwrap().into_iter().find(|r| r.case.id == id).unwrap();
        assert_eq!(row.shown, "Горелое 1917, список избирателей");
        assert!(row.case.is_list());
        // Метрическое дело с тем же шифром — не двойник списка.
        let mk = crate::cases::ArchCase { village: Some("Горелое".into()), fond: Some("1".into()), delo: Some("2".into()), ..Default::default() };
        let mk_id = crate::cases::save(&conn, &mk, false).unwrap().id;
        let lst = crate::cases::ArchCase { id: 0, doc_kind: Some(KIND_LIST.into()), ..mk.clone() };
        let saved = crate::cases::save(&conn, &lst, false).unwrap();
        assert!(saved.twin.is_none() && saved.id != mk_id);
        // Второй список с тем же шифром — своё дело, не двойник: объединение
        // дел строки списков не переносит.
        let other = crate::cases::save(&conn, &crate::cases::ArchCase { village: Some("Чернитово".into()), ..lst.clone() }, true).unwrap();
        assert!(other.twin.is_none() && other.id != saved.id);
        let mut twin_fix = crate::cases::by_id(&conn, other.id).unwrap().unwrap();
        twin_fix.delo = Some("2".into());
        assert_eq!(crate::cases::save(&conn, &twin_fix, true).unwrap().id, other.id, "правка шифра списка не объединяет");
        assert_eq!(crate::cases::list(&conn).unwrap().len(), 4, "четыре дела: два списка-образца, метрика и второй список");
        // Запись метрики в дело-список не ложится.
        assert!(crate::cases::year_case(&conn, saved.id, Some(1917)).is_err());
        // Вкладке «Список» — дело-список, вкладкам метрик — метрическое.
        assert_eq!(crate::cases::default_for_section(&conn, SECTION).unwrap(), Some(other.id));
        assert_eq!(crate::cases::default_for_section(&conn, 1).unwrap(), Some(mk_id));
    }

    #[test]
    fn rows_saved_parsed_numbered() {
        let conn = base();
        let arch = list_case(&conn, Some(1917));
        columns_set(&conn, arch, &[col("f", "fio", "ФИО"), col("a", "age", "Возраст"), col("s", "sex", "Пол"),
                                    col("x", "bool", "Голосовал")]).unwrap();
        assert_eq!(next_no(&conn, arch).unwrap(), 1);
        let id = row_save(&conn, &RowInput {
            arch, place: Some("Горелое".into()), no: Some(1),
            vals: vals(&[("f", "Губарев Петр Сергеевич"), ("a", "43"), ("s", "м"), ("x", "1")]),
            ..Default::default()
        }).unwrap();
        let r = &rows(&conn, arch).unwrap()[0];
        assert_eq!(r.id, id);
        // Словаря в пустой базе нет: отчество не узнано и ушло в фамилию; имя
        // — второе слово, фамилия — с конца, пол — из колонки.
        assert_eq!((r.first_name.as_deref(), r.gender.as_deref()), (Some("Петр"), Some("М")));
        assert!(r.surname.as_deref().is_some_and(|s| s.ends_with("Губарев")));
        assert_eq!((r.age_years, r.birth_year), (Some(43), Some(1874)));
        assert_eq!(next_no(&conn, arch).unwrap(), 2);
        // Пустое значение не хранится, правка без поля скана его не трогает.
        row_save(&conn, &RowInput {
            id: Some(id), arch, place: Some("Горелое".into()), no: Some(1), scan_file: Some(Some("0001.jpg".into())),
            vals: vals(&[("f", "Губарев Петр"), ("a", "")]), ..Default::default()
        }).unwrap();
        row_save(&conn, &RowInput {
            id: Some(id), arch, place: Some("Горелое".into()), no: Some(1),
            vals: vals(&[("f", "Губарев Петр")]), ..Default::default()
        }).unwrap();
        let r = &rows(&conn, arch).unwrap()[0];
        assert_eq!(r.scan_file.as_deref(), Some("0001.jpg"));
        assert!(!r.vals.contains_key("a"));
        assert_eq!((r.first_name.as_deref(), r.surname.as_deref(), r.patronymic.as_deref()), (Some("Петр"), Some("Губарев"), None));
        assert_eq!(columns_in_use(&conn, arch).unwrap(), vec!["f".to_string()]);
        // Год списка сменили — год рождения за ним.
        let mut c = crate::cases::by_id(&conn, arch).unwrap().unwrap();
        c.list_year = Some(1920);
        row_save(&conn, &RowInput { id: Some(id), arch, vals: vals(&[("f", "Губарев Петр"), ("a", "40")]), ..Default::default() }).unwrap();
        crate::cases::save(&conn, &c, false).unwrap();
        assert_eq!(rows(&conn, arch).unwrap()[0].birth_year, Some(1880));
        // Дело со строками не удаляется; строка удаляется.
        assert!(!crate::cases::delete(&conn, arch).unwrap());
        assert!(row_delete(&conn, id).unwrap());
        assert!(crate::cases::delete(&conn, arch).unwrap());
    }

    /// Пункт переименовали: НП строк и колонки мест — новым названием, номер
    /// блока продолжается; смена папки дела двигает путь скана строк
    /// (ревьюер 09.12.2026).
    #[test]
    fn place_rename_and_scan_move_reach_rows() {
        let conn = base();
        let arch = list_case(&conn, Some(1917));
        columns_set(&conn, arch, &[col("f", "fio", "ФИО"), col("r", "residence", "Где живёт")]).unwrap();
        row_save(&conn, &RowInput { arch, place: Some("Горелово".into()), no: Some(1), scan_file: Some(Some("1917/0001.jpg".into())),
                                    vals: vals(&[("f", "Губарев Петр"), ("r", "Горелово")]), ..Default::default() }).unwrap();
        rename_place(&conn, "Горелово", "Горелое").unwrap();
        let r = &rows(&conn, arch).unwrap()[0];
        assert_eq!((r.place.as_deref(), r.vals.get("r").map(String::as_str)), (Some("Горелое"), Some("Горелое")));
        assert_eq!(next_no(&conn, arch).unwrap(), 2);
        crate::cases::apply_dir_move(&conn, arch, &crate::cases::DirMove::Strip("1917/".into()), None).unwrap();
        assert_eq!(rows(&conn, arch).unwrap()[0].scan_file.as_deref(), Some("0001.jpg"));
        crate::cases::apply_dir_move(&conn, arch, &crate::cases::DirMove::Add("Горелое/".into()), None).unwrap();
        assert_eq!(rows(&conn, arch).unwrap()[0].scan_file.as_deref(), Some("Горелое/0001.jpg"));
    }

    /// Олег 23.12.2026 (п. 225): новый пункт из любого поля списка — в
    /// справочник; известный встаёт написанием справочника; пункты прежних
    /// строк добавляются сами, второй раз — не добавляются.
    #[test]
    fn new_places_reach_directory() {
        let conn = base();
        let arch = list_case(&conn, Some(1917));
        columns_set(&conn, arch, &[col("f", "fio", "ФИО"), col("r", "residence", "Живёт"), col("b", "birthplace", "Родился"),
                                   col("g", "registry", "Приписан"), col("t", "text", "Своя")]).unwrap();
        let known = |n: &str| -> i64 {
            conn.query_row("SELECT count(*) FROM place WHERE name = ?1", [n], |r| r.get(0)).unwrap()
        };
        let input = |place: &str, v: &[(&str, &str)]| RowInput { arch, place: Some(place.into()), vals: vals(v), ..Default::default() };
        row_save(&conn, &input("Опытово", &[("f", "Губарев Петр"), ("r", "Пробово"), ("b", "Рожново"), ("g", "Припискино"), ("t", "Не Пункт")])).unwrap();
        assert_eq!(["Опытово", "Пробово", "Рожново", "Припискино", "Не Пункт"].map(known), [1, 1, 1, 1, 0]);
        row_save(&conn, &input("опытово", &[("f", "Губарев Иван"), ("r", "ПРОБОВО")])).unwrap();
        let last = rows(&conn, arch).unwrap().pop().unwrap();
        assert_eq!((last.place.as_deref(), last.vals.get("r").map(String::as_str)), (Some("Опытово"), Some("Пробово")));
        assert_eq!(["опытово", "ПРОБОВО"].map(known), [0, 0]);

        // Отсылка, прочерк, адрес и тот же пункт с типом — не новые пункты;
        // в строке остаётся набранное.
        row_save(&conn, &input("д. Опытово", &[("r", "Там же"), ("b", "—"), ("g", "Пробово, ул. Ямская, д. 5")])).unwrap();
        assert_eq!(["д. Опытово", "Там же", "—", "Пробово, ул. Ямская, д. 5"].map(known), [0, 0, 0, 0]);
        let last = rows(&conn, arch).unwrap().pop().unwrap();
        assert_eq!((last.place.as_deref(), last.vals.get("r").map(String::as_str)), (Some("д. Опытово"), Some("Там же")));

        // Строки, набранные прежней программой: пунктов в справочнике нет.
        conn.execute("DELETE FROM place WHERE name IN ('Опытово', 'Рожново')", []).unwrap();
        places_to_directory(&conn).unwrap();
        places_to_directory(&conn).unwrap();
        assert_eq!(["Опытово", "Пробово", "Рожново", "Припискино", "Не Пункт"].map(known), [1, 1, 1, 1, 0]);
        // «д. Поздново» набрано раньше, чем «Поздново».
        row_save(&conn, &input("д. Поздново", &[("r", "Поздново")])).unwrap();
        conn.execute("DELETE FROM place WHERE name LIKE '%Поздново'", []).unwrap();
        places_to_directory(&conn).unwrap();
        assert_eq!(["д. Поздново", "Поздново"].map(known), [0, 1]);
    }

    #[test]
    fn row_only_into_list_case() {
        let conn = base();
        let mk = crate::cases::save(&conn, &crate::cases::ArchCase { village: Some("Горелое".into()), ..Default::default() }, false)
            .unwrap().id;
        assert!(row_save(&conn, &RowInput { arch: mk, ..Default::default() }).is_err());
        assert!(columns_set(&conn, mk, &[col("f", "fio", "ФИО")]).is_err());
    }

    #[test]
    fn excel_has_document_columns() {
        let conn = base();
        let arch = list_case(&conn, Some(1917));
        columns_set(&conn, arch, &[col("f", "fio", "Фамилия, имя и отчество"), col("n", "number", "Налицо м. п.")]).unwrap();
        for (no, fio) in [(2, "Бобров Иван"), (1, "Артюхов Михаил")] {
            row_save(&conn, &RowInput { arch, place: Some("Горелое".into()), no: Some(no),
                                        vals: vals(&[("f", fio), ("n", "3")]), ..Default::default() }).unwrap();
        }
        let bytes = excel_bytes(&conn, arch).unwrap();
        let sheet = crate::xlsx::read_sheet(&bytes, "Список").unwrap();
        assert_eq!(sheet[&1][&4], "Фамилия, имя и отчество");
        assert!(!sheet[&1].values().any(|v| v == "Блок"), "колонки «Блок» нет (п. 133)");
        // Порядок — место в документе: страница, внутри — номер (п. 174,
        // Роман 17.12.2026), а не ввод: № 1 набран вторым, но первый.
        assert_eq!(sheet[&2][&4], "Артюхов Михаил");
        assert_eq!(sheet[&3][&4], "Бобров Иван");
        // Числа — числами (read_sheet метит их «#»).
        assert_eq!(sheet[&2][&2], "#1");
        assert_eq!(sheet[&2][&5], "#3");
    }

    /// Номер — от последней набранной строки, не наибольший; правка старой
    /// не двигает; прежний блок строки — в «Комментарий» Excel, правка его
    /// не стирает; порядок — страница, потом номер и ввод (п. 133, 174, Олег и Роман
    /// 14.12.2026).
    #[test]
    fn numbering_follows_last_typed_row() {
        let conn = base();
        let arch = list_case(&conn, Some(1917));
        columns_set(&conn, arch, &[col("f", "fio", "ФИО")]).unwrap();
        let save = |no: i64, page: &str, fio: &str| row_save(&conn, &RowInput {
            arch, place: Some("Горелое".into()), no: Some(no), page: Some(page.into()),
            vals: vals(&[("f", fio)]), ..Default::default() }).unwrap();
        let first = save(150, "6", "Бобров Иван");
        assert_eq!(next_no(&conn, arch).unwrap(), 151);
        save(1, "6об", "Артюхов Михаил");
        assert_eq!(next_no(&conn, arch).unwrap(), 2, "набрали 1 — дальше 2, а не 151");
        row_save(&conn, &RowInput { id: Some(first), arch, place: Some("Горелое".into()), no: Some(150), page: Some("6".into()),
                                    vals: vals(&[("f", "Бобров Иван Петрович")]), ..Default::default() }).unwrap();
        assert_eq!(next_no(&conn, arch).unwrap(), 2, "правка старой строки номер новой не двигает");
        let early = save(3, "5", "Сомов Петр");
        let order: Vec<i64> = book_sorted(rows(&conn, arch).unwrap()).iter().map(|r| r.id).collect();
        assert_eq!(order.first(), Some(&early), "страница 5 — раньше 6");
        // Внутри страницы — по номеру, а не по вводу (п. 174, Роман
        // 17.12.2026: «по книге показывает ровно как по вводу»).
        let late_one = save(1, "5", "Афонин Иван");
        let order: Vec<i64> = book_sorted(rows(&conn, arch).unwrap()).iter().map(|r| r.id).collect();
        assert_eq!(&order[..2], &[late_one, early], "на странице 5 № 1 раньше № 3, хоть набран позже");
        // Прежний блок (пробные приходы) — в комментарии Excel, правка его не трогает.
        conn.execute("UPDATE list_row SET block = 'Бригада 5', note = 'зачёркнуто' WHERE id = ?1", [first]).unwrap();
        row_save(&conn, &RowInput { id: Some(first), arch, place: Some("Горелое".into()), no: Some(150), page: Some("6".into()),
                                    note: Some("зачёркнуто".into()), vals: vals(&[("f", "Бобров Иван")]), ..Default::default() }).unwrap();
        let sheet = crate::xlsx::read_sheet(&excel_bytes(&conn, arch).unwrap(), "Список").unwrap();
        assert!(sheet.values().any(|row| row.values().any(|v| v == "Блок: Бригада 5; зачёркнуто")), "{sheet:?}");
    }
}
