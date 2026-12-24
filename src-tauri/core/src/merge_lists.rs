//! Слияние приходов: строки документов-списков (спека
//! 2026-12-24-sliyanie-spiskov; Роман 24.12.2026: «ровно также как и в
//! метрических книгах»). Зовётся из `merge::run` в той же транзакции,
//! поэтому предпросмотр точен и здесь.
//!
//! Память о слитом — `merge_list_origin` (схема 21): номера строк списков и
//! записей идут каждые от своей единицы, в одной таблице они бы совпали. По
//! той же причине у строки сверки свои `list_row_id` и `list_origin_id`.
//!
//! Своё у списков — колонки: ключи у каждого прихода свои, значения помощника
//! перекладываются на наши (`map_columns`); колонка, которой у нас нет,
//! добавляется в конец с ключом помощника — по нему найдётся и потом.

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::cases::{self, ArchCase};
use crate::lists::{self, Column, Row, RowInput};
use crate::merge::{brief, kept, our_place, quoted, squash, EditView, Piece, Report, Taken};
use crate::statement;
use crate::text::{normalize, normalize_words, strip_place_type};

fn s<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn text(v: &Option<String>) -> String {
    v.as_deref().map(str::trim).unwrap_or("").to_string()
}

/// Строка таблицы «Списки» в окне слияния.
#[derive(Serialize, Debug, Default, Clone, PartialEq)]
pub struct ListCount {
    pub title: String,
    pub ours: i64,
    pub theirs: i64,
    pub added: i64,
}

/// Дело-список файла помощника: реквизиты, видимые колонки, строки.
pub(crate) struct TheirList {
    pub case: ArchCase,
    columns: Vec<Column>,
    rows: Vec<Row>,
}

/// Списки со строками — из файла помощника (или наши).
pub(crate) fn read(conn: &Connection) -> Result<Vec<TheirList>, String> {
    let mut out = Vec::new();
    for case in cases::all(conn)?.into_iter().filter(ArchCase::is_list) {
        let rows = lists::rows(conn, case.id)?;
        if !rows.is_empty() {
            out.push(TheirList { columns: lists::case_get(conn, case.id)?.columns, case, rows });
        }
    }
    Ok(out)
}

pub(crate) fn rows_total(all: &[TheirList]) -> i64 {
    all.iter().map(|l| l.rows.len() as i64).sum()
}

/// Дело, которое слияние завело бы заново: строка удалена вместе с делом, а
/// потом её вернули со сверки.
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Home {
    case: ArchCase,
    columns: Vec<Column>,
    /// Значения строки с ключами самого помощника.
    vals: BTreeMap<String, String>,
}

/// Строка помощника, какой она ляжет у нас: дело, пункты и ключи колонок
/// наши. В таком виде ждёт решения в `merge_list_origin.pending`.
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Line {
    /// Наше дело и время его создания: номер удалённого дела достаётся
    /// следующему. 0 — дело заводилось только на время слияния.
    arch: i64,
    made: String,
    place: Option<String>,
    block: Option<String>,
    no: Option<i64>,
    page: Option<String>,
    note: Option<String>,
    scan_file: Option<String>,
    vals: BTreeMap<String, String>,
    /// Наши колонки, которые есть и у помощника: остальных он не видит, и
    /// его пустое значение в них — не правка.
    mapped: Vec<String>,
    /// Колонки помощника, которых у нас нет, — только с значением в строке.
    extra: Vec<Column>,
    /// Колонки, к которым относятся ключи `vals`: пока правка ждёт, свои
    /// колонки могли убрать или завести заново.
    cols: Vec<Column>,
    home: Option<Home>,
}

/// Ключи строки — под нынешние колонки дела; колонка, которой в деле больше
/// нет, а значение есть, — в `extra`: «Взять правку» её вернёт. `whole` —
/// `cols` перечисляют все колонки помощника; иначе в них только нужные этой
/// строке, и «одна колонка этого вида» — не признак (ревьюер 24.12.2026).
fn rekey(line: &mut Line, columns: &[Column], whole: bool) {
    let (map, extra) = map_columns(columns, &line.cols, whole);
    line.vals = std::mem::take(&mut line.vals).into_iter().map(|(k, v)| (map.get(&k).cloned().unwrap_or(k), v)).collect();
    line.extra = extra.into_iter().filter(|c| line.vals.contains_key(&c.id)).collect();
    line.mapped = map.into_values().collect();
    line.mapped.sort();
    line.cols = columns.iter().filter(|c| line.mapped.contains(&c.id)).chain(&line.extra).cloned().collect();
}

/// Время создания дела-списка; `None` — дела нет или это не список.
fn made(conn: &Connection, arch: i64) -> Result<Option<String>, String> {
    conn.query_row(&statement("list_case_made")?, rusqlite::named_params! { ":arch": arch }, |r| r.get(0)).optional().map_err(s)
}

/// Отпечаток строки помощника — по его собственным ключам колонок, без файла
/// скана: переименование и перестановка колонок строку не меняют.
fn fingerprint(r: &Row) -> String {
    let mut parts = vec![text(&r.place), text(&r.block), r.no.map(|n| n.to_string()).unwrap_or_default(),
                         text(&r.page), text(&r.note)];
    parts.extend(r.vals.iter().filter(|(_, v)| !v.trim().is_empty()).map(|(k, v)| format!("{k}={}", v.trim())));
    crate::merge::hash_parts(&parts)
}

/// Название пункта у нас: объединённый — под оставшимся, известный — в
/// написании справочника (так его пишет и `row_save`).
fn spelled(conn: &Connection, name: &str) -> Result<String, String> {
    let name = our_place(conn, name)?;
    Ok(crate::records::place_spelling(conn, Some(&name))?.unwrap_or(name))
}

fn spell_line(conn: &Connection, line: &mut Line, columns: &[Column]) -> Result<(), String> {
    if let Some(p) = line.place.take().filter(|p| !p.trim().is_empty()) {
        line.place = Some(spelled(conn, &p)?);
    }
    for c in columns.iter().chain(&line.extra).filter(|c| lists::PLACE_KINDS.contains(&c.kind.as_str())) {
        if let Some(v) = line.vals.get_mut(&c.id) {
            *v = spelled(conn, v)?;
        }
    }
    Ok(())
}

// ----------------------------------------------------------------------------
//  Дело и колонки
// ----------------------------------------------------------------------------

/// «список «Список избирателей» 1917».
fn label(c: &ArchCase) -> String {
    let title = [&c.list_title, &c.title].into_iter().map(text).find(|v| !v.is_empty()).unwrap_or_else(|| "без названия".into());
    let year = c.list_year.map(|y| format!(" {y}")).unwrap_or_default();
    format!("список «{title}»{year}")
}

fn cipher(c: &ArchCase) -> [String; 3] {
    [normalize(&text(&c.fond)), normalize(&text(&c.opis)), normalize(&text(&c.delo))]
}

/// Наше дело для списка помощника, который ещё не сливали: тот же шифр, а
/// название, год и село совпадают или у одной из сторон пусты (в одном деле
/// бывают списки разных сёл и лет). Шифра у одной из сторон нет — по
/// названию и году. Второй ответ — наши списки с тем же шифром, которые не
/// подошли: о них окно скажет до «Слить».
fn find_case(conn: &Connection, t: &ArchCase, taken: &HashSet<i64>) -> Result<(Option<i64>, Vec<String>), String> {
    let (fits, exact, other) = fitting(conn, t, taken)?;
    // Подошли два — не выбирать: заведётся новое дело.
    Ok(match (fits.as_slice(), exact.as_slice()) {
        ([one], _) | (_, [one]) => (Some(*one), Vec::new()),
        _ => (None, other),
    })
}

