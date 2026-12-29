//! Автоматическая копия приходов в выбранную папку (Алекс 28.12.2026,
//! Александр 29.12.2026, п. 261; спека 2026-12-29-schyot-i-kopiya).
//!
//! Человек один раз выбирает папку; закрываясь, программа кладёт туда копию
//! каждого прихода, в котором что-то изменилось с прошлой копии. Папка и
//! сведения о последней копии — в общем файле (`setting`: `copy_dir`,
//! `copy_state_<приход>`): они свои у этого компьютера.

use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

use rusqlite::{types::ValueRef, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::parish;

/// Сколько последних копий прихода держим в папке.
pub const KEEP: usize = 5;
const DIR_KEY: &str = "copy_dir";

fn s(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Что помним о копиях прихода.
#[derive(Serialize, Deserialize, Default, Clone, Debug)]
struct State {
    /// Когда сделана последняя копия: «29.12.2026 18:40».
    at: String,
    /// Копии, сделанные программой, от старой к новой. Чужих файлов не удаляем
    /// и не заменяем.
    files: Vec<String>,
    /// Отпечаток содержимого прихода в последней копии.
    mark: String,
    /// Размер и время файла прихода, при которых отпечаток считали: файл не
    /// менялся — читать его незачем.
    stamp: String,
    /// Почему последняя попытка не удалась; пусто — удалась.
    error: String,
}

/// Строка «Копия: …» на «Делах».
#[derive(Serialize, Debug, Clone, PartialEq, Default)]
pub struct Shown {
    pub folder: Option<String>,
    pub at: Option<String>,
    /// Файл последней копии; None — копии нет или файла на месте нет.
    pub path: Option<String>,
    pub error: Option<String>,
}

fn get(common: &Connection, key: &str) -> Result<Option<String>, String> {
    common.query_row("SELECT value FROM setting WHERE key = ?1", [key], |r| r.get::<_, Option<String>>(0))
        .optional().map(Option::flatten).map_err(s)
}

fn put(common: &Connection, key: &str, value: &str) -> Result<(), String> {
    common.execute("INSERT INTO setting (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value])
        .map(|_| ()).map_err(s)
}

fn folder(common: &Connection) -> Result<Option<String>, String> {
    Ok(get(common, DIR_KEY)?.filter(|d| !d.trim().is_empty()))
}

fn state(common: &Connection, id: i64) -> Result<State, String> {
    Ok(get(common, &format!("copy_state_{id}"))?.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default())
}

fn remember(common: &Connection, id: i64, st: &State) -> Result<(), String> {
    put(common, &format!("copy_state_{id}"), &serde_json::to_string(st).map_err(s)?)
}

/// О копии открытого прихода.
pub fn shown(dir: &Path) -> Result<Shown, String> {
    let common = parish::open_common(dir)?;
    let id = parish::current_id(&common);
    let st = state(&common, id)?;
    let some = |v: String| Some(v).filter(|v| !v.is_empty());
    Ok(Shown {
        folder: folder(&common)?,
        path: st.files.last().filter(|f| Path::new(f).is_file()).cloned(),
        at: some(st.at),
        error: some(st.error),
    })
}

/// Выбрать папку для копий; None — больше не копировать (сделанные копии
/// остаются на месте).
pub fn set_folder(dir: &Path, to: Option<&str>) -> Result<(), String> {
    let common = parish::open_common(dir)?;
    let to = to.map(str::trim).unwrap_or("");
    if !to.is_empty() {
        let full = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        if !Path::new(to).is_dir() {
            return Err(format!("папки «{to}» нет или она недоступна"));
        }
        if full(Path::new(to)).starts_with(full(dir)) {
            return Err("это папка данных самой программы: копия рядом с приходом не спасёт. Выберите другую, лучше на другом диске".into());
        }
    }
    put(&common, DIR_KEY, to)
}

/// Отпечаток набранного: всё содержимое прихода, кроме настроек окна (они
/// меняются при каждом открытии). None — набирать ещё не начинали.
fn mark(path: &Path) -> Result<Option<String>, String> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(s)?;
    conn.busy_timeout(std::time::Duration::from_secs(5)).map_err(s)?;
    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'setting' ORDER BY name").map_err(s)?
        .query_map([], |r| r.get(0)).map_err(s)?.collect::<Result<_, _>>().map_err(s)?;
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    let mut typed = false;
    for t in &tables {
        t.hash(&mut hash);
        let mut st = conn.prepare(&format!("SELECT * FROM \"{t}\"")).map_err(s)?;
        let width = st.column_count();
        let mut rows = st.query([]).map_err(s)?;
        while let Some(r) = rows.next().map_err(s)? {
            typed |= matches!(t.as_str(), "entry" | "list_row" | "arch_case");
            for i in 0..width {
                match r.get_ref(i).map_err(s)? {
                    ValueRef::Null => 0u8.hash(&mut hash),
                    ValueRef::Integer(v) => v.hash(&mut hash),
                    ValueRef::Real(v) => v.to_bits().hash(&mut hash),
                    ValueRef::Text(v) | ValueRef::Blob(v) => v.hash(&mut hash),
                }
            }
        }
    }
    Ok(typed.then(|| format!("{:016x}", hash.finish())))
}

fn stamp(path: &Path) -> String {
    std::fs::metadata(path).ok()
        .map(|m| format!("{}/{:?}", m.len(), m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())))
        .unwrap_or_default()
}

/// Имя новой копии: сегодняшняя наша заменяется, чужая с тем же именем (другой
/// компьютер кладёт в ту же папку облака) — нет, наша ложится рядом «(2)».
fn target(to: &Path, name: &str, ours: &[String]) -> PathBuf {
    let stem = name.trim_end_matches(".sqlite");
    (1..).map(|n| to.join(if n == 1 { name.to_string() } else { format!("{stem} ({n}).sqlite") }))
        .find(|p| !p.exists() || ours.iter().any(|f| Path::new(f) == p)).unwrap_or_else(|| to.join(name))
}

fn copy_one(dir: &Path, common: &Connection, to: &Path, id: i64, source: &Path) -> Result<Option<PathBuf>, String> {
    let mut st = state(common, id)?;
    // Копия на месте — или флешку вынули, а набрать с тех пор ничего не успели:
    // тогда и жаловаться не на что.
    let safe = st.files.last().map(Path::new).is_some_and(|f| f.parent() == Some(to) && (f.is_file() || !to.is_dir()));
    let now = stamp(source);
    let same = safe && now == st.stamp;
    let m = if same { st.mark.clone() } else { match mark(source)? { Some(m) => m, None => return Ok(None) } };
    if safe && m == st.mark {
        if !same || !st.error.is_empty() {
            st.stamp = now;
            st.error.clear();
            remember(common, id, &st)?;
        }
        return Ok(None);
    }
    if !to.is_dir() {
        return Err(format!("папки «{}» нет или она недоступна", to.display()));
    }
    let (date, at): (String, String) = common
        .query_row("SELECT strftime('%d.%m.%Y', 'now', 'localtime'), strftime('%d.%m.%Y %H:%M', 'now', 'localtime')", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(s)?;
    let file = parish::export_copy(dir, id, &target(to, &parish::export_default_name(dir, id, &date), &st.files))?;
    let name = file.to_string_lossy().to_string();
    st.files.retain(|f| *f != name);
    st.files.push(name);
    // Лишние — самые старые из этой папки; копии в прежней папке не трогаем.
    st.files.retain(|f| Path::new(f).parent() == Some(to));
    while st.files.len() > KEEP {
        let _ = std::fs::remove_file(st.files.remove(0));
    }
    remember(common, id, &State { at, mark: m, stamp: now, error: String::new(), ..st })?;
    Ok(Some(file))
}

/// Копии всех приходов, где что-то изменилось. Папка не выбрана — ничего.
/// Неудача помнится у прихода — её покажет строка на «Делах» — и другим
/// приходам не мешает. Возвращает строки для журнала.
pub fn run(dir: &Path) -> Result<Vec<String>, String> {
    let common = parish::open_common(dir)?;
    let Some(to) = folder(&common)? else { return Ok(Vec::new()) };
    let all: Vec<(i64, String)> = common.prepare("SELECT id, file FROM parish ORDER BY id").map_err(s)?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(s)?.collect::<Result<_, _>>().map_err(s)?;
    let mut log = Vec::new();
    for (id, file) in all {
        let source = parish::file_path(dir, &file);
        if !source.is_file() {
            continue;
        }
        match copy_one(dir, &common, Path::new(&to), id, &source) {
            Ok(None) => {}
            Ok(Some(p)) => log.push(format!("Копия прихода {id}: {}", p.display())),
            Err(e) => {
                log.push(format!("Копия прихода {id} не сделана: {e}"));
                let st = state(&common, id)?;
                remember(&common, id, &State { error: e, ..st })?;
            }
        }
    }
    Ok(log)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("genmetric-autocopy-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn sql(path: &Path, text: &str) {
        Connection::open(path).unwrap().execute_batch(text).unwrap();
    }

    #[test]
    fn copies_what_changed() {
        let (dir, out) = (temp("data"), temp("out"));
        let one = dir.join("genmetric.sqlite");
        sql(&one, "CREATE TABLE setting (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE entry (id INTEGER PRIMARY KEY, page TEXT);
                   INSERT INTO setting VALUES ('parish_uid', 'метка-1');");
        parish::open_common(&dir).unwrap().execute_batch("INSERT OR REPLACE INTO parish (id, name, file) VALUES (1, 'Горелое', 'genmetric.sqlite')").unwrap();
        let files = || { let mut v: Vec<String> = std::fs::read_dir(&out).unwrap().map(|f| f.unwrap().file_name().to_string_lossy().to_string()).collect(); v.sort(); v };
        let pages = |f: &str| Connection::open(f).unwrap().query_row("SELECT group_concat(page) FROM entry", [], |r| r.get::<_, String>(0)).unwrap();

        assert!(run(&dir).unwrap().is_empty(), "папка не выбрана");
        assert_eq!(shown(&dir).unwrap(), Shown::default());
        assert!(set_folder(&dir, Some(&dir.to_string_lossy())).unwrap_err().contains("папка данных"));
        assert!(set_folder(&dir, Some(&out.join("нет").to_string_lossy())).is_err());
        set_folder(&dir, Some(&out.to_string_lossy())).unwrap();
        assert!(run(&dir).unwrap().is_empty() && files().is_empty(), "ничего не набрано");

        sql(&one, "INSERT INTO entry (page) VALUES ('1')");
        assert_eq!(run(&dir).unwrap().len(), 1);
        let first = shown(&dir).unwrap();
        assert!(first.error.is_none() && first.at.is_some());
        assert_eq!((files().len(), pages(first.path.as_ref().unwrap())), (1, "1".to_string()));
        sql(&one, "INSERT INTO setting VALUES ('вид', '1')");
        assert!(run(&dir).unwrap().is_empty(), "сменились только настройки");
        // Правка без новой записи — тоже копия; в тот же день — на место прежней.
        sql(&one, "UPDATE entry SET page = '2'");
        assert_eq!(run(&dir).unwrap().len(), 1);
        assert_eq!((files().len(), pages(shown(&dir).unwrap().path.as_ref().unwrap())), (1, "2".to_string()));

        // Папки нет (флешку вынули): причина видна, прежняя копия помнится.
        let away = out.with_extension("вынули");
        let _ = std::fs::remove_dir_all(&away);
        std::fs::rename(&out, &away).unwrap();
        assert!(run(&dir).unwrap().is_empty() && shown(&dir).unwrap().error.is_none(), "набирать не успели — всё в порядке");
        sql(&one, "UPDATE entry SET page = '3'");
        assert!(run(&dir).unwrap()[0].contains("не сделана"));
        let lost = shown(&dir).unwrap();
        assert!(lost.error.is_some() && lost.at.is_some() && lost.path.is_none());
        std::fs::rename(&away, &out).unwrap();
        assert_eq!(run(&dir).unwrap().len(), 1, "вернулась — копия сделана");
        assert!(shown(&dir).unwrap().error.is_none());

        // Чужой файл с нашим именем (другой компьютер, та же метка) не заменяется.
        let common = parish::open_common(&dir).unwrap();
        let mine = state(&common, 1).unwrap().files[0].clone();
        remember(&common, 1, &State::default()).unwrap();
        run(&dir).unwrap();
        assert_eq!(files().len(), 2, "{:?}", files());
        assert!(shown(&dir).unwrap().path.unwrap().ends_with("(2).sqlite") && Path::new(&mine).is_file());

        // Копий — не больше KEEP, удаляются только свои.
        let old: Vec<String> = (0..KEEP).map(|n| { let p = out.join(format!("старая {n}.sqlite")); std::fs::write(&p, "x").unwrap(); p.to_string_lossy().to_string() }).collect();
        std::fs::write(out.join("чужое.txt"), "x").unwrap();
        remember(&common, 1, &State { files: old.clone(), ..State::default() }).unwrap();
        run(&dir).unwrap();
        assert!(!Path::new(&old[0]).exists() && Path::new(&old[1]).exists() && out.join("чужое.txt").exists() && Path::new(&mine).is_file());
        assert_eq!(state(&common, 1).unwrap().files.len(), KEEP);

        set_folder(&dir, None).unwrap();
        sql(&one, "UPDATE entry SET page = '9'");
        assert!(run(&dir).unwrap().is_empty() && shown(&dir).unwrap().folder.is_none(), "выключено");
        drop(common);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&out);
    }

    /// Сколько стоит закрытие на настоящих приходах: `GENMETRIC_COPY_DATA` —
    /// КОПИЯ папки данных.
    #[test]
    #[ignore]
    fn autocopy_real() {
        let dir = PathBuf::from(std::env::var("GENMETRIC_COPY_DATA").expect("GENMETRIC_COPY_DATA"));
        let out = temp("real");
        set_folder(&dir, Some(&out.to_string_lossy())).unwrap();
        for what in ["первая копия", "ничего не менялось"] {
            let t = std::time::Instant::now();
            println!("{what}: {:?}, {:?}", run(&dir).unwrap(), t.elapsed());
        }
        let _ = std::fs::remove_dir_all(&out);
    }
}
