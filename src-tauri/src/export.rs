//! Команды окна для выгрузки в Familio и в Excel. Сама выгрузка — в крейте
//! genmetric-core (export.rs, xlsx.rs): он без Tauri, и его тесты идут в
//! быстрой проверке конвейера. Здесь — папка, имя файла, запись на диск.
//!
//! Файл пишется в «Документы/GenMetric»: без окна выбора места — так его
//! находит и сквозная проверка на Windows (scripts/e2e/windows.py).

use std::path::PathBuf;

use genmetric_core::export::{excel_bytes, familio_bytes, parish_name, safe_name, About, Exported, YearCount};
use tauri::{Manager, State};

use crate::{with_conn, App};

/// Годы книги, по которым есть записи: для окна выгрузки в Familio.
#[tauri::command]
pub fn export_years(app: State<App>) -> Result<Vec<YearCount>, String> {
    with_conn(&app, "Годы для выгрузки", genmetric_core::export::years)
}

/// Папка выгрузки: «Документы/GenMetric».
fn export_dir(handle: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = handle.path().document_dir().map_err(|e| format!("не найдена папка «Документы»: {e}"))?
        .join("GenMetric");
    std::fs::create_dir_all(&dir).map_err(|e| format!("не удалось создать папку {}: {e}", dir.display()))?;
    Ok(dir)
}

/// «30.09.2026 14:05» → «2026-09-30_14-05-37» для имени файла. С секундами:
/// вторая выгрузка в ту же минуту не должна молча затирать первую (ревьюер #39).
fn file_stamp() -> String {
    let t = crate::timestamp();
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() % 60).unwrap_or(0);
    let (date, time) = t.split_once(' ').unwrap_or((&t, ""));
    let parts: Vec<&str> = date.split('.').collect();
    if parts.len() == 3 {
        format!("{}-{}-{}_{}-{secs:02}", parts[2], parts[1], parts[0], time.replace(':', "-"))
    } else {
        safe_name(&t)
    }
}

fn write_file(dir: PathBuf, name: &str, bytes: &[u8]) -> Result<String, String> {
    let path = dir.join(name);
    std::fs::write(&path, bytes).map_err(|e| {
        format!("не удалось записать {} ({e}); если файл открыт в Excel — закройте его", path.display())
    })?;
    Ok(path.to_string_lossy().to_string())
}