/// Подходящие дела, из них — совпавшие полностью, и названия всех с тем же шифром.
fn fitting(conn: &Connection, t: &ArchCase, taken: &HashSet<i64>) -> Result<(Vec<i64>, Vec<i64>, Vec<String>), String> {
    let village = |c: &ArchCase| -> Result<String, String> {
        Ok(normalize(strip_place_type(&our_place(conn, &text(&c.village))?)))
    };
    let title = |c: &ArchCase| normalize_words(&text(&c.list_title));
    let near = |a: &str, b: &str| a.is_empty() || b.is_empty() || a == b;
    let (their_title, their_village, their_cipher) = (title(t), village(t)?, cipher(t));
    let blank = |c: &[String; 3]| c.iter().all(String::is_empty);
    let (mut fits, mut exact, mut other) = (Vec::new(), Vec::new(), Vec::new());
    for o in cases::all(conn)?.into_iter().filter(|o| o.is_list() && !taken.contains(&o.id)) {
        let (our_title, our_village, our_cipher) = (title(&o), village(&o)?, cipher(&o));
        let same_all = our_title == their_title && o.list_year == t.list_year;
        let one_cipher = !our_cipher[2].is_empty() && our_cipher == their_cipher;
        let fit = near(&our_village, &their_village) && if one_cipher {
            near(&our_title, &their_title) && (o.list_year.is_none() || t.list_year.is_none() || o.list_year == t.list_year)
        } else {
            (blank(&our_cipher) || blank(&their_cipher)) && !our_title.is_empty() && same_all
        };
        if fit {
            fits.push(o.id);
            if same_all && our_village == their_village {
                exact.push(o.id);
            }
        }
        if one_cipher {
            other.push(label(&o));
        }
    }
    Ok((fits, exact, other))
}

/// Наше дело: пустые реквизиты — из файла, разные — остаются наши (как у
/// дел метрических книг).
fn fill_case(conn: &Connection, id: i64, t: &ArchCase, report: &mut Report) -> Result<(), String> {
    let Some(mut mine) = cases::by_id(conn, id)? else { return Ok(()) };
    let name = label(&mine);
    let mut changed = false;
    {
        let slots: [(&str, &mut Option<String>, &Option<String>); 10] = [
            ("архив", &mut mine.archive, &t.archive), ("фонд", &mut mine.fond, &t.fond), ("опись", &mut mine.opis, &t.opis),
            ("дело", &mut mine.delo, &t.delo), ("церковь", &mut mine.church, &t.church), ("село", &mut mine.village, &t.village),
            ("волость", &mut mine.volost, &t.volost), ("уезд", &mut mine.uyezd, &t.uyezd),
            ("губерния", &mut mine.guberniya, &t.guberniya), ("название списка", &mut mine.list_title, &t.list_title),
        ];
        for (what, slot, theirs) in slots {
            let a = text(slot);
            let mut b = text(theirs);
            if what == "село" && !b.is_empty() {
                b = our_place(conn, &b)?;
            }
            if b.is_empty() || normalize(&a) == normalize(&b) {
                continue;
            }
            if a.is_empty() {
                report.case_filled.push(format!("{name}: {what} — «{b}»"));
                *slot = Some(b);
                changed = true;
            } else {
                report.case_diffs.push(format!("{name}: {what} — у вас «{a}», в файле «{b}» (осталось ваше)"));
            }
        }
    }
    match (mine.list_year, t.list_year) {
        (None, Some(y)) => {
            mine.list_year = Some(y);
            report.case_filled.push(format!("{name}: год — «{y}»"));
            changed = true;
        }
        (Some(a), Some(b)) if a != b =>
            report.case_diffs.push(format!("{name}: год — у вас «{a}», в файле «{b}» (осталось ваше)")),
        _ => {}
    }
    if changed {
        cases::save(conn, &mine, false)?;
    }
    Ok(())
}

/// Новое дело-список по делу помощника, с его колонками. Папка сканов, замки
/// и «дело набрано» — не переносятся.
fn new_case(conn: &Connection, t: &ArchCase, columns: &[Column]) -> Result<i64, String> {
    let mut c = t.clone();
    c.id = 0;
    c.done = false;
    if let Some(v) = c.village.take().filter(|v| !v.trim().is_empty()) {
        c.village = Some(our_place(conn, &v)?);
    }
    let id = cases::save(conn, &c, false)?.id;
    lists::columns_set(conn, id, columns)?;
    Ok(id)
}

/// Колонка помощника → наша: тот же ключ; ФИО, возраст и пол — по виду (они
/// в деле по одной); вид и название; один вид, если с обеих сторон осталось
/// по одной колонке (своих — «текст», «число», «да/нет» — так не угадать).
/// Последнее — только при `whole`: перечислены все колонки помощника.
/// Второй ответ — колонки, которых у нас нет.
fn map_columns(ours: &[Column], theirs: &[Column], whole: bool) -> (HashMap<String, String>, Vec<Column>) {
    let mut map: HashMap<String, String> = HashMap::new();
    let mut used: HashSet<String> = HashSet::new();
    let same_title = |a: &Column, b: &Column| a.kind == b.kind && normalize_words(&a.title) == normalize_words(&b.title);
    let rules: [&dyn Fn(&Column, &Column) -> bool; 3] = [
        &|a, b| a.id == b.id,
        &|a, b| a.kind == b.kind && lists::SINGLE.contains(&a.kind.as_str()),
        &same_title,
    ];
    for rule in rules {
        for t in theirs {
            if map.contains_key(&t.id) {
                continue;
            }
            if let Some(o) = ours.iter().find(|o| !used.contains(&o.id) && rule(o, t)) {
                used.insert(o.id.clone());
                map.insert(t.id.clone(), o.id.clone());
            }
        }
    }
    for t in theirs.iter().filter(|t| whole && !matches!(t.kind.as_str(), "text" | "number" | "bool")) {
        if map.contains_key(&t.id) {
            continue;
        }
        let rest: Vec<&Column> = ours.iter().filter(|o| !used.contains(&o.id) && o.kind == t.kind).collect();
        let alone = theirs.iter().filter(|x| x.kind == t.kind && !map.contains_key(&x.id)).count() == 1;
        if let ([one], true) = (rest.as_slice(), alone) {
            used.insert(one.id.clone());
            map.insert(t.id.clone(), one.id.clone());
        }
    }
    let extra = theirs.iter().filter(|t| !map.contains_key(&t.id)).cloned().collect();
    (map, extra)
}

/// Недостающие колонки строки — в конец нашего дела. Возвращает добавленные.
fn add_columns(conn: &Connection, arch: i64, extra: &[Column]) -> Result<Vec<Column>, String> {
    let mut columns = lists::case_get(conn, arch)?.columns;
    let new: Vec<Column> = extra.iter().filter(|c| !columns.iter().any(|o| o.id == c.id)).cloned().collect();
    if !new.is_empty() {
        columns.extend(new.iter().cloned());
        lists::check_columns(&columns)?;
        let json = serde_json::to_string(&columns).map_err(s)?;
        conn.execute(&statement("list_columns_set")?, rusqlite::named_params! { ":arch": arch, ":columns": json }).map_err(s)?;
    }
    Ok(new)
}

// ----------------------------------------------------------------------------
//  Сравнение строк
// ----------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
enum Field { Place, Block, No, Page, Note, Col(String) }

struct Diff { field: Field, title: String, ours: String, theirs: String }

impl Diff {
    fn key(&self) -> String {
        format!("{}: {} → {}", self.title, quoted(&self.ours), quoted(&self.theirs))
    }
    fn line(&self) -> String {
        format!("{}: у вас {}, у помощника {}", self.title, quoted(&self.ours), quoted(&self.theirs))
    }
}

fn diffs(ours: &Row, columns: &[Column], line: &Line) -> Vec<Diff> {
    let number = |n: Option<i64>| n.map(|n| n.to_string()).unwrap_or_default();
    let mut all = vec![
        Diff { field: Field::Place, title: "НП".into(), ours: text(&ours.place), theirs: text(&line.place) },
        Diff { field: Field::Block, title: "блок".into(), ours: text(&ours.block), theirs: text(&line.block) },
        Diff { field: Field::No, title: "номер".into(), ours: number(ours.no), theirs: number(line.no) },
        Diff { field: Field::Page, title: "страница".into(), ours: text(&ours.page), theirs: text(&line.page) },
        Diff { field: Field::Note, title: "комментарий".into(), ours: text(&ours.note), theirs: text(&line.note) },
    ];
    let known = columns.iter().filter(|c| line.mapped.contains(&c.id) || line.extra.iter().any(|x| x.id == c.id));
    let missing = line.extra.iter().filter(|x| !columns.iter().any(|c| c.id == x.id));
    for c in known.chain(missing) {
        let get = |v: &BTreeMap<String, String>| v.get(&c.id).map(|v| v.trim().to_string()).unwrap_or_default();
        all.push(Diff { field: Field::Col(c.id.clone()), title: c.title.clone(), ours: get(&ours.vals), theirs: get(&line.vals) });
    }
    all.retain(|d| squash(&d.ours) != squash(&d.theirs));
    all
}

