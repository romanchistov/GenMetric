//! Архивные дела (схема 15, спека `spec/2026-12-01-dela-arhivnye.md`; Роман
//! 01.12.2026: «100% согласен и это единственно правильный путь»).
//!
//! Дело — архивное дело: шифр, приход, название. Год и раздел — у записи;
//! записи одного года лежат в «деле года» (`mk_case`) этого дела, его
//! реквизиты — копия реквизитов дела. Новое дело заводит только человек
//! («Новое дело»), импорт и слияние; переход старой базы и дела года без дела
//! — `attach`.

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::statement;

/// Реквизиты и название дела.
#[derive(Serialize, Deserialize, Clone, Default, Debug)]
pub struct ArchCase {
    pub id: i64,
    pub archive: Option<String>,
    pub fond: Option<String>,
    pub opis: Option<String>,
    pub delo: Option<String>,
    pub church: Option<String>,
    pub village: Option<String>,
    pub uyezd: Option<String>,
    pub guberniya: Option<String>,
    /// Название; пустое при сохранении — считает программа.
    pub title: Option<String>,
    /// Название поправлено руками — программа его не пересчитывает.
    #[serde(default)]
    pub title_manual: bool,
    /// Дело набрано полностью — на «Делах» в свёрнутой группе «Готовые»
    /// (схема 17, Олег 02.12.2026). Сохранение реквизитов его не меняет.
    #[serde(default)]
    pub done: bool,
    /// Документ (схема 18): пусто — метрическая книга, «list» — список.
    #[serde(default)]
    pub doc_kind: Option<String>,
    /// Наименование списка и его год (только у списка).
    #[serde(default)]
    pub list_title: Option<String>,
    #[serde(default)]
    pub list_year: Option<i64>,
    /// Волость села (схема 19, п. 191) — только реквизит окна дела.
    #[serde(default)]
    pub volost: Option<String>,
}

impl ArchCase {
    /// Дело — документ-список, а не метрическая книга.
    pub fn is_list(&self) -> bool {
        self.doc_kind.as_deref() == Some(crate::lists::KIND_LIST)
    }
}

/// Год дела в списке «Дела»: записей по разделам.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct YearCount {
    pub year: Option<i64>,
    pub births: i64,
    pub marriages: i64,
    pub deaths: i64,
}

/// Строка списка «Дела»: дело, название для показа (с номером дела при
/// совпадении), годы.
#[derive(Serialize, Clone, Debug)]
pub struct CaseRow {
    pub case: ArchCase,
    pub shown: String,
    pub years: Vec<YearCount>,
    /// Записи дела; у списка — строки (схема 18).
    pub entries: i64,
}

fn t(v: &Option<String>) -> String {
    v.as_deref().map(str::trim).unwrap_or("").to_string()
}

fn nz(v: &Option<String>) -> Option<String> {
    v.as_deref().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string)
}

fn read(r: &rusqlite::Row) -> rusqlite::Result<ArchCase> {
    Ok(ArchCase {
        id: r.get(0)?, archive: r.get(1)?, fond: r.get(2)?, opis: r.get(3)?, delo: r.get(4)?,
        church: r.get(5)?, village: r.get(6)?, uyezd: r.get(7)?, guberniya: r.get(8)?,
        title: r.get(9)?, title_manual: r.get::<_, Option<i64>>(10)?.unwrap_or(0) != 0,
        done: r.get::<_, Option<i64>>(11)?.unwrap_or(0) != 0,
        doc_kind: r.get(12)?, list_title: r.get(13)?, list_year: r.get(14)?, volost: r.get(15)?,
    })
}

/// Отметить дело набранным или вернуть в работу. false — дела нет.
pub fn set_done(conn: &Connection, id: i64, done: bool) -> Result<bool, String> {
    let n = conn.execute(&statement("arch_set_done")?, rusqlite::named_params! { ":id": id, ":done": done.then_some(1i64) })
        .map_err(|e| e.to_string())?;
    Ok(n > 0)
}

/// Дело по номеру.
pub fn by_id(conn: &Connection, id: i64) -> Result<Option<ArchCase>, String> {
    conn.query_row(&statement("arch_by_id")?, rusqlite::named_params! { ":id": id }, read)
        .optional().map_err(|e| e.to_string())
}

/// Все дела прихода.
pub fn all(conn: &Connection) -> Result<Vec<ArchCase>, String> {
    let mut stmt = conn.prepare(&statement("arch_all")?).map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], read).map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// Годы и разделы записей каждого дела.
fn counts(conn: &Connection) -> Result<std::collections::HashMap<i64, Vec<YearCount>>, String> {
    let mut stmt = conn.prepare(&statement("arch_counts")?).map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?)))
        .map_err(|e| e.to_string())?;
    let mut out: std::collections::HashMap<i64, Vec<YearCount>> = std::collections::HashMap::new();
    for row in rows {
        let (arch, year, section, n) = row.map_err(|e| e.to_string())?;
        let years = out.entry(arch).or_default();
        if years.last().map(|y| y.year) != Some(year) {
            years.push(YearCount { year, ..Default::default() });
        }
        let y = years.last_mut().expect("год только что добавлен");
        match section { 1 => y.births += n, 2 => y.marriages += n, _ => y.deaths += n }
    }
    Ok(out)
}

/// Годы одной строкой: «1858», «1799–1800», «1799, 1801–1803».
pub fn years_text(years: &[i64]) -> String {
    let mut ys: Vec<i64> = years.to_vec();
    ys.sort_unstable();
    ys.dedup();
    let mut parts: Vec<String> = Vec::new();
    let mut i = 0;
    while i < ys.len() {
        let mut j = i;
        while j + 1 < ys.len() && ys[j + 1] == ys[j] + 1 {
            j += 1;
        }
        parts.push(if j > i { format!("{}–{}", ys[i], ys[j]) } else { ys[i].to_string() });
        i = j + 1;
    }
    parts.join(", ")
}

/// Шифр дела: «Ф.1049 Оп.5 Д.2369».
pub fn cipher(c: &ArchCase) -> String {
    [("Ф.", &c.fond), ("Оп.", &c.opis), ("Д.", &c.delo)].iter()
        .filter_map(|(p, v)| nz(v).map(|v| format!("{p}{v}")))
        .collect::<Vec<_>>().join(" ")
}

/// Название, которое составляет программа (спека, раздел В): место
/// (село, без села — церковь) и годы записей; записей нет — шифр; нет и
/// шифра — «новое дело». Разделов в названии нет (Нинель и Роман 03.12.2026,
/// Бэклог р. 3 п. 74: они и так перечислены под названием).
pub fn auto_title(c: &ArchCase, years: &[YearCount]) -> String {
    let place = nz(&c.village).or_else(|| nz(&c.church)).unwrap_or_else(|| "Дело".to_string());
    // Список (схема 18): место, год и наименование — «Горелое 1917, список
    // избирателей»; годов записей у него нет.
    if c.is_list() {
        let head = match c.list_year { Some(y) => format!("{place} {y}"), None => place };
        return match nz(&c.list_title) {
            Some(t) => format!("{head}, {}", lower_first(&t)),
            None => format!("{head}, список"),
        };
    }
    let ys: Vec<i64> = years.iter().filter(|y| y.births + y.marriages + y.deaths > 0).filter_map(|y| y.year).collect();
    if ys.is_empty() {
        let cipher = cipher(c);
        return if cipher.is_empty() { format!("{place}, новое дело") } else { format!("{place}, {cipher}") };
    }
    format!("{place} {}", years_text(&ys))
}

/// Первая буква — строчная: наименование идёт в название после запятой.
fn lower_first(t: &str) -> String {
    let mut ch = t.chars();
    match ch.next() {
        Some(f) => f.to_lowercase().chain(ch).collect(),
        None => String::new(),
    }
}