/// Выгрузка в Familio: выбранные годы (пусто — весь приход) и карточка about.
/// async — не в главном потоке: на 20 000 записей выгрузка идёт секунды, и
/// синхронная команда держала бы окно «не отвечает» (проверяющий #39).
#[tauri::command]
pub async fn export_familio(handle: tauri::AppHandle, app: State<'_, App>, years: Vec<i64>, about: About)
    -> Result<Exported, String>
{
    let dir = export_dir(&handle)?;
    // Под перехватом паники: команда async, и без него паника оставила бы
    // кнопку «Выгружаю…» навсегда, а замок базы — отравленным до перезапуска
    // (ревьюер 06.10.2026; раньше программа просто закрывалась).
    with_conn(&app, "Выгрузка в Familio", |conn| {
        genmetric_core::guarded("выгрузка в Familio", || {
            let (bytes, counts) = familio_bytes(conn, &years, &about)?;
            let name = format!("Familio_{}_{}_{}.xlsx", safe_name(&parish_name(conn)),
                               safe_name(&about.years), file_stamp());
            Ok(Exported { path: write_file(dir, &name, &bytes)?, ..counts })
        })
    })
}

/// Выгрузка в Excel для себя: весь приход, без окон.
#[tauri::command]
pub async fn export_excel(handle: tauri::AppHandle, app: State<'_, App>) -> Result<Exported, String> {
    let dir = export_dir(&handle)?;
    with_conn(&app, "Выгрузка в Excel", |conn| {
        genmetric_core::guarded("выгрузка в Excel", || {
            let (bytes, counts) = excel_bytes(conn)?;
            let name = format!("GenMetric_{}_{}.xlsx", safe_name(&parish_name(conn)), file_stamp());
            Ok(Exported { path: write_file(dir, &name, &bytes)?, ..counts })
        })
    })
}

/// Выгрузка дела-списка в Excel (схема 18): колонки как в документе.
#[tauri::command]
pub async fn list_export_excel(handle: tauri::AppHandle, app: State<'_, App>, arch: i64) -> Result<String, String> {
    let dir = export_dir(&handle)?;
    with_conn(&app, "Выгрузка списка в Excel", |conn| {
        genmetric_core::guarded("выгрузка списка в Excel", || {
            let bytes = genmetric_core::lists::excel_bytes(conn, arch)?;
            let title = genmetric_core::cases::list(conn)?.into_iter().find(|r| r.case.id == arch)
                .map(|r| r.shown).unwrap_or_else(|| "список".into());
            let name = format!("GenMetric_{}_{}.xlsx", safe_name(&title), file_stamp());
            write_file(dir, &name, &bytes)
        })
    })
}

/// Выгрузка дела-списка в Familio (спринт К, Роман 21.12.2026): шаблон для
/// переписей, каждый список — своим файлом. Итог: строк — `persons`.
#[tauri::command]
pub async fn list_export_familio(handle: tauri::AppHandle, app: State<'_, App>, arch: i64,
                                 about: genmetric_core::lists::ListAbout) -> Result<Exported, String> {
    let dir = export_dir(&handle)?;
    with_conn(&app, "Выгрузка списка в Familio", |conn| {
        genmetric_core::guarded("выгрузка списка в Familio", || {
            let (bytes, n) = genmetric_core::lists::familio_bytes(conn, arch, &about)?;
            let title = genmetric_core::cases::list(conn)?.into_iter().find(|r| r.case.id == arch)
                .map(|r| r.shown).unwrap_or_else(|| "список".into());
            let name = format!("GenMetric_Familio_{}_{}.xlsx", safe_name(&title), file_stamp());
            let path = write_file(dir, &name, &bytes)?;
            Ok(Exported { path, persons: n.rows, places: n.places, ..Default::default() })
        })
    })
}

/// «Показать в папке»: проводник Windows или Finder с выделенным файлом.
#[tauri::command]
pub fn reveal_path(path: String) -> Result<(), String> {
    #[cfg(windows)]
    let result = {
        // Как есть, без кавычек вокруг всего аргумента: с пробелом в пути
        // («Мои документы») Rust взял бы в кавычки и «/select,», и проводник
        // открыл бы не ту папку (ревьюер #39).
        // «/» в пути проводник не понимает и открывает «Этот компьютер»
        // (Роман 12.11.2026, п. 140: путь прихода был «…\приходы/2-….sqlite»).
        use std::os::windows::process::CommandExt;
        let path = path.replace('/', "\\");
        std::process::Command::new("explorer").raw_arg(format!("/select,\"{path}\"")).spawn()
    };
    #[cfg(not(windows))]
    let result = if cfg!(target_os = "macos") {
        std::process::Command::new("open").arg("-R").arg(&path).spawn()
    } else {
        let dir = std::path::Path::new(&path).parent().map(|p| p.to_path_buf()).unwrap_or_default();
        std::process::Command::new("xdg-open").arg(dir).spawn()
    };
    result.map(|_| ()).map_err(|e| format!("не удалось открыть папку: {e}"))
}


/// «Найти на Familio» в карточке населённого пункта: поиск по названию и
/// губернии, уезду, волости — в браузере человека. Адрес собирает крейт
/// (`familio_search_url`); произвольную ссылку из окна команда не примет.
/// Возвращает открытый адрес.
#[tauri::command]
pub fn open_familio(app: State<App>, name: String, guberniya: String, uyezd: String, volost: String)
    -> Result<String, String>
{
    if name.trim().is_empty() {
        return Err("у пункта нет названия — искать нечего".into());
    }
    let url = genmetric_core::familio_search_url(&name, &guberniya, &uyezd, &volost);
    // В журнал: что именно открыто, видно и человеку («Журнал»), и сквозной
    // проверке — браузер на раннере она не читает.
    crate::write_log(&app.log_path, &format!("Поиск на Familio: {url}"));
    // Сквозная проверка на раннере браузер не открывает: чужое окно поверх
    // программы забрало бы фокус у остальных шагов. Адрес уже в журнале.
    if std::env::var_os("GENMETRIC_NO_BROWSER").is_some() {
        return Ok(url);
    }
    open_in_browser(&url).map(|_| url)
}

/// Адрес в браузере человека. Без оболочки: cmd /c start портит «&» и «?».
fn open_in_browser(url: &str) -> Result<(), String> {
    #[cfg(windows)]
    let result = std::process::Command::new("rundll32").arg("url.dll,FileProtocolHandler").arg(url).spawn();
    #[cfg(not(windows))]
    let result = std::process::Command::new(if cfg!(target_os = "macos") { "open" } else { "xdg-open" }).arg(url).spawn();
    result.map(|_| ()).map_err(|e| format!("не удалось открыть браузер: {e}"))
}

/// Страница новой версии или её установщик (строка на «Делах»). Окно передаёт
/// только номер, адрес собирается здесь (`release_url` в крейте).
#[tauri::command]
pub fn open_release(app: State<App>, tag: String, file: bool) -> Result<(), String> {
    let url = genmetric_core::text::release_url(&tag, file, cfg!(target_os = "macos"))
        .ok_or("непонятный номер версии")?;
    crate::write_log(&app.log_path, &format!("Новая версия: {url}"));
    if std::env::var_os("GENMETRIC_NO_BROWSER").is_some() {
        return Ok(());
    }
    open_in_browser(&url)
}

/// Документы Familio из согласий окна выгрузки (Нинель 30.11.2026, Бэклог
/// р. 3 п. 56: ссылки — нажимаемые). Окно передаёт номер, адрес — отсюда:
/// произвольную ссылку команда не откроет. Порядок — как `CONSENT` в
/// `src/ExportPanel.tsx`.
const FAMILIO_DOCS: [&str; 3] = [
    "https://familio.org/terms",
    "https://familio.org/privacy",
    "https://familio.org/personal-data",
];

#[tauri::command]
pub fn open_familio_doc(app: State<App>, which: usize) -> Result<(), String> {
    let url = FAMILIO_DOCS.get(which).ok_or("нет такого документа Familio")?;
    crate::write_log(&app.log_path, &format!("Документ Familio: {url}"));
    if std::env::var_os("GENMETRIC_NO_BROWSER").is_some() {
        return Ok(());
    }
    open_in_browser(url)
}