fn fio_of(columns: &[Column], vals: &BTreeMap<String, String>) -> String {
    columns.iter().find(|c| c.kind == "fio").and_then(|c| vals.get(&c.id)).map(|v| v.trim().to_string()).unwrap_or_default()
}

fn shown(fio: &str) -> &str {
    if fio.is_empty() { "без имени" } else { fio }
}

/// «Список «…» 1917, № 5, стр. 3. Аксенов Петр Иванов» — заголовок строки сверки.
fn head(case: &ArchCase, row: &Row, columns: &[Column]) -> String {
    let mut out = label(case).replacen('с', "С", 1);
    if let Some(n) = row.no { out.push_str(&format!(", № {n}")); }
    if !text(&row.page).is_empty() { out.push_str(&format!(", стр. {}", text(&row.page))); }
    format!("{out}. {}", shown(&fio_of(columns, &row.vals)))
}

fn row_of(conn: &Connection, id: Option<i64>) -> Result<Option<(i64, Row)>, String> {
    let Some(id) = id else { return Ok(None) };
    let arch: Option<i64> = conn.query_row(&statement("list_row_arch")?, rusqlite::named_params! { ":id": id }, |r| r.get(0))
        .optional().map_err(s)?;
    let Some(arch) = arch else { return Ok(None) };
    Ok(lists::row_get(conn, id)?.map(|r| (arch, r)))
}

fn new_input(line: &Line) -> RowInput {
    RowInput {
        id: None, arch: line.arch, place: line.place.clone(), block: line.block.clone(), no: line.no, page: line.page.clone(),
        note: line.note.clone(), scan_file: Some(line.scan_file.clone()), vals: line.vals.clone(),
    }
}

/// Недостающие колонки, без которых правки `hit` не записать.
fn needed(line: &Line, hit: &[&Diff]) -> Vec<Column> {
    line.extra.iter().filter(|c| hit.iter().any(|d| d.field == Field::Col(c.id.clone()))).cloned().collect()
}

/// Наша строка с правками `hit`: скан и колонки, которых у помощника нет,
/// остаются нашими.
fn patched(arch: i64, ours: &Row, line: &Line, hit: &[&Diff]) -> RowInput {
    let mut to = RowInput {
        id: Some(ours.id), arch, place: ours.place.clone(), block: ours.block.clone(), no: ours.no, page: ours.page.clone(),
        note: ours.note.clone(), scan_file: None, vals: ours.vals.clone(),
    };
    for d in hit {
        match &d.field {
            Field::Place => to.place = line.place.clone(),
            Field::Block => to.block = line.block.clone(),
            Field::No => to.no = line.no,
            Field::Page => to.page = line.page.clone(),
            Field::Note => to.note = line.note.clone(),
            Field::Col(id) => { to.vals.insert(id.clone(), line.vals.get(id).cloned().unwrap_or_default()); }
        }
    }
    to
}

// ----------------------------------------------------------------------------
//  Слияние
// ----------------------------------------------------------------------------

struct Origin { id: i64, row: Option<i64>, print: String, pending: Option<String> }

fn origins(conn: &Connection, uid: &str) -> Result<HashMap<i64, Origin>, String> {
    let mut stmt = conn.prepare(&statement("merge_list_origins")?).map_err(s)?;
    let rows = stmt.query_map(rusqlite::named_params! { ":uid": uid }, |r| Ok((r.get::<_, i64>(0)?, Origin {
        id: r.get(1)?, row: r.get(2)?, print: r.get(3)?, pending: r.get(4)?,
    }))).map_err(s)?;
    rows.collect::<Result<_, _>>().map_err(s)
}

/// Наша строка в указателе дублей: только набранные до слияния.
struct Known { id: i64, place: String, fio: String, shown: String }

type Spot = (String, Option<i64>);

fn spot(page: &Option<String>, no: Option<i64>) -> Spot {
    (text(page).to_lowercase().split_whitespace().collect(), no)
}