/// Пересчитать названия дел, которые не правили руками.
pub fn refresh_titles(conn: &Connection) -> Result<(), String> {
    let counts = counts(conn)?;
    let sql = statement("arch_set_title")?;
    for c in all(conn)?.into_iter().filter(|c| !c.title_manual) {
        let title = auto_title(&c, counts.get(&c.id).map(Vec::as_slice).unwrap_or(&[]));
        if c.title.as_deref() != Some(title.as_str()) {
            conn.execute(&sql, rusqlite::named_params! { ":id": c.id, ":title": title }).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Список «Дела»: у одинаковых названий — номер дела в скобках (номера нет —
/// номер дела в программе), чтобы их можно было различить.
pub fn list(conn: &Connection) -> Result<Vec<CaseRow>, String> {
    let counts = counts(conn)?;
    let list_rows = crate::lists::counts(conn)?;
    let cases = all(conn)?;
    let titles: Vec<String> = cases.iter().map(|c| {
        nz(&c.title).unwrap_or_else(|| auto_title(c, counts.get(&c.id).map(Vec::as_slice).unwrap_or(&[])))
    }).collect();
    Ok(cases.into_iter().enumerate().map(|(i, c)| {
        let same = titles.iter().filter(|x| **x == titles[i]).count() > 1;
        let shown = if same {
            format!("{} (д. {})", titles[i], nz(&c.delo).unwrap_or_else(|| c.id.to_string()))
        } else {
            titles[i].clone()
        };
        let years = counts.get(&c.id).cloned().unwrap_or_default();
        let entries = years.iter().map(|y| y.births + y.marriages + y.deaths).sum::<i64>()
            + list_rows.get(&c.id).copied().unwrap_or(0);
        CaseRow { case: c, shown, years, entries }
    }).collect::<Vec<_>>()).map(by_years)
}

/// Дела по первому году с записями (Нинель и Олег 04.12.2026, п. 86: «Надо
/// чтобы они сортировались по годам»), равные — по порядку заведения; дела
/// без записей — в конце.
fn by_years(mut rows: Vec<CaseRow>) -> Vec<CaseRow> {
    // У списка — его год (схема 18).
    let first = |r: &CaseRow| if r.case.is_list() { r.case.list_year } else { r.years.iter()
        .filter(|y| y.births + y.marriages + y.deaths > 0).filter_map(|y| y.year).min() };
    rows.sort_by_cached_key(|r| (first(r).is_none(), first(r), r.case.id));
    rows
}

fn reqs_params(c: &ArchCase) -> [(&'static str, String); 8] {
    [(":archive", t(&c.archive)), (":fond", t(&c.fond)), (":opis", t(&c.opis)), (":delo", t(&c.delo)),
     (":church", t(&c.church)), (":village", t(&c.village)), (":uyezd", t(&c.uyezd)), (":guberniya", t(&c.guberniya))]
}

/// Другое дело с теми же реквизитами (номер дела не пуст), кроме `skip`.
pub fn twin_of(conn: &Connection, c: &ArchCase, skip: i64) -> Result<Option<i64>, String> {
    let p = reqs_params(c);
    let mut params: Vec<(&str, &dyn rusqlite::ToSql)> = p.iter().map(|(k, v)| (*k, v as &dyn rusqlite::ToSql)).collect();
    params.push((":skip", &skip));
    conn.query_row(&statement("arch_find_reqs")?, params.as_slice(), |r| r.get(0))
        .optional().map_err(|e| e.to_string())
}

/// Двойник в окне дела (п. 76, Роман 03.12.2026): другое дело с тем же
/// шифром — архив, фонд, опись, номер дела (не пуст); церковь и село не в
/// счёт. Переход с дел года по-прежнему сверяет все реквизиты (`twin_of`).
pub fn twin_by_cipher(conn: &Connection, c: &ArchCase, skip: i64) -> Result<Option<i64>, String> {
    // Списки двойников не ищут (схема 18): в одном деле бывают списки разных
    // сёл и разных лет, а объединение дел переносит только записи метрик —
    // строки списка ушли бы вместе с удалённым делом (проверяющий 09.12.2026).
    if c.is_list() {
        return Ok(None);
    }
    conn.query_row(&statement("arch_find_cipher")?, rusqlite::named_params! {
        ":archive": t(&c.archive), ":fond": t(&c.fond), ":opis": t(&c.opis), ":delo": t(&c.delo), ":skip": skip,
        ":doc_kind": c.doc_kind.clone().unwrap_or_default(),
    }, |r| r.get(0)).optional().map_err(|e| e.to_string())
}

fn insert(conn: &Connection, c: &ArchCase) -> Result<i64, String> {
    let manual = nz(&c.title).is_some() && c.title_manual;
    conn.execute(&statement("arch_insert")?, rusqlite::named_params! {
        ":archive": nz(&c.archive), ":fond": nz(&c.fond), ":opis": nz(&c.opis), ":delo": nz(&c.delo),
        ":church": nz(&c.church), ":village": nz(&c.village), ":uyezd": nz(&c.uyezd), ":guberniya": nz(&c.guberniya),
        ":title": if manual { nz(&c.title) } else { None }, ":title_manual": manual as i64,
        ":doc_kind": c.is_list().then_some(crate::lists::KIND_LIST),
        ":list_title": nz(&c.list_title), ":list_year": c.list_year, ":volost": nz(&c.volost),
    }).map_err(|e| e.to_string())?;
    let id = conn.last_insert_rowid();
    // Номер мог быть у удалённого дела — его настройки новому не достаются.
    forget(conn, id)?;
    Ok(id)
}

/// Настройки дела (папка сканов, места вкладок, дело вкладки) — прочь.
fn forget(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute(&statement("arch_forget")?, rusqlite::named_params! { ":id": id }).map_err(|e| e.to_string())?;
    Ok(())
}

/// Объединение: папка сканов уходящего дела `from` — делу `keep`, если у
/// него своей нет (с видом листов и местами вкладок); папки разные — слова
/// для окна: ссылки «скан» перенесённых записей могут не открыться.
fn merge_scans(conn: &Connection, from: i64, keep: i64) -> Result<Option<String>, String> {
    use crate::parish::{setting_get, setting_set};
    let dir = |id: i64| -> Result<Option<String>, String> {
        Ok(setting_get(conn, &format!("scan_dir_case_{id}"))?.filter(|d| !d.trim().is_empty()))
    };
    let (Some(mine), kept) = (dir(from)?, dir(keep)?) else { return Ok(None) };
    match kept {
        None => {
            setting_set(conn, &format!("scan_dir_case_{keep}"), &mine)?;
            for base in ["scan_kind_case_", "scan_last_case_", "scan_last_pdf_case_", "scan_row_case_"] {
                for tail in ["", "_1", "_2", "_3"] {
                    if base == "scan_kind_case_" && !tail.is_empty() {
                        continue;
                    }
                    if let Some(v) = setting_get(conn, &format!("{base}{from}{tail}"))?.filter(|v| !v.is_empty()) {
                        setting_set(conn, &format!("{base}{keep}{tail}"), &v)?;
                    }
                }
            }
            Ok(None)
        }
        Some(k) if k.trim() == mine.trim() => Ok(None),
        Some(k) => Ok(Some(format!(
            "сканы перенесённых записей лежали в папке «{mine}», а у дела — папка «{k}»: если ссылка «скан» не откроет лист, выберите папку дела заново (вкладка «Дела» → «Исправить» → «Папка сканов…»)"))),
    }
}

/// Дела года без архивного дела получают его (спека, раздел Е, п. 26 и
/// инвариант п. 33): дело с теми же реквизитами и непустым номером — есть,
/// к нему; нет — новое. Дело года без номера — всегда отдельным делом: шифр
/// неизвестен, склеивать нельзя (у Романа 13 таких лет). Возвращает число
/// дел года, получивших дело. Без своей транзакции.
pub fn attach(conn: &Connection) -> Result<usize, String> {
    attach_with(conn, true)
}

/// То же после импорта и слияния: новые дела папок лет прихода не получают —
/// дела пришли из файла, наши старые папки лет к ним не относятся (ревьюер
/// 01.12.2026). Папки лет переносит только переход при открытии прихода.
pub fn attach_new(conn: &Connection) -> Result<usize, String> {
    attach_with(conn, false)
}

fn attach_with(conn: &Connection, adopt: bool) -> Result<usize, String> {
    let mut stmt = conn.prepare(&statement("arch_orphans")?).map_err(|e| e.to_string())?;
    let orphans: Vec<ArchCase> = stmt.query_map([], |r| Ok(ArchCase {
        id: r.get(0)?, archive: r.get(2)?, fond: r.get(3)?, opis: r.get(4)?, delo: r.get(5)?,
        church: r.get(6)?, village: r.get(7)?, uyezd: r.get(8)?, guberniya: r.get(9)?, ..Default::default()
    })).map_err(|e| e.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    drop(stmt);
    let set = statement("arch_set_case")?;
    let mut created = Vec::new();
    for row in &orphans {
        let arch = match twin_of(conn, row, 0)? {
            Some(a) => a,
            None => {
                let a = insert(conn, &ArchCase { id: 0, title: None, title_manual: false, ..row.clone() })?;
                created.push(a);
                a
            }
        };
        conn.execute(&set, rusqlite::named_params! { ":arch": arch, ":id": row.id }).map_err(|e| e.to_string())?;
    }
    if adopt {
        for a in created {
            adopt_scan_dirs(conn, a)?;
        }
    }
    if !orphans.is_empty() {
        refresh_titles(conn)?;
    }
    Ok(orphans.len())
}

/// Общая папка нескольких папок — не корень диска (там папке дела не место:
/// программа читала бы весь диск); иначе None.
pub fn common_dir(dirs: &[String]) -> Option<std::path::PathBuf> {
    use std::path::{Component, Path, PathBuf};
    let mut it = dirs.iter().map(|d| Path::new(d.trim()).components().collect::<Vec<_>>());
    let mut common = it.next()?;
    for parts in it {
        let n = common.iter().zip(&parts).take_while(|(a, b)| a == b).count();
        common.truncate(n);
    }
    let named = common.iter().filter(|c| matches!(c, Component::Normal(_))).count();
    (named >= 1).then(|| common.iter().collect::<PathBuf>())
}

/// Папки сканов лет нового дела — папке дела (переход, спека п. 27). Одна
/// папка у всех лет — она; разные — общая родительская (не корень диска), и
/// к скану записей года дописывается путь до папки года; иначе папки лет
/// остаются запасным путём (окно ищет скан записи в папке её года). Вид
/// листов и места вкладок — последнего года, у которого они есть.
fn adopt_scan_dirs(conn: &Connection, arch: i64) -> Result<(), String> {
    use crate::parish::{setting_get, setting_set};
    let e = |e: rusqlite::Error| e.to_string();
    // Годы с записями (п. 70, 03.12.2026: пустое дело года 1914 с номером
    // дела 1858 года увело папку дела в общую папку всех книг); записей нет
    // нигде — все годы, как прежде.
    let years_by = |sql: String| -> Result<Vec<i64>, String> {
        let mut st = conn.prepare(&sql).map_err(e)?;
        let rows = st.query_map(rusqlite::named_params! { ":arch": arch }, |r| r.get(0)).map_err(e)?;
        rows.collect::<Result<_, _>>().map_err(e)
    };
    let mut years = years_by(statement("arch_entry_years_of")?)?;
    if years.is_empty() {
        years = years_by(statement("arch_years_of")?)?;
    }
    let mut dirs: Vec<(i64, String)> = Vec::new();
    for y in &years {
        if let Some(d) = setting_get(conn, &format!("scan_dir_{y}"))?.filter(|d| !d.trim().is_empty()) {
            dirs.push((*y, d.trim().to_string()));
        }
    }
    if dirs.is_empty() {
        return Ok(());
    }
    let mut distinct: Vec<String> = dirs.iter().map(|(_, d)| d.clone()).collect();
    distinct.sort();
    distinct.dedup();
    let slot = format!("case_{arch}");
    // Путь от папки дела до папки года, через «/» («1900/»; одна папка — "").
    let mut prefix: std::collections::HashMap<i64, String> = std::collections::HashMap::new();
    let case_dir = if distinct.len() == 1 {
        distinct[0].clone()
    } else {
        let Some(common) = common_dir(&distinct) else { return Ok(()) };
        for (y, d) in &dirs {
            let rel = std::path::Path::new(d).strip_prefix(&common).map_err(|e| e.to_string())?;
            let rel: Vec<String> = rel.components().map(|c| c.as_os_str().to_string_lossy().to_string()).collect();
            let p = if rel.is_empty() { String::new() } else { format!("{}/", rel.join("/")) };
            if !p.is_empty() {
                conn.execute(&statement("arch_scan_prefix")?, rusqlite::named_params! { ":prefix": p, ":arch": arch, ":year": y })
                    .map_err(e)?;
            }
            prefix.insert(*y, p);
        }
        common.to_string_lossy().to_string()
    };
    setting_set(conn, &format!("scan_dir_{slot}"), &case_dir)?;
    for (y, _) in dirs.iter().rev() {
        if let Some(k) = setting_get(conn, &format!("scan_kind_{y}"))?.filter(|k| !k.is_empty()) {
            setting_set(conn, &format!("scan_kind_{slot}"), &k)?;
            break;
        }
    }
    for base in ["scan_last_", "scan_last_pdf_"] {
        for tail in ["", "_1", "_2", "_3"] {
            for (y, _) in dirs.iter().rev() {
                if let Some(v) = setting_get(conn, &format!("{base}{y}{tail}"))?.filter(|v| !v.is_empty()) {
                    let p = prefix.get(y).cloned().unwrap_or_default();
                    setting_set(conn, &format!("{base}{slot}{tail}"), &format!("{p}{v}"))?;
                    break;
                }
            }
        }
    }
    Ok(())
}

/// Папка дела сменилась на вложенную в прежнюю или на папку над ней (п. 70,
/// Олег 03.12.2026: выбрал «…\1858» вместо общей папки — мягкая проверка
/// искала «1858/IMG…» внутри «…\1858» и отказывала). Путь записей внутри
/// папки дела должен смениться так же.
#[derive(Debug, Clone, PartialEq)]
pub enum DirMove {
    /// Новая папка — вложенная: у записей снять «1858/».
    Strip(String),
    /// Новая папка — над прежней: к записям дописать «Горелое/».
    Add(String),
}

/// Путь от папки `outer` до вложенной в неё `inner` через «/» с «/» на конце;
/// не вложена (или та же) — None.
/// Регистр букв не в счёт (Бэклог р. 3 п. 81): на Windows и Mac «D:\Горелое»
/// и «d:\горелое858» — одна папка; путь возвращается в написании `inner`.
fn rel_slash(outer: &str, inner: &str) -> Option<String> {
    use std::path::Path;
    let parts = |p: &str| -> Vec<String> {
        Path::new(p.trim()).components().map(|c| c.as_os_str().to_string_lossy().to_string()).collect()
    };
    let (o, i) = (parts(outer), parts(inner));
    if o.is_empty() || i.len() <= o.len() || o.iter().zip(&i).any(|(a, b)| a.to_lowercase() != b.to_lowercase()) {
        return None;
    }
    Some(format!("{}/", i[o.len()..].join("/")))
}

/// Одна и та же папка (без учёта регистра и вида разделителя).
fn same_dir(a: &str, b: &str) -> bool {
    use std::path::Path;
    let parts = |p: &str| -> Vec<String> {
        Path::new(p.trim()).components().map(|c| c.as_os_str().to_string_lossy().to_lowercase()).collect()
    };
    let (x, y) = (parts(a), parts(b));
    !x.is_empty() && x == y
}

/// Отметка в настройках прихода: починка `year_prefix_repairs` уже прошла.
pub const PREFIX_REPAIR_DONE: &str = "scan_prefix_repair_done";

/// Как сменится путь записей при смене папки дела `old` → `new`.
pub fn dir_move(old: &str, new: &str) -> Option<DirMove> {
    rel_slash(old, new).map(DirMove::Strip).or_else(|| rel_slash(new, old).map(DirMove::Add))
}

/// Имя листа записи после смены папки; при `Strip` лист вне новой папки —
/// None (его в ней не найти).
pub fn moved_name(m: Option<&DirMove>, name: &str) -> Option<String> {
    match m {
        None => Some(name.to_string()),
        Some(DirMove::Strip(p)) => name.strip_prefix(p.as_str()).filter(|r| !r.is_empty()).map(str::to_string),
        Some(DirMove::Add(p)) => Some(format!("{p}{name}")),
    }
}

/// При смене папки `old` на папку над ней путь листа `name` уже от новой папки
/// — приписывать нечего (п. 260, ревьюер 29.12.2026). Папкой была «дело», у
/// записей «1858/0001.jpg»; выбрали «дело/1859» и набрали там «0006.jpg»;
/// вернули «дело» — «1859/» нужно только второй записи.
pub fn added_stays(old: &str, new: &str, name: &str) -> bool {
    let is = |dir: &str, f: &str| crate::scans::sheet_file(std::path::Path::new(dir), f).is_ok_and(|p| p.is_file());
    if is(old, name) { return false }
    let sub = crate::scans::sheet_sub(name);
    let has_sub = |dir: &str| crate::scans::sub_path(std::path::Path::new(dir), sub).is_dir();
    is(new, name) || (!sub.is_empty() && has_sub(new) && !has_sub(old))
}

/// Смена папки сканов дела: сколько листов записей `files` нашлось в новой
/// папке, как меняется их путь и `lost` — нет ни одного ни в новой папке, ни в
/// прежней (переименована, удалена, отключён диск; Светлана 27.12.2026,
/// п. 243). У потерянных листов путь не пересчитывается: согласие на папку
/// над исчезнувшей дописало бы его записям, и верную папку было бы уже не
/// выбрать (ревьюер 28.12.2026).
pub fn dir_change(old: &str, new: &str, files: &[String]) -> (Option<DirMove>, usize, bool) {
    let has = |dir: &str, m: Option<&DirMove>, f: &str| moved_name(m, f)
        .is_some_and(|f| crate::scans::sheet_file(std::path::Path::new(dir), &f).is_ok_and(|p| p.is_file()));
    let count = |m: Option<&DirMove>| files.iter().filter(|f| has(new, m, f)).count();
    // Вложенная папка пересчитывает путь, только если в неё попадают листы
    // всех записей дела: иначе часть записей получила бы путь от чужой папки,
    // и возврат к прежней папке их бы уже не вернул (ревьюер 03.12.2026).
    let moved = dir_move(old, new)
        .filter(|m| matches!(m, DirMove::Add(_)) || files.iter().all(|f| moved_name(Some(m), f).is_some()));
    let found = match &moved {
        // Приписка не нашла ни одного листа — она и не нужна (файлы переложили выше).
        Some(DirMove::Add(_)) if count(moved.as_ref()) == 0 => 0,
        Some(DirMove::Add(_)) => files.iter().filter(|f| has(new, moved.as_ref(), f) || (added_stays(old, new, f) && has(new, None, f))).count(),
        m => count(m.as_ref()),
    };
    if found > 0 || files.is_empty() { return (moved, found, false) }
    let lost = !std::path::Path::new(old).is_dir() || !files.iter().any(|f| has(old, None, f));
    // Листов в новой папке нет — путь записей не трогаем: согласие на такую
    // папку должно оставлять возврат к прежней.
    if !lost { return (None, 0, false) }
    let found = count(None);
    (None, found, found == 0)
}

/// Папкой дела была папка прихода, у записей путь «дело/0012.jpg», а верная
/// папка лежит в другом месте (п. 260, Алекс 28.12.2026): общая у всех записей
/// начальная часть пути, без которой в `new` нашлись ВСЕ листы. Имена вида
/// «0012.jpg» есть почти в каждой папке, поэтому только с согласия человека и
/// не для папки внутри прежней: «дело» → «дело/1859» при записях «1858/…»
/// привязало бы их к листам другого года (ревьюер 29.12.2026).
pub fn dir_unprefix(old: &str, new: &str, files: &[String]) -> Option<DirMove> {
    if dir_move(old, new).is_some() { return None }
    let first = files.first()?;
    let mut cut = String::new();
    while let Some((head, _)) = first[cut.len()..].split_once('/') {
        cut = format!("{cut}{head}/");
        if !files.iter().all(|f| f.starts_with(&cut)) { return None }
        if files.iter().all(|f| crate::scans::sheet_file(std::path::Path::new(new), &f[cut.len()..]).is_ok_and(|p| p.is_file())) {
            return Some(DirMove::Strip(cut));
        }
    }
    None
}

/// Почему папку `new` нельзя сделать папкой дела `arch` (п. 89, Роман
/// 04.12.2026: «по общей папке надо убрать возможность выбирать папку над
/// папкой дела»; Олег выбрал общую папку дел — в списке остался один 1758):
/// в ней лежит папка другого дела прихода. Папку над прежней папкой
/// этого дела выбрать можно (ревьюер 04.12: у многолетнего дела с папкой
/// года «…\Д5861» иначе не выбрать «…\Д5»; путь записей пересчитает
/// `dir_move`), свою же папку — тоже. None — можно.
pub fn dir_above(conn: &Connection, arch: i64, new: &str, before: Option<&str>) -> Result<Option<String>, String> {
    if before.is_some_and(|b| same_dir(new, b)) {
        return Ok(None);
    }
    for c in all(conn)?.into_iter().filter(|c| c.id != arch) {
        let other = crate::parish::setting_get(conn, &format!("scan_dir_case_{}", c.id))?;
        if let Some(o) = other.filter(|o| rel_slash(new, o).is_some()) {
            return Ok(Some(format!("В «{new}» лежит папка другого дела — «{o}». Выберите папку самого дела — ту, где лежат его сканы. Папка не изменена.")));
        }
    }
    Ok(None)
}

/// Сменить путь у записей дела `arch` (и места вкладок дела) после смены
/// папки. Без своей транзакции. `dirs` — прежняя и новая папка: при папке над
/// прежней по ним видно, чей путь уже верен (`added_stays`).
pub fn apply_dir_move(conn: &Connection, arch: i64, m: &DirMove, dirs: Option<(&str, &str)>) -> Result<(), String> {
    use crate::parish::{setting_get, setting_set};
    // Строки дела-списка — так же (схема 18, ревьюер 09.12.2026).
    let (sql, lists, prefix) = match m {
        DirMove::Strip(p) => (statement("arch_scan_strip")?, statement("list_scan_strip")?, p),
        DirMove::Add(p) => (statement("arch_scan_add")?, statement("list_scan_add")?, p),
    };
    let stays = |name: &str| matches!(m, DirMove::Add(_)) && dirs.is_some_and(|(old, new)| added_stays(old, new, name));
    if matches!(m, DirMove::Add(_)) {
        let mut st = conn.prepare(&statement("arch_scan_files")?).map_err(|e| e.to_string())?;
        let files = st.query_map(rusqlite::named_params! { ":arch": arch }, |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
        let stay = serde_json::to_string(&files.into_iter().filter(|f| stays(f)).collect::<Vec<_>>()).map_err(|e| e.to_string())?;
        for q in [&sql, &lists] {
            conn.execute(q, rusqlite::named_params! { ":arch": arch, ":prefix": prefix, ":stay": stay }).map_err(|e| e.to_string())?;
        }
    } else {
        for q in [&sql, &lists] {
            conn.execute(q, rusqlite::named_params! { ":arch": arch, ":prefix": prefix }).map_err(|e| e.to_string())?;
        }
    }
    for base in ["scan_last_case_", "scan_last_pdf_case_"] {
        for tail in ["", "_0", "_1", "_2", "_3", "_4"] {
            let key = format!("{base}{arch}{tail}");
            if let Some(v) = setting_get(conn, &key)?.filter(|v| !v.is_empty() && !stays(v)) {
                setting_set(conn, &key, &moved_name(Some(m), &v).unwrap_or_default())?;
            }
        }
    }
    Ok(())
}

/// Починка перехода (п. 70, 03.12.2026): переход отдал делу общую папку
/// нескольких папок лет и дописал записям путь года, а годы, кроме одного,
/// были пустыми делами года. Дело, у всех записей которого со сканом один и
/// тот же путь года «1858/», и папка этого года «<папка дела>\1858» — оно
/// получает папку года, путь у записей снимается. Возвращает дела и их
/// новую смену папки; пусто — чинить нечего.
pub fn year_prefix_repairs(conn: &Connection) -> Result<Vec<(i64, String, DirMove)>, String> {
    use crate::parish::setting_get;
    let e = |e: rusqlite::Error| e.to_string();
    let mut out = Vec::new();
    for c in all(conn)? {
        let Some(dir) = setting_get(conn, &format!("scan_dir_case_{}", c.id))?.filter(|d| !d.trim().is_empty()) else { continue };
        let files: Vec<String> = {
            let mut st = conn.prepare(&statement("arch_scan_files")?).map_err(e)?;
            let rows = st.query_map(rusqlite::named_params! { ":arch": c.id }, |r| r.get(0)).map_err(e)?;
            rows.collect::<Result<_, _>>().map_err(e)?
        };
        let Some(first) = files.first() else { continue };
        let Some((head, _)) = first.split_once('/') else { continue };
        let prefix = format!("{head}/");
        if !files.iter().all(|f| f.starts_with(&prefix) && f.len() > prefix.len()) {
            continue;
        }
        let years: Vec<i64> = {
            let mut st = conn.prepare(&statement("arch_entry_years_of")?).map_err(e)?;
            let rows = st.query_map(rusqlite::named_params! { ":arch": c.id }, |r| r.get(0)).map_err(e)?;
            rows.collect::<Result<_, _>>().map_err(e)?
        };
        // Признак именно ошибочного перехода: у дела есть пустой год со своей
        // папкой (у Олега 1914 и 1858), из-за него и вышла общая папка.
        // Настоящая раскладка «все записи в папке Рождения» без такого года
        // не трогается (проверяющий 03.12.2026).
        let all_years: Vec<i64> = {
            let mut st = conn.prepare(&statement("arch_years_of")?).map_err(e)?;
            let rows = st.query_map(rusqlite::named_params! { ":arch": c.id }, |r| r.get(0)).map_err(e)?;
            rows.collect::<Result<_, _>>().map_err(e)?
        };
        let mut empty_dirs = Vec::new();
        for y in all_years.iter().filter(|y| !years.contains(y)) {
            if let Some(d) = setting_get(conn, &format!("scan_dir_{y}"))?.filter(|d| !d.trim().is_empty()) {
                empty_dirs.push(d.trim().to_string());
            }
        }
        for y in years {
            let Some(ydir) = setting_get(conn, &format!("scan_dir_{y}"))?.filter(|d| !d.trim().is_empty()) else { continue };
            let ydir = ydir.trim().to_string();
            if rel_slash(&dir, &ydir).as_deref() == Some(prefix.as_str()) && empty_dirs.iter().any(|d| *d != ydir) {
                out.push((c.id, ydir, DirMove::Strip(prefix.clone())));
                break;
            }
        }
    }
    Ok(out)
}

/// Выполнить починку `year_prefix_repairs`: папка года — папке дела, путь
/// года у записей и мест вкладок снят (место с листом другой папки — пусто).
/// Без своей транзакции.
pub fn repair_year_prefixes(conn: &Connection, repairs: &[(i64, String, DirMove)]) -> Result<(), String> {
    for (arch, dir, m) in repairs {
        crate::parish::setting_set(conn, &format!("scan_dir_case_{arch}"), dir)?;
        apply_dir_move(conn, *arch, m, None)?;
    }
    Ok(())
}

/// Сколько дел года ждут архивного дела — переход нужен (и копия перед ним).
pub fn orphans(conn: &Connection) -> Result<usize, String> {
    let mut stmt = conn.prepare(&statement("arch_orphans")?).map_err(|e| e.to_string())?;
    let n = stmt.query_map([], |_| Ok(())).map_err(|e| e.to_string())?.count();
    Ok(n)
}

/// Итог «Создать» / «Исправить».
#[derive(Serialize, Debug, Default)]
pub struct Saved {
    /// Номер дела (после объединения — того, с которым объединили).
    pub id: i64,
    /// Такое дело уже есть: номер и название — окно спросит «Объединить?»;
    /// ничего не сохранено.
    pub twin: Option<i64>,
    pub twin_title: Option<String>,
    /// Объединение: у дел разные папки сканов — что сказать человеку.
    pub scan_note: Option<String>,
}

/// «Новое дело» (id = 0) и «Исправить». Реквизиты — во все дела года дела.
/// Реквизиты как у другого дела (номер не пуст) — без `merge` ничего не
/// меняется и возвращается `twin`; с `merge` дела года переходят к тому делу,
/// дела одного года сливаются (`merge_twin_cases`), это дело удаляется.
/// Копию прихода перед объединением делает вызывающий. Без своей транзакции.
pub fn save(conn: &Connection, c: &ArchCase, merge: bool) -> Result<Saved, String> {
    let e = |e: rusqlite::Error| e.to_string();
    // «Исправить» без смены шифра двойника не ищет: два дела с одним шифром,
    // заведённые до 03.12, правятся по отдельности (ревьюер 03.12.2026).
    let cipher = |a: &ArchCase| [t(&a.archive), t(&a.fond), t(&a.opis), t(&a.delo)];
    let recipher = c.id == 0 || by_id(conn, c.id)?.is_none_or(|was| cipher(&was) != cipher(c));
    if let Some(twin) = if recipher { twin_by_cipher(conn, c, c.id)? } else { None } {
        if !merge || c.id == 0 {
            let title = list(conn)?.into_iter().find(|r| r.case.id == twin).map(|r| r.shown);
            return Ok(Saved { id: c.id, twin: Some(twin), twin_title: title, ..Default::default() });
        }
        let scan_note = merge_scans(conn, c.id, twin)?;
        conn.execute(&statement("arch_move")?, rusqlite::named_params! { ":id": c.id, ":keep": twin }).map_err(e)?;
        conn.execute(&statement("arch_drop")?, rusqlite::named_params! { ":id": c.id }).map_err(e)?;
        forget(conn, c.id)?;
        conn.execute(&statement("arch_fill_empty")?, rusqlite::named_params! {
            ":keep": twin, ":church": nz(&c.church), ":village": nz(&c.village), ":uyezd": nz(&c.uyezd), ":guberniya": nz(&c.guberniya),
            ":volost": nz(&c.volost),
        }).map_err(e)?;
        conn.execute(&statement("arch_spread")?, rusqlite::named_params! { ":id": twin }).map_err(e)?;
        crate::records::merge_twin_cases(conn)?;
        refresh_titles(conn)?;
        return Ok(Saved { id: twin, scan_note, ..Default::default() });
    }
    let manual = c.title_manual && nz(&c.title).is_some();
    let id = if c.id == 0 {
        insert(conn, c)?
    } else {
        conn.execute(&statement("arch_update")?, rusqlite::named_params! {
            ":id": c.id, ":archive": nz(&c.archive), ":fond": nz(&c.fond), ":opis": nz(&c.opis), ":delo": nz(&c.delo),
            ":church": nz(&c.church), ":village": nz(&c.village), ":uyezd": nz(&c.uyezd), ":guberniya": nz(&c.guberniya),
            ":title": if manual { nz(&c.title) } else { None }, ":title_manual": manual as i64,
            ":list_title": nz(&c.list_title), ":list_year": c.list_year, ":volost": nz(&c.volost),
        }).map_err(e)?;
        // Год списка сменили — расчётный год рождения строк за ним.
        if c.is_list() {
            conn.execute(&statement("list_birth_years")?, rusqlite::named_params! { ":arch": c.id, ":year": c.list_year })
                .map_err(e)?;
        }
        conn.execute(&statement("arch_spread")?, rusqlite::named_params! { ":id": c.id }).map_err(e)?;
        c.id
    };
    // Архив, церковь, уезд, губерния — в справочники, как прежнее «Сохранить».
    let key: String = conn.query_row(&statement("arch_common_key")?, [], |r| r.get::<_, Option<String>>(0))
        .optional().map_err(e)?.flatten().unwrap_or_default();
    for (kind, value) in [("archive", nz(&c.archive)), ("church", nz(&c.church)),
                          ("uyezd", nz(&c.uyezd)), ("guberniya", nz(&c.guberniya)), ("volost", nz(&c.volost))] {
        if let Some(v) = value {
            crate::records::remember(conn, kind, &v, 0, &key)?;
        }
    }
    refresh_titles(conn)?;
    Ok(Saved { id, ..Default::default() })
}

/// Удалить дело без записей. Возвращает, удалено ли.
pub fn delete(conn: &Connection, id: i64) -> Result<bool, String> {
    let e = |e: rusqlite::Error| e.to_string();
    let n: i64 = conn.query_row(&statement("arch_entries")?, rusqlite::named_params! { ":id": id }, |r| r.get(0)).map_err(e)?;
    if n > 0 {
        return Ok(false);
    }
    conn.execute(&statement("arch_drop_years")?, rusqlite::named_params! { ":id": id }).map_err(e)?;
    let gone = conn.execute(&statement("arch_drop")?, rusqlite::named_params! { ":id": id }).map_err(e)? > 0;
    forget(conn, id)?;
    Ok(gone)
}

/// Записи года для смены года на форме (`case_open_year`, блок
/// `open_year_counts`): внутри дела `arch` (None — во всём приходе).
#[derive(Debug, Default, PartialEq)]
pub struct YearOpen {
    pub entries: i64,
    pub has_case: bool,
    /// Последний год с записями; None — записей нет.
    pub last: Option<i64>,
    /// Записи года по разделам: рождения, браки, смерти.
    pub sections: [i64; 3],
    /// Записи прошлого года.
    pub before: i64,
}

pub fn year_open(conn: &Connection, year: i64, arch: Option<i64>) -> Result<YearOpen, String> {
    conn.query_row(&statement("open_year_counts")?, rusqlite::named_params! { ":year": year, ":arch": arch }, |r| {
        Ok(YearOpen { entries: r.get(0)?, has_case: r.get::<_, i64>(1)? > 0, last: r.get(2)?,
                      sections: [r.get(3)?, r.get(4)?, r.get(5)?], before: r.get(6)? })
    }).map_err(|e| e.to_string())
}

/// Дело года внутри дела `arch` для записи года `year` (None — без года: в
/// дело года последнего года дела). Нет — заводится с реквизитами дела.
pub fn year_case(conn: &Connection, arch: i64, year: Option<i64>) -> Result<i64, String> {
    let e = |e: rusqlite::Error| e.to_string();
    match by_id(conn, arch)? {
        None => return Err(format!("дело № {arch} не найдено — выберите дело над формой")),
        // Запись метрики в дело-список не ложится (схема 18).
        Some(c) if c.is_list() => return Err(format!("«{}» — список, а не метрическая книга: выберите над формой дело-метрику",
                                                     c.title.unwrap_or_default())),
        Some(_) => {}
    }
    let found: Option<i64> = match year {
        Some(_) => conn.query_row(&statement("arch_year_case")?, rusqlite::named_params! { ":arch": arch, ":year": year },
                                  |r| r.get(0)).optional().map_err(e)?,
        None => conn.query_row(&statement("arch_latest_case")?, rusqlite::named_params! { ":arch": arch },
                               |r| r.get(0)).optional().map_err(e)?,
    };
    if let Some(id) = found {
        return Ok(id);
    }
    let key: String = conn.query_row(&statement("arch_common_key")?, [], |r| r.get::<_, Option<String>>(0))
        .optional().map_err(e)?.flatten()
        .unwrap_or_else(|| {
            let c = by_id(conn, arch).ok().flatten().unwrap_or_default();
            format!("{}|{}|{}|{}", t(&c.church), t(&c.village), t(&c.uyezd), t(&c.guberniya))
        });
    conn.execute(&statement("arch_new_year_case")?, rusqlite::named_params! { ":arch": arch, ":year": year, ":parish_key": key })
        .map_err(e)?;
    Ok(conn.last_insert_rowid())
}

/// Запись не в деле своего года: (запись, архивное дело, её год, дело года).
pub type OutOfYear = (i64, i64, i64, i64);

/// Записи, лежащие не в деле своего года (Бэклог р. 3 п. 119, Мария
/// 14.12.2026): импорт до 14.12.2026 клал многолетнее дело в одно дело года,
/// и «Дела» не показывали остальные годы, а их записи числились в чужом.
pub fn out_of_year(conn: &Connection) -> Result<Vec<OutOfYear>, String> {
    let mut st = conn.prepare(&statement("entries_out_of_year")?).map_err(|e| e.to_string())?;
    let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

/// Разложить записи по делам своего года внутри того же архивного дела
/// (нет такого дела года — заводится, с индексатором прежнего). Дело года,
/// из которого ушли все записи, убирается (ревьюер 14.12.2026). Возвращает,
/// сколько записей перенесено. Транзакцию открывает вызывающий.
pub fn split_years(conn: &Connection, rows: &[OutOfYear]) -> Result<usize, String> {
    let e = |e: rusqlite::Error| e.to_string();
    let (indexer, mv, drop) = (statement("case_indexer_from")?, statement("entry_move_case")?,
                               statement("case_drop_if_empty")?);
    for &(entry, arch, year, from) in rows {
        let to = year_case(conn, arch, Some(year))?;
        conn.execute(&indexer, rusqlite::named_params! { ":id": to, ":from": from }).map_err(e)?;
        conn.execute(&mv, rusqlite::named_params! { ":id": entry, ":case": to }).map_err(e)?;
    }
    let mut left: Vec<i64> = rows.iter().map(|r| r.3).collect();
    left.sort_unstable();
    left.dedup();
    for id in left {
        conn.execute(&drop, rusqlite::named_params! { ":id": id }).map_err(e)?;
    }
    if !rows.is_empty() {
        refresh_titles(conn)?;
    }
    Ok(rows.len())
}

/// Архивное дело дела года.
pub fn of_year_case(conn: &Connection, case_id: i64) -> Result<Option<i64>, String> {
    conn.query_row(&statement("arch_of_case")?, rusqlite::named_params! { ":id": case_id }, |r| r.get(0))
        .optional().map_err(|e| e.to_string()).map(Option::flatten)
}

/// Дело вкладки по умолчанию (спека п. 13): дело последней записи раздела,
/// нет записей — последнее созданное дело.
pub fn default_for_section(conn: &Connection, section: i64) -> Result<Option<i64>, String> {
    let e = |e: rusqlite::Error| e.to_string();
    // Раздел 4 — вкладка «Список» (схема 18): дело последней строки списка.
    let last: Option<i64> = if section == crate::lists::SECTION {
        let id = conn.query_row(&statement("list_last_arch")?, [], |r| r.get(0)).optional().map_err(e)?;
        id
    } else {
        conn.query_row(&statement("arch_last_of_section")?, rusqlite::named_params! { ":section": section },
                       |r| r.get(0)).optional().map_err(e)?
    };
    if last.is_some() {
        return Ok(last);
    }
    conn.query_row(&statement("arch_last_created")?, rusqlite::named_params! { ":section": section }, |r| r.get(0))
        .optional().map_err(e)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!("../../../db/schema.sql")).unwrap();
        conn
    }

    fn case_year(conn: &Connection, id: i64, year: Option<i64>, delo: Option<&str>, village: &str) {
        conn.execute("INSERT INTO mk_case (id, fond, opis, delo, village, year, parish_key) VALUES (?1, '1', '2', ?2, ?3, ?4, 'k')",
                     rusqlite::params![id, delo, village, year]).unwrap();
    }

    fn entry(conn: &Connection, case_id: i64, section: i64) {
        conn.execute("INSERT INTO entry (case_id, section) VALUES (?1, ?2)", rusqlite::params![case_id, section]).unwrap();
    }

    #[test]
    fn years_and_titles() {
        assert_eq!(years_text(&[1858]), "1858");
        assert_eq!(years_text(&[1800, 1799]), "1799–1800");
        assert_eq!(years_text(&[1799, 1801, 1802, 1803]), "1799, 1801–1803");
        let c = ArchCase { village: Some("Горелое".into()), fond: Some("1049".into()), opis: Some("5".into()),
                           delo: Some("2369".into()), ..Default::default() };
        assert_eq!(auto_title(&c, &[]), "Горелое, Ф.1049 Оп.5 Д.2369");
        let y = |year, b, m, d| YearCount { year: Some(year), births: b, marriages: m, deaths: d };
        assert_eq!(auto_title(&c, &[y(1858, 3, 1, 2)]), "Горелое 1858");
        assert_eq!(auto_title(&c, &[y(1908, 3, 0, 0), y(1909, 1, 0, 0)]), "Горелое 1908–1909");
        // Год без записей (дело года осталось пустым) в название не идёт.
        assert_eq!(auto_title(&c, &[y(1860, 1, 0, 0), y(1861, 0, 0, 0)]), "Горелое 1860");
        assert_eq!(auto_title(&ArchCase { church: Some("Никольская".into()), ..Default::default() }, &[]), "Никольская, новое дело");
    }

    /// П. 86 (Нинель и Олег 04.12.2026): дела — по первому году с записями,
    /// без записей — в конце, в порядке заведения.
    /// П. 89 (Роман 04.12.2026): папку над папкой дела не выбрать.
    #[test]
    fn no_dir_above_case() {
        let conn = base();
        let a = |v: &str| { conn.execute("INSERT INTO arch_case (village) VALUES (?1)", [v]).unwrap(); conn.last_insert_rowid() };
        let (c1758, c1858, c1861) = (a("Горелое"), a("Горелое"), a("Горелое"));
        crate::parish::setting_set(&conn, &format!("scan_dir_case_{c1758}"), "D:/Горелое/1758").unwrap();
        crate::parish::setting_set(&conn, &format!("scan_dir_case_{c1861}"), "D:/Горелое/1861-1867").unwrap();
        let no = |arch, new: &str, before| dir_above(&conn, arch, new, before).unwrap();
        assert!(no(c1858, "D:/Горелое", Some("D:/Горелое/1858")).is_some(), "общая папка дел (Олег, п. 20)");
        assert!(no(c1858, "d:/горелое", None).is_some(), "над папками других дел, регистр не в счёт");
        assert!(no(c1861, "D:/Горелое/1861-1867", Some("D:/Горелое/1861-1867/1861")).is_none(),
                "многолетнее дело: над своей папкой года — можно (ревьюер 04.12)");
        assert!(no(c1758, "D:/Горелое", Some("d:/горелое/")).is_none(), "своя же папка — можно, хоть в ней и папки других дел");
        assert!(no(c1858, "D:/Горелое/1858", None).is_none(), "своя папка");
        assert!(no(c1858, "D:/Горелое/1858/Рождения", Some("D:/Горелое/1858")).is_none(), "вложенная — как прежде");
        assert!(no(c1861, "D:/Горелое/1861-1867", None).is_none(), "многолетнее дело с папками лет внутри");
        assert!(no(c1858, "D:/Горелое/1758", None).is_none(), "та же папка, что у другого дела, — не над ней");
    }

    #[test]
    fn list_by_years() {
        let y = |year, b| YearCount { year: Some(year), births: b, marriages: 0, deaths: 0 };
        let row = |id, years: Vec<YearCount>| CaseRow { case: ArchCase { id, ..Default::default() }, shown: String::new(), years, entries: 0 };
        let rows = vec![row(1, vec![y(1863, 2), y(1864, 1)]), row(2, vec![y(1918, 1)]), row(3, vec![]),
                        row(4, vec![y(1904, 3)]), row(5, vec![y(1860, 0), y(1905, 1)]), row(6, vec![]), row(7, vec![y(1858, 1)])];
        let ids: Vec<i64> = by_years(rows).iter().map(|r| r.case.id).collect();
        assert_eq!(ids, vec![7, 1, 4, 5, 2, 3, 6], "год без записей (1860 у дела 5) не в счёт");
    }

    /// Переход (спека п. 26): одинаковые реквизиты с номером — одно дело,
    /// без номера — каждый год отдельно; второй проход ничего не делает.
    #[test]
    fn attach_groups_by_cipher() {
        let conn = base();
        case_year(&conn, 1, Some(1914), Some("8694"), "Горелое");
        case_year(&conn, 2, Some(1915), Some("8694"), "Горелое");
        case_year(&conn, 3, Some(1886), None, "Борисоглебское");
        case_year(&conn, 4, Some(1887), None, "Борисоглебское");
        entry(&conn, 1, 1);
        entry(&conn, 2, 3);
        entry(&conn, 3, 1);
        assert_eq!(orphans(&conn).unwrap(), 4);
        assert_eq!(attach(&conn).unwrap(), 4);
        assert_eq!(orphans(&conn).unwrap(), 0);
        assert_eq!(attach(&conn).unwrap(), 0);
        let rows = list(&conn).unwrap();
        assert_eq!(rows.len(), 3, "{rows:?}");
        let titles: Vec<&str> = rows.iter().map(|r| r.shown.as_str()).collect();
        assert!(titles.contains(&"Горелое 1914–1915"), "{titles:?}");
        assert!(titles.contains(&"Борисоглебское 1886"), "{titles:?}");
        assert!(titles.contains(&"Борисоглебское, Ф.1 Оп.2"), "{titles:?}");
    }

    /// Записи нескольких лет в одном деле года (импорт до 14.12.2026; Мария,
    /// п. 119): каждая — в дело своего года того же дела; крещение «в
    /// следующем году» (событие — год дела) и запись без года остаются;
    /// дело года без архивного дела не трогается; второй раз — нечего.
    #[test]
    fn split_years_moves_to_own_year() {
        let conn = base();
        case_year(&conn, 1, Some(1869), Some("206"), "Шмаково");
        case_year(&conn, 2, Some(1870), Some("206"), "Шмаково");
        case_year(&conn, 9, Some(1880), None, "Без дела");
        assert_eq!(attach(&conn).unwrap(), 3);
        conn.execute("UPDATE mk_case SET indexer = 'Тестова' WHERE id = 1", []).unwrap();
        conn.execute("UPDATE mk_case SET arch_id = NULL WHERE id = 9", []).unwrap();
        let add = |case: i64, section: i64, event: Option<i64>, rite: Option<i64>| {
            conn.execute("INSERT INTO entry (case_id, section, event_year, rite_year) VALUES (?1, ?2, ?3, ?4)",
                         rusqlite::params![case, section, event, rite]).unwrap();
            conn.last_insert_rowid()
        };
        let e1868 = add(1, 1, Some(1868), Some(1868));
        let d1868 = add(1, 3, Some(1868), None);
        let own = add(1, 1, Some(1869), Some(1869));
        let next_year = add(1, 1, Some(1869), Some(1870));
        let e1870 = add(1, 2, None, Some(1870));
        let no_year = add(1, 1, None, None);
        let free = add(9, 1, Some(1879), Some(1879));
        // Дело года без года (импорт) — его записи с годом уходят, пустое убирается.
        conn.execute("INSERT INTO mk_case (id, fond, opis, delo, village, year, parish_key, arch_id) \
                      SELECT 5, fond, opis, delo, village, NULL, parish_key, arch_id FROM mk_case WHERE id = 1", []).unwrap();
        let undated_case = add(5, 3, Some(1869), None);
        let rows = out_of_year(&conn).unwrap();
        assert_eq!(rows.iter().map(|r| r.0).collect::<Vec<_>>(), vec![e1868, d1868, e1870, undated_case], "{rows:?}");
        assert_eq!(split_years(&conn, &rows).unwrap(), 4);
        let case_of = |e: i64| -> (Option<i64>, Option<i64>) { conn.query_row(
            "SELECT c.year, c.arch_id FROM entry e JOIN mk_case c ON c.id = e.case_id WHERE e.id = ?1", [e],
            |r| Ok((r.get(0)?, r.get(1)?))).unwrap() };
        let arch = case_of(own).1;
        assert_eq!(case_of(e1868), (Some(1868), arch), "1868 — в деле года 1868 того же дела");
        assert_eq!(case_of(d1868), (Some(1868), arch), "смерть 1868 — туда же");
        assert_eq!(case_of(e1870), (Some(1870), arch), "1870 — в уже бывшее дело года 1870");
        let in_case = |e: i64| -> i64 { conn.query_row("SELECT case_id FROM entry WHERE id = ?1", [e], |r| r.get(0)).unwrap() };
        assert_eq!(in_case(e1870), 2, "дело года 1870 не задвоено");
        assert_eq!((in_case(own), in_case(next_year), in_case(no_year)), (1, 1, 1), "на своём месте — не тронуты");
        assert_eq!(in_case(free), 9, "дело года без архивного дела не трогается");
        assert_eq!(in_case(undated_case), 1, "запись 1869 года из дела без года — в дело 1869");
        let gone: i64 = conn.query_row("SELECT count(*) FROM mk_case WHERE id = 5", [], |r| r.get(0)).unwrap();
        assert_eq!(gone, 0, "опустевшее дело без года убрано");
        assert_eq!(conn.query_row("SELECT count(*) FROM mk_case WHERE id = 1", [], |r| r.get::<_, i64>(0)).unwrap(), 1,
                   "дело года с оставшимися записями на месте");
        let indexer: String = conn.query_row("SELECT indexer FROM mk_case c JOIN entry e ON e.case_id = c.id WHERE e.id = ?1",
                                             [e1868], |r| r.get(0)).unwrap();
        assert_eq!(indexer, "Тестова", "новое дело года — с индексатором прежнего");
        assert_eq!(list(&conn).unwrap().iter().find(|r| r.case.id == arch.unwrap()).unwrap().shown, "Шмаково 1868–1870");
        assert!(out_of_year(&conn).unwrap().is_empty(), "второй раз — нечего раскладывать");
        // «Последняя запись» года — для списка «Дело:» по годам (п. 118).
        let last = |year: Option<i64>| -> Vec<i64> {
            let mut st = conn.prepare(&statement("entry_list").unwrap()).unwrap();
            st.query_map(rusqlite::named_params! { ":section": 1, ":year": year, ":last": 1, ":arch": arch },
                         |r| r.get(0)).unwrap().map(Result::unwrap).collect()
        };
        assert_eq!(last(Some(1868)), vec![e1868], "последняя запись 1868 года");
        assert_eq!(last(Some(1869)), vec![no_year], "по году дела — и записи дела 1869 без своего года обряда");
        assert_eq!(last(Some(1871)), Vec::<i64>::new(), "года без записей — ничего");
        assert_eq!(last(None).len(), 1, "без года — последняя запись дела");
    }

    /// Новое дело, запись в него любого года — в его дело года; ручное
    /// название не пересчитывается, стёртое — снова считается.
    #[test]
    fn create_year_case_and_titles() {
        let conn = base();
        let id = save(&conn, &ArchCase { village: Some("Горелое".into()), fond: Some("56".into()), delo: Some("1".into()), ..Default::default() }, false).unwrap().id;
        let a = year_case(&conn, id, Some(1858)).unwrap();
        assert_eq!(year_case(&conn, id, Some(1858)).unwrap(), a, "дело года одно");
        let b = year_case(&conn, id, Some(1859)).unwrap();
        assert_ne!(a, b);
        entry(&conn, a, 1);
        entry(&conn, b, 1);
        refresh_titles(&conn).unwrap();
        assert_eq!(list(&conn).unwrap()[0].shown, "Горелое 1858–1859");
        let mut c = by_id(&conn, id).unwrap().unwrap();
        c.title = Some("Моё дело".into());
        c.title_manual = true;
        save(&conn, &c, false).unwrap();
        entry(&conn, b, 3);
        refresh_titles(&conn).unwrap();
        assert_eq!(list(&conn).unwrap()[0].shown, "Моё дело");
        c.title = None;
        c.title_manual = false;
        save(&conn, &c, false).unwrap();
        assert_eq!(list(&conn).unwrap()[0].shown, "Горелое 1858–1859");
        assert_eq!(of_year_case(&conn, a).unwrap(), Some(id));
        assert_eq!(default_for_section(&conn, 3).unwrap(), Some(id));
        // Смена года на форме (блок open_year_counts, п. 67): записи 1859 — рождение и смерть.
        let y = year_open(&conn, 1859, Some(id)).unwrap();
        assert_eq!(y, YearOpen { entries: 2, has_case: true, last: Some(1859), sections: [1, 0, 1], before: 1 });
        assert_eq!(year_open(&conn, 1859, Some(id + 99)).unwrap(), YearOpen::default(), "чужое дело — его годы");
        assert_eq!(year_open(&conn, 1860, None).unwrap().before, 2, "без дела — весь приход");
    }

    /// «Исправить» шифр как у другого дела — вопрос; «объединить» — одно дело,
    /// дела одного года слиты; пустое дело удаляется, с записями — нет.
    #[test]
    fn twin_merge_and_delete() {
        let conn = base();
        let a = save(&conn, &ArchCase { village: Some("Горелое".into()), fond: Some("56".into()), delo: Some("1".into()), ..Default::default() }, false).unwrap().id;
        let b = save(&conn, &ArchCase { village: Some("Горелое".into()), fond: Some("56".into()), delo: Some("2".into()), ..Default::default() }, false).unwrap().id;
        let ya = year_case(&conn, a, Some(1858)).unwrap();
        let yb = year_case(&conn, b, Some(1858)).unwrap();
        entry(&conn, ya, 1);
        entry(&conn, yb, 3);
        // Папка — только у уходящего дела: при объединении она переходит.
        crate::parish::setting_set(&conn, &format!("scan_dir_case_{b}"), "/сканы/д2").unwrap();
        crate::parish::setting_set(&conn, &format!("scan_last_case_{b}_1"), "лист 7.jpg").unwrap();
        crate::parish::setting_set(&conn, &format!("scan_row_case_{b}_1"), "{}").unwrap();
        crate::parish::setting_set(&conn, "tab_case_1", &b.to_string()).unwrap();
        let mut c = by_id(&conn, b).unwrap().unwrap();
        c.delo = Some("1".into());
        let asked = save(&conn, &c, false).unwrap();
        assert_eq!(asked.twin, Some(a));
        assert_eq!(by_id(&conn, b).unwrap().unwrap().delo.as_deref(), Some("2"), "без согласия ничего не меняется");
        let done = save(&conn, &c, true).unwrap();
        assert_eq!(done.id, a);
        assert!(by_id(&conn, b).unwrap().is_none());
        let n: i64 = conn.query_row("SELECT count(*) FROM mk_case WHERE arch_id = ?1", [a], |r| r.get(0)).unwrap();
        assert_eq!(n, 1, "дела 1858 года слиты");
        let get = |k: String| crate::parish::setting_get(&conn, &k).unwrap();
        assert_eq!(get(format!("scan_dir_case_{a}")).as_deref(), Some("/сканы/д2"), "папка ушедшего дела — оставленному");
        assert_eq!(get(format!("scan_last_case_{a}_1")).as_deref(), Some("лист 7.jpg"));
        assert_eq!(get(format!("scan_row_case_{a}_1")).as_deref(), Some("{}"));
        assert_eq!(done.scan_note, None);
        assert_eq!(get(format!("scan_dir_case_{b}")), None, "настройки ушедшего дела убраны");
        assert_eq!(get("tab_case_1".into()), None, "вкладка на ушедшем деле — без дела");
        let empty = save(&conn, &ArchCase { village: Some("Пусто".into()), ..Default::default() }, false).unwrap().id;
        year_case(&conn, empty, Some(1900)).unwrap();
        crate::parish::setting_set(&conn, &format!("scan_dir_case_{empty}"), "/чужая").unwrap();
        crate::parish::setting_set(&conn, &format!("scan_last_case_{empty}_2"), "лист 1.jpg").unwrap();
        assert!(delete(&conn, empty).unwrap());
        // Номер без AUTOINCREMENT достаётся новому делу — без папки удалённого.
        let fresh = save(&conn, &ArchCase { village: Some("Новое".into()), ..Default::default() }, false).unwrap().id;
        assert_eq!(fresh, empty, "номер переиспользован — случай проверяющего");
        assert_eq!(get(format!("scan_dir_case_{fresh}")), None, "новое дело чужой папки не получило");
        assert_eq!(get(format!("scan_last_case_{fresh}_2")), None);
        // Разные папки при объединении — слова для окна.
        let d = save(&conn, &ArchCase { village: Some("Горелое".into()), fond: Some("56".into()), delo: Some("3".into()), ..Default::default() }, false).unwrap().id;
        crate::parish::setting_set(&conn, &format!("scan_dir_case_{d}"), "/сканы/д3").unwrap();
        let mut c3 = by_id(&conn, d).unwrap().unwrap();
        c3.delo = Some("1".into());
        let note = save(&conn, &c3, true).unwrap().scan_note.unwrap_or_default();
        assert!(note.contains("/сканы/д3") && note.contains("/сканы/д2"), "{note}");
        assert!(!delete(&conn, a).unwrap(), "дело с записями не удаляется");
    }

    /// Переход на настоящей копии (спека, критерий 11):
    /// GENMETRIC_CASES_DB=/копия.sqlite cargo test -p genmetric-core cases_real -- --ignored --nocapture
    /// Копия обновляется до схемы 15 и переводится; записи по делам года —
    /// те же, ни одна запись не тронута.
    #[test]
    #[ignore]
    fn cases_real() {
        let Ok(path) = std::env::var("GENMETRIC_CASES_DB") else { return };
        let seed = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        let conn = crate::db::open_database(&seed, std::path::Path::new(&path)).expect("обновление прошло");
        let snapshot = |c: &Connection| -> Vec<(i64, i64, String)> {
            let mut st = c.prepare("SELECT e.id, e.case_id, coalesce(e.scan_file, '') FROM entry e ORDER BY e.id").unwrap();
            st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().map(Result::unwrap).collect()
        };
        let before = snapshot(&conn);
        let n = attach(&conn).unwrap();
        assert_eq!(before, snapshot(&conn), "записи и их дела года не тронуты");
        assert_eq!(orphans(&conn).unwrap(), 0);
        let sample = |c: &Connection| -> Vec<String> {
            let mut st = c.prepare("SELECT DISTINCT substr(scan_file, 1, instr(scan_file, '/')) FROM entry WHERE instr(scan_file, '/') > 0").unwrap();
            st.query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect()
        };
        println!("пути лет у записей до починки: {:?}", sample(&conn));
        println!("дел года получили дело: {n}; записей {}", before.len());
        // Починка перехода (п. 70): что чинится — и после неё.
        let repairs = year_prefix_repairs(&conn).unwrap();
        for (a, d, m) in &repairs {
            println!("  починка: дело {a} → папка «{d}», {m:?}");
        }
        repair_year_prefixes(&conn, &repairs).unwrap();
        assert!(year_prefix_repairs(&conn).unwrap().is_empty(), "второй проход чинить нечего");
        println!("пути лет у записей после: {:?}", sample(&conn));
        // Записи не в деле своего года (п. 119): сколько и куда.
        let rows = out_of_year(&conn).unwrap();
        println!("записей не в деле своего года: {}", rows.len());
        let moved = split_years(&conn, &rows).unwrap();
        assert!(out_of_year(&conn).unwrap().is_empty(), "второй проход раскладывать нечего");
        let after = snapshot(&conn);
        assert_eq!(before.len(), after.len(), "записей столько же");
        assert_eq!(before.iter().filter(|b| after.iter().any(|a| a.0 == b.0 && a.1 != b.1)).count(), moved, "перенесены только они");
        for r in list(&conn).unwrap() {
            let dir = crate::parish::setting_get(&conn, &format!("scan_dir_case_{}", r.case.id)).unwrap().unwrap_or_default();
            println!("  {} — {} · записей {} · папка «{dir}»", r.shown, cipher(&r.case), r.entries);
        }
    }

    /// Переход папок сканов (спека п. 27): одна папка лет — папка дела; разные
    /// — общая родительская, к скану записи — путь до папки года; корень
    /// диска — папки лет остаются запасным путём.
    #[test]
    fn scan_dirs_follow_case() {
        let conn = base();
        let set = |k: &str, v: &str| crate::parish::setting_set(&conn, k, v).unwrap();
        let sep = std::path::MAIN_SEPARATOR;
        let root = format!("{sep}сканы{sep}Борисоглебский");
        case_year(&conn, 1, Some(1900), Some("7"), "Б");
        case_year(&conn, 2, Some(1901), Some("7"), "Б");
        case_year(&conn, 3, Some(1902), Some("8"), "Б");
        conn.execute("INSERT INTO entry (case_id, section, scan_file) VALUES (1, 1, 'a.jpg'), (2, 1, 'b.jpg'), (3, 1, 'c.jpg')", []).unwrap();
        set("scan_dir_1900", &format!("{root}{sep}1900"));
        set("scan_dir_1901", &format!("{root}{sep}1901"));
        set("scan_last_1901_1", "b.jpg");
        set("scan_dir_1902", &format!("{root}{sep}1902"));
        attach(&conn).unwrap();
        let a7 = of_year_case(&conn, 1).unwrap().unwrap();
        let a8 = of_year_case(&conn, 3).unwrap().unwrap();
        let get = |k: String| crate::parish::setting_get(&conn, &k).unwrap();
        assert_eq!(get(format!("scan_dir_case_{a7}")).as_deref(), Some(root.as_str()));
        assert_eq!(get(format!("scan_last_case_{a7}_1")).as_deref(), Some("1901/b.jpg"));
        assert_eq!(get(format!("scan_dir_case_{a8}")), Some(format!("{root}{sep}1902")), "одна папка — она");
        let files: Vec<String> = conn.prepare("SELECT scan_file FROM entry ORDER BY id").unwrap()
            .query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        assert_eq!(files, vec!["1900/a.jpg", "1901/b.jpg", "c.jpg"]);
        assert!(common_dir(&[format!("{sep}a"), format!("{sep}b")]).is_none(), "корень — нет");
    }

    /// Дела без номера не склеиваются и не считаются «таким же делом».
    #[test]
    fn no_cipher_no_twin() {
        let conn = base();
        let a = save(&conn, &ArchCase { village: Some("Село".into()), ..Default::default() }, false).unwrap();
        let b = save(&conn, &ArchCase { village: Some("Село".into()), ..Default::default() }, false).unwrap();
        assert!(a.twin.is_none() && b.twin.is_none() && a.id != b.id);
        let rows = list(&conn).unwrap();
        assert!(rows[0].shown.ends_with(&format!("(д. {})", a.id)), "{rows:?}");
    }

    /// Двойник — по шифру (п. 76, Олег и Роман 03.12.2026): тот же архив,
    /// фонд, опись и дело при пустых церкви и селе — «такое дело уже есть».
    #[test]
    fn twin_by_cipher_only() {
        let conn = base();
        let full = ArchCase { archive: Some("ГА КО".into()), fond: Some("130".into()), opis: Some("8".into()), delo: Some("5701".into()),
                              church: Some("Никольская".into()), village: Some("Горелое".into()), ..Default::default() };
        let a = save(&conn, &full, false).unwrap().id;
        let bare = ArchCase { church: None, village: None, ..full.clone() };
        assert_eq!(save(&conn, &bare, false).unwrap().twin, Some(a), "пустые церковь и село — тот же шифр");
        let other = ArchCase { village: Some("Жары".into()), ..full.clone() };
        assert_eq!(save(&conn, &other, false).unwrap().twin, Some(a), "другое село — тот же шифр");
        let next = ArchCase { delo: Some("5702".into()), ..full.clone() };
        assert!(save(&conn, &next, false).unwrap().twin.is_none(), "другой номер — новое дело");
        let opis = ArchCase { opis: Some("9".into()), ..full };
        assert!(save(&conn, &opis, false).unwrap().twin.is_none(), "другая опись — новое дело");
        // Один номер без архива и фонда — не двойник (проверяющий 03.12.2026).
        let only = ArchCase { delo: Some("5".into()), village: Some("Горелое".into()), ..Default::default() };
        save(&conn, &only, false).unwrap();
        let other = ArchCase { delo: Some("5".into()), village: Some("Жары".into()), ..Default::default() };
        assert!(save(&conn, &other, false).unwrap().twin.is_none(), "без архива и фонда — не двойник");
    }

    /// «Дело набрано» (схема 17, Олег 02.12.2026): отметка ставится и
    /// снимается, видна в списке; сохранение реквизитов её не трогает.
    #[test]
    fn done_mark() {
        let conn = base();
        let a = save(&conn, &ArchCase { village: Some("Горелое".into()), fond: Some("56".into()), delo: Some("1".into()), ..Default::default() }, false).unwrap().id;
        assert!(!by_id(&conn, a).unwrap().unwrap().done, "новое дело — в работе");
        assert!(set_done(&conn, a, true).unwrap());
        assert!(list(&conn).unwrap()[0].case.done);
        let mut c = by_id(&conn, a).unwrap().unwrap();
        c.church = Some("Никольская".into());
        c.done = false;
        save(&conn, &c, false).unwrap();
        assert!(by_id(&conn, a).unwrap().unwrap().done, "«Исправить» отметку не снимает");
        assert!(set_done(&conn, a, false).unwrap());
        assert!(!by_id(&conn, a).unwrap().unwrap().done);
        assert!(!set_done(&conn, a + 99, true).unwrap(), "нет дела — false");
    }

    /// Объединение по шифру не стирает церковь и село (ревьюер 03.12.2026):
    /// пустые у остающегося дела берутся из уходящего, заполненные остаются.
    /// Два дела с одним шифром (заведены до п. 76) правятся без вопроса, пока
    /// шифр не меняют.
    #[test]
    fn merge_by_cipher_keeps_places() {
        let conn = base();
        let cip = ArchCase { archive: Some("ГА КО".into()), fond: Some("130".into()), opis: Some("8".into()), ..Default::default() };
        let bare = save(&conn, &ArchCase { delo: Some("5701".into()), ..cip.clone() }, false).unwrap().id;
        let full = save(&conn, &ArchCase { delo: Some("5799".into()), church: Some("Никольская".into()), village: Some("Горелое".into()), ..cip.clone() }, false).unwrap().id;
        let y = year_case(&conn, full, Some(1858)).unwrap();
        entry(&conn, y, 1);
        let mut c = by_id(&conn, full).unwrap().unwrap();
        c.delo = Some("5701".into());
        assert_eq!(save(&conn, &c, false).unwrap().twin, Some(bare), "смена шифра — вопрос");
        let kept = save(&conn, &c, true).unwrap().id;
        assert_eq!(kept, bare);
        let k = by_id(&conn, kept).unwrap().unwrap();
        assert_eq!((k.church.as_deref(), k.village.as_deref()), (Some("Никольская"), Some("Горелое")), "пустые взяты у уходящего");
        let (ch, vi): (Option<String>, Option<String>) = conn.query_row(
            "SELECT church, village FROM mk_case WHERE arch_id = ?1 AND year = 1858", [kept], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((ch.as_deref(), vi.as_deref()), (Some("Никольская"), Some("Горелое")), "дела года не стёрты");
        // Пара с одним шифром из прежнего правила — правка без смены шифра.
        conn.execute("INSERT INTO arch_case (archive, fond, opis, delo, village) VALUES ('ГА КО', '130', '8', '5701', 'Жары')", []).unwrap();
        let dup = conn.last_insert_rowid();
        let mut d = by_id(&conn, dup).unwrap().unwrap();
        d.church = Some("Троицкая".into());
        let done = save(&conn, &d, false).unwrap();
        assert!(done.twin.is_none() && done.id == dup, "шифр не менялся — без вопроса");
        assert_eq!(by_id(&conn, dup).unwrap().unwrap().church.as_deref(), Some("Троицкая"));
    }

    fn scan_entry(conn: &Connection, case_id: i64, file: &str) {
        conn.execute("INSERT INTO entry (case_id, section, scan_file) VALUES (?1, 1, ?2)", rusqlite::params![case_id, file]).unwrap();
    }

    fn files_of(conn: &Connection) -> Vec<String> {
        let mut st = conn.prepare("SELECT scan_file FROM entry ORDER BY id").unwrap();
        st.query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap()
    }

    /// Олег 03.12.2026 (Бэклог р. 3 п. 70): пустое дело года 1914 с номером
    /// дела 1858 года увело папку дела в общую папку всех книг, а записям
    /// дописан путь «1858/». Переход теперь смотрит только годы с записями.
    #[test]
    fn adopt_ignores_empty_year_cases() {
        use crate::parish::{setting_get, setting_set};
        let conn = base();
        case_year(&conn, 1, Some(1858), Some("5701"), "Горелое");
        case_year(&conn, 2, Some(1914), Some("5701"), "Горелое");
        scan_entry(&conn, 1, "IMG_1131.JPG");
        setting_set(&conn, "scan_dir_1858", "D:/Книги/Горелое/1858").unwrap();
        setting_set(&conn, "scan_dir_1914", "D:/Книги/Горелое/1914").unwrap();
        setting_set(&conn, "scan_last_1858_2", "IMG_1162.JPG").unwrap();
        setting_set(&conn, "scan_last_1914_2", "IMG_8085.JPG").unwrap();
        assert_eq!(attach(&conn).unwrap(), 2);
        let arch: i64 = conn.query_row("SELECT arch_id FROM mk_case WHERE id = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(setting_get(&conn, &format!("scan_dir_case_{arch}")).unwrap().as_deref(), Some("D:/Книги/Горелое/1858"));
        assert_eq!(setting_get(&conn, &format!("scan_last_case_{arch}_2")).unwrap().as_deref(), Some("IMG_1162.JPG"));
        assert_eq!(files_of(&conn), vec!["IMG_1131.JPG"]);
    }

    /// Починка уже переведённого прихода (п. 70): у всех записей дела путь
    /// «1858/», папка 1858 года — «<папка дела>/1858» → папка года — делу,
    /// путь снят, место с листом другой папки — пусто. Второй проход молчит.
    #[test]
    fn repair_year_prefix_after_transition() {
        use crate::parish::{setting_get, setting_set};
        let conn = base();
        case_year(&conn, 1, Some(1858), Some("5701"), "Горелое");
        case_year(&conn, 2, Some(1914), Some("5701"), "Горелое");
        attach(&conn).unwrap();
        let arch: i64 = conn.query_row("SELECT arch_id FROM mk_case WHERE id = 1", [], |r| r.get(0)).unwrap();
        scan_entry(&conn, 1, "1858/IMG_1131.JPG");
        scan_entry(&conn, 1, "1858/IMG_1162.JPG");
        setting_set(&conn, "scan_dir_1858", "D:/Книги/Горелое/1858").unwrap();
        setting_set(&conn, &format!("scan_dir_case_{arch}"), "D:/Книги/Горелое").unwrap();
        // Без пустого года со своей папкой — это выбор человека, не ошибка перехода.
        assert!(year_prefix_repairs(&conn).unwrap().is_empty(), "без признака перехода не чинится");
        setting_set(&conn, "scan_dir_1914", "D:/Книги/Горелое/1914").unwrap();
        setting_set(&conn, &format!("scan_last_case_{arch}_1"), "1858/IMG_1155.JPG").unwrap();
        setting_set(&conn, &format!("scan_last_case_{arch}_2"), "1914/IMG_8085.JPG").unwrap();
        let repairs = year_prefix_repairs(&conn).unwrap();
        assert_eq!(repairs, vec![(arch, "D:/Книги/Горелое/1858".to_string(), DirMove::Strip("1858/".into()))]);
        repair_year_prefixes(&conn, &repairs).unwrap();
        assert_eq!(files_of(&conn), vec!["IMG_1131.JPG", "IMG_1162.JPG"]);
        assert_eq!(setting_get(&conn, &format!("scan_dir_case_{arch}")).unwrap().as_deref(), Some("D:/Книги/Горелое/1858"));
        assert_eq!(setting_get(&conn, &format!("scan_last_case_{arch}_1")).unwrap().as_deref(), Some("IMG_1155.JPG"));
        assert_eq!(setting_get(&conn, &format!("scan_last_case_{arch}_2")).unwrap().as_deref(), Some(""));
        assert!(year_prefix_repairs(&conn).unwrap().is_empty());
        // Настоящая раскладка по папкам внутри дела (записи из двух папок) — не трогается.
        let conn = base();
        case_year(&conn, 1, Some(1880), Some("1555"), "Широково");
        attach(&conn).unwrap();
        scan_entry(&conn, 1, "Рождения/0001.jpg");
        scan_entry(&conn, 1, "Смерти/0002.jpg");
        setting_set(&conn, "scan_dir_case_1", "D:/Широково").unwrap();
        setting_set(&conn, "scan_dir_1880", "D:/Широково/Рождения").unwrap();
        assert!(year_prefix_repairs(&conn).unwrap().is_empty());
        // Все записи в одной папке «Рождения», пустого года нет — не трогается (проверяющий).
        let conn = base();
        case_year(&conn, 1, Some(1880), Some("1555"), "Широково");
        attach(&conn).unwrap();
        scan_entry(&conn, 1, "Рождения/0001.jpg");
        setting_set(&conn, "scan_dir_case_1", "D:/Широково").unwrap();
        setting_set(&conn, "scan_dir_1880", "D:/Широково/Рождения").unwrap();
        assert!(year_prefix_repairs(&conn).unwrap().is_empty());
    }

    /// Смена папки дела на папку над прежней дописывает путь записям и
    /// местам вкладок (блок `arch_scan_add`), смена обратно снимает его.
    #[test]
    fn apply_dir_move_add_and_back() {
        use crate::parish::{setting_get, setting_set};
        let conn = base();
        case_year(&conn, 1, Some(1858), Some("5701"), "Горелое");
        attach(&conn).unwrap();
        let arch: i64 = conn.query_row("SELECT arch_id FROM mk_case WHERE id = 1", [], |r| r.get(0)).unwrap();
        scan_entry(&conn, 1, "IMG_1.JPG");
        scan_entry(&conn, 1, "IMG_2.JPG");
        setting_set(&conn, &format!("scan_last_case_{arch}_1"), "IMG_2.JPG").unwrap();
        let up = dir_move("D:/Горелое/1858", "D:/Горелое").unwrap();
        apply_dir_move(&conn, arch, &up, None).unwrap();
        assert_eq!(files_of(&conn), vec!["1858/IMG_1.JPG", "1858/IMG_2.JPG"]);
        assert_eq!(setting_get(&conn, &format!("scan_last_case_{arch}_1")).unwrap().as_deref(), Some("1858/IMG_2.JPG"));
        let down = dir_move("D:/Горелое", "D:/Горелое/1858").unwrap();
        apply_dir_move(&conn, arch, &down, None).unwrap();
        assert_eq!(files_of(&conn), vec!["IMG_1.JPG", "IMG_2.JPG"]);
    }

    /// Смена папки дела на вложенную или на папку над прежней (п. 70).
    #[test]
    fn lost_scan_dir() {
        let root = std::env::temp_dir().join(format!("gm-lost-{}", std::process::id()));
        for (d, f) in [("старая", "сп 1.jpg"), ("новая", "сп 1.jpg"), ("чужая", "другое.jpg"), ("верх/внутри", "сп 1.jpg")] {
            std::fs::create_dir_all(root.join(d)).unwrap();
            std::fs::write(root.join(d).join(f), b"x").unwrap();
        }
        let at = |d: &str| root.join(d).to_string_lossy().replace('\\', "/");
        let files = vec!["сп 1.jpg".to_string()];
        let change = |old: &str, new: &str| dir_change(&at(old), &at(new), &files);
        assert_eq!(change("старая", "новая"), (None, 1, false));
        assert_eq!(change("старая", "чужая"), (None, 0, false), "прежняя цела — вопрос");
        assert_eq!(change("верх/внутри", "верх"), (Some(DirMove::Add("внутри/".into())), 1, false));
        assert_eq!(change("нет такой", "чужая"), (None, 0, true));
        assert_eq!(change("верх/нет такой", "верх"), (None, 0, true), "путь записей не меняется");
        assert_eq!(change("чужая", "верх"), (None, 0, true), "согласились на чужую — выход есть");
        assert_eq!(change("новая/нет такой", "новая"), (None, 1, false), "файлы переложили выше");
        let part = vec!["внутри/сп 1.jpg".to_string(), "сп 2.jpg".to_string()];
        assert_eq!(dir_change(&at("верх"), &at("верх/внутри"), &part[..1]), (Some(DirMove::Strip("внутри/".into())), 1, false));
        assert_eq!(dir_change(&at("верх"), &at("верх/внутри"), &part), (None, 0, false), "часть листов — не во вложенной");
        // П. 260: общая начальная часть пути снимается только отдельным вопросом.
        let deep = vec!["внутри/сп 1.jpg".to_string()];
        let two = vec!["внутри/сп 1.jpg".to_string(), "внутри/сп 2.jpg".to_string()];
        assert_eq!(dir_change(&at("верх"), &at("новая"), &deep), (None, 0, false), "молча путь не меняется");
        let unprefix = |old: &str, new: &str, f: &[String]| dir_unprefix(&at(old), &at(new), f);
        assert_eq!(unprefix("верх", "новая", &deep), Some(DirMove::Strip("внутри/".into())));
        assert_eq!(unprefix("верх", "новая", &two), None, "нашлись не все — путь прежний");
        assert_eq!(unprefix("верх", "чужая", &deep), None);
        assert_eq!(unprefix("верх", "новая", &part), None, "общей части нет");
        // Соседняя папка года с теми же именами: ни молча, ни вопросом.
        std::fs::create_dir_all(root.join("верх/сосед")).unwrap();
        std::fs::write(root.join("верх/сосед/сп 1.jpg"), b"x").unwrap();
        assert_eq!(dir_change(&at("верх"), &at("верх/сосед"), &deep), (None, 0, false));
        assert_eq!(unprefix("верх", "верх/сосед", &deep), None);
        assert_eq!(dir_change(&at("верх/сосед"), &at("верх"), &deep), (None, 1, false), "вернулись — сканы на месте");
        // Старые записи — «внутри/…», набранные в папке «сосед» — без пути; вернули «верх».
        std::fs::write(root.join("верх/сосед/сп 6.jpg"), b"x").unwrap();
        let mixed = vec!["внутри/сп 1.jpg".to_string(), "сп 6.jpg".to_string()];
        assert_eq!(dir_change(&at("верх/сосед"), &at("верх"), &mixed), (Some(DirMove::Add("сосед/".into())), 2, false));
        let conn = base();
        case_year(&conn, 1, Some(1858), Some("5701"), "Горелое");
        attach(&conn).unwrap();
        let arch: i64 = conn.query_row("SELECT arch_id FROM mk_case WHERE id = 1", [], |r| r.get(0)).unwrap();
        for f in ["внутри/сп 1.jpg", "внутри/нет файла.jpg", "сп 6.jpg"] { scan_entry(&conn, 1, f); }
        crate::parish::setting_set(&conn, &format!("scan_last_case_{arch}_1"), "внутри/сп 1.jpg").unwrap();
        apply_dir_move(&conn, arch, &DirMove::Add("сосед/".into()), Some((&at("верх/сосед"), &at("верх")))).unwrap();
        assert_eq!(files_of(&conn), vec!["внутри/сп 1.jpg", "внутри/нет файла.jpg", "сосед/сп 6.jpg"]);
        assert_eq!(crate::parish::setting_get(&conn, &format!("scan_last_case_{arch}_1")).unwrap().as_deref(), Some("внутри/сп 1.jpg"));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn dir_move_and_names() {
        assert_eq!(dir_move("D:/Книги/Горелое", "D:/Книги/Горелое/1858"), Some(DirMove::Strip("1858/".into())));
        assert_eq!(dir_move("D:/Книги/Горелое/1858", "D:/Книги/Горелое"), Some(DirMove::Add("1858/".into())));
        assert_eq!(dir_move("D:/Книги/Горелое/1858", "D:/Книги/Горелое/1859"), None);
        assert_eq!(dir_move("D:/a", "D:/a"), None);
        // Регистр букв не в счёт (п. 81); путь — в написании вложенной папки.
        assert_eq!(dir_move("D:/Книги/Горелое", "d:/книги/горелое/1858"), Some(DirMove::Strip("1858/".into())));
        assert_eq!(dir_move("d:/книги/горелое/Год 1858", "D:/Книги/Горелое"), Some(DirMove::Add("Год 1858/".into())));
        assert_eq!(dir_move("D:/Книги/Горелое", "D:/Книги/Горелое2/1858"), None, "соседняя папка — не вложенная");
        let strip = DirMove::Strip("1858/".into());
        assert_eq!(moved_name(Some(&strip), "1858/IMG_1.JPG").as_deref(), Some("IMG_1.JPG"));
        assert_eq!(moved_name(Some(&strip), "1914/IMG_1.JPG"), None);
        assert_eq!(moved_name(Some(&DirMove::Add("1858/".into())), "IMG_1.JPG").as_deref(), Some("1858/IMG_1.JPG"));
        assert_eq!(moved_name(None, "IMG_1.JPG").as_deref(), Some("IMG_1.JPG"));
    }
}
