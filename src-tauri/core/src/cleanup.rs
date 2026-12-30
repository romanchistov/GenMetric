//! Очистка неиспользуемых значений справочников (З3.4, спека
//! 2026-11-04-ochistka-spravochnikov-i-dolg.md).
//!
//! Роман 20.10.2026: опечатки («Павлоа», «Владимир Ремов») «намертво оседают
//! в справочниках … При этом в самой базе (в реальных записях) их больше
//! нет». С 20.10 правка записи сама снимает свой вклад в память
//! (`records::forget_entry`); здесь — старый мусор, по кнопке.
//!
//! Занятым считается значение, которое стоит хоть в одной записи, деле или
//! карточке пункта открытого прихода — по тому же правилу, каким сохранение
//! пополняет память, и по ключу без регистра и дореформенных букв
//! (`normalize_words`: «крестьянинъ» занимает «крестьянин»). Память из архива
//! Excel записей не имеет по определению: строки, которых не касались после
//! загрузки архива, не предлагаются. Перечни общие для всех приходов —
//! значение перечня предлагается, только если оно не занято и в других.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Serialize;

use crate::records::NO_NAME;
use crate::text::normalize_words;

fn s<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// Значение, которое можно убрать.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Unused {
    /// Ключ для удаления: что это и где.
    pub key: String,
    /// Группа в окне: «Имена», «Причт»…
    pub group: &'static str,
    /// Как написано.
    pub value: String,
    /// Подробности: перечень, НП и звание персоны, жена.
    pub detail: String,
    /// Сколько раз подсказка его помнит.
    pub uses: i64,
    /// Изначально не отмечать: пункт с заполненной карточкой (волость,
    /// ссылка Familio) — скорее заведён заранее, чем опечатка.
    pub careful: bool,
}

/// Группа окна и группа «занятости» для вида значения. None — вид, который
/// очистка не трогает.
fn kind_groups(kind: &str) -> Option<(&'static str, &'static str, &'static str)> {
    // (группа окна, группа занятости, название перечня для подробностей)
    Some(match kind {
        "first_name" => ("Имена", "first_name", "имя"),
        "patronymic" => ("Отчества", "patronymic", "отчество"),
        "surname" => ("Фамилии", "surname", "фамилия"),
        "rank_m" => ("Звания", "rank", "звание мужчины"),
        "rank_f" => ("Звания", "rank", "звание женщины"),
        "rank_clergy" => ("Звания", "rank", "звание причта"),
        "place" => ("Населённые пункты", "place", "населённый пункт"),
        "archive" => ("Прочие перечни", "archive", "архив"),
        "church" => ("Прочие перечни", "church", "церковь"),
        "uyezd" => ("Прочие перечни", "uyezd", "уезд"),
        "guberniya" => ("Прочие перечни", "guberniya", "губерния"),
        "volost" => ("Прочие перечни", "volost", "волость"),
        "np_type" => ("Прочие перечни", "np_type", "тип пункта"),
        "confession" => ("Прочие перечни", "confession", "вероисповедание"),
        "kinship" => ("Прочие перечни", "kinship", "родство"),
        "kin_of" => ("Прочие перечни", "kin_of", "чей родственник"),
        "marriage_order" => ("Прочие перечни", "marriage_order", "каким браком"),
        "death_cause" => ("Прочие перечни", "death_cause", "причина смерти"),
        "burial_place" => ("Прочие перечни", "burial_place", "где погребён"),
        _ => return None,
    })
}

/// Значения колонок списков (`list:<ключ>`, `lists::remember_values`) — своя
/// группа окна: опечатка, исправленная в строке, оставалась в подсказке
/// колонки навсегда (22.12.2026).
const LIST_KIND: &str = "list:";
const LIST_GROUP: &str = "Колонки списков";

/// Группа «занятости» вида: у колонки списка — сам вид (ключ колонки).
fn used_group(kind: &str) -> Option<&str> {
    if kind.starts_with(LIST_KIND) { Some(kind) } else { kind_groups(kind).map(|(_, group, _)| group) }
}

/// Что занято в приходе: значения по группам и память людей.
#[derive(Default)]
struct Used {
    values: HashMap<String, HashSet<String>>,
    /// ИОФ → (НП, звание) его упоминаний.
    persons: HashMap<String, HashSet<(String, String)>>,
    clergy: HashSet<(String, String)>,
    spouses: HashSet<(String, String)>,
    /// Пункты в памяти персон и пар (её здесь не чистят — в других приходах
    /// она остаётся): пункт, на который она ссылается, занят.
    memory_places: HashSet<String>,
}

impl Used {
    fn add(&mut self, group: &str, v: Option<&str>) {
        if let Some(v) = v.map(str::trim).filter(|v| !v.is_empty()) {
            if !self.values.contains_key(group) {
                self.values.insert(group.to_string(), HashSet::new());
            }
            self.values.get_mut(group).expect("только что заведена").insert(normalize_words(v));
        }
    }
    fn has(&self, group: &str, v: &str) -> bool {
        self.values.get(group).is_some_and(|set| set.contains(&normalize_words(v)))
    }
    /// Персона памяти занята: тот же ИОФ, НП и звание; пустое НП или звание
    /// памяти — любое (родственникам жениха и невесты НП проставило позже
    /// обновление, а память осталась без него — это тот же человек).
    fn has_person(&self, who: &str, place: &str, rank: &str) -> bool {
        let (place, rank) = (normalize_words(place), normalize_words(rank));
        self.persons.get(&normalize_words(who)).is_some_and(|seen| seen.iter().any(|(p, r)|
            (place.is_empty() || *p == place) && (rank.is_empty() || *r == rank)))
    }
}