/// Перенести строки списков `src`. `touched` — пункты строк: их карточки
/// дополнит `merge::run`. Возвращает дела, в которые легли новые строки.
pub(crate) fn merge(conn: &Connection, theirs: &[TheirList], uid: &str, report: &mut Report, touched: &mut HashSet<String>)
    -> Result<Vec<i64>, String>
{
    let known = origins(conn, uid)?;
    let linked: HashSet<i64> = known.values().filter_map(|o| o.row).collect();
    let mut seen: HashSet<i64> = HashSet::new();
    let mut taken: HashSet<i64> = HashSet::new();
    let mut grown = Vec::new();
    for list in theirs {
        let t = &list.case;
        // Дело, где уже лежат строки этого списка: шифр и название с тех пор
        // могли поправить у себя.
        let mut homes: BTreeMap<i64, usize> = BTreeMap::new();
        for r in &list.rows {
            if let Some((arch, _)) = row_of(conn, known.get(&r.id).and_then(|o| o.row))? {
                *homes.entry(arch).or_default() += 1;
            }
        }
        let remembered = homes.into_iter().max_by_key(|(_, n)| *n).map(|(arch, _)| arch);
        let found = match remembered {
            Some(id) => Some(id),
            None => {
                let (id, other) = find_case(conn, t, &taken)?;
                for o in other {
                    report.warnings.push(format!(
                        "У вас есть {o} с тем же шифром, что {} в файле. Это один и тот же список — сделайте у себя такие же название, год и село и выберите файл снова; иначе для него будет заведено новое дело.",
                        label(t)));
                }
                id
            }
        };
        let created = found.is_none();
        let arch = match found {
            Some(id) => { fill_case(conn, id, t, report)?; id }
            None => new_case(conn, t, &list.columns)?,
        };
        taken.insert(arch);
        let case = cases::by_id(conn, arch)?.ok_or("дело-список пропало при слиянии")?;
        let born = if created { String::new() } else { made(conn, arch)?.unwrap_or_default() };
        let mut columns = lists::case_get(conn, arch)?.columns;
        let (map, extra) = map_columns(&columns, &list.columns, true);
        let ours = lists::rows(conn, arch)?;
        let mut count = ListCount { title: label(&case).replacen("список ", "", 1), ours: ours.len() as i64,
                                    theirs: list.rows.len() as i64, added: 0 };
        let mut index: HashMap<Spot, Vec<Known>> = HashMap::new();
        for r in &ours {
            let fio = fio_of(&columns, &r.vals);
            index.entry(spot(&r.page, r.no)).or_default().push(Known {
                id: r.id, place: normalize(&text(&r.place)), shown: shown(&fio).to_string(), fio: normalize_words(&fio),
            });
        }
        // Одна наша строка — дубль одной строки помощника: тёзки без номера
        // на одной странице не должны пропасть.
        let mut absorbed: HashSet<i64> = linked.clone();

        for r in &list.rows {
            seen.insert(r.id);
            let print = fingerprint(r);
            let mut line = Line {
                arch, made: born.clone(), place: r.place.clone(), block: r.block.clone(), no: r.no, page: r.page.clone(), note: r.note.clone(),
                scan_file: r.scan_file.clone(), vals: BTreeMap::new(), mapped: map.values().cloned().collect(),
                extra: Vec::new(), cols: Vec::new(), home: None,
            };
            line.mapped.sort();
            for (id, v) in r.vals.iter().filter(|(_, v)| !v.trim().is_empty()) {
                if let Some(our) = map.get(id) {
                    line.vals.insert(our.clone(), v.trim().to_string());
                } else if let Some(c) = extra.iter().find(|c| &c.id == id) {
                    line.vals.insert(id.clone(), v.trim().to_string());
                    line.extra.push(c.clone());
                }
            }
            line.cols = columns.iter().filter(|c| line.mapped.contains(&c.id)).chain(&line.extra).cloned().collect();
            spell_line(conn, &mut line, &columns)?;
            let fio = {
                let all: Vec<Column> = columns.iter().chain(&line.extra).cloned().collect();
                fio_of(&all, &line.vals)
            };

            if let Some(o) = known.get(&r.id) {
                let mine = row_of(conn, o.row)?;
                if mine.is_some() && print == o.print {
                    if o.pending.is_some() {
                        // Ждала правка, а помощник вернул как было.
                        pending_set(conn, o.id, None)?;
                        close(conn, o.id)?;
                    }
                    report.known += 1;
                    continue;
                }
                if o.pending.as_deref() == Some(print.as_str()) {
                    report.known += 1; // об этом уже спрашивали
                    continue;
                }
                let where_ = format!("{}, {}", label(&case), shown(&fio));
                match &mine {
                    Some((our_arch, row)) => {
                        // Строка могла лежать в другом нашем деле — колонки его.
                        let own = if *our_arch == arch { columns.clone() } else { lists::case_get(conn, *our_arch)?.columns };
                        if *our_arch != arch {
                            rekey(&mut line, &own, false);
                        }
                        let lines: Vec<String> = diffs(row, &own, &line).iter().map(Diff::line).collect();
                        if lines.is_empty() {
                            accept(conn, o.id, row.id, &print)?;
                            report.known += 1;
                            continue;
                        }
                        drop_open(conn, o.id)?;
                        review(conn, "merge_edit", &format!(
                            "помощник поправил строку ({where_}): {}. «Взять правку» заменит вашу строку версией помощника целиком",
                            brief(&lines)), Some(row.id), Some(o.id))?;
                        report.edits += 1;
                    }
                    None => {
                        line.home = Some(Home { case: t.clone(), columns: list.columns.clone(), vals: r.vals.clone() });
                        if created {
                            line.arch = 0; // нет других новых строк — дело уйдёт, а номер достанется другому
                        }
                        drop_open(conn, o.id)?;
                        review(conn, "merge_deleted", &format!(
                            "у вас эта строка удалена, а в файле помощника она есть: {where_}{}{}",
                            r.no.map(|n| format!(", № {n}")).unwrap_or_default(),
                            if text(&r.page).is_empty() { String::new() } else { format!(", стр. {}", text(&r.page)) }), None, Some(o.id))?;
                        report.deleted += 1;
                    }
                }
                pending_set(conn, o.id, Some((&serde_json::to_string(&line).map_err(s)?, &print)))?;
                continue;
            }

            // Новая для нас строка: нет ли такой же, набранной у нас?
            let place = normalize(&text(&line.place));
            let name = normalize_words(&fio);
            let here: Vec<&Known> = index.get(&spot(&line.page, line.no)).into_iter().flatten()
                .filter(|k| k.place.is_empty() || place.is_empty() || k.place == place).collect();
            let placed = line.no.is_some() || !text(&line.page).is_empty();
            let same = here.iter().find(|k| k.fio == name && !absorbed.contains(&k.id)
                    && (line.no.is_some() || (placed && !name.is_empty())))
                // С номером строка та же, даже если её уже слили (помощник набрал дважды).
                .or_else(|| here.iter().find(|k| line.no.is_some() && !name.is_empty() && k.fio == name));
            if let Some(same) = same {
                absorbed.insert(same.id);
                origin_add(conn, uid, r.id, same.id, &print)?;
                report.duplicates += 1;
                continue;
            }
            for c in add_columns(conn, arch, &line.extra)? {
                report.columns_new.push(format!("{}: «{}»", label(&case), c.title));
                columns.push(c);
            }
            let id = lists::row_save(conn, &new_input(&line)).map_err(|e| format!("строка списка № {} файла не перенесена: {e}", r.id))?;
            origin_add(conn, uid, r.id, id, &print)?;
            for name in line.place.iter().chain(columns.iter().filter(|c| lists::PLACE_KINDS.contains(&c.kind.as_str()))
                    .filter_map(|c| line.vals.get(&c.id))) {
                touched.insert(normalize(name));
            }
            report.added += 1;
            count.added += 1;
            if line.no.is_some() {
                let at = format!("{}, № {}{}", label(&case), line.no.unwrap_or_default(),
                                 if text(&line.page).is_empty() { String::new() } else { format!(", стр. {}", text(&line.page)) });
                for twin in &here {
                    review(conn, "merge_twin", &format!(
                        "та же страница и тот же номер, что у вашей строки ({at}): у вас — {}, в файле помощника — {}. Сохранены обе: сверьте по скану и поправьте или удалите неверную",
                        twin.shown, shown(&fio)), Some(id), None)?;
                    review(conn, "merge_twin", &format!(
                        "в файле помощника на этом месте списка ({at}) другая строка: {} — она добавлена рядом с вашей ({}). Сверьте по скану и поправьте или удалите неверную",
                        shown(&fio), twin.shown), Some(twin.id), None)?;
                    report.twins += 1;
                }
            }
        }
        if count.added > 0 {
            grown.push(arch);
            if created {
                report.cases_new.push(label(&case));
            }
        } else if created {
            // Новых строк нет (все удалены у нас) — пустое дело не оставлять.
            cases::delete(conn, arch)?;
        }
        report.lists.push(count);
    }
    report.gone += known.keys().filter(|id| !seen.contains(id)).count() as i64;
    Ok(grown)
}

fn origin_add(conn: &Connection, uid: &str, source: i64, row: i64, print: &str) -> Result<(), String> {
    conn.execute(&statement("merge_list_origin_add")?, rusqlite::named_params! {
        ":uid": uid, ":source_row": source, ":row_id": row, ":fingerprint": print,
    }).map(|_| ()).map_err(s)
}

fn pending_set(conn: &Connection, origin: i64, what: Option<(&str, &str)>) -> Result<(), String> {
    conn.execute(&statement("merge_list_origin_pending")?, rusqlite::named_params! {
        ":id": origin, ":pending": what.map(|w| w.0), ":pending_fp": what.map(|w| w.1),
    }).map(|_| ()).map_err(s)
}

fn accept(conn: &Connection, origin: i64, row: i64, print: &str) -> Result<(), String> {
    conn.execute(&statement("merge_list_origin_accept")?, rusqlite::named_params! {
        ":id": origin, ":row_id": row, ":fingerprint": print,
    }).map_err(s)?;
    close(conn, origin)
}

fn close(conn: &Connection, origin: i64) -> Result<(), String> {
    conn.execute(&statement("merge_list_review_close")?, rusqlite::named_params! { ":origin_id": origin }).map(|_| ()).map_err(s)
}

fn drop_open(conn: &Connection, origin: i64) -> Result<(), String> {
    conn.execute(&statement("merge_list_review_drop_open")?, rusqlite::named_params! { ":origin_id": origin }).map(|_| ()).map_err(s)
}

fn review(conn: &Connection, kind: &str, text: &str, row: Option<i64>, origin: Option<i64>) -> Result<(), String> {
    conn.execute(&statement("merge_list_review_add")?, rusqlite::named_params! {
        ":kind": kind, ":text": text, ":row_id": row, ":origin_id": origin,
    }).map(|_| ()).map_err(s)
}

// ----------------------------------------------------------------------------
//  Список на сверку
// ----------------------------------------------------------------------------

/// Правка, ждущая решения: память слияния, наша строка (есть — её дело) и
/// строка помощника.
struct Pending { origin: i64, print: String, ours: Option<(i64, Row)>, line: Line }

fn pending(conn: &Connection, origin: i64) -> Result<Option<Pending>, String> {
    let row: Option<(Option<i64>, Option<String>, Option<String>)> = conn
        .query_row(&statement("merge_list_origin_by_id")?, rusqlite::named_params! { ":id": origin }, |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional().map_err(s)?;
    let Some((row_id, Some(json), Some(print))) = row else { return Ok(None) };
    let mut line: Line = serde_json::from_str(&json).map_err(|e| format!("строка помощника не читается: {e}"))?;
    let ours = row_of(conn, row_id)?;
    // Удалённую строку раскладывает `settle`: дело для неё ещё не выбрано.
    if let Some((arch, _)) = &ours {
        let columns = lists::case_get(conn, *arch)?.columns;
        rekey(&mut line, &columns, false);
        // Пункт, объединённый у нас, пока правка ждала, — под оставшимся названием.
        spell_line(conn, &mut line, &columns)?;
    }
    Ok(Some(Pending { origin, print, ours, line }))
}

const GONE: &str = "правка помощника уже взята или отменена следующим слиянием";

/// «Взять правку» / «Вернуть» — строка помощника целиком.
pub(crate) fn take(conn: &Connection, origin: i64) -> Result<Taken, String> {
    let Some(mut p) = pending(conn, origin)? else { return Err(GONE.into()) };
    let tx = conn.unchecked_transaction().map_err(s)?;
    let id = match &p.ours {
        Some((arch, row)) => {
            let columns = lists::case_get(&tx, *arch)?.columns;
            let all = diffs(row, &columns, &p.line);
            add_columns(&tx, *arch, &needed(&p.line, &all.iter().collect::<Vec<_>>()))?;
            lists::row_save(&tx, &patched(*arch, row, &p.line, &all.iter().collect::<Vec<_>>()))?
        }
        None => {
            settle(&tx, &mut p.line)?;
            add_columns(&tx, p.line.arch, &p.line.extra)?;
            lists::row_save(&tx, &new_input(&p.line))?
        }
    };
    accept(&tx, p.origin, id, &p.print)?;
    tx.commit().map_err(s)?;
    Ok(Taken { entry_id: id, section: lists::SECTION, restored: p.ours.is_none() })
}

/// Место удалённой строки: прежнее дело, а если его удалили — подходящее наше
/// или новое. Ключи — всегда от колонок помощника: с тех пор могли поменяться
/// и дело, и его колонки (проверяющий и ревьюер 24.12.2026).
fn settle(conn: &Connection, line: &mut Line) -> Result<(), String> {
    let home = line.home.clone().ok_or("дела-списка, где была эта строка, у вас уже нет: слейте файл помощника ещё раз")?;
    if made(conn, line.arch)?.is_none_or(|m| m != line.made) {
        // Одинаковых два — первое: иначе каждая строка завела бы своё дело.
        let (fits, exact, _) = fitting(conn, &home.case, &HashSet::new())?;
        line.arch = match (exact.first(), fits.as_slice()) {
            (Some(id), _) | (None, [id]) => *id,
            _ => new_case(conn, &home.case, &home.columns)?,
        };
    }
    line.vals = home.vals.into_iter().filter(|(_, v)| !v.trim().is_empty()).collect();
    line.cols = home.columns;
    let columns = lists::case_get(conn, line.arch)?.columns;
    rekey(line, &columns, true);
    spell_line(conn, line, &columns)
}

fn open_pieces(conn: &Connection, review_id: i64, arch: i64, ours: &Row, line: &Line) -> Result<Vec<Piece>, String> {
    let kept = kept(conn, review_id)?;
    let columns = lists::case_get(conn, arch)?.columns;
    let mut out: Vec<Piece> = Vec::new();
    for d in diffs(ours, &columns, line) {
        let key = d.key();
        if !kept.contains(&key) && !out.iter().any(|p| p.key == key) {
            out.push(Piece { key, who: Vec::new() });
        }
    }
    Ok(out)
}

/// Строка «помощник поправил» для окна сверки. Правки уже нет — `None`.
pub(crate) fn edit_view(conn: &Connection, review_id: i64, origin: i64) -> Result<Option<EditView>, String> {
    let Some(Pending { ours: Some((arch, row)), line, .. }) = pending(conn, origin)? else { return Ok(None) };
    let Some(case) = cases::by_id(conn, arch)? else { return Ok(None) };
    let pieces = open_pieces(conn, review_id, arch, &row, &line)?;
    Ok(Some(EditView { head: head(&case, &row, &lists::case_get(conn, arch)?.columns), pieces, other: Vec::new() }))
}

/// Одна правка — взять или оставить свою. Возвращает: строка закрыта.
pub(crate) fn piece(conn: &Connection, review_id: i64, origin: i64, key: &str, take: bool) -> Result<bool, String> {
    let Some(Pending { print, ours: Some((arch, row)), line, .. }) = pending(conn, origin)? else { return Err(GONE.into()) };
    let tx = conn.unchecked_transaction().map_err(s)?;
    let mut now = row;
    if take {
        let columns = lists::case_get(&tx, arch)?.columns;
        let all = diffs(&now, &columns, &line);
        let hit: Vec<&Diff> = all.iter().filter(|d| d.key() == key).collect();
        if hit.is_empty() {
            return Err("в записи этой правки уже нет — её поправили после слияния; решите строку по одной".into());
        }
        add_columns(&tx, arch, &needed(&line, &hit))?;
        lists::row_save(&tx, &patched(arch, &now, &line, &hit))?;
        now = lists::row_get(&tx, now.id)?.ok_or("строка пропала при сохранении")?;
    } else {
        let mut all = kept(&tx, review_id)?;
        if !all.iter().any(|k| k == key) {
            all.push(key.to_string());
        }
        tx.execute(&statement("review_kept_set")?, rusqlite::named_params! { ":id": review_id, ":kept": all.join("\n") }).map_err(s)?;
    }
    let closed = open_pieces(&tx, review_id, arch, &now, &line)?.is_empty();
    if closed {
        if take && kept(&tx, review_id)?.is_empty() {
            accept(&tx, origin, now.id, &print)?;
        } else {
            tx.execute(&statement("review_done")?, rusqlite::named_params! { ":id": review_id, ":done": 1 }).map_err(s)?;
        }
    }
    tx.commit().map_err(s)?;
    Ok(closed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::merge::{edit_view, piece_many, roles, run, take};
    use std::path::{Path, PathBuf};

    struct Db(PathBuf, Option<Connection>);
    impl std::ops::Deref for Db {
        type Target = Connection;
        fn deref(&self) -> &Connection { self.1.as_ref().unwrap() }
    }
    impl Drop for Db {
        fn drop(&mut self) {
            self.1.take();
            let _ = std::fs::remove_file(&self.0);
        }
    }

    fn fresh(tag: &str) -> Option<Db> {
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест слияния списков пропущен");
            return None;
        }
        let path = std::env::temp_dir().join(format!("genmetric-lists-{tag}-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        conn.execute(&statement("merge_uid_ensure").unwrap(), []).unwrap();
        Some(Db(path, Some(conn)))
    }

    fn col(id: &str, kind: &str, title: &str) -> Column {
        Column { id: id.into(), kind: kind.into(), title: title.into(), repeat: false }
    }

    fn list(conn: &Connection, delo: &str, title: &str, village: &str, columns: &[Column]) -> i64 {
        let some = |v: &str| (!v.is_empty()).then(|| v.to_string());
        let c = ArchCase { fond: Some("5".into()), opis: Some("1".into()), delo: some(delo), village: some(village),
                           doc_kind: Some("list".into()), list_title: some(title), list_year: Some(1917), ..Default::default() };
        let id = cases::save(conn, &c, false).unwrap().id;
        lists::columns_set(conn, id, columns).unwrap();
        id
    }

    fn row(conn: &Connection, arch: i64, page: &str, no: Option<i64>, vals: &[(&str, &str)]) -> i64 {
        lists::row_save(conn, &RowInput {
            arch, no, page: (!page.is_empty()).then(|| page.to_string()), place: Some("Тестово".into()),
            vals: vals.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), ..Default::default()
        }).unwrap()
    }

    fn num(conn: &Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    fn open_reviews(conn: &Connection, kind: &str) -> Vec<i64> {
        conn.prepare(&format!("SELECT id FROM review_item WHERE kind = '{kind}' AND done = 0 ORDER BY id")).unwrap()
            .query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect()
    }

    /// Вся история списка: новый, повтор, правка, удаление у нас и у помощника.
    #[test]
    fn list_story() {
        let (Some(ours), Some(theirs)) = (fresh("ours"), fresh("theirs")) else { return };
        let columns = [col("a", "fio", "ФИО"), col("b", "age", "Возраст"), col("c", "occupation", "Занятие")];
        let arch = list(&theirs, "7", "Список избирателей", "Тестово", &columns);
        for (n, name) in [(1, "Аксенов Петр Иванов"), (2, "Аксенова Мария Петрова"), (3, "Туев Иван Фомин")] {
            row(&theirs, arch, "1", Some(n), &[("a", name), ("b", "40"), ("c", "хлебопашец")]);
        }
        theirs.execute("UPDATE list_row SET scan_file = 'их.jpg'", []).unwrap();

        // Предпросмотр ничего не оставляет, числа — как у слияния.
        let before = num(&ours, "SELECT count(*) FROM arch_case");
        let plan = run(&ours, &theirs, "п.sqlite", false).unwrap();
        assert_eq!((plan.total, plan.added, plan.to_review()), (3, 3, 0), "{plan:?}");
        assert!(plan.warnings.iter().all(|w| !w.contains("сливать нечего")), "файл только со списками сливается: {plan:?}");
        assert_eq!(num(&ours, "SELECT count(*) FROM list_row") + num(&ours, "SELECT count(*) FROM merge_list_origin"), 0);
        assert_eq!(num(&ours, "SELECT count(*) FROM arch_case"), before);
        let done = run(&ours, &theirs, "п.sqlite", true).unwrap();
        assert_eq!(done.added, 3);
        assert_eq!(done.lists, vec![ListCount { title: "«Список избирателей» 1917".into(), ours: 0, theirs: 3, added: 3 }]);
        assert_eq!(done.cases_new, vec!["список «Список избирателей» 1917"]);
        assert_eq!(num(&ours, "SELECT count(*) FROM list_row WHERE scan_file = 'их.jpg' AND birth_year = 1877 AND first_name IS NOT NULL"), 3);

        // Второй раз — ничего; шифр и название у нас поправили — дело то же.
        ours.execute("UPDATE arch_case SET delo = '8', list_title = 'Другое' WHERE doc_kind = 'list'", []).unwrap();
        let again = run(&ours, &theirs, "п.sqlite", true).unwrap();
        assert_eq!((again.added, again.known, again.to_review(), again.cases_new.len()), (0, 3, 0, 0), "{again:?}");
        assert_eq!(num(&ours, "SELECT count(*) FROM arch_case WHERE doc_kind = 'list'"), 1);

        // Помощник поправил занятие у всех и возраст у одного: наши не меняются.
        theirs.execute("UPDATE list_row SET vals = json_set(vals, '$.c', 'земледелец')", []).unwrap();
        theirs.execute("UPDATE list_row SET vals = json_set(vals, '$.b', '41') WHERE no = 2", []).unwrap();
        ours.execute("UPDATE list_row SET scan_file = 'наш.jpg' WHERE no = 1", []).unwrap();
        let edited = run(&ours, &theirs, "п.sqlite", true).unwrap();
        assert_eq!((edited.edits, edited.known, edited.added), (3, 0, 0), "{edited:?}");
        assert_eq!(num(&ours, "SELECT count(*) FROM list_row WHERE vals LIKE '%земледелец%'"), 0, "наше не тронуто");
        assert_eq!(run(&ours, &theirs, "п.sqlite", true).unwrap().to_review(), 0, "второй раз не спрашивает");
        let ids = open_reviews(&ours, "merge_edit");
        let roles = roles(&ours).unwrap();
        let view = edit_view(&ours, ids[1], &roles).unwrap().unwrap();
        assert_eq!(view.head, "Список «Другое» 1917, № 2, стр. 1. Аксенова Мария Петрова");
        let key = "Занятие: «хлебопашец» → «земледелец»";
        assert_eq!(view.pieces.iter().map(|p| p.key.as_str()).collect::<Vec<_>>(), vec!["Возраст: «40» → «41»", key]);
        let many = piece_many(&ours, &ids, key, true).unwrap();
        assert_eq!((many.closed, many.left, many.failed.len()), (2, 1, 0), "{many:?}");
        let keep = piece_many(&ours, &ids[1..2], "Возраст: «40» → «41»", false).unwrap();
        assert_eq!(keep.closed, 1);
        assert_eq!(num(&ours, "SELECT count(*) FROM list_row WHERE vals LIKE '%земледелец%' AND birth_year = 1877"), 3);
        assert_eq!(num(&ours, "SELECT count(*) FROM list_row WHERE scan_file = 'наш.jpg'"), 1, "скан наш");
        assert_eq!(num(&ours, "SELECT count(*) FROM review_item WHERE done = 0 AND kind <> 'note'"), 0);
        assert_eq!(run(&ours, &theirs, "п.sqlite", true).unwrap().to_review(), 0, "оставленное своим не возвращается");

        // «Взять правку» целиком.
        theirs.execute("UPDATE list_row SET no = 30, vals = json_set(vals, '$.b', '50') WHERE no = 3", []).unwrap();
        run(&ours, &theirs, "п.sqlite", true).unwrap();
        let id = open_reviews(&ours, "merge_edit")[0];
        let t = take(&ours, id).unwrap();
        assert_eq!((t.section, t.restored), (4, false));
        assert_eq!(num(&ours, "SELECT count(*) FROM list_row WHERE no = 30 AND birth_year = 1867"), 1);
        assert!(take(&ours, id).is_err(), "вторично взять нечего");

        // Мы удалили все строки и само дело: помощник их не возвращает молча;
        // «Вернуть» двух строк — одно дело, а не два.
        let all: Vec<i64> = ours.prepare("SELECT id FROM list_row").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        for id in all { assert!(lists::row_delete(&ours, id).unwrap()); }
        assert!(cases::delete(&ours, num(&ours, "SELECT id FROM arch_case WHERE doc_kind = 'list'")).unwrap());
        let gone = run(&ours, &theirs, "п.sqlite", true).unwrap();
        assert_eq!((gone.deleted, gone.added, gone.cases_new.len()), (3, 0, 0), "{gone:?}");
        assert_eq!(num(&ours, "SELECT count(*) FROM arch_case WHERE doc_kind = 'list'"), 0, "пустое дело не осталось");
        let ids = open_reviews(&ours, "merge_deleted");
        assert!(take(&ours, ids[0]).unwrap().restored && take(&ours, ids[1]).unwrap().restored);
        assert_eq!(num(&ours, "SELECT count(*) FROM arch_case WHERE doc_kind = 'list'"), 1);
        assert_eq!(num(&ours, "SELECT count(*) FROM list_row WHERE vals LIKE '%земледелец%' AND surname LIKE 'Аксенов%'"), 2);
        // Помощник удалил — у нас остаётся.
        lists::row_delete(&theirs, 1).unwrap();
        let last = run(&ours, &theirs, "п.sqlite", true).unwrap();
        assert_eq!((last.gone, last.known, num(&ours, "SELECT count(*) FROM list_row")), (1, 2, 2), "{last:?}");
        assert_eq!(num(&theirs, "SELECT count(*) FROM merge_list_origin"), 0, "файл помощника не тронут");
    }

    /// Дубли и колонки: у нас тот же список с другими ключами, названиями и порядком.
    #[test]
    fn twins_and_columns() {
        let (Some(ours), Some(theirs)) = (fresh("tw-ours"), fresh("tw-theirs")) else { return };
        let mine = list(&ours, "7", "Избиратели", "", &[col("x1", "occupation", "Род занятий"), col("x2", "fio", "Фамилия, имя"),
                                                        col("x3", "text", "Отметка")]);
        row(&ours, mine, "1", Some(1), &[("x2", "Аксёнов Петр Иванов"), ("x3", "моя")]);
        row(&ours, mine, "1", Some(2), &[("x2", "Туев Иван Фомин")]);
        row(&ours, mine, "2", None, &[("x2", "Рыбин Лука Ильин")]);
        let arch = list(&theirs, "7", "Избиратели", "Тестово", &[col("a", "fio", "ФИО"), col("b", "occupation", "Занятие"),
                                                                  col("t", "text", "Грамотность"), col("e", "text", "Пустая")]);
        row(&theirs, arch, "1", Some(1), &[("a", "Аксеновъ Петръ Ивановъ"), ("b", "кузнец")]);
        row(&theirs, arch, "1", Some(2), &[("a", "Зуев Иван Фомин"), ("b", "кузнец"), ("t", "да")]);
        // Тёзки без номера на одной странице: второй не дубль первого.
        row(&theirs, arch, "2", None, &[("a", "Рыбин Лука Ильин")]);
        row(&theirs, arch, "2", None, &[("a", "Рыбин Лука Ильин")]);
        // Список другого села того же дела — отдельно, со словами до «Слить».
        let other = list(&theirs, "7", "Избиратели Опытова", "Опытово", &[col("q", "fio", "ФИО")]);
        row(&theirs, other, "1", Some(1), &[("q", "Аксенов Петр Иванов")]);

        let r = run(&ours, &theirs, "п.sqlite", true).unwrap();
        assert_eq!((r.added, r.duplicates, r.twins), (3, 2, 1), "{r:?}");
        assert_eq!(r.columns_new, vec!["список «Избиратели» 1917: «Грамотность»"], "пустая колонка не добавляется");
        assert_eq!(r.case_filled, vec!["список «Избиратели» 1917: село — «Тестово»"]);
        assert_eq!(r.cases_new.len(), 1, "{r:?}");
        // О похожем списке (шифр тот же, год другой) окно говорит до «Слить».
        let near = ArchCase { fond: Some("5".into()), opis: Some("1".into()), delo: Some("7".into()), doc_kind: Some("list".into()),
                              list_title: Some("Избиратели".into()), list_year: Some(1906), ..Default::default() };
        let (found, other_lists) = find_case(&ours, &near, &HashSet::new()).unwrap();
        assert_eq!((found, other_lists.len()), (None, 2), "{other_lists:?}");
        let columns = lists::case_get(&ours, mine).unwrap().columns;
        assert_eq!(columns.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), vec!["x1", "x2", "x3", "t"], "наши — на месте");
        assert_eq!(num(&ours, "SELECT count(*) FROM list_row WHERE json_extract(vals, '$.x1') = 'кузнец' AND json_extract(vals, '$.t') = 'да'"), 1);
        assert_eq!(open_reviews(&ours, "merge_twin").len(), 2, "обе строки одного места — на сверке");
        assert_eq!(num(&ours, "SELECT count(*) FROM review_item WHERE kind = 'merge_twin' AND entry_id IS NULL AND list_row_id IS NOT NULL"), 2);

        // Правка со значением в колонке, которой у нас нет: колонка появляется,
        // только когда правку взяли; наша «Отметка» цела.
        theirs.execute("UPDATE list_row SET vals = json_set(vals, '$.e', 'есть') WHERE no = 1 AND arch_id = ?1", [arch]).unwrap();
        run(&ours, &theirs, "п.sqlite", true).unwrap();
        assert_eq!(lists::case_get(&ours, mine).unwrap().columns.len(), 4);
        let id = open_reviews(&ours, "merge_edit");
        take(&ours, id[0]).unwrap();
        assert_eq!(lists::case_get(&ours, mine).unwrap().columns.len(), 5);
        assert_eq!(num(&ours, "SELECT count(*) FROM list_row WHERE json_extract(vals, '$.e') = 'есть' AND json_extract(vals, '$.x3') = 'моя'"), 1);

        // Удаление строки закрывает её строки сверки, а не чужие.
        let twin = num(&ours, "SELECT min(list_row_id) FROM review_item WHERE kind = 'merge_twin' AND done = 0");
        lists::row_delete(&ours, twin).unwrap();
        assert_eq!(open_reviews(&ours, "merge_twin").len(), 1);
    }

    /// Пункт, объединённый у нас, приходит под оставшимся названием; карточка
    /// пункта списка дополняется; имя, связанное помощником со словарём, узнаётся.
    fn ids(conn: &Connection, sql: &str) -> Vec<i64> {
        conn.prepare(sql).unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect()
    }
    fn drop_rows(conn: &Connection) {
        for id in ids(conn, "SELECT id FROM list_row") { lists::row_delete(conn, id).unwrap(); }
    }
    fn drop_lists(conn: &Connection) {
        for id in ids(conn, "SELECT id FROM arch_case WHERE doc_kind = 'list'") { assert!(cases::delete(conn, id).unwrap()); }
    }
    fn restore_all(conn: &Connection) {
        for id in ids(conn, "SELECT id FROM review_item WHERE kind = 'merge_deleted' AND done = 0") { take(conn, id).unwrap(); }
    }
    /// Что видно в форме: «название списка: ФИО / занятие» по колонкам дела.
    fn visible(conn: &Connection) -> Vec<String> {
        let mut out = Vec::new();
        for c in cases::all(conn).unwrap().into_iter().filter(ArchCase::is_list) {
            let columns = lists::case_get(conn, c.id).unwrap().columns;
            for r in lists::rows(conn, c.id).unwrap() {
                let of = |kind: &str| columns.iter().find(|c| c.kind == kind).and_then(|c| r.vals.get(&c.id)).cloned().unwrap_or_default();
                out.push(format!("{}: {} / {}", text(&c.list_title), of("fio"), of("occupation")));
            }
        }
        out.sort();
        out
    }

    /// Номер удалённого дела достаётся следующему: «Вернуть» не кладёт строку
    /// в чужой список (проверяющий и ревьюер 24.12.2026).
    #[test]
    fn restored_to_own_list() {
        let (Some(ours), Some(theirs)) = (fresh("re-ours"), fresh("re-theirs")) else { return };
        let a = list(&theirs, "7", "Избиратели", "Тестово", &[col("a", "fio", "ФИО")]);
        row(&theirs, a, "1", Some(1), &[("a", "Аксенов Петр Иванов")]);
        let b = list(&theirs, "8", "Перепись", "Тестово", &[col("b", "fio", "ФИО")]);
        row(&theirs, b, "1", Some(1), &[("b", "Туев Иван Фомин")]);
        run(&ours, &theirs, "п", true).unwrap();
        drop_rows(&ours);
        drop_lists(&ours);
        assert_eq!(run(&ours, &theirs, "п", true).unwrap().deleted, 2);
        let own = list(&ours, "99", "Исповедные", "Опытово", &[col("z", "fio", "Имя")]);
        row(&ours, own, "5", Some(1), &[("z", "Рыбин Лука Ильин")]);
        restore_all(&ours);
        assert_eq!(visible(&ours), ["Избиратели: Аксенов Петр Иванов / ", "Исповедные: Рыбин Лука Ильин / ", "Перепись: Туев Иван Фомин / "]);

        // Дело удалили, пока строки ждали, и номер занял другой список.
        drop_rows(&ours);
        run(&ours, &theirs, "п", true).unwrap();
        drop_lists(&ours);
        ours.execute("UPDATE arch_case SET created_at = '2000-01-01 00:00:00'", []).unwrap();
        let own = list(&ours, "99", "Исповедные", "Опытово", &[col("z", "fio", "Имя")]);
        ours.execute("UPDATE arch_case SET created_at = '2001-01-01 00:00:00' WHERE id = ?1", [own]).unwrap();
        restore_all(&ours);
        assert_eq!(visible(&ours), ["Избиратели: Аксенов Петр Иванов / ", "Перепись: Туев Иван Фомин / "]);
    }

    /// Колонки поменялись, пока правка или удалённая строка ждала.
    #[test]
    fn columns_changed_meanwhile() {
        let (Some(ours), Some(theirs)) = (fresh("cm-ours"), fresh("cm-theirs")) else { return };
        let mine = list(&ours, "7", "Избиратели", "Тестово", &[col("x2", "fio", "Фамилия, имя"), col("x1", "occupation", "Род занятий")]);
        let a = list(&theirs, "7", "Избиратели", "Тестово", &[col("a", "fio", "ФИО"), col("b", "occupation", "Занятие")]);
        let his = row(&theirs, a, "1", Some(1), &[("a", "Аксенов Петр Иванов"), ("b", "кузнец")]);
        run(&ours, &theirs, "п", true).unwrap();
        let old = visible(&ours);

        // Правка ждёт, а колонки завели заново: имя — в новую «ФИО», занятие
        // возвращается своей колонкой.
        theirs.execute("UPDATE list_row SET vals = '{\"a\":\"Аксенов Павел Иванов\",\"b\":\"пахарь\"}' WHERE id = ?1", [his]).unwrap();
        assert_eq!(run(&ours, &theirs, "п", true).unwrap().edits, 1);
        lists::columns_set(&ours, mine, &[col("y", "fio", "ФИО")]).unwrap();
        take(&ours, ids(&ours, "SELECT id FROM review_item WHERE kind = 'merge_edit' AND done = 0")[0]).unwrap();
        assert_eq!(visible(&ours), ["Избиратели: Аксенов Павел Иванов / пахарь"]);

        // Строка удалена, затем и дело с нашими ключами: видно всё.
        drop_rows(&ours);
        run(&ours, &theirs, "п", true).unwrap();
        drop_lists(&ours);
        restore_all(&ours);
        assert_eq!(visible(&ours), ["Избиратели: Аксенов Павел Иванов / пахарь"]);
        assert_ne!(old, visible(&ours));
        let r = run(&ours, &theirs, "п", true).unwrap();
        assert_eq!((r.added, r.edits, r.deleted, r.known), (0, 0, 0, 1), "взятое больше не спрашивается");
    }

    /// Две колонки одного вида: ждущая правка ложится в свою (ревьюер 24.12.2026).
    #[test]
    fn same_kind_columns() {
        let edit = "SELECT id FROM review_item WHERE kind = 'merge_edit' AND done = 0";
        let vals = |conn: &Connection| conn.query_row("SELECT vals FROM list_row", [], |r| r.get::<_, String>(0)).unwrap();
        // Колонки никто не менял: у нас одна «место жительства», у помощника две.
        let (Some(ours), Some(theirs)) = (fresh("sk-ours"), fresh("sk-theirs")) else { return };
        let mine = list(&ours, "7", "Избиратели", "Тестово", &[col("f", "fio", "ФИО"), col("j", "residence", "Жительство")]);
        row(&ours, mine, "1", Some(1), &[("f", "Аксенов Петр Иванов"), ("j", "Бетино")]);
        let a = list(&theirs, "7", "Избиратели", "Тестово", &[col("a", "fio", "ФИО"), col("b", "residence", "Откуда"), col("c", "residence", "Куда")]);
        let his = row(&theirs, a, "1", Some(1), &[("a", "Аксенов Петр Иванов")]);
        run(&ours, &theirs, "п", true).unwrap();
        theirs.execute("UPDATE list_row SET vals = '{\"a\":\"Аксенов Петр Иванов\",\"c\":\"Альфино\"}' WHERE id = ?1", [his]).unwrap();
        assert_eq!(run(&ours, &theirs, "п", true).unwrap().edits, 1);
        take(&ours, ids(&ours, edit)[0]).unwrap();
        assert_eq!(vals(&ours), r#"{"c":"Альфино","f":"Аксенов Петр Иванов","j":"Бетино"}"#);

        // Свою колонку убрали, пока ждала правка одного ФИО: вторая того же
        // вида цела, убранная не возвращается, если правка взята по полю.
        let (Some(ours), Some(theirs)) = (fresh("sk2-ours"), fresh("sk2-theirs")) else { return };
        let two = [col("a", "fio", "ФИО"), col("b", "residence", "Место"), col("c", "residence", "Второе место")];
        let a = list(&theirs, "7", "Избиратели", "Тестово", &two);
        let his = row(&theirs, a, "1", Some(1), &[("a", "Аксенов Петр Иванов"), ("b", "Бетино"), ("c", "Альфино")]);
        run(&ours, &theirs, "п", true).unwrap();
        theirs.execute("UPDATE list_row SET vals = replace(vals, 'Петр', 'Павел') WHERE id = ?1", [his]).unwrap();
        run(&ours, &theirs, "п", true).unwrap();
        let arch = ids(&ours, "SELECT arch_id FROM list_row")[0];
        lists::columns_set(&ours, arch, &[two[0].clone(), two[2].clone()]).unwrap();
        let id = ids(&ours, edit)[0];
        let keys: Vec<String> = edit_view(&ours, id, &roles(&ours).unwrap()).unwrap().unwrap().pieces.into_iter().map(|p| p.key).collect();
        assert!(!keys.iter().any(|k| k.starts_with("Второе место")), "{keys:?}");
        take(&ours, id).unwrap();
        assert!(vals(&ours).contains("\"c\":\"Альфино\"") && vals(&ours).contains("Павел"), "{}", vals(&ours));
        // Правка только в ФИО — убранная колонка не возвращается.
        assert_eq!(lists::case_get(&ours, arch).unwrap().columns.len(), 2);
    }

    /// Два одинаковых своих списка: «Вернуть» не заводит дело каждой строке.
    #[test]
    fn restored_with_twin_lists() {
        let (Some(ours), Some(theirs)) = (fresh("tl-ours"), fresh("tl-theirs")) else { return };
        let c = [col("a", "fio", "ФИО")];
        let a = list(&theirs, "7", "Избиратели", "Тестово", &c);
        for (n, name) in [(1, "Аксенов Петр Иванов"), (2, "Туев Иван Фомин"), (3, "Рыбин Лука Ильин")] {
            row(&theirs, a, "1", Some(n), &[("a", name)]);
        }
        run(&ours, &theirs, "п", true).unwrap();
        list(&ours, "7", "Избиратели", "Тестово", &c);
        drop_rows(&ours);
        run(&ours, &theirs, "п", true).unwrap();
        restore_all(&ours);
        assert_eq!(num(&ours, "SELECT count(*) FROM arch_case WHERE doc_kind = 'list'"), 2);
        assert_eq!(num(&ours, "SELECT count(DISTINCT arch_id) FROM list_row"), 1);
    }

    #[test]
    fn places_and_aliases() {
        let (Some(ours), Some(theirs)) = (fresh("pl-ours"), fresh("pl-theirs")) else { return };
        ours.execute_batch("INSERT INTO place (name, name_norm) VALUES ('Глиница', 'глиница');
                            INSERT INTO place_merged (old_norm, into_norm) VALUES ('глинница', 'глиница');").unwrap();
        theirs.execute_batch("INSERT INTO place (name, name_norm, np_type, volost) VALUES ('Малово', 'малово', 'д.', 'Завражная');
                              INSERT INTO name_alias (kind, form, form_norm, target, gender) VALUES ('name', 'Пискарь', 'пискарь', 'Иван', 'М');").unwrap();
        let arch = list(&theirs, "7", "Избиратели", "", &[col("a", "fio", "ФИО"), col("r", "residence", "Жительство")]);
        row(&theirs, arch, "1", Some(1), &[("a", "Аксенов Пискарь Иванов"), ("r", "Глинница")]);
        row(&theirs, arch, "1", Some(2), &[("a", "Туев Иван Фомин"), ("r", "Малово")]);
        run(&ours, &theirs, "п.sqlite", true).unwrap();
        assert_eq!(num(&ours, "SELECT count(*) FROM list_row WHERE json_extract(vals, '$.r') = 'Глиница'"), 1);
        assert_eq!(num(&ours, "SELECT count(*) FROM place WHERE name_norm = 'глинница'"), 0);
        assert_eq!(num(&ours, "SELECT count(*) FROM place WHERE name = 'Малово' AND volost = 'Завражная'"), 1);
        assert_eq!(num(&ours, "SELECT count(*) FROM list_row WHERE no = 1 AND first_name_modern = 'Иван'"), 1);
        assert_eq!(run(&ours, &theirs, "п.sqlite", true).unwrap().to_review(), 0);
    }

    /// Два снимка одного прихода со списком — только у разработчика, на копиях:
    ///     GENMETRIC_LIST_A=… GENMETRIC_LIST_B=… cargo test -p genmetric-core two_snapshots -- --ignored --nocapture
    #[test]
    #[ignore]
    fn two_snapshots() {
        let Some(ours) = fresh("snap") else { return };
        let open = |k: &str| Connection::open(std::env::var(k).unwrap()).unwrap();
        let started = std::time::Instant::now();
        let a = run(&ours, &open("GENMETRIC_LIST_A"), "а", true).unwrap();
        println!("первый: новых {}, на сверку {}, {:?}", a.added, a.to_review(), started.elapsed());
        let started = std::time::Instant::now();
        let b = run(&ours, &open("GENMETRIC_LIST_B"), "б", true).unwrap();
        println!("второй: новых {}, правок {}, прежних {}, {:?}", b.added, b.edits, b.known, started.elapsed());
        let started = std::time::Instant::now();
        let ids = open_reviews(&ours, "merge_edit");
        let roles = roles(&ours).unwrap();
        let mut n = 0;
        while let Some(key) = ids.iter().find_map(|id| {
            let done = num(&ours, &format!("SELECT done FROM review_item WHERE id = {id}")) != 0;
            (!done).then(|| edit_view(&ours, *id, &roles).unwrap().unwrap().pieces[0].key.clone())
        }) {
            let hit: Vec<i64> = ids.iter().copied().filter(|id| edit_view(&ours, *id, &roles).unwrap()
                .is_some_and(|v| v.pieces.iter().any(|p| p.key == key))).collect();
            assert!(piece_many(&ours, &hit, &key, true).unwrap().failed.is_empty());
            n += 1;
        }
        println!("разных правок {n}, {:?}", started.elapsed());
        let dump = |c: &Connection| -> Vec<String> {
            c.prepare("SELECT json_array(no, page, vals, place, first_name_modern, birth_year) FROM list_row ORDER BY no, page, id").unwrap()
                .query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect()
        };
        assert_eq!(dump(&ours), dump(&open("GENMETRIC_LIST_B")), "после «взять всё» — как у помощника");
    }
}