fn iof(first: &Option<String>, patr: &Option<String>, surname: &Option<String>) -> String {
    [first, patr, surname].iter()
        .filter_map(|v| v.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .collect::<Vec<_>>().join(" ")
}

/// Занятое в приходе `conn` — тем же правилом, каким сохранение пополняет
/// память (обратное — `records::forget_entry`).
fn used(conn: &Connection) -> Result<Used, String> {
    let mut u = Used::default();
    struct M { entry: i64, role: String, first: Option<String>, patr: Option<String>, surname: Option<String>,
               rank: Option<String>, place: Option<String> }
    let mut by_entry: HashMap<i64, Vec<M>> = HashMap::new();
    {
        // «Чей родственник» (схема 14) — только если колонка есть: файл
        // другого прихода, не открытый после обновления, ещё схемы 13.
        let kin_of: bool = conn.query_row(
            "SELECT count(*) FROM pragma_table_info('person_mention') WHERE name = 'kin_of'", [], |r| r.get(0)).map_err(s)?;
        let mut stmt = conn.prepare(&format!(
            "SELECT m.entry_id, m.role_code, m.first_name, m.patronymic, m.surname, m.rank, p.name,
                    m.confession, m.kinship, m.marriage_order, m.death_cause, {}
               FROM person_mention m LEFT JOIN place p ON p.id = m.place_id",
            if kin_of { "m.kin_of" } else { "NULL" })).map_err(s)?;
        let mut rows = stmt.query([]).map_err(s)?;
        while let Some(r) = rows.next().map_err(s)? {
            let m = M { entry: r.get(0).map_err(s)?, role: r.get(1).map_err(s)?, first: r.get(2).map_err(s)?,
                        patr: r.get(3).map_err(s)?, surname: r.get(4).map_err(s)?, rank: r.get(5).map_err(s)?,
                        place: r.get(6).map_err(s)? };
            u.add("first_name", m.first.as_deref());
            u.add("patronymic", m.patr.as_deref());
            u.add("surname", m.surname.as_deref());
            u.add("rank", m.rank.as_deref());
            u.add("place", m.place.as_deref());
            for (k, g) in [(7, "confession"), (8, "kinship"), (9, "marriage_order"), (10, "death_cause"), (11, "kin_of")] {
                let v: Option<String> = r.get(k).map_err(s)?;
                u.add(g, v.as_deref());
            }
            by_entry.entry(m.entry).or_default().push(m);
        }
    }
    let rank = |m: &M| normalize_words(m.rank.as_deref().unwrap_or(""));
    for people in by_entry.values() {
        for m in people {
            let who = iof(&m.first, &m.patr, &m.surname);
            if who.is_empty() || m.first.as_deref().map(str::trim) == Some(NO_NAME) {
                continue;
            }
            if crate::records::is_clergy(&m.role) {
                u.clergy.insert((normalize_words(&who), rank(m)));
            }
            // Причт тоже: импорт из Excel клал его и в память персон
            // («Александр Рождественский, священник» — 1922 раза у Романа).
            u.persons.entry(normalize_words(&who)).or_default()
                .insert((normalize_words(m.place.as_deref().unwrap_or("")), rank(m)));
        }
        for (h, w) in [("father", "mother"), ("groom", "bride")] {
            let (Some(h), Some(w)) = (people.iter().find(|m| m.role == h), people.iter().find(|m| m.role == w)) else { continue };
            u.spouses.insert((normalize_words(&iof(&h.first, &h.patr, &h.surname)),
                              normalize_words(&iof(&w.first, &w.patr, &w.surname))));
        }
    }
    {
        // Где погребён (схема 20, п. 113); у файла другого прихода колонки
        // может ещё не быть.
        let burial: bool = conn.query_row(
            "SELECT count(*) FROM pragma_table_info('entry') WHERE name = 'burial_place'", [], |r| r.get::<_, i64>(0)).map_err(s)? > 0;
        if burial {
            let mut stmt = conn.prepare("SELECT DISTINCT burial_place FROM entry").map_err(s)?;
            let mut rows = stmt.query([]).map_err(s)?;
            while let Some(r) = rows.next().map_err(s)? {
                let v: Option<String> = r.get(0).map_err(s)?;
                u.add("burial_place", v.as_deref());
            }
        }
        // Архивные дела (схема 15) — тоже: у нового дела до первой записи
        // дел года нет, а его село и архив заняты (ревьюер 01.12.2026).
        // Файл другого прихода может быть схемы 14 — без таблицы дел.
        let arch: bool = conn.query_row(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'arch_case'", [], |r| r.get(0)).map_err(s)?;
        let mut stmt = conn.prepare(&format!("SELECT archive, church, village, uyezd, guberniya FROM mk_case{}",
            if arch { " UNION ALL SELECT archive, church, village, uyezd, guberniya FROM arch_case" } else { "" })).map_err(s)?;
        let mut rows = stmt.query([]).map_err(s)?;
        while let Some(r) = rows.next().map_err(s)? {
            for (k, g) in [(0, "archive"), (1, "church"), (2, "place"), (3, "uyezd"), (4, "guberniya")] {
                let v: Option<String> = r.get(k).map_err(s)?;
                u.add(g, v.as_deref());
            }
        }
        // Волость дела (схема 19, п. 191) — занята; у файла другого прихода
        // колонки может не быть.
        let volost: bool = arch && conn.query_row(
            "SELECT count(*) FROM pragma_table_info('arch_case') WHERE name = 'volost'", [], |r| r.get::<_, i64>(0)).map_err(s)? > 0;
        if volost {
            let mut stmt = conn.prepare("SELECT volost FROM arch_case").map_err(s)?;
            let mut rows = stmt.query([]).map_err(s)?;
            while let Some(r) = rows.next().map_err(s)? {
                let v: Option<String> = r.get(0).map_err(s)?;
                u.add("volost", v.as_deref());
            }
        }
    }
    {
        // Строки документов-списков (схема 18): НП над строкой и колонки мест,
        // звания и родства — занятые. Файл другого прихода может быть без
        // таблицы списков.
        let lists: bool = conn.query_row(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'list_row'", [], |r| r.get(0)).map_err(s)?;
        if lists {
            let mut stmt = conn.prepare(
                "SELECT r.place, r.vals, a.list_columns FROM list_row r JOIN arch_case a ON a.id = r.arch_id").map_err(s)?;
            let mut rows = stmt.query([]).map_err(s)?;
            while let Some(r) = rows.next().map_err(s)? {
                let place: Option<String> = r.get(0).map_err(s)?;
                u.add("place", place.as_deref());
                let vals = crate::lists::parse_vals(&r.get::<_, String>(1).map_err(s)?);
                for c in crate::lists::parse_columns(r.get::<_, Option<String>>(2).map_err(s)?.as_deref()) {
                    // Подсказка самой колонки — тем же ключом, каким её пополняет сохранение.
                    if let Some(key) = crate::lists::value_key(&c) {
                        u.add(&format!("{LIST_KIND}{key}"), vals.get(&c.id).map(String::as_str));
                    }
                    let group = match c.kind.as_str() {
                        "residence" | "birthplace" | "registry" => "place",
                        "estate" => "rank",
                        "kinship" => "kinship",
                        _ => continue,
                    };
                    u.add(group, vals.get(&c.id).map(String::as_str));
                }
            }
        }
    }
    {
        // Текущие реквизиты прихода (задача 16) — занятые: до первой записи
        // дел нет, и село прихода с карточкой ушло бы в «пункты без записей»
        // (e2e 23.11.2026, «Борисоглебское»).
        let r = crate::records::current_reqs(conn)?;
        for (v, g) in [(&r.archive, "archive"), (&r.church, "church"), (&r.village, "place"),
                       (&r.uyezd, "uyezd"), (&r.guberniya, "guberniya")] {
            u.add(g, v.as_deref());
        }
    }
    {
        // Поля карточек пунктов — занятые. Само название пункта карточка не
        // занимает (с 06.11.2026): пункт без записей и дел предлагается к
        // удалению отдельно (`places` в `scan`).
        let mut stmt = conn.prepare("SELECT np_type, uyezd, guberniya, volost FROM place").map_err(s)?;
        let mut rows = stmt.query([]).map_err(s)?;
        while let Some(r) = rows.next().map_err(s)? {
            for (k, g) in [(0, "np_type"), (1, "uyezd"), (2, "guberniya"), (3, "volost")] {
                let v: Option<String> = r.get(k).map_err(s)?;
                u.add(g, v.as_deref());
            }
        }
    }
    for sql in ["SELECT place FROM person_index", "SELECT wife_place FROM spouse_index"] {
        let mut stmt = conn.prepare(sql).map_err(s)?;
        let mut rows = stmt.query([]).map_err(s)?;
        while let Some(r) = rows.next().map_err(s)? {
            let v: Option<String> = r.get(0).map_err(s)?;
            if let Some(v) = v.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) {
                u.memory_places.insert(normalize_words(&v));
            }
        }
    }
    Ok(u)
}

/// Время сборки загруженного в приход архива подсказок: строки памяти, не
/// тронутые с тех пор, — из архива.
fn archive_stamp(conn: &Connection) -> Result<Option<String>, String> {
    let v: Option<String> = conn
        .query_row("SELECT value FROM main.setting WHERE key = 'archive_loaded'", [], |r| r.get(0))
        .optional().map_err(s)?;
    let Some(v) = v else { return Ok(None) };
    // Время неизвестно — бережём всю память.
    let Some(at) = v.rsplit_once(" @ ").map(|(_, at)| at.trim()).filter(|at| *at != "?") else {
        return Ok(Some("9999".to_string()));
    };
    // Запас в сутки: архив пишет время сборки до строк памяти, и у строк оно
    // бывает на секунды позже (db/tools/build_archive.py, datetime('now') в
    // каждом запросе). Тронутое человеком в первые сутки — тоже бережём.
    let later: Option<String> = conn.query_row("SELECT datetime(?1, '+1 day')", [at], |r| r.get(0)).map_err(s)?;
    Ok(Some(later.unwrap_or_else(|| "9999".to_string())))
}

/// Внутреннее: что именно уйдёт по ключу.
enum Part {
    /// Значения частот (все написания с этим ключом) и строки перечня.
    Value { kind: String, spellings: Vec<String>, lookup: Vec<(i64, String)> },
    Person(i64),
    Clergy(i64),
    Spouse(i64),
    /// Пункт без записей: его строки `place` (по ключу названия) и частоты.
    Place { name_norm: String, spellings: Vec<String> },
}

/// Ключ значения в окне — одинаковый между поиском и удалением.
fn value_key(kind: &str, norm: &str) -> String {
    format!("v\u{1f}{kind}\u{1f}{norm}")
}

/// Неиспользуемое в открытом приходе. `others` — файлы других приходов:
/// значение перечня, занятое там, не предлагается. None (другие приходы
/// неизвестны: нет общего файла, файл прихода пропал) или другой приход не
/// прочитался — перечни не предлагаются вовсе (бережём; ревьюер 04.11.2026).
pub fn find(conn: &Connection, others: Option<&[PathBuf]>) -> Result<Vec<Unused>, String> {
    Ok(scan(conn, others)?.into_iter().map(|(u, _)| u).collect())
}

fn scan(conn: &Connection, others: Option<&[PathBuf]>) -> Result<Vec<(Unused, Part)>, String> {
    let own = used(conn)?;
    let mut elsewhere: Option<Vec<Used>> = others.map(|_| Vec::new());
    for path in others.unwrap_or_default() {
        let read = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
            .map_err(s)
            .and_then(|c| used(&c));
        match (read, elsewhere.as_mut()) {
            (Ok(u), Some(list)) => list.push(u),
            _ => elsewhere = None,
        }
    }
    // Карточки пунктов прихода по ключу названия: (название, name_norm,
    // тип и уезд, заполнена ли карточка человеком, из прежней поставки ли).
    // Пункты поставки до 08.10.2026 — справочник Романа, который получал
    // каждый новый человек (у второго тестировщика 160 таких, 06.11.2026 —
    // «чужие НП в подсказках», п. 130). Изначально не отмечены: у самого
    // Романа это его справочник (проверяющий 06.11.2026) — «отметить все» у
    // группы, если не нужны.
    let mut cards: HashMap<String, (String, String, String, bool, bool)> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT name, name_norm, trim(coalesce(np_type, '') || ' ' || coalesce(uyezd, '')),
                    trim(coalesce(volost, '')) <> '' OR trim(coalesce(familio_url, '')) <> '',
                    coalesce(origin, '') = 'seed'
               FROM place ORDER BY id").map_err(s)?;
        let mut rows = stmt.query([]).map_err(s)?;
        while let Some(r) = rows.next().map_err(s)? {
            let (name, norm, about, filled, seed): (String, String, String, bool, bool) =
                (r.get(0).map_err(s)?, r.get(1).map_err(s)?, r.get(2).map_err(s)?, r.get(3).map_err(s)?, r.get(4).map_err(s)?);
            let e = cards.entry(normalize_words(&name)).or_insert((name, norm, about, false, true));
            e.3 |= filled || seed;
            e.4 &= seed;
        }
    }
    let stamp = archive_stamp(conn)?;
    let from_archive = |last: &Option<String>| match (&stamp, last) {
        (None, _) => false,
        (Some(_), None) => true,
        (Some(at), Some(last)) => last.as_str() <= at.as_str(),
    };

    // Значения: частоты и перечни, по (вид, ключ).
    struct V { value: String, uses: i64, spellings: Vec<String>, lookup: Vec<(i64, String)>, archive: bool, seed: bool }
    let mut values: Vec<((String, String), V)> = Vec::new();
    let mut at: HashMap<(String, String), usize> = HashMap::new();
    {
        let mut stmt = conn.prepare(
            "SELECT kind, value, max(count), max(last_used_at),
                    coalesce(sum(CASE WHEN scope = 'global' THEN count END), 0),
                    coalesce(sum(CASE WHEN scope = 'parish' THEN count END), 0)
               FROM usage_stat GROUP BY kind, value").map_err(s)?;
        let mut rows = stmt.query([]).map_err(s)?;
        while let Some(r) = rows.next().map_err(s)? {
            let (kind, value, uses, last, global, parish): (String, String, i64, Option<String>, i64, i64) =
                (r.get(0).map_err(s)?, r.get(1).map_err(s)?, r.get(2).map_err(s)?, r.get(3).map_err(s)?,
                 r.get(4).map_err(s)?, r.get(5).map_err(s)?);
            let Some(group) = used_group(&kind) else { continue };
            if own.has(group, &value) {
                continue;
            }
            // Частота пункта с карточкой — часть самого пункта (ниже).
            if kind == "place" && cards.contains_key(&normalize_words(&value)) {
                continue;
            }
            let key = (kind.clone(), normalize_words(&value));
            let i = *at.entry(key.clone()).or_insert_with(|| {
                values.push((key, V { value: value.clone(), uses: 0, spellings: Vec::new(), lookup: Vec::new(), archive: false, seed: false }));
                values.len() - 1
            });
            let v = &mut values[i].1;
            v.uses += uses.max(0);
            v.spellings.push(value);
            // Архив пишет только охват «вся база»: его там больше, чем у
            // прихода, — значит, это вклад Excel, даже если строку потом
            // трогал набор и время у неё новое (ревьюер 04.11.2026: «Ефим» ×49).
            v.archive |= from_archive(&last) || (stamp.is_some() && global > parish);
        }
    }
    if let Some(elsewhere) = &elsewhere {
        // Значения поставки — только звания и причины смерти (Роман
        // 12.11.2026: «снять иммунитет… строго только для двух справочников»).
        let mut stmt = conn.prepare(
            "SELECT id, kind, value, value_norm, origin = 'seed' FROM main.lookup
              WHERE origin = 'user'
                 OR (origin = 'seed' AND kind IN ('rank_m', 'rank_f', 'rank_clergy', 'death_cause'))").map_err(s)?;
        let mut rows = stmt.query([]).map_err(s)?;
        while let Some(r) = rows.next().map_err(s)? {
            let (id, kind, value, norm, seed): (i64, String, String, String, bool) =
                (r.get(0).map_err(s)?, r.get(1).map_err(s)?, r.get(2).map_err(s)?, r.get(3).map_err(s)?, r.get(4).map_err(s)?);
            let Some(group) = used_group(&kind) else { continue };
            if own.has(group, &value) || elsewhere.iter().any(|u| u.has(group, &value)) {
                continue;
            }
            let key = (kind.clone(), normalize_words(&value));
            let i = *at.entry(key.clone()).or_insert_with(|| {
                values.push((key, V { value: value.clone(), uses: 0, spellings: Vec::new(), lookup: Vec::new(), archive: false, seed: false }));
                values.len() - 1
            });
            values[i].1.lookup.push((id, norm));
            values[i].1.seed |= seed;
        }
    }
    let mut out = Vec::new();
    for ((kind, norm), v) in values {
        if v.archive {
            continue;
        }
        let (group, mut detail) = if kind.starts_with(LIST_KIND) {
            // Подробность — заголовок колонки.
            let title: Option<String> = conn.query_row("SELECT title FROM main.lookup_kind WHERE kind = ?1", [&kind], |r| r.get(0))
                .optional().map_err(s)?;
            (LIST_GROUP, title.unwrap_or_default())
        } else {
            let (group, _, title) = kind_groups(&kind).expect("вид проверен выше");
            (group, if group == "Прочие перечни" || group == "Звания" { title.to_string() } else { String::new() })
        };
        // Из поставки (ваш справочник из Excel) — не отмечено заранее: таких
        // значений десятки, отмечает человек сам.
        if v.seed {
            detail.push_str(" · из поставки программы");
        }
        out.push((Unused { key: value_key(&kind, &norm), group, value: v.value, detail, uses: v.uses, careful: v.seed },
                  Part::Value { kind, spellings: v.spellings, lookup: v.lookup }));
    }

    // Память людей.
    {
        let mut stmt = conn.prepare("SELECT id, iof, place, rank, uses, last_used_at FROM person_index").map_err(s)?;
        let mut rows = stmt.query([]).map_err(s)?;
        while let Some(r) = rows.next().map_err(s)? {
            let (id, who, place, rank, uses, last): (i64, String, Option<String>, Option<String>, i64, Option<String>) =
                (r.get(0).map_err(s)?, r.get(1).map_err(s)?, r.get(2).map_err(s)?, r.get(3).map_err(s)?,
                 r.get(4).map_err(s)?, r.get(5).map_err(s)?);
            let (place, rank) = (place.unwrap_or_default(), rank.unwrap_or_default());
            // Вклад архива в память людей от набора не отделить: в приходе с
            // архивом — только строки, которые помнят один раз.
            if from_archive(&last) || (stamp.is_some() && uses > 1) || own.has_person(&who, &place, &rank) {
                continue;
            }
            let detail = [place.trim(), rank.trim()].iter().filter(|v| !v.is_empty()).copied().collect::<Vec<_>>().join(", ");
            out.push((Unused { key: format!("p\u{1f}{id}"), group: "Персоны в подсказке", value: who, detail, uses, careful: false },
                      Part::Person(id)));
        }
    }
    {
        let mut stmt = conn.prepare("SELECT id, iof, rank, uses, last_used_at FROM clergy_index").map_err(s)?;
        let mut rows = stmt.query([]).map_err(s)?;
        while let Some(r) = rows.next().map_err(s)? {
            let (id, who, rank, uses, last): (i64, String, Option<String>, i64, Option<String>) =
                (r.get(0).map_err(s)?, r.get(1).map_err(s)?, r.get(2).map_err(s)?, r.get(3).map_err(s)?, r.get(4).map_err(s)?);
            let rank = rank.unwrap_or_default();
            if from_archive(&last) || (stamp.is_some() && uses > 1)
                || own.clergy.contains(&(normalize_words(&who), normalize_words(&rank))) {
                continue;
            }
            out.push((Unused { key: format!("c\u{1f}{id}"), group: "Причт", value: who, detail: rank.trim().to_string(), uses, careful: false },
                      Part::Clergy(id)));
        }
    }
    {
        let mut stmt = conn.prepare("SELECT id, husband_norm, wife_iof, uses, last_used_at FROM spouse_index").map_err(s)?;
        let mut rows = stmt.query([]).map_err(s)?;
        while let Some(r) = rows.next().map_err(s)? {
            let (id, husband, wife, uses, last): (i64, String, String, i64, Option<String>) =
                (r.get(0).map_err(s)?, r.get(1).map_err(s)?, r.get(2).map_err(s)?, r.get(3).map_err(s)?, r.get(4).map_err(s)?);
            if from_archive(&last) || (stamp.is_some() && uses > 1)
                || own.spouses.contains(&(normalize_words(&husband), normalize_words(&wife))) {
                continue;
            }
            // Муж хранится ключом поиска (строчными) — с заглавных для показа.
            let husband_shown = husband.split_whitespace().map(|w| {
                let mut c = w.chars();
                c.next().map(|f| f.to_uppercase().chain(c).collect::<String>()).unwrap_or_default()
            }).collect::<Vec<_>>().join(" ");
            out.push((Unused { key: format!("s\u{1f}{id}"), group: "Пары «муж — жена»", value: husband_shown,
                               detail: format!("жена {wife}"), uses, careful: false },
                      Part::Spouse(id)));
        }
    }

    // Пункты без записей (Роман 06.11.2026: НП, которые «больше не привязаны
    // ни к одной существующей записи», — убирать). Пункты общие для всех
    // приходов: только если другие приходы известны и ни в одном пункт не
    // занят записью, делом или памятью подсказок. Память этого прихода,
    // которую предлагают убрать здесь же, пункт не занимает — `remove`
    // проверит это заново после её удаления.
    if let Some(elsewhere) = &elsewhere {
        let offered_people: HashSet<i64> = out.iter().filter_map(|(_, p)| match p {
            Part::Person(id) => Some(*id), _ => None }).collect();
        let offered_pairs: HashSet<i64> = out.iter().filter_map(|(_, p)| match p {
            Part::Spouse(id) => Some(*id), _ => None }).collect();
        let kept = memory_places_except(conn, &offered_people, &offered_pairs)?;
        let mut usage: HashMap<String, (Vec<String>, i64)> = HashMap::new();
        {
            let mut stmt = conn.prepare("SELECT value, max(count) FROM usage_stat WHERE kind = 'place' GROUP BY value").map_err(s)?;
            let mut rows = stmt.query([]).map_err(s)?;
            while let Some(r) = rows.next().map_err(s)? {
                let (value, n): (String, i64) = (r.get(0).map_err(s)?, r.get(1).map_err(s)?);
                let e = usage.entry(normalize_words(&value)).or_default();
                e.0.push(value);
                e.1 += n.max(0);
            }
        }
        let mut list: Vec<_> = cards.into_iter().collect();
        list.sort_by(|a, b| a.1.0.cmp(&b.1.0));
        for (key, (name, name_norm, about, filled, seed)) in list {
            if own.has("place", &name) || kept.contains(&key)
                || elsewhere.iter().any(|u| u.has("place", &name) || u.memory_places.contains(&key)) {
                continue;
            }
            let (spellings, uses) = usage.remove(&key).unwrap_or_default();
            let detail = [about.as_str(), if seed { "из поставки программы до 08.10.2026 — у автора справочника это свой пункт" } else if filled { "карточка заполнена" } else { "" }]
                .iter().filter(|v| !v.is_empty()).copied().collect::<Vec<_>>().join(", ");
            out.push((Unused { key: format!("n\u{1f}{name_norm}"), group: "Населённые пункты", value: name, detail, uses,
                               careful: filled },
                      Part::Place { name_norm, spellings }));
        }
    }
    Ok(out)
}

/// Пункты в памяти персон и пар прихода, кроме строк `people` и `pairs`.
fn memory_places_except(conn: &Connection, people: &HashSet<i64>, pairs: &HashSet<i64>) -> Result<HashSet<String>, String> {
    let mut out = HashSet::new();
    for (sql, skip) in [("SELECT id, place FROM person_index", people), ("SELECT id, wife_place FROM spouse_index", pairs)] {
        let mut stmt = conn.prepare(sql).map_err(s)?;
        let mut rows = stmt.query([]).map_err(s)?;
        while let Some(r) = rows.next().map_err(s)? {
            let (id, v): (i64, Option<String>) = (r.get(0).map_err(s)?, r.get(1).map_err(s)?);
            if skip.contains(&id) {
                continue;
            }
            if let Some(v) = v.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) {
                out.insert(normalize_words(&v));
            }
        }
    }
    Ok(out)
}

/// Убрать выбранное (`keys` из `find`). Список считается заново: уходит
/// только то, что и сейчас не занято. Перечни — через `lookup_dropped`:
/// сверка с общим файлом (вызывает тот, кто зовёт) уберёт их и оттуда.
/// Значение перечня уходит и из перечней других приходов: иначе их сверка
/// вернула бы его в общий файл, а оттуда — сюда (ревьюер 04.11.2026). Там
/// оно не занято — это проверено при поиске. Возвращает, сколько значений
/// убрано, и что не удалось в других приходах.
pub fn remove(conn: &Connection, keys: &[String], others: Option<&[PathBuf]>) -> Result<(usize, Vec<String>), String> {
    let wanted: HashSet<&str> = keys.iter().map(String::as_str).collect();
    let now = scan(conn, others)?;
    let tx = conn.unchecked_transaction().map_err(s)?;
    let mut n = 0;
    let mut dropped: Vec<(String, String)> = Vec::new();
    let mut places: Vec<(String, Vec<String>)> = Vec::new();
    for (u, part) in now {
        if !wanted.contains(u.key.as_str()) {
            continue;
        }
        match part {
            // Пункты — после памяти людей: их занимает только память, которая
            // остаётся.
            Part::Place { name_norm, spellings } => {
                places.push((name_norm, spellings));
                continue;
            }
            Part::Value { kind, spellings, lookup } => {
                for v in &spellings {
                    tx.execute("DELETE FROM usage_stat WHERE kind = ?1 AND value = ?2", rusqlite::params![kind, v]).map_err(s)?;
                }
                for (id, norm) in &lookup {
                    // Значение поставки — помнить, что убрано: обновление его не вернёт.
                    tx.execute("INSERT OR IGNORE INTO main.lookup_seed_removed (kind, value_norm)
                                SELECT kind, value_norm FROM main.lookup WHERE id = ?1 AND origin = 'seed'", [id]).map_err(s)?;
                    tx.execute("INSERT OR IGNORE INTO main.lookup_dropped (kind, value_norm) VALUES (?1, ?2)",
                               rusqlite::params![kind, norm]).map_err(s)?;
                    tx.execute("DELETE FROM main.lookup WHERE id = ?1", [id]).map_err(s)?;
                    dropped.push((kind.clone(), norm.clone()));
                }
            }
            Part::Person(id) => { tx.execute("DELETE FROM person_index WHERE id = ?1", [id]).map_err(s)?; }
            Part::Clergy(id) => {
                // Причт лежит и в памяти людей (без НП), а из подсказки
                // вычитается по этой строке (п. 238): уходит она — уходит и её
                // доля там, иначе священник встал бы среди частых (п. 240).
                tx.execute("UPDATE person_index SET uses = max(person_index.uses - c.uses, 0)
                              FROM (SELECT iof, rank, uses FROM clergy_index WHERE id = ?1) c
                             WHERE person_index.place = '' AND person_index.iof = c.iof AND person_index.rank = c.rank", [id]).map_err(s)?;
                tx.execute("DELETE FROM clergy_index WHERE id = ?1", [id]).map_err(s)?; }
            Part::Spouse(id) => { tx.execute("DELETE FROM spouse_index WHERE id = ?1", [id]).map_err(s)?; }
        }
        n += 1;
    }
    let mut gone_places: Vec<String> = Vec::new();
    if !places.is_empty() {
        let kept = memory_places_except(&tx, &HashSet::new(), &HashSet::new())?;
        let common = crate::parish::has_common(&tx);
        for (name_norm, spellings) in places {
            let names: Vec<String> = {
                let mut stmt = tx.prepare("SELECT name FROM place WHERE name_norm = ?1").map_err(s)?;
                let rows = stmt.query_map([&name_norm], |r| r.get::<_, String>(0)).map_err(s)?;
                rows.collect::<Result<_, _>>().map_err(s)?
            };
            if names.iter().any(|v| kept.contains(&normalize_words(v))) {
                continue;
            }
            let left = tx.execute(
                "DELETE FROM place WHERE name_norm = ?1
                   AND id NOT IN (SELECT place_id FROM person_mention WHERE place_id IS NOT NULL)
                   AND id NOT IN (SELECT place_id FROM person WHERE place_id IS NOT NULL)", [&name_norm]).map_err(s)?;
            if left == 0 {
                continue;
            }
            for v in &spellings {
                tx.execute("DELETE FROM usage_stat WHERE kind = 'place' AND value = ?1", [v]).map_err(s)?;
            }
            if common {
                tx.execute("DELETE FROM common.place WHERE name_norm = ?1", [&name_norm]).map_err(s)?;
            }
            gone_places.push(name_norm);
            n += 1;
        }
    }
    tx.commit().map_err(s)?;
    let mut problems = Vec::new();
    // Пункт уходит и из других приходов: иначе их сверка вернула бы его в
    // общий файл, а оттуда — сюда. Там он не занят — проверено при поиске.
    if !gone_places.is_empty() {
        for path in others.unwrap_or_default() {
            let done = Connection::open(path).map_err(s).and_then(|o| {
                for norm in &gone_places {
                    o.execute("DELETE FROM place WHERE name_norm = ?1
                                 AND id NOT IN (SELECT place_id FROM person_mention WHERE place_id IS NOT NULL)
                                 AND id NOT IN (SELECT place_id FROM person WHERE place_id IS NOT NULL)", [norm]).map_err(s)?;
                }
                Ok(())
            });
            if let Err(e) = done {
                problems.push(format!("{}: {e}", path.display()));
            }
        }
    }
    if !dropped.is_empty() {
        for path in others.unwrap_or_default() {
            let done = Connection::open(path).map_err(s).and_then(|o| {
                for (kind, norm) in &dropped {
                    o.execute("DELETE FROM lookup WHERE kind = ?1 AND value_norm = ?2 AND origin = 'user'",
                              rusqlite::params![kind, norm]).map_err(s)?;
                }
                Ok(())
            });
            if let Err(e) = done {
                problems.push(format!("{}: {e}", path.display()));
            }
        }
    }
    Ok((n, problems))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::text::normalize;

    fn base() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!("../../../db/schema.sql")).unwrap();
        conn.execute_batch(
            "INSERT INTO role (code, title, section, sort_order) VALUES
               ('father', 'Отец', 1, 1), ('mother', 'Мать', 1, 2), ('clergy_1', 'Священник', 0, 3);
             INSERT INTO mk_case (id, village) VALUES (1, 'Бухарино');
             INSERT INTO entry (id, case_id, section) VALUES (1, 1, 1);
             INSERT INTO person_mention (entry_id, role_code, sort_order, first_name, patronymic, surname, rank)
               VALUES (1, 'father', 1, 'Павел', 'Иванов', 'Сидоров', 'крестьянинъ'),
                      (1, 'mother', 2, 'Мария', 'Петрова', NULL, NULL),
                      (1, 'clergy_1', 3, 'Владимир', NULL, 'Реморов', 'священник');").unwrap();
        conn
    }

    fn usage(conn: &Connection, kind: &str, value: &str, last: &str) {
        for (scope, key) in [("case", "1"), ("parish", "п"), ("global", "")] {
            conn.execute("INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count, last_used_at)
                          VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6)",
                         rusqlite::params![kind, scope, key, value, normalize(value), last]).unwrap();
        }
    }

    fn num(conn: &Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    /// Новое архивное дело (схема 15) без записей: его архив и церковь заняты
    /// — дел года ещё нет (ревьюер 01.12.2026).
    #[test]
    fn arch_case_counts_as_used() {
        let conn = base();
        conn.execute_batch(
            "INSERT INTO lookup (kind, value, value_norm, origin) VALUES ('archive', 'ГА Новой обл.', 'га новой обл.', 'user'),
                                                                      ('archive', 'ГА Ничья', 'га ничья', 'user');
             INSERT INTO arch_case (archive, village) VALUES ('ГА Новой обл.', 'Бухарино');
             INSERT INTO lookup (kind, value, value_norm, origin) VALUES ('volost', 'Горельская', 'горельская', 'user'),
                                                                      ('volost', 'Ничья волость', 'ничья волость', 'user');
             INSERT INTO arch_case (village, volost) VALUES ('Горелое', 'Горельская');").unwrap();
        let found = find(&conn, Some(&[])).unwrap();
        let shown: Vec<&str> = found.iter().map(|u| u.value.as_str()).collect();
        assert!(shown.contains(&"ГА Ничья"), "{shown:?}");
        assert!(!shown.contains(&"ГА Новой обл."), "архив нового дела предложен: {shown:?}");
        // Волость дела (схема 19, п. 191) занята.
        assert!(shown.contains(&"Ничья волость"), "{shown:?}");
        assert!(!shown.contains(&"Горельская"), "волость дела предложена: {shown:?}");
    }

    /// Звание, стоящее только в строке документа-списка (схема 18), занято
    /// (проверяющий 09.12.2026: очистка предлагала его удалить).
    #[test]
    fn list_rows_count_as_used() {
        let conn = base();
        conn.execute_batch(
            "INSERT INTO lookup (kind, value, value_norm, origin) VALUES ('rank_m', 'мещанин', 'мещанин', 'user'),
                                                                      ('rank_m', 'однодворец', 'однодворец', 'user');
             INSERT INTO arch_case (id, village, doc_kind, list_columns)
               VALUES (5, 'Бухарино', 'list', '[{\"id\":\"e\",\"kind\":\"estate\",\"title\":\"Сословие\"}]');
             INSERT INTO list_row (arch_id, vals) VALUES (5, '{\"e\":\"мещанин\"}');").unwrap();
        let shown: Vec<String> = find(&conn, Some(&[])).unwrap().into_iter().map(|u| u.value).collect();
        assert!(shown.iter().any(|v| v == "однодворец"), "{shown:?}");
        assert!(!shown.iter().any(|v| v == "мещанин"), "звание из списка предложено: {shown:?}");
    }

    /// П. 113: «Где погребён» и звание исповедовавшего, стоящие в записи,
    /// уборка не предлагает; ничьи — предлагает.
    #[test]
    fn burial_place_and_confessor_are_used() {
        let conn = base();
        conn.execute_batch(
            "INSERT OR IGNORE INTO lookup_kind (kind, title) VALUES ('burial_place', 'Где погребён'), ('rank_clergy', 'Звание причта');
             INSERT OR IGNORE INTO role (code, title, section, sort_order) VALUES ('confessor', 'исповедовал и приобщал', 3, 50);
             INSERT INTO mk_case (id, year) VALUES (77, 1890);
             INSERT INTO entry (id, case_id, section, burial_place) VALUES (77, 77, 3, 'за оградой');
             INSERT INTO person_mention (entry_id, role_code, sort_order, first_name, surname, rank) VALUES (77, 'confessor', 50, 'Павел', 'Лесков', 'иеромонах');
             INSERT INTO clergy_index (iof, iof_norm, rank, uses) VALUES ('Павел Лесков', 'павел лесков', 'иеромонах', 1);
             INSERT INTO lookup (kind, value, value_norm, origin) VALUES
               ('burial_place', 'за оградой', 'за оградой', 'user'), ('burial_place', 'за аградой', 'за аградой', 'user'),
               ('rank_clergy', 'иеромонах', 'иеромонах', 'user');").unwrap();
        let found: Vec<String> = find(&conn, Some(&[])).unwrap().into_iter().map(|u| u.value).collect();
        assert!(found.contains(&"за аградой".to_string()), "{found:?}");
        assert!(!found.iter().any(|v| v == "за оградой" || v == "иеромонах" || v.contains("Лесков")), "{found:?}");
    }

    /// Опечатка в колонке списка (22.12.2026): строку исправили, а значение
    /// осталось в общем перечне подсказки. Занятое в строках (и в списке
    /// другого прихода) не предлагается; убранное не возвращается.
    #[test]
    fn list_column_typo_goes() {
        let conn = base();
        let cols = "[{\"id\":\"o\",\"kind\":\"occupation\",\"title\":\"Занятие\"},{\"id\":\"t\",\"kind\":\"text\",\"title\":\"Двор\"}]";
        conn.execute("INSERT INTO arch_case (id, village, doc_kind, list_columns) VALUES (5, 'Бухарино', 'list', ?1)", [cols]).unwrap();
        conn.execute_batch(
            "INSERT INTO list_row (arch_id, vals) VALUES (5, '{\"o\":\"пастухъ\",\"t\":7}');
             INSERT INTO lookup_kind (kind, title) VALUES ('list:occupation', 'Занятие'), ('list:text:двор', 'Двор');
             INSERT INTO lookup (kind, value, value_norm, origin) VALUES
               ('list:occupation', 'пастух', 'пастух', 'user'), ('list:occupation', 'пастцх', 'пастцх', 'user'),
               ('list:occupation', 'кузнец', 'кузнец', 'user'),
               ('list:text:двор', '7', '7', 'user'), ('list:text:двор', 'пастух', 'пастух', 'user');").unwrap();
        // Другой приход: «кузнец» стоит в его списке.
        let path = std::env::temp_dir().join(format!("genmetric-list-typo-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        {
            let o = Connection::open(&path).unwrap();
            o.execute_batch(include_str!("../../../db/schema.sql")).unwrap();
            o.execute("INSERT INTO arch_case (id, village, doc_kind, list_columns) VALUES (1, 'Горелое', 'list', ?1)", [cols]).unwrap();
            o.execute_batch(
                "INSERT INTO list_row (arch_id, vals) VALUES (1, '{\"o\":\"кузнец\"}');
                 INSERT INTO lookup (kind, value, value_norm, origin) VALUES ('list:occupation', 'пастцх', 'пастцх', 'user');").unwrap();
        }
        let others = [path.clone()];
        let found: Vec<Unused> = find(&conn, Some(&others)).unwrap().into_iter().filter(|u| u.group == LIST_GROUP).collect();
        let shown: Vec<(&str, &str)> = found.iter().map(|u| (u.value.as_str(), u.detail.as_str())).collect();
        assert_eq!(shown, vec![("пастцх", "Занятие"), ("пастух", "Двор")]);
        // Другие приходы неизвестны — перечни не предлагаются.
        assert!(find(&conn, None).unwrap().iter().all(|u| u.group != LIST_GROUP));
        let keys = vec![found[0].key.clone()];
        assert_eq!(remove(&conn, &keys, Some(&others)).unwrap(), (1, vec![]));
        assert_eq!(num(&conn, "SELECT count(*) FROM lookup WHERE value = 'пастцх'"), 0);
        assert_eq!(num(&conn, "SELECT count(*) FROM lookup WHERE kind LIKE 'list:%'"), 4, "остальное на месте");
        assert_eq!(num(&conn, "SELECT count(*) FROM lookup_dropped WHERE kind = 'list:occupation' AND value_norm = 'пастцх'"), 1,
                   "сверка уберёт из общего");
        assert_eq!(num(&Connection::open(&path).unwrap(), "SELECT count(*) FROM lookup WHERE value = 'пастцх'"), 0, "и у соседа");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn typos_go_used_stays() {
        let conn = base();
        usage(&conn, "first_name", "Павел", "2026-10-01 10:00:00");
        usage(&conn, "first_name", "Павлоа", "2026-10-01 10:00:00");
        usage(&conn, "rank_m", "крестьянин", "2026-10-01 10:00:00");
        usage(&conn, "rank_m", "мещанн", "2026-10-01 10:00:00");
        conn.execute_batch(
            "INSERT INTO lookup (kind, value, value_norm, origin) VALUES ('rank_m', 'мещанн', 'мещанн', 'user'),
                                                                   ('rank_m', 'крестьянин', 'крестьянин', 'user');
             INSERT INTO person_index (iof, iof_norm, place, rank, uses, last_used_at) VALUES
               ('Павел Иванов Сидоров', 'павел иванов сидоров', '', 'крестьянин', 1, '2026-10-01'),
               ('Павлоа Иванов Сидоров', 'павлоа иванов сидоров', '', 'крестьянин', 1, '2026-10-01'),
               ('Павел Иванов Сидоров', 'павел иванов сидоров', '', '', 1, '2026-10-01'),
               ('Павел Иванов Сидоров', 'павел иванов сидоров', 'Бухарино', 'крестьянин', 1, '2026-10-01');
             INSERT INTO clergy_index (iof, iof_norm, rank, uses, last_used_at) VALUES
               ('Владимир Реморов', 'владимир реморов', 'священник', 3, '2026-10-01'),
               ('Владимир Ремов', 'владимир ремов', 'священник', 1, '2026-10-01');
             INSERT INTO spouse_index (husband_norm, wife_iof, uses, last_used_at) VALUES
               ('павел иванов сидоров', 'Мария Петрова', 1, '2026-10-01'),
               ('павлоа иванов сидоров', 'Мария Петрова', 1, '2026-10-01');").unwrap();
        let found = find(&conn, Some(&[])).unwrap();
        let shown: Vec<&str> = found.iter().map(|u| u.value.as_str()).collect();
        assert!(shown.contains(&"Павлоа") && shown.contains(&"мещанн") && shown.contains(&"Владимир Ремов")
                && shown.contains(&"Павлоа Иванов Сидоров") && shown.contains(&"Павлоа Иванов Сидоров"), "{shown:?}");
        for used in ["Павел", "крестьянин", "Владимир Реморов"] {
            assert!(!shown.contains(&used), "занятое «{used}» предложено: {shown:?}");
        }
        // «Павел Иванов Сидоров»: без НП — занят (любое НП), с «Бухарино» — нет
        // (в записи он без НП).
        let pavel: Vec<&str> = found.iter().filter(|u| u.value == "Павел Иванов Сидоров").map(|u| u.detail.as_str()).collect();
        assert_eq!(pavel, vec!["Бухарино, крестьянин"]);
        assert_eq!(found.iter().filter(|u| u.group == "Пары «муж — жена»").count(), 1);
        let keys: Vec<String> = found.iter().map(|u| u.key.clone()).collect();
        assert_eq!(remove(&conn, &keys, Some(&[])).unwrap().0, found.len());
        assert_eq!(num(&conn, "SELECT count(*) FROM usage_stat WHERE value IN ('Павлоа', 'мещанн')"), 0);
        assert_eq!(num(&conn, "SELECT count(*) FROM usage_stat WHERE value IN ('Павел', 'крестьянин')"), 6);
        assert_eq!(num(&conn, "SELECT count(*) FROM lookup WHERE value = 'мещанн'"), 0);
        assert_eq!(num(&conn, "SELECT count(*) FROM lookup_dropped WHERE value_norm = 'мещанн'"), 1, "сверка уберёт из общего");
        assert_eq!(num(&conn, "SELECT count(*) FROM person_index"), 2, "пустое звание памяти — любое; другое НП — не он");
        assert_eq!(num(&conn, "SELECT count(*) FROM clergy_index"), 1);
        assert_eq!(num(&conn, "SELECT count(*) FROM spouse_index"), 1);
        assert!(find(&conn, Some(&[])).unwrap().is_empty());
    }

    /// П. 240: убрали причт, а людей оставили — его частота в подсказку людей
    /// не возвращается; своя доля человека остаётся.
    #[test]
    fn clergy_goes_with_its_share() {
        let conn = base();
        conn.execute_batch(
            "INSERT INTO person_index (iof, iof_norm, place, rank, uses, last_used_at) VALUES
               ('Владимир Ремов', 'владимир ремов', '', 'священник', 43, '2026-10-01'),
               ('Владимир Ремов', 'владимир ремов', 'Малово', 'священник', 2, '2026-10-01');
             INSERT INTO clergy_index (iof, iof_norm, rank, uses, last_used_at) VALUES
               ('Владимир Ремов', 'владимир ремов', 'священник', 40, '2026-10-01');").unwrap();
        let keys: Vec<String> = find(&conn, Some(&[])).unwrap().into_iter().filter(|u| u.group == "Причт").map(|u| u.key).collect();
        assert_eq!(keys.len(), 1);
        remove(&conn, &keys, Some(&[])).unwrap();
        assert_eq!(num(&conn, "SELECT count(*) FROM clergy_index"), 0);
        assert_eq!(num(&conn, "SELECT uses FROM person_index WHERE place = ''"), 3);
        assert_eq!(num(&conn, "SELECT uses FROM person_index WHERE place = 'Малово'"), 2);
    }

    /// Роман 12.11.2026: звания и причины смерти из поставки, не стоящие ни в
    /// одной записи, можно убрать; остальные перечни поставки — нет.
    #[test]
    fn seed_ranks_and_causes_offered() {
        let conn = base();
        conn.execute_batch(
            "INSERT INTO lookup (kind, value, value_norm, origin) VALUES
               ('death_cause', 'головая боль', 'головая боль', 'seed'),
               ('rank_m', 'однодворец', 'однодворец', 'seed'),
               ('rank_m', 'крестьянин', 'крестьянин', 'seed'),
               ('church', 'Никольская', 'никольская', 'seed');").unwrap();
        let found = find(&conn, Some(&[])).unwrap();
        let get = |v: &str| found.iter().find(|u| u.value == v);
        let cause = get("головая боль").expect("причина смерти из поставки предложена");
        assert!(cause.careful && get("однодворец").is_some_and(|u| u.careful), "не отмечены заранее");
        assert!(get("крестьянин").is_none(), "занятое не предлагается");
        assert!(get("Никольская").is_none(), "другие перечни поставки не трогаются");
        let (n, _) = remove(&conn, &[cause.key.clone()], Some(&[])).unwrap();
        assert_eq!(n, 1);
        let marked: i64 = conn.query_row("SELECT count(*) FROM lookup_seed_removed WHERE value_norm = 'головая боль'", [], |r| r.get(0)).unwrap();
        assert_eq!(marked, 1, "убранное из поставки помнится");
    }

    #[test]
    fn dropped_lookup_leaves_other_parishes() {
        // Ревьюер 04.11.2026: значение, оставшееся в перечне другого прихода,
        // его сверка вернула бы в общий файл, а оттуда — сюда.
        let conn = base();
        conn.execute("INSERT INTO lookup (kind, value, value_norm, origin) VALUES ('church', 'Никольскя', 'никольскя', 'user')", []).unwrap();
        let other = std::env::temp_dir().join(format!("genmetric-cleanup-drop-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&other);
        {
            let o = Connection::open(&other).unwrap();
            o.execute_batch(include_str!("../../../db/schema.sql")).unwrap();
            o.execute("INSERT INTO lookup (kind, value, value_norm, origin) VALUES ('church', 'Никольскя', 'никольскя', 'user')", []).unwrap();
        }
        let others = vec![other.clone()];
        let keys: Vec<String> = find(&conn, Some(&others)).unwrap().into_iter()
            .filter(|u| u.value == "Никольскя").map(|u| u.key).collect();
        assert_eq!(keys.len(), 1);
        let (n, problems) = remove(&conn, &keys, Some(&others)).unwrap();
        assert_eq!((n, problems.len()), (1, 0));
        let left: i64 = Connection::open(&other).unwrap()
            .query_row("SELECT count(*) FROM lookup WHERE value = 'Никольскя'", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0, "и из перечня другого прихода");
        let _ = std::fs::remove_file(&other);
    }

    #[test]
    fn archive_memory_and_other_parish_stay() {
        let conn = base();
        conn.execute("INSERT INTO setting (key, value) VALUES ('archive_loaded', 'Индексатор.xlsm @ 2026-09-13 12:20:08')", []).unwrap();
        usage(&conn, "surname", "Скворцов", "2026-09-13 09:48:50");
        usage(&conn, "surname", "Скворцоф", "2026-10-02 08:00:00");
        usage(&conn, "surname", "Скворцовъ", "2026-09-13 12:20:11");
        conn.execute_batch(
            "INSERT INTO person_index (iof, iof_norm, place, rank, uses, last_used_at) VALUES
               ('Иван Михайлов Скворцов', 'иван михайлов скворцов', 'Борисоглебское', 'диакон', 12, '2026-09-13 09:48:50'),
               ('Иван Михайлов Скворцов', 'иван михайлов скворцов', 'Борисоглебское', 'дьякон', 1, NULL);
             INSERT INTO lookup (kind, value, value_norm, origin) VALUES ('death_cause', 'от оспы', 'от оспы', 'user');").unwrap();
        // Строка архива, тронутая набором после загрузки (время новое), —
        // по-прежнему архив: в охвате «вся база» её больше, чем у прихода.
        conn.execute_batch(
            "INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count, last_used_at) VALUES
               ('first_name', 'global', '', 'Ефим', 'ефим', 49, '2026-09-28 10:00:00'),
               ('first_name', 'parish', 'п', 'Ефим', 'ефим', 1, '2026-09-28 10:00:00');
             INSERT INTO person_index (iof, iof_norm, place, rank, uses, last_used_at) VALUES
               ('Ефим Иванов', 'ефим иванов', 'Голодаево', 'крестьянин', 17, '2026-09-28 10:00:00'),
               ('Ефимм Иванов', 'ефимм иванов', 'Голодаево', 'крестьянин', 1, '2026-09-28 10:00:00');").unwrap();
        // Другой приход: там «от оспы» стоит в записи.
        let other = std::env::temp_dir().join(format!("genmetric-cleanup-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&other);
        {
            let o = Connection::open(&other).unwrap();
            o.execute_batch(include_str!("../../../db/schema.sql")).unwrap();
            o.execute_batch("INSERT INTO role (code, title, section, sort_order) VALUES ('deceased', 'Умерший', 3, 1);
                             INSERT INTO mk_case (id) VALUES (1); INSERT INTO entry (id, case_id, section) VALUES (1, 1, 3);
                             INSERT INTO person_mention (entry_id, role_code, sort_order, first_name, death_cause)
                               VALUES (1, 'deceased', 1, 'Анна', 'от оспы');").unwrap();
        }
        let shown: Vec<String> = find(&conn, Some(&[other.clone()])).unwrap().into_iter().map(|u| u.value).collect();
        let mut shown = shown;
        shown.sort();
        assert_eq!(shown, vec!["Ефимм Иванов".to_string(), "Скворцоф".to_string()],
                   "архив (и тронутый позже), занятое в другом приходе — не предлагаются");
        // Другой приход не прочитался — перечни не предлагаются вовсе.
        let missing = std::env::temp_dir().join("genmetric-cleanup-нет-такого.sqlite");
        conn.execute("INSERT INTO lookup (kind, value, value_norm, origin) VALUES ('church', 'Никольская', 'никольская', 'user')", []).unwrap();
        assert!(find(&conn, Some(&[])).unwrap().iter().any(|u| u.value == "Никольская"));
        assert!(!find(&conn, Some(&[missing])).unwrap().iter().any(|u| u.value == "Никольская"));
        assert!(!find(&conn, None).unwrap().iter().any(|u| u.value == "Никольская"), "другие приходы неизвестны");
        let _ = std::fs::remove_file(&other);
    }

    /// Пункты без записей (Роман 06.11.2026): предлагаются, если не заняты ни
    /// здесь, ни в других приходах — записью, делом, памятью подсказок.
    #[test]
    fn unused_places() {
        let conn = base();
        let place = |c: &Connection, name: &str, volost: Option<&str>| {
            c.execute("INSERT INTO place (name, name_norm, volost) VALUES (?1, ?2, ?3)",
                      rusqlite::params![name, normalize(name), volost]).unwrap();
        };
        for (name, volost) in [("Бухарино", None), ("Малово", None), ("с.Черняное", None), ("Лукино", Some("Заобнорская")),
                               ("Глинница", None), ("Чужое", None), ("Пустое", None)] {
            place(&conn, name, volost);
        }
        // Малово — в записи; Глинница — в памяти пары, которую очистка не
        // предлагает (пара есть в записи); Пустое — только в памяти персоны
        // без записей, которую очистка предлагает убрать.
        conn.execute("UPDATE person_mention SET place_id = (SELECT id FROM place WHERE name = 'Малово') WHERE role_code = 'father'", []).unwrap();
        conn.execute_batch(
            "INSERT INTO spouse_index (husband_norm, wife_iof, wife_place, uses, last_used_at)
               VALUES ('павел иванов сидоров', 'Мария Петрова', 'Глинница', 1, '2026-10-01');
             INSERT INTO person_index (iof, iof_norm, place, rank, uses, last_used_at)
               VALUES ('Пётр Опечаткин', 'петр опечаткин', 'Пустое', '', 1, '2026-10-01');").unwrap();
        usage(&conn, "place", "с.Черняное", "2026-10-01 10:00:00");
        // Другой приход: «Чужое» стоит там в записи.
        let other = std::env::temp_dir().join(format!("genmetric-cleanup-place-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&other);
        {
            let o = Connection::open(&other).unwrap();
            o.execute_batch(include_str!("../../../db/schema.sql")).unwrap();
            o.execute_batch("INSERT INTO role (code, title, section, sort_order) VALUES ('deceased', 'Умерший', 3, 1);
                             INSERT INTO mk_case (id) VALUES (1); INSERT INTO entry (id, case_id, section) VALUES (1, 1, 3);").unwrap();
            for name in ["Чужое", "с.Черняное", "Пустое"] {
                place(&o, name, None);
            }
            o.execute("INSERT INTO person_mention (entry_id, role_code, sort_order, first_name, place_id)
                       VALUES (1, 'deceased', 1, 'Анна', (SELECT id FROM place WHERE name = 'Чужое'))", []).unwrap();
        }
        let others = vec![other.clone()];
        let places: Vec<Unused> = find(&conn, Some(&others)).unwrap().into_iter().filter(|u| u.group == "Населённые пункты").collect();
        let mut names: Vec<&str> = places.iter().map(|u| u.value.as_str()).collect();
        names.sort();
        assert_eq!(names, vec!["Лукино", "Пустое", "с.Черняное"],
                   "Бухарино (село дела), Малово (запись), Глинница (память пары), Чужое (запись другого прихода) — заняты");
        assert!(places.iter().find(|u| u.value == "Лукино").unwrap().careful, "заполненная карточка — не отмечена");
        conn.execute("UPDATE place SET origin = 'seed' WHERE name = 'Лукино'", []).unwrap();
        let lukino = find(&conn, Some(&others)).unwrap().into_iter().find(|u| u.value == "Лукино").unwrap();
        assert!(lukino.careful && lukino.detail.contains("из поставки"), "пункт прежней поставки (п. 130) — подписан и не отмечен: {lukino:?}");
        // Задача 16 (e2e 23.11.2026): село текущих реквизитов занято и до
        // первой записи — дела ещё нет.
        crate::parish::setting_set(&conn, crate::records::CASE_REQS, r#"{"id":0,"village":"Лукино"}"#).unwrap();
        assert!(!find(&conn, Some(&others)).unwrap().iter().any(|u| u.value == "Лукино"), "село текущих реквизитов не предлагается");
        conn.execute("DELETE FROM setting WHERE key = ?1", [crate::records::CASE_REQS]).unwrap();
        assert_eq!(places.iter().find(|u| u.value == "с.Черняное").unwrap().uses, 1, "частота — у пункта");
        assert!(!find(&conn, Some(&others)).unwrap().iter().any(|u| u.group != "Населённые пункты" && u.value == "с.Черняное"),
                "частота пункта с карточкой — не отдельной строкой");
        assert!(find(&conn, None).unwrap().iter().all(|u| u.group != "Населённые пункты"), "другие приходы неизвестны — пункты не предлагаются");

        // «Пустое» занято только памятью «Пётр Опечаткин», которую убирают вместе с ним.
        let keys: Vec<String> = find(&conn, Some(&others)).unwrap().into_iter()
            .filter(|u| ["с.Черняное", "Пустое", "Пётр Опечаткин"].contains(&u.value.as_str())).map(|u| u.key).collect();
        assert_eq!(keys.len(), 3);
        let (n, problems) = remove(&conn, &keys, Some(&others)).unwrap();
        assert_eq!((n, problems.len()), (3, 0));
        assert_eq!(num(&conn, "SELECT count(*) FROM place WHERE name IN ('с.Черняное', 'Пустое')"), 0);
        assert_eq!(num(&conn, "SELECT count(*) FROM place"), 5);
        assert_eq!(num(&conn, "SELECT count(*) FROM usage_stat WHERE kind = 'place'"), 0);
        let o = Connection::open(&other).unwrap();
        let left: i64 = o.query_row("SELECT count(*) FROM place", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 1, "и из другого прихода (там остался только занятый «Чужое»)");
        drop(o);
        // Пункт, занятый памятью, которую оставили, не уходит, даже если его отметили.
        let lukino_and_memory: Vec<String> = vec![format!("n\u{1f}{}", normalize("Глинница"))];
        assert_eq!(remove(&conn, &lukino_and_memory, Some(&others)).unwrap().0, 0);
        let _ = std::fs::remove_file(&other);
    }
}

#[cfg(test)]
mod real {
    /// На настоящей базе: `GENMETRIC_CLEANUP_DB=/путь/копия.sqlite cargo test -p
    /// genmetric-core cleanup_real -- --ignored --nocapture` — что предложила бы очистка.
    #[test]
    #[ignore]
    fn cleanup_real() {
        let Ok(path) = std::env::var("GENMETRIC_CLEANUP_DB") else { return };
        let conn = rusqlite::Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        // Другие приходы — через запятую в GENMETRIC_CLEANUP_OTHERS.
        let others: Vec<std::path::PathBuf> = std::env::var("GENMETRIC_CLEANUP_OTHERS").unwrap_or_default()
            .split(',').filter(|p| !p.is_empty()).map(std::path::PathBuf::from).collect();
        let found = super::find(&conn, Some(&others)).unwrap();
        let mut groups: std::collections::BTreeMap<&str, Vec<String>> = Default::default();
        for u in &found {
            groups.entry(u.group).or_default().push(format!("{} [{}] ×{}", u.value, u.detail, u.uses));
        }
        for (g, items) in groups {
            eprintln!("{g}: {}", items.len());
            for i in items.iter().take(12) {
                eprintln!("    {i}");
            }
        }
    }
}
