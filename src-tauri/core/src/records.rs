//! Запись метрической книги: разбор ИОФ и сохранение со всеми персонами.
//!
//! Живёт в крейте без окна, чтобы импорт из Excel шёл **тем же путём**, что и
//! набор руками: тот же разбор имени, те же пополнение справочников и память
//! персон (спека 2026-10-02, п. 4.3). Программа оборачивает это в команды.

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::statement;
use crate::text::{normalize, normalize_name, normalize_words};

#[derive(Serialize)]
pub struct ParsedIof {
    pub first_name: Option<String>,
    pub first_name_modern: Option<String>,
    pub patronymic: Option<String>,
    pub patronymic_modern: Option<String>,
    pub surname: Option<String>,
    pub gender: Option<String>,
    pub father_name: Option<String>,
    pub known_name: bool,
    /// Имя опознано по соответствию, заведённому человеком в окне сверки
    /// («Пискарь» → «Кесарь»): форма подставит целевое имя в поле и допишет
    /// в примечание «Имя в документе: Пискарь» — как при первом решении.
    pub name_alias: Option<String>,
    /// То же для отчества.
    pub patr_alias: Option<String>,
    /// Второе слово не опознано как отчество, но похоже на него по окончанию
    /// и за ним есть ещё слово — форма предложит сверить как отчество.
    pub patr_unknown: Option<String>,
    /// Имя в книге не указано: первым словом стоит системное «***» (или
    /// другие знаки без букв). Сверять не с чем — форма так и пишет.
    pub name_missing: bool,
    /// Фамилия есть, и ни её, ни её формы другого рода в приходе ещё не
    /// набирали: форма покажет «такой фамилии в приходе ещё не было» — так
    /// видна опечатка («Тамилин» при «Томилин»).
    pub surname_new: bool,
}

/// Системное слово «имя в книге не указано» (спека 2026-10-05, часть Б, п. 1).
/// Роман ставил в Excel звёздочки; в записи всегда хранится именно так.
pub const NO_NAME: &str = "***";

/// Имени в книге нет: слово из одних знаков («***», «*», «—», «?») или «Имя» —
/// заготовка ячейки в Excel-индексаторе.
///
/// Одно правило и для набора, и для импорта (06.10.2026; раньше импорт считал
/// по-своему). Цифра — не «имени нет»: это скорее опечатка, и её должен
/// увидеть человек — в форме окном сверки, при импорте строкой в списке на
/// сверку. Копия для окна — `noNameWord` в src/names.ts: правишь одно — правь
/// другое (scripts/test_names.mjs сверяет те же примеры).
///
/// 06.10.2026 Роман расширил список: «общепринятые текстовые сокращения,
/// означающие отсутствие данных или нечитаемый текст» — `NO_NAME_WORDS`,
/// без учёта регистра, с точкой на конце или без.
pub fn is_no_name(word: &str) -> bool {
    let word = word.trim();
    if word.is_empty() {
        return false;
    }
    if !word.chars().any(|c| c.is_alphanumeric()) {
        return true;
    }
    let lower = word.to_lowercase();
    NO_NAME_WORDS.contains(&lower.trim_end_matches('.'))
}

/// Слова-заглушки вместо имени. Тот же список — в `src/names.ts`.
pub const NO_NAME_WORDS: &[&str] = &["имя", "нрзб", "н/д", "неизвестно", "неизв", "нет", "б/и"];

/// Подсказка по маске (Роман 15.10.2026): «после ввода известной части,
/// например *** Иванов Кулаев, программа формировала выпадающий список из всех
/// подходящих людей в базе». Первое слово — маска, если в нём есть «*» или это
/// заглушка (`is_no_name`); каждая «*» — любые буквы: «Ф***» — имена на «Ф».
/// Отдаёт образцы LIKE для имени и для остального (оба с экраном `\`), или
/// `None` — не маска, или после маски меньше двух букв: «***» одна вывела бы
/// всю память прихода.
/// ФИО «фамилия первой» из ИОФ: последнее слово — вперёд (поле ФИО списка,
/// спека 2026-12-16-fio-v-spiske). Одно слово — как есть.
pub fn fio_order(iof: &str) -> String {
    let words: Vec<&str> = iof.split_whitespace().collect();
    match words.split_last() {
        Some((last, rest)) if !rest.is_empty() => std::iter::once(*last).chain(rest.iter().copied()).collect::<Vec<_>>().join(" "),
        _ => words.join(" "),
    }
}

/// Набранное в поле ФИО списка — начало ФИО этого человека? Сравнение — по
/// нормализованному тексту, как у подсказки персон (`like_prefix`).
/// `prefix_norm` — уже `normalize(набранное)`: его считают один раз на
/// запрос, а не на строку (грабли «normalize дорогой», ревьюер 16.12.2026).
pub fn fio_prefix_matches(iof: &str, prefix_norm: &str) -> bool {
    normalize(&fio_order(iof)).starts_with(prefix_norm)
}

/// Люди из строк списков для подсказки поля ФИО (Роман 16.12.2026: «Всех
/// людей прихода»): ИОФ (книжные написания), НП, пол, сколько строк, «ИФ».
/// Только те, чьё ФИО начинается с набранного.
/// Написания первой буквы фамилии для грубого отбора `list_people_suggest`
/// (п. 165): заглавная и строчная; к «е» — «ё», к «й» — «и» (так её видит
/// SQL, если «й» набрана двумя знаками). Пусто — `None`, отбора нет.
pub fn list_firsts(prefix: &str) -> Option<String> {
    let c = normalize(prefix).chars().next()?;
    let mut out: String = c.to_uppercase().chain(c.to_lowercase()).collect();
    match c {
        'е' => out.push_str("ЁёЕе"),
        'й' => out.push_str("Ии"),
        _ => {}
    }
    Some(out)
}

/// Образец LIKE (`%` — любые знаки, `\\` экранирует) к нормализованному
/// тексту — как его понимает SQLite, но и для кириллицы: маска подсказки
/// (`person_mask`) к строкам списков, которые сверяются в Rust (п. 195).
pub fn like_match(text: &str, pattern: &str) -> bool {
    let mut parts: Vec<String> = vec![String::new()];
    let mut chars = pattern.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => if let Some(n) = chars.next() { parts.last_mut().unwrap().push(n) },
            '%' => parts.push(String::new()),
            _ => parts.last_mut().unwrap().push(c),
        }
    }
    let last = parts.len() - 1;
    let mut at = 0;
    for (i, part) in parts.iter().enumerate() {
        if i == 0 {
            if !text.starts_with(part.as_str()) { return false; }
            at = part.len();
        } else if i == last {
            return text.len() >= at + part.len() && text[at..].ends_with(part.as_str());
        } else {
            match text[at..].find(part.as_str()) { Some(k) => at += k + part.len(), None => return false }
        }
    }
    at == text.len()
}

/// Разбор для поля окна: отметка «такой фамилии ещё не было» учитывает и
/// строки списков (п. 194). Только окну: импорт зовёт `parse_iof_in` на
/// каждого человека, и проход по строкам списков на каждую новую фамилию
/// стоил бы ему секунд (ревьюер 18.12.2026).
pub fn parse_iof_marked(conn: &Connection, text: &str, name_surname: bool) -> Result<ParsedIof, String> {
    let mut out = parse_iof_with(conn, text, name_surname)?;
    if out.surname_new {
        if let Some(surname) = &out.surname {
            let (a, b) = surname_pair(surname);
            let c = match a.strip_suffix("ый") {
                Some(stem) if b.ends_with("ая") => format!("{stem}ой"),
                _ => a.clone(),
            };
            out.surname_new = !list_surname_known(conn, &[&a, &b, &c])?;
        }
    }
    Ok(out)
}

/// Фамилия есть в строках списков (п. 194) — в одной из форм `forms`
/// (нормализованных), и с «ъ» на конце.
fn list_surname_known(conn: &Connection, forms: &[&str]) -> Result<bool, String> {
    let Some(firsts) = list_firsts(forms[0]) else { return Ok(false) };
    let mut st = conn.prepare(&statement("list_surnames")?).map_err(|e| e.to_string())?;
    let rows = st.query_map(rusqlite::named_params! { ":firsts": firsts }, |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    for row in rows {
        let n = normalize(&row.map_err(|e| e.to_string())?);
        let n = n.strip_suffix('ъ').unwrap_or(&n);
        if forms.contains(&n) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Маска к ИОФ, как в `person_suggest_mask`: первое слово — образцу имени,
/// остальное — образцу остатка, с начала или после слова («*** Аверин» —
/// и «Анна *** Аверина»).
fn mask_matches(iof_norm: &str, (name, rest): &(String, String)) -> bool {
    let Some((first, tail)) = iof_norm.split_once(' ') else { return false };
    like_match(first, name) && (like_match(tail, rest) || like_match(tail, &format!("% {rest}")))
}

pub fn list_people(conn: &Connection, prefix: &str) -> Result<Vec<(String, Option<String>, Option<String>, i64, bool)>, String> {
    list_people_by(conn, prefix, None)
}

/// То же, с маской набранного в порядке ИОФ (`person_mask` от `fio_to_iof`):
/// «Аверин ***» — все Аверины списков (Роман 18.12.2026, п. 195: подсказка
/// по маске искала только людей метрики).
pub fn list_people_by(conn: &Connection, prefix: &str, mask: Option<&(String, String)>) -> Result<Vec<(String, Option<String>, Option<String>, i64, bool)>, String> {
    let mut stmt = conn.prepare(&statement("list_people_suggest")?).map_err(|e| e.to_string())?;
    let rows = stmt.query_map(rusqlite::named_params! { ":firsts": list_firsts(prefix) }, |r| Ok((
        r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?,
        r.get::<_, Option<String>>(3)?, r.get::<_, Option<String>>(4)?, r.get::<_, i64>(5)?,
    ))).map_err(|e| e.to_string())?;
    let prefix = normalize(prefix);
    // Фамилия — первое слово набранного: сначала сверяется она одна, полное
    // ФИО собирается только у подходящих.
    let sur = prefix.split(' ').next().unwrap_or("").to_string();
    let typed_more = prefix.contains(' ');
    let mut out = Vec::new();
    for row in rows {
        let (surname, first, patr, place, gender, uses) = row.map_err(|e| e.to_string())?;
        let sn = normalize(&surname);
        // Маска: фамилия набрана целиком, но «Аверин» находит и «Аверину»
        // — как `:rest` у `person_suggest_mask`.
        if !(if typed_more && mask.is_none() { sn == sur } else { sn.starts_with(&sur) }) {
            continue;
        }
        let first = first.unwrap_or_default();
        let patr = patr.unwrap_or_default();
        let iof = [first.trim(), patr.trim(), surname.trim()].iter().filter(|w| !w.is_empty()).copied().collect::<Vec<_>>().join(" ");
        if !match mask { Some(m) => mask_matches(&normalize(&iof), m), None => fio_prefix_matches(&iof, &prefix) } {
            continue;
        }
        let name_surname = patr.trim().is_empty() && !first.trim().is_empty();
        out.push((iof, place.filter(|p| !p.trim().is_empty()), gender, uses, name_surname));
    }
    Ok(out)
}

/// Пометки написания из книги в примечании персоны — «Имя в документе: …»,
/// «Отчество в документе: …» (`docNote` в окне), через «; »; других нет —
/// `None`. Их помнит память персон (Бэклог р. 3 п. 115): «Это должно
/// касаться только примечаний связанных с формой имени или отчества».
pub fn doc_notes(note: &str) -> Option<String> {
    let parts: Vec<&str> = note.split(';').map(str::trim)
        .filter(|p| p.starts_with("Имя в документе: ") || p.starts_with("Отчество в документе: "))
        .collect();
    (!parts.is_empty()).then(|| parts.join("; "))
}

/// Набранное с написанием книги на месте имени или отчества — то же
/// набранное с документальной формой и пометки к нему (п. 115): «агафья
/// галоф» → («агафья галактионова», «Отчество в документе: Галофтифонова»).
/// Порядок поля — ИОФ или ФИО списка (`surname_first`). Нет соответствий —
/// пусто. Строка — нормализованная.
pub fn book_spellings(conn: &Connection, prefix: &str, surname_first: bool) -> Result<Vec<(String, String)>, String> {
    let typed = normalize(prefix);
    let words: Vec<String> = typed.split(' ').filter(|w| !w.is_empty()).map(str::to_string).collect();
    let typing_last = !prefix.ends_with(char::is_whitespace);
    let name_at = usize::from(surname_first);
    let sql = statement("alias_book_spelling")?;
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    // На каждое место — прежнее слово и до трёх замен с пометкой.
    let mut options: Vec<Vec<(String, Option<String>)>> = words.iter().map(|w| vec![(w.clone(), None)]).collect();
    for (at, kind, label) in [(name_at, "name", "Имя"), (name_at + 1, "patr", "Отчество")] {
        let Some(word) = words.get(at) else { continue };
        let key = crate::text::normalize_name(word);
        let typing = typing_last && at + 1 == words.len();
        let like = format!("{}%", key.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_"));
        let rows = stmt.query_map(rusqlite::named_params! {
            ":kind": kind, ":word": key, ":typing": typing as i64, ":like": like,
        }, |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))).map_err(|e| e.to_string())?;
        for row in rows {
            let (form, target) = row.map_err(|e| e.to_string())?;
            options[at].push((normalize(&target), Some(format!("{label} в документе: {}", form.trim()))));
        }
    }
    // Все сочетания, кроме набранного как есть.
    let mut out: Vec<(Vec<String>, Vec<String>)> = vec![(Vec::new(), Vec::new())];
    for opts in &options {
        let mut next = Vec::new();
        for (ws, notes) in &out {
            for (w, note) in opts {
                let mut ws = ws.clone();
                ws.push(w.clone());
                let mut notes = notes.clone();
                notes.extend(note.clone());
                next.push((ws, notes));
            }
        }
        out = next;
    }
    // Не больше четырёх замен на нажатие: каждая — запрос памяти персон
    // (около 17 мс на копии базы помощника, проверяющий 16.12.2026).
    // Первыми — где заменено больше слов: память хранит человека с обоими
    // словами в документальной форме (ревьюер 16.12.2026).
    let mut out: Vec<_> = out.into_iter().filter(|(_, notes)| !notes.is_empty()).collect();
    out.sort_by_key(|(_, notes)| std::cmp::Reverse(notes.len()));
    Ok(out.into_iter().take(4)
        .map(|(ws, notes)| (ws.join(" ") + if typing_last { "" } else { " " }, notes.join("; ")))
        .collect())
}

pub fn person_mask(prefix: &str) -> Option<(String, String)> {
    let text = prefix.trim();
    let (first, rest) = text.split_once(char::is_whitespace)?;
    if !first.contains('*') && !is_no_name(first) {
        return None;
    }
    let rest = normalize(rest);
    if rest.chars().filter(|c| c.is_alphabetic()).count() < 2 {
        return None;
    }
    let escape = |s: &str| s.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
    let name = if first.contains('*') && first.chars().any(char::is_alphabetic) {
        // Подряд идущие «*» — один «%».
        let mut out = String::new();
        for c in escape(&normalize(first)).chars() {
            if c != '*' { out.push(c); } else if !out.ends_with('%') || out.ends_with("\\%") { out.push('%'); }
        }
        out
    } else {
        "%".to_string()
    };
    Some((name, format!("{}%", escape(&rest))))
}

/// Мужская и женская формы одной фамилии — ключи поиска обеих: «томилин» и
/// «томилина», «томский» и «томская». У фамилии без родового окончания
/// («шевченко») обе одинаковы. Копия для окна — `feminineSurname` в
/// src/names.ts (там нужна только женская форма).
pub fn surname_pair(surname: &str) -> (String, String) {
    let n = normalize(surname);
    let n = n.strip_suffix('ъ').map(str::to_string).unwrap_or(n);
    let cut = |s: &str, k: usize| -> String { s.chars().take(s.chars().count().saturating_sub(k)).collect() };
    let ends = |tails: &[&str]| tails.iter().any(|t| n.ends_with(t));
    if ends(&["ова", "ева", "ина", "ына"]) {
        (cut(&n, 1), n)
    } else if ends(&["ов", "ев", "ин", "ын"]) {
        (n.clone(), format!("{n}а"))
    } else if ends(&["ская", "цкая"]) {
        (format!("{}ий", cut(&n, 2)), n)
    } else if ends(&["ский", "цкий", "ской", "цкой", "ый", "ой"]) {
        (n.clone(), format!("{}ая", cut(&n, 2)))
    } else if ends(&["ая"]) {
        // «Белая» — «Белый» или «Толстая» — «Толстой»: мужскую форму не
        // угадать, пара ищется по обеим (вторая — в запросе, через ключ ниже).
        (format!("{}ый", cut(&n, 2)), n)
    } else {
        (n.clone(), n)
    }
}

/// Фамилия умершего младенца по матери (Роман 30.11.2026, Бэклог р. 3 п. 58:
/// «хоть в книге и не написано, что у младенца есть фамилия, но логично что
/// если у него нет отца, то фамилия достается от матери и это необходимо
/// отразить везде»; «в уже набранные записи дописать»). Умерший без фамилии и
/// отчества, с именем и полом; родственник «мать» с фамилией; родственника
/// «отец» с именем нет. Фамилия — без девичьей в скобках и «(?)», в форме пола
/// умершего. Нечего менять — None.
///
/// С 07.12.2026 (Роман, Бэклог р. 3 п. 93: «незаконнорожденным детям не
/// присваиваются фамилии от матери. Должны присваиваться») — и ребёнку в
/// «Рождениях»: отца (роль `father`) с именем нет, у матери (`mother`) есть
/// фамилия. Пол — у ребёнка, нет его — по колонке номера.
pub fn with_mother_surname(entry: &EntryInput) -> Option<EntryInput> {
    let text = |v: &Option<String>| v.as_deref().map(str::trim).unwrap_or("").to_string();
    let birth = entry.section == 1;
    let kin = |p: &PersonInput, word: &str| p.role_code.starts_with("deceased_")
        && normalize(&text(&p.kinship)).starts_with(word);
    let is_father = |p: &PersonInput| if birth { p.role_code == "father" } else { kin(p, "отец") };
    let is_mother = |p: &PersonInput| if birth { p.role_code == "mother" } else { kin(p, "мать") };
    if entry.persons.iter().any(|p| is_father(p) && !(text(&p.first_name).is_empty() && text(&p.surname).is_empty())) {
        return None;
    }
    let mother = entry.persons.iter().find(|p| is_mother(p))?;
    let surname = text(&mother.surname).split('(').next().unwrap_or("").trim().to_string();
    if surname.is_empty() {
        return None;
    }
    let who = if birth { "child" } else { "deceased" };
    let i = entry.persons.iter().position(|p| p.role_code == who)?;
    let dead = &entry.persons[i];
    let first = text(&dead.first_name);
    let by_column = if entry.no_female.is_some() { Some("Ж") } else if entry.no_male.is_some() { Some("М") } else { None };
    let female = match dead.gender.as_deref().or(if birth { by_column } else { None }) {
        Some("Ж") => true, Some("М") => false, _ => return None,
    };
    if first.is_empty() || is_no_name(&first) || first.contains('*') || !text(&dead.surname).is_empty() || !text(&dead.patronymic).is_empty() {
        return None;
    }
    let surname = if female { surname } else { masculine_surname(&surname) };
    let mut out = entry.clone();
    // Только книжная фамилия: «современную» форма не шлёт, и слияние с файлом
    // помощника видело бы лишнее отличие (проверяющий 30.11.2026).
    out.persons[i].surname = Some(surname);
    Some(out)
}

/// Мужская форма фамилии матери — копия `masculineSurname` (`src/names.ts`):
/// только явные «-ова/-ева/-ёва/-ина/-ына» с основой от трёх букв и
/// «-ская/-цкая»; прочее («Белая», «Сова», «Шевченко») — как есть. Регистр и
/// «ё» сохраняются, двойная фамилия — по частям (проверяющий 30.11.2026:
/// «Королёва» давала «Королев», «Иванова-Петрова» — «Иванова-петров»).
pub fn masculine_surname(surname: &str) -> String {
    surname.split('-').map(|part| {
        let chars: Vec<char> = part.chars().collect();
        let n = chars.len();
        let tail = |k: usize| chars[n.saturating_sub(k)..].iter().collect::<String>().to_lowercase();
        let cut = |k: usize| chars[..n - k].iter().collect::<String>();
        if n >= 6 && ["ова", "ева", "ёва", "ина", "ына"].contains(&tail(3).as_str()) {
            cut(1)
        } else if n >= 5 && ["ская", "цкая"].contains(&tail(4).as_str()) {
            format!("{}ий", cut(2))
        } else {
            part.to_string()
        }
    }).collect::<Vec<_>>().join("-")
}

/// Набранные записи о смерти, которым нужна фамилия матери (п. 58): номера.
pub fn mother_surname_pending(conn: &Connection) -> Result<Vec<i64>, String> {
    let mut stmt = conn.prepare(&statement("infant_mother_surname_candidates")?).map_err(|e| e.to_string())?;
    let ids = stmt.query_map([], |r| r.get::<_, i64>(0)).map_err(|e| e.to_string())?
        .collect::<Result<Vec<i64>, _>>().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for id in ids {
        if let Some(entry) = crate::merge::entry_input(conn, id)? {
            if with_mother_surname(&entry).is_some() {
                out.push(id);
            }
        }
    }
    Ok(out)
}

/// Дописать фамилию матери набранным младенцам (п. 58) — пересохранением,
/// как «Найти и заменить»: память подсказок идёт за записью. Одной
/// транзакцией; копию прихода делает вызывающий. Возвращает число записей.
pub fn mother_surnames_fill(conn: &Connection, ids: &[i64]) -> Result<usize, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut done = 0;
    for &id in ids {
        let Some(mut entry) = crate::merge::entry_input(&tx, id)? else { continue };
        if with_mother_surname(&entry).is_none() {
            continue;
        }
        entry.id = Some(id);
        // Привязка скана остаётся как есть.
        entry.scan_file = None;
        let parish: String = tx
            .query_row(&statement("case_parish_key")?, rusqlite::named_params! { ":id": entry.case_id },
                       |r| r.get::<_, Option<String>>(0))
            .map_err(|e| e.to_string())?.unwrap_or_default();
        save_entry_in_tx(&tx, &entry, &parish)?;
        done += 1;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(done)
}

/// Самое частое звание роли и пола в приходе; None — таких записей ещё нет.
pub fn default_rank(conn: &Connection, role: &str, gender: Option<&str>, year: Option<i64>) -> Result<Option<String>, String> {
    // Задача 12 (Роман 27.11.2026): сначала записи ± 1 год от года формы —
    // однодворцы 1858 года и крестьяне 1914-го; нет их — весь приход.
    if let Some(year) = year {
        let near: Option<String> = conn.query_row(&statement("rank_default_years")?,
                       rusqlite::named_params! { ":role": role, ":gender": gender, ":year": year }, |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?;
        if near.is_some() {
            return Ok(near);
        }
    }
    conn.query_row(&statement("rank_default")?,
                   rusqlite::named_params! { ":role": role, ":gender": gender }, |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())
}

/// Ключ звания для сравнения: регистр, «ъ» на конце слова, «і» и «ѣ» не
/// различаются — как `rankForRole` в `src/names.ts`.
fn rank_key(rank: &str) -> String {
    rank.to_lowercase().replace('і', "и").replace('ѣ', "е").split_whitespace()
        .map(|w| w.strip_suffix('ъ').unwrap_or(w)).collect::<Vec<_>>().join(" ")
}

/// Звание выбранного из подсказки жениха или невесты — по обычаю прихода
/// (Надежда, Роман 30.12.2026, п. 275; спека 2026-12-30-zvaniya-i-podskazka).
/// Жених: из пары «крестьянин» / «крестьянский сын» (и мещане) — что чаще у
/// женихов ± 1 год, поровну — по приходу, и там поровну — «сын», как раньше.
/// Невеста: крестьянское звание живой незамужней — самое частое у невест.
/// None — звание остаётся как есть: солдат, вдова, псаломщик, чья-то жена.
pub fn role_rank(conn: &Connection, role: &str, rank: &str, year: Option<i64>) -> Result<Option<String>, String> {
    let key = rank_key(rank);
    if role == "bride" {
        // Своё звание у вдовы, солдатской дочери и прочих: им чужого не ставим
        // и девице их не отдаём (одна вдова в начале года, ревьюер 30.12.2026).
        let own = |k: &str| ["вдов", "умерш", "солдат", "мещан", "жена"].iter().any(|w| k.contains(w));
        if !key.contains("крестьян") || own(&key) {
            return Ok(None);
        }
        let mut stmt = conn.prepare(&statement("rank_role_counts")?).map_err(|e| e.to_string())?;
        for scope in if year.is_some() { vec![year, None] } else { vec![None] } {
            let rows = stmt.query_map(rusqlite::named_params! { ":role": role, ":year": scope }, |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for row in rows {
                let value = row.map_err(|e| e.to_string())?;
                if !own(&rank_key(&value)) {
                    return Ok(Some(value));
                }
            }
        }
        return Ok(None);
    }
    if role != "groom" {
        return Ok(None);
    }
    const PAIRS: [(&str, &str); 2] = [("крестьянин", "крестьянский сын"), ("мещанин", "мещанский сын")];
    let Some((own, son)) = PAIRS.into_iter().find(|(a, b)| key == *a || key == *b) else { return Ok(None) };
    let sql = statement("rank_role_counts")?;
    for scope in [year, None] {
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt.query_map(rusqlite::named_params! { ":role": role, ":year": scope },
                                  |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))).map_err(|e| e.to_string())?;
        let (mut a, mut b) = (0, 0);
        for row in rows {
            let (value, n) = row.map_err(|e| e.to_string())?;
            let k = rank_key(&value);
            if k == own { a += n } else if k == son { b += n }
        }
        if a != b {
            return Ok(Some(if a > b { own } else { son }.to_string()));
        }
    }
    Ok(Some(son.to_string()))
}

/// Сколько раз человека (ИОФ, НП) набирали в делах ± 3 года (п. 273).
pub type NearPeople = std::collections::HashMap<(String, String), i64>;

pub fn near_people(conn: &Connection, year: i64) -> Result<NearPeople, String> {
    let mut stmt = conn.prepare(&statement("person_near_years")?).map_err(|e| e.to_string())?;
    let rows = stmt.query_map(rusqlite::named_params! { ":year": year }, |r| Ok(((r.get(0)?, r.get(1)?), r.get(2)?)))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

/// Порядок людей в подсказке (Роман 29.12.2026, п. 273): НП поля, потом
/// частота в книгах ± 3 года, потом порядок запроса — общая частота и кого
/// набирали последним. Строк больше `keep` не нужно.
pub fn nearest_first<T>(rows: &mut Vec<T>, near: &NearPeople, place: Option<&str>, keep: usize,
                        who: impl Fn(&T) -> (&str, Option<&str>)) {
    rows.sort_by_cached_key(|r| {
        let (iof, at) = who(r);
        (!(place.is_some() && at == place),
         -near.get(&(iof.to_string(), at.unwrap_or("").to_string())).copied().unwrap_or(0))
    });
    rows.truncate(keep);
}

/// «Где погребён» для новой записи — самое частое в деле за год формы ± 1
/// (п. 113); записей с местом нет — пусто.
pub fn default_burial(conn: &Connection, arch: i64, year: i64) -> Result<Option<String>, String> {
    conn.query_row(&statement("burial_default")?,
                   rusqlite::named_params! { ":arch": arch, ":year": year }, |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())
}

/// Закрытый перечень («Каким браком») — в порядке перечня, а не по частоте
/// (Роман 01.12.2026: «первым браком, вторым браком, третьим браком»;
/// 02.12.2026 — «верно», Бэклог р. 3 п. 64). Открытые перечни не трогаются
/// (блок отдаёт порядок только для `autoextend = 0`).
pub fn closed_list_order<T>(conn: &Connection, kind: &str, rows: Vec<T>,
                            value: impl Fn(&T) -> &str) -> Result<Vec<T>, String> {
    let mut stmt = conn.prepare(&statement("closed_list_order")?).map_err(|e| e.to_string())?;
    let order: std::collections::HashMap<String, i64> = stmt
        .query_map(rusqlite::named_params! { ":kind": kind }, |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    if order.is_empty() {
        return Ok(rows);
    }
    let mut keyed: Vec<(i64, T)> = rows.into_iter()
        .map(|r| (order.get(&normalize(value(&r))).copied().unwrap_or(i64::MAX), r))
        .collect();
    // Устойчивая сортировка: значения вне перечня — ниже, в прежнем порядке.
    keyed.sort_by_key(|(n, _)| *n);
    Ok(keyed.into_iter().map(|(_, r)| r).collect())
}

/// Подсказка званий (задача 12): звания, что встречались в записях ± 1 год
/// от года формы, — первыми, по частоте в эти годы; остальные — в прежнем
/// порядке (по приходу). Пол — по перечню: `rank_m` — мужчины, `rank_f` —
/// женщины; причт и прочие перечни не трогаются.
pub fn rank_years_first<T>(conn: &Connection, kind: &str, year: i64, rows: Vec<T>,
                           value: impl Fn(&T) -> &str) -> Result<Vec<T>, String> {
    let gender = match kind {
        "rank_m" => "М",
        "rank_f" => "Ж",
        _ => return Ok(rows),
    };
    let mut stmt = conn.prepare(&statement("rank_years")?).map_err(|e| e.to_string())?;
    let mut near: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
    let found = stmt
        .query_map(rusqlite::named_params! { ":gender": gender, ":year": year },
                   |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
        .map_err(|e| e.to_string())?;
    for row in found {
        let (rank, n) = row.map_err(|e| e.to_string())?;
        *near.entry(crate::text::normalize_words(&rank)).or_default() += n;
    }
    if near.is_empty() {
        return Ok(rows);
    }
    let mut keyed: Vec<(i64, T)> = rows.into_iter()
        .map(|r| (near.get(&crate::text::normalize_words(value(&r))).copied().unwrap_or(0), r))
        .collect();
    // Устойчивая сортировка: звания без записей в эти годы — в прежнем порядке.
    keyed.sort_by_key(|(n, _)| std::cmp::Reverse(*n));
    Ok(keyed.into_iter().map(|(_, r)| r).collect())
}

/// Имена отца (`name_norm` словаря), от которых образовано набранное
/// отчество — для подсказки младенца («Александр Васильев» — отец Василий,
/// п. 172). С 27.11.2026 (Бэклог р. 2 п. 2): дореформенное «Васильевъ»
/// находит Василия (конечный «ъ» не мешает), и к имени добавляются его
/// варианты по словарю — «Мария Иванова» находит дочь отца, записанного
/// «Иоанн» (у Иоанна в словаре женское старое отчество «Иоаннова»).
pub fn fathers_by_patronymic(conn: &Connection, typed: &str) -> Result<Vec<String>, String> {
    let typed = crate::text::normalize_name(typed);
    if typed.is_empty() {
        return Ok(Vec::new());
    }
    let s = |e: rusqlite::Error| e.to_string();
    let mut stmt = conn.prepare(&statement("patronymic_forms")?).map_err(s)?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?,
            [r.get::<_, Option<String>>(1)?, r.get(2)?, r.get(3)?, r.get(4)?])))
        .map_err(s)?;
    let mut names: Vec<String> = Vec::new();
    for row in rows {
        let (name, forms) = row.map_err(s)?;
        if forms.iter().flatten().any(|f| crate::text::normalize_name(f).starts_with(&typed)) && !names.contains(&name) {
            names.push(name);
        }
    }
    if names.is_empty() {
        return Ok(names);
    }
    // Варианты одного имени — в обе стороны (основа, вариант).
    let mut links: Vec<(String, String)> = Vec::new();
    let mut stmt = conn.prepare(&statement("search_name_links")?).map_err(s)?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?)))
        .map_err(s)?;
    for row in rows {
        let (name, base, variant) = row.map_err(s)?;
        let name = normalize(&name);
        for other in base.iter().chain(variant.iter()).flat_map(|v| v.split(',')) {
            let other = normalize(other.trim());
            // Решения Романа по синонимам (Никита ≠ Аникита) важнее колонки
            // «вариант» словаря (Бэклог р. 3 п. 43).
            if crate::search::synonyms::synonyms().differ(&crate::text::normalize_name(&name), &crate::text::normalize_name(&other)) {
                continue;
            }
            if !other.is_empty() && other != name {
                links.push((name.clone(), other));
            }
        }
    }
    let first = names.clone();
    for (a, b) in &links {
        if first.contains(a) && !names.contains(b) {
            names.push(b.clone());
        } else if first.contains(b) && !names.contains(a) {
            names.push(a.clone());
        }
    }
    Ok(names)
}

/// Написания фамилии для поиска по памяти персон: мужская и женская формы и
/// дореформенное «ъ» на конце («Иванова» — «иванов», «иванова», «ивановъ»).
fn surname_forms(surname: &str) -> Vec<String> {
    let base = crate::text::normalize_name(surname);
    if base.is_empty() || base.contains(['%', '_', ' ']) {
        return Vec::new();
    }
    let mut out = vec![base.clone()];
    let mut add = |v: String| if !v.is_empty() && !out.contains(&v) { out.push(v) };
    for (fem, masc) in [("ова", "ов"), ("ева", "ев"), ("ёва", "ёв"), ("ина", "ин"), ("ына", "ын")] {
        if let Some(stem) = base.strip_suffix(fem) {
            add(format!("{stem}{masc}"));
        }
        if let Some(stem) = base.strip_suffix(masc) {
            add(format!("{stem}{fem}"));
        }
    }
    if let Some(stem) = base.strip_suffix("ая") {
        add(format!("{stem}ий"));
        add(format!("{stem}ой"));
        add(format!("{stem}ый"));
    }
    for end in ["ий", "ой", "ый"] {
        if let Some(stem) = base.strip_suffix(end) {
            add(format!("{stem}ая"));
        }
    }
    let with_hard: Vec<String> = out.iter().filter(|v| !v.ends_with('а') && !v.ends_with('я')).map(|v| format!("{v}ъ")).collect();
    out.extend(with_hard);
    out
}

/// Пункт, где фамилия встречалась чаще всего (задача 6) — по памяти персон.
pub fn place_by_surname(conn: &Connection, surname: &str) -> Result<Option<String>, String> {
    let forms = surname_forms(surname);
    if forms.is_empty() {
        return Ok(None);
    }
    let json = serde_json::to_string(&forms).map_err(|e| e.to_string())?;
    conn.query_row(&statement("place_by_surname")?, rusqlite::named_params! { ":forms": json }, |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())
}

/// Звание матери в записи о рождении — оно же попадает в память персон.
pub const WIFE_RANK: &str = "законная жена его";

/// Звание жены по званию мужа — для подсказки персон вне поля матери (Роман
/// 06.10.2026): «заменять на „крестьянская жена“… если возможно реализовать
/// показ помимо крестьянской также и мещанской и солдатской жены… Если звание
/// мужа необычное, программа не должна пытаться сама выдумать статус. Пусть
/// она просто предлагает „жена“». Слова, по которым узнаётся сословие, — из
/// его перечня званий. Умерший муж — вдова, это уже «необычное».
pub fn wife_rank(husband_rank: Option<&str>) -> &'static str {
    let r = normalize(husband_rank.unwrap_or(""));
    if r.is_empty() || r.contains("умерш") {
        return "жена";
    }
    // «Отставной» и «запасной» сами по себе не значат «солдат» («отставной
    // фельдшер», «отставной церковник» — необычное, просто «жена»); военным
    // делает слово при них или «в запас армии».
    const SOLDIER: [&str; 10] = ["солдат", "рядов", "унтер", "бомбардир", "фейерверкер", "ефрейтор",
                                 "нижний чин", "нижнего чина", "военной служб", "запас армии"];
    if SOLDIER.iter().any(|w| r.contains(w)) {
        "солдатская жена"
    } else if r.contains("крестьян") {
        "крестьянская жена"
    } else if r.contains("мещан") {
        "мещанская жена"
    } else {
        "жена"
    }
}

/// Второе написание отчества: «‑ьев‑» ↔ «‑иев‑» («Артемьевич» —
/// «Артемиевич», «Васильевна» — «Василиевна»; п. 198). Слово нормализовано.
pub fn patr_spelling(w: &str) -> String {
    if let Some(i) = w.rfind("ьев") {
        return format!("{}иев{}", &w[..i], &w[i + "ьев".len()..]);
    }
    if let Some(i) = w.rfind("иев") {
        return format!("{}ьев{}", &w[..i], &w[i + "иев".len()..]);
    }
    w.to_string()
}

/// Современный вид отчества, которого словарь не знает, — по окончанию
/// (Роман 25.12.2026, п. 241: «Стафеев», оставленный «как в книге», ждали
/// «Стафеевич»). Без конечного «ъ»; другое окончание — слово как есть.
/// Пол по окончанию не угадывается (п. 120). Копия — `patrModern` в шиме.
pub fn patr_modern_by_ending(word: &str) -> String {
    let bare = word.trim_end_matches('ъ');
    // Окончание книги, что с ним сделать: отбросить букв, дописать.
    let (cut, add) = match bare.to_lowercase() {
        w if w.ends_with("ова") || w.ends_with("ева") || w.ends_with("ёва") => (1, "на"),
        w if w.ends_with("ина") => (2, "нична"),
        w if w.ends_with("ов") || w.ends_with("ев") || w.ends_with("ёв") => (0, "ич"),
        w if w.ends_with("ин") => (1, "ч"),
        _ => return bare.to_string(),
    };
    let letters: Vec<char> = bare.chars().collect();
    // «Лев» — имя, а не «Л‑ев»: перед окончанием не меньше двух букв.
    let ending = if cut == 0 || add == "ч" { 2 } else { 3 };
    if letters.len() < ending + 2 {
        return bare.to_string();
    }
    letters[..letters.len() - cut].iter().collect::<String>() + add
}

/// Современное слова на месте отчества, которого словарь отчеств не знает.
/// Второе имя («Анна Екатерина Шмидт») — как есть, а не «Екатеринична», и
/// оставленное «как в книге» тоже (ревьюер 28.12.2026).
fn unknown_patr_modern(conn: &Connection, word: &str) -> Result<String, String> {
    let second_name: bool = conn
        .query_row("SELECT EXISTS (SELECT 1 FROM name_form WHERE kind IN ('name','variant') AND form_norm = ?1)",
                   [normalize_name(word)], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    Ok(if second_name { word.trim_end_matches('ъ').to_string() } else { patr_modern_by_ending(word) })
}

/// После слова на месте отчества есть фамилия — одно слово или несколько:
/// с буквы, не продолжение фамилии скобкой («Иванов (Петров)») и не
/// заглушка («Иван Пискарев ?» — как раньше, фамилия «Пискарев ?»): п. 198.
fn after_patr_surname(rest: &[&str]) -> bool {
    rest.len() >= 2 && rest[1].chars().next().is_some_and(char::is_alphabetic) && !is_no_name(rest[1])
}

/// Похоже ли слово на отчество по окончанию — чтобы не сверять как отчество
/// фамилию, стоящую второй в записи без отчества.
pub fn looks_like_patronymic(word: &str) -> bool {
    let w = normalize_name(word);
    ["ов", "ев", "ин", "ова", "ева", "ина", "ич", "на", "ых", "их"]
        .iter().any(|e| w.ends_with(e))
}

/// Тот же муж в памяти пар, записанный иначе: «Григорий Давыдов Дудин» и
/// «Григорий Давидов Дудин» (Роман 26.10.2026: «программа видит имя в
/// справочнике… но перестает видеть эту персону с женой»). Ключ — имя по
/// основе словаря, имя отца по отчеству (тоже основа) и фамилия; кандидаты —
/// строки памяти с той же фамилией (без фамилии — с теми же первыми буквами
/// имени). Самая частая подходящая строка — её `husband_norm`; точное
/// совпадение ищет `spouse_lookup` раньше и сюда не доходит.
pub fn spouse_husband_alias(conn: &Connection, husband: &str) -> Result<Option<String>, String> {
    let key = |p: &ParsedIof| -> String {
        let first = p.first_name_modern.clone().or(p.first_name.clone()).unwrap_or_default();
        let father = p.father_name.clone().or(p.patronymic.clone()).unwrap_or_default();
        [first, father, p.surname.clone().unwrap_or_default()].iter()
            .map(|w| normalize_name(w)).collect::<Vec<_>>().join("|")
    };
    let mine = parse_iof_in(conn, husband)?;
    if mine.first_name.is_none() {
        return Ok(None);
    }
    let want = key(&mine);
    let pattern = match mine.surname.as_deref().map(normalize).filter(|v| !v.is_empty()) {
        Some(sur) => format!("% {sur}"),
        None => format!("{}%", normalize(husband).chars().take(3).collect::<String>()),
    };
    let mut stmt = conn.prepare(&statement("spouse_husbands_like")?).map_err(|e| e.to_string())?;
    let rows = stmt.query_map(rusqlite::named_params! { ":pattern": pattern }, |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    for row in rows {
        let stored = row.map_err(|e| e.to_string())?;
        if stored != normalize(husband) && key(&parse_iof_in(conn, &stored)?) == want {
            return Ok(Some(stored));
        }
    }
    Ok(None)
}

/// Жена из памяти пар — для строки подсказки отца и для подстановки в мать.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Wife {
    pub iof: String,
    pub place: Option<String>,
    pub rank: Option<String>,
    /// Отметка «ИФ» из памяти персон (`person_name_surname`).
    pub name_surname: bool,
    /// Вероисповедание из памяти персон (`person_confession`, п. 69).
    pub confession: Option<String>,
}

/// Вероисповедание человека из памяти персон — последнее набранное
/// непустое, свой пункт первым (Олег, Роман 02.12.2026, Бэклог р. 3 п. 69).
pub fn person_confession(conn: &Connection, iof: &str, place: Option<&str>) -> Result<Option<String>, String> {
    conn.query_row(&statement("person_confession")?, rusqlite::named_params! { ":iof": iof, ":place": place },
                   |r| r.get(0))
        .optional().map_err(|e| e.to_string())
}

/// Сколько жён одного мужа показывать строками подсказки (Роман 25.11.2026).
pub const WIVES_SHOWN: usize = 3;

/// Разные жёны мужа (задача 5, спека 2026-11-25-zhena-v-podskazke-otca):
/// отбор и порядок — как у `spouse_lookup` (блок `spouse_wives`), одна жена в
/// разных написаниях — одна: те же имя и отчество в современном написании,
/// фамилия та же или у одной из них пустая, либо одна — мужа, а другая —
/// девичья из венчания (п. 224). Из написаний берётся первое по
/// порядку (последнее набранное) с фамилией, иначе первое. Не больше
/// `WIVES_SHOWN`. `husbands` — все написания мужа, свёрнутые в одну строку
/// подсказки («…Александров» и «…Александрович», с «ъ» и без): у каждого в
/// памяти пар свой ключ (ревьюер 25.11.2026).
pub fn wives_of(conn: &Connection, husbands: &[&str], place: Option<&str>) -> Result<Vec<Wife>, String> {
    let place = place.map(str::trim).filter(|p| !p.is_empty());
    let sql = statement("spouse_wives")?;
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    // (свой пункт, когда, частота, номер) — порядок spouse_lookup.
    let mut rows: Vec<((bool, String, i64, i64), Wife)> = Vec::new();
    let mut asked: Vec<String> = Vec::new();
    for husband in husbands {
        let key = normalize(husband);
        if asked.contains(&key) {
            continue;
        }
        let found = stmt.query_map(rusqlite::named_params! { ":husband_norm": key, ":place": place }, |r| {
            Ok(((r.get(4)?, r.get(5)?, r.get(3)?, r.get(6)?),
                Wife { iof: r.get(0)?, place: r.get(1)?, rank: r.get(2)?, name_surname: false, confession: None }))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
        rows.extend(found);
        asked.push(key);
    }
    drop(stmt);
    // НП мужа неизвестен, а жёны из разных пунктов — никого, как у
    // spouse_lookup; блок судит по одному написанию, здесь — по всем
    // (ревьюер 25.11.2026, второй круг).
    if place.is_none() {
        let mut places: Vec<&str> = rows.iter().filter_map(|(_, w)| w.place.as_deref()).map(str::trim)
            .filter(|p| !p.is_empty()).collect();
        places.sort_unstable();
        places.dedup();
        if places.len() > 1 {
            return Ok(Vec::new());
        }
    }
    rows.sort_by(|(a, _), (b, _)| b.cmp(a));
    let rows = rows.into_iter().map(|(_, w)| w);
    // Ключ — (имя и отчество, фамилия) в современном написании.
    let mut groups: Vec<((String, String), Wife)> = Vec::new();
    for wife in rows {
        let p = parse_iof_in(conn, &wife.iof)?;
        let name = [p.first_name_modern.or(p.first_name), p.patronymic_modern.or(p.patronymic)]
            .into_iter().flatten().map(|w| normalize_name(&w)).collect::<Vec<_>>().join(" ");
        let surname = p.surname.as_deref().map(normalize_name).unwrap_or_default();
        match groups.iter_mut().find(|((n, s), _)| *n == name && (s.is_empty() || surname.is_empty() || *s == surname)) {
            // Та же жена. Первое написание было без фамилии — берём это.
            Some(((_, s), kept)) => {
                if s.is_empty() && !surname.is_empty() {
                    *s = surname;
                    *kept = wife;
                }
            }
            None => groups.push(((name, surname), wife)),
        }
    }
    // Венчание помнит девичью фамилию, рождение — мужнину: это одна жена, а
    // подсказка показывала мужа дважды (24.12.2026, п. 224). Девичьих две и
    // больше — жёны тёзок, не сводим.
    let mut married: Vec<String> = Vec::new();
    for husband in husbands {
        if let Some(s) = parse_iof_in(conn, husband)?.surname {
            married.push(normalize_name(&crate::wife_surnames::feminine(&s)));
        }
    }
    let mut n = 0;
    while n < groups.len() {
        let (name, surname) = groups[n].0.clone();
        let others: Vec<usize> = (0..groups.len()).filter(|&i| i != n && groups[i].0.0 == name).collect();
        if married.contains(&surname) && others.len() == 1 {
            // Место в списке — раннее из двух, написание — с фамилией мужа.
            let at = n.min(others[0]);
            groups[at] = groups[n].clone();
            groups.remove(n.max(others[0]));
            n = at;
        }
        n += 1;
    }
    let mut out: Vec<Wife> = groups.into_iter().map(|(_, w)| w).take(WIVES_SHOWN).collect();
    let flag = statement("person_name_surname")?;
    for wife in out.iter_mut() {
        wife.name_surname = conn.query_row(&flag, rusqlite::named_params! { ":iof": wife.iof, ":place": wife.place },
                                           |r| r.get(0))
            .optional().map_err(|e| e.to_string())?.unwrap_or(false);
        wife.confession = person_confession(conn, &wife.iof, wife.place.as_deref())?;
    }
    Ok(out)
}

/// Один человек в подсказке персон: ИОФ в современном написании (имя и
/// отчество из словаря, фамилия как есть), без регистра и конечного «ъ».
/// «Ксения Александрова» и «Ксения Александровна» — один ключ (Роман
/// 20.10.2026: две одинаковые на вид строки подсказки).
pub fn person_key(conn: &Connection, iof: &str, name_surname: bool) -> Result<String, String> {
    let p = parse_iof_with(conn, iof, name_surname)?;
    let words = [p.first_name_modern.or(p.first_name), p.patronymic_modern.or(p.patronymic), p.surname];
    Ok(words.into_iter().flatten().map(|w| crate::text::normalize_name(&w)).filter(|w| !w.is_empty())
        .collect::<Vec<_>>().join(" "))
}

pub fn parse_iof_in(conn: &Connection, text: &str) -> Result<ParsedIof, String> {
    parse_iof_with(conn, text, false)
}

/// Разбор ИОФ с отметкой «ИФ» (Роман 14.10.2026): `name_surname` — человек
/// сказал, что в поле имя и фамилия; второе слово тогда не ищется среди
/// отчеств, даже если такое отчество в справочнике есть («Анна Баженова»,
/// «Иван Романов»), и не сверяется как отчество.
pub fn parse_iof_with(conn: &Connection, text: &str, name_surname: bool) -> Result<ParsedIof, String> {
    let tokens: Vec<&str> = text.split_whitespace().collect();
    let mut out = ParsedIof {
        first_name: None,
        first_name_modern: None,
        patronymic: None,
        patronymic_modern: None,
        surname: None,
        gender: None,
        father_name: None,
        known_name: false,
        name_alias: None,
        patr_alias: None,
        patr_unknown: None,
        name_missing: false,
        surname_new: false,
    };
    if tokens.is_empty() {
        return Ok(out);
    }
    let missing = is_no_name(tokens[0]);

    let alias_find = statement("alias_find")?;
    // (цель, пол, «как в книге» — п. 140)
    type Alias = (Option<String>, Option<String>, bool);
    let alias = |kind: &str, word: &str| -> Result<Option<Alias>, String> {
        conn.query_row(&alias_find,
                       rusqlite::named_params! { ":kind": kind, ":form_norm": normalize_name(word) },
                       |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, Option<i64>>(2)? == Some(1))))
            .optional()
            .map_err(|e| e.to_string())
    };

    out.first_name = Some(if missing { NO_NAME.to_string() } else { tokens[0].to_string() });
    if missing {
        // Имени нет — сверять нечего; пол подскажет отчество, если оно есть.
        out.known_name = true;
        out.name_missing = true;
    }
    // Сначала соответствие, заведённое человеком: оно сильнее словаря.
    // Целевое имя ищется в словаре как обычное — с полом и основой.
    let mut lookup_word = tokens[0].to_string();
    // «Оставить как в книге» (Бэклог р. 3 п. 116, Роман 14.12.2026) —
    // соответствие написания самому себе: слово известно, ни с чем не
    // связано, без замены и без пометки в примечании.
    let as_is = |target: &str, word: &str| normalize_name(target) == normalize_name(word);
    // «Как в книге», отнесённое к словарному имени (п. 140, 15.12.2026):
    // в записи — написание книги (поле не заменяется), современное и пол —
    // по словарному имени: «Поиск» склеивает и выводит отчество детей.
    let mut book_link: Option<Option<String>> = None;
    match if missing { None } else { alias("name", tokens[0])? } {
        Some((Some(target), gender, book)) if !as_is(&target, tokens[0]) => {
            if book {
                book_link = Some(gender);
            } else {
                out.name_alias = Some(target.clone());
            }
            lookup_word = target;
        }
        Some((_, gender, _)) => {
            // «Новое имя»: словарь его не знает, но человек сказал, что оно есть.
            out.known_name = true;
            out.gender = gender;
            // Современное — без конечного «ъ»: «Жданъ» → «Ждан» (ревьюер 23.09.2026).
            out.first_name_modern = Some(tokens[0].trim_end_matches('ъ').to_string());
        }
        None => {}
    }
    if !out.known_name {
        // priority 0 — заголовочное написание, 1 — вариант: точное совпадение
        // с самостоятельным именем важнее совпадения с вариантом другого.
        let head: Option<(String, Option<String>, Option<String>)> = conn
            .query_row(
                "SELECT d.name, d.base_name, d.gender
                   FROM name_form f JOIN name_dict d ON d.id = f.name_id
                  WHERE f.kind IN ('name','variant') AND f.form_norm = ?1
                  ORDER BY f.priority LIMIT 1",
                [normalize_name(&lookup_word)],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some((name, base, gender)) = head {
            out.known_name = true;
            out.gender = gender;
            out.first_name_modern = Some(base.unwrap_or(name));
        }
        if let Some(gender) = book_link {
            // Слово человек уже сверил — окно не открывать, даже если
            // словарное имя потом убрали из словаря.
            if !out.known_name {
                out.known_name = true;
                out.first_name_modern = Some(lookup_word.clone());
            }
            if out.gender.is_none() {
                out.gender = gender;
            }
        }
    }

    let mut rest = &tokens[1..];
    // Заглушка на месте отчества — «отчество не читается» (Роман 16.10.2026:
    // «Петр *** Поздняков» — «*** — это маркер неизвестного/нечитаемого
    // отчества, а идущее за ним слово „Поздняков“ — это отдельная нормальная
    // фамилия»). Раньше «***» не находилось среди отчеств и уходило в фамилию.
    if rest.first().is_some_and(|w| is_no_name(w)) {
        out.patronymic = Some(NO_NAME.to_string());
        rest = &rest[1..];
    } else if let Some(first_rest) = rest.first().filter(|_| !name_surname) {
        let mut patr_word = first_rest.to_string();
        // Соответствие отчества без цели — «Это не отчество»: человек сказал,
        // что второе слово — часть фамилии; больше не спрашивать (техдолг,
        // ревьюер 23.09 и проверяющий 24.09.2026).
        let mut not_patr = false;
        let mut book = false;
        let mut book_gender: Option<String> = None;
        match alias("patr", first_rest)? {
            Some((Some(target), g, _)) if as_is(&target, first_rest) => { book = true; book_gender = g; }
            Some((Some(target), _, linked)) => {
                // Отнесённое «как в книге» (п. 140) — в поле не заменяется.
                if !linked {
                    out.patr_alias = Some(target.clone());
                }
                patr_word = target;
            }
            Some((None, _, _)) => not_patr = true,
            None => {}
        }
        if book {
            // Отчество «как в книге» (п. 116): имени отца по нему не знаем,
            // пола оно не даёт — пол не угадывается (Роман 14.12.2026, п. 120:
            // «Ивановны» по окончанию выходила мужской); его даёт имя или роль.
            // Современное — по окончанию (п. 241).
            out.patronymic = Some(first_rest.to_string());
            out.patronymic_modern = Some(unknown_patr_modern(conn, first_rest)?);
            // Пол, выбранный человеком в окне сверки отчества (имя пола не дало).
            if out.gender.is_none() {
                out.gender = book_gender;
            }
            rest = &rest[1..];
        }
        let patr: Option<(String, String, String)> = if book { None } else { conn
            .query_row(
                // Имя отца — основа словаря («Кузьма», не вариант «Казьма»):
                // строка «отец:» под полем — современная форма (Роман 26.10.2026).
                "SELECT coalesce(nullif(d.base_name, ''), d.name),
                        CASE WHEN f.kind LIKE '%_m' THEN d.patr_m ELSE d.patr_f END,
                        CASE WHEN f.kind LIKE '%_m' THEN 'М' ELSE 'Ж' END
                   FROM name_form f JOIN name_dict d ON d.id = f.name_id
                  WHERE f.kind LIKE 'patr%' AND f.form_norm IN (?1, ?2)
                  ORDER BY f.form_norm = ?1 DESC, f.priority LIMIT 1",
                {
                    // «Артемьевич» = «Артемиевич» (Надежда, Роман 21.12.2026, п. 198):
                    // в словаре одно написание, набирают и другое.
                    let w = normalize_name(&patr_word);
                    let other = patr_spelling(&w);
                    [w, other]
                },
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())? };
        if let Some((father, modern, sex)) = patr {
            out.patronymic = Some(first_rest.to_string());
            out.patronymic_modern = Some(modern);
            out.father_name = Some(father);
            if out.gender.is_none() {
                out.gender = Some(sex);
            }
            rest = &rest[1..];
        } else if !not_patr && !book && looks_like_patronymic(first_rest) {
            // «Иван Пискарев Сидоров» и «Иван Пискарев» без фамилии: второе
            // слово не отчество по словарю, но стоит на месте отчества и
            // выглядит как оно — форма спросит. Без фамилии тоже (Роман
            // 25.09.2026: «считает, что это фамилия»); если это правда
            // фамилия — «Это не отчество» запомнит ответ.
            out.patr_unknown = Some(first_rest.to_string());
            // За ним ещё слово — оно и есть фамилия, а это слово — отчество как
            // набрано (п. 198, Роман 21.12.2026: «Двойной фамилией можно считать
            // либо написанное через "-" … либо со скобками»): иначе фамилия
            // «Артемьевич Тестосумов» уходила ребёнку и жене. Только слово,
            // похожее на отчество: частица («фон Мекк») и второе имя остаются
            // в фамилии, как раньше (ревьюер 21.12.2026).
            if after_patr_surname(rest) {
                out.patronymic = Some(first_rest.to_string());
                out.patronymic_modern = Some(unknown_patr_modern(conn, first_rest)?);
                rest = &rest[1..];
            }
        }
    }
    if !rest.is_empty() {
        let surname = rest.join(" ");
        let (a, b) = surname_pair(&surname);
        // «Толстая»: мужская форма — «Толстый» или «Толстой».
        let c = match a.strip_suffix("ый") {
            Some(stem) if b.ends_with("ая") => format!("{stem}ой"),
            _ => a.clone(),
        };
        let known: bool = conn
            .query_row(&statement("surname_known")?, rusqlite::named_params! { ":a": a, ":b": b, ":c": c }, |r| r.get(0))
            .map_err(|e| e.to_string())?;
        out.surname_new = !known;
        out.surname = Some(surname);
    }
    Ok(out)
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Case {
    pub id: i64,
    pub archive: Option<String>,
    pub fond: Option<String>,
    pub opis: Option<String>,
    pub delo: Option<String>,
    pub church: Option<String>,
    pub village: Option<String>,
    pub uyezd: Option<String>,
    pub guberniya: Option<String>,
    pub year: Option<i64>,
    pub indexer: Option<String>,
}

impl Case {
    /// Ключ прихода связывает годы одного прихода: по нему переносится
    /// накопленная статистика подсказок. Индексируют именно приходами,
    /// год за годом, поэтому на второй год подсказки уже почти всегда попадают.
    pub fn parish_key(&self) -> String {
        let part = |v: &Option<String>| v.clone().unwrap_or_default();
        format!("{}|{}|{}|{}", part(&self.church), part(&self.village),
                part(&self.uyezd), part(&self.guberniya))
    }
}

/// Итог «Сохранить дело».
#[derive(Serialize, Debug)]
pub struct CaseSaved {
    pub id: i64,
    /// saved — дело поправлено; created — году заведено новое дело; exists —
    /// у набранного года уже есть другое дело, ничего не записано: окно
    /// спросит, заменять ли его реквизиты.
    pub status: String,
    /// Реквизиты того дела («Ф.56 Оп.31 Д.18») — для вопроса.
    pub existing: Option<String>,
}

/// «Сохранить дело» (спека 2026-10-03, п. 1). Роман: «дать пользователю
/// возможность сначала изменить архивный шифр …, а уже затем выбрать или
/// изменить Год». Год тот же — правится открытое дело; год новый — ему
/// заводится своё дело с набранными реквизитами, прежний год не меняется;
/// год другой и его дело уже есть — только с согласия (`overwrite`).
pub fn save_case(conn: &Connection, case: &Case, overwrite: bool) -> Result<CaseSaved, String> {
    // Одним куском (ревьюер 13.11.2026): дело, разнос на все годы и перенос
    // частот; сбой посередине переноса удвоил бы частоты. Точка сохранения,
    // а не транзакция: зовут и изнутри транзакции (импорт, слияние).
    conn.execute_batch("SAVEPOINT save_case").map_err(|e| e.to_string())?;
    match save_case_in(conn, case, overwrite) {
        Ok(done) => {
            conn.execute_batch("RELEASE save_case").map_err(|e| e.to_string())?;
            Ok(done)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO save_case; RELEASE save_case");
            Err(err)
        }
    }
}

fn save_case_in(conn: &Connection, case: &Case, overwrite: bool) -> Result<CaseSaved, String> {
    let e = |e: rusqlite::Error| e.to_string();
    let loaded_year: Option<i64> = if case.id > 0 {
        conn.query_row(&statement("case_year_of")?, rusqlite::named_params! { ":id": case.id }, |r| r.get(0))
            .optional().map_err(e)?.flatten()
    } else {
        None
    };
    let other: Option<i64> = match case.year {
        Some(year) => conn
            .query_row(&statement("case_for_year")?, rusqlite::named_params! { ":year": year }, |r| r.get(0))
            .optional().map_err(e)?,
        None => None,
    };
    let (id, status) = match (other, case.year, loaded_year) {
        // У набранного года есть своё дело, и это не открытое. Открытое — тоже
        // дело этого года (у года после импорта их два, п. 94) — правим его.
        (Some(o), Some(year), was) if o != case.id && was != Some(year) => {
            if !overwrite {
                let brief: String = conn
                    .query_row(&statement("case_brief")?, rusqlite::named_params! { ":id": o }, |r| r.get(0))
                    .map_err(e)?;
                return Ok(CaseSaved { id: o, status: "exists".into(), existing: Some(brief) });
            }
            (o, "saved")
        }
        // Новый год при открытом деле другого года — новое дело.
        (None, Some(year), Some(was)) if year != was => {
            let id: i64 = conn.query_row(&statement("case_new_id")?, [], |r| r.get(0)).map_err(e)?;
            (id, "created")
        }
        _ => (if case.id > 0 { case.id } else { 1 }, "saved"),
    };
    let parish = case.parish_key();
    // Прежний ключ прихода: сменился (другая церковь, село) — частоты «по
    // приходу» переходят под новый, а не остаются под старым (п. 139).
    // Ключей у дел прихода бывает и несколько (импорт по реквизитам) —
    // частоты каждого идут под общий.
    let old_keys: Vec<String> = {
        let mut stmt = conn.prepare(&statement("case_parish_keys")?).map_err(e)?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(e)?;
        rows.collect::<Result<_, _>>().map_err(e)?
    };
    conn.execute(&statement("case_upsert")?, rusqlite::named_params! {
        ":id": id, ":archive": case.archive, ":fond": case.fond, ":opis": case.opis,
        ":delo": case.delo, ":church": case.church, ":village": case.village,
        ":uyezd": case.uyezd, ":guberniya": case.guberniya, ":year": case.year,
        ":parish_key": parish, ":indexer": case.indexer,
    }).map_err(e)?;
    // Индексатор и ключ прихода — на дела всех лет. Церковь (п. 139), село,
    // уезд, губерния (п. 158), фонд, опись и дело остаются у своего года.
    conn.execute(&statement("case_spread_parish")?, rusqlite::named_params! {
        ":id": id, ":archive": case.archive, ":parish_key": parish, ":indexer": case.indexer,
    }).map_err(e)?;
    for old in old_keys.iter().filter(|k| **k != parish) {
        move_parish_stats(conn, old, &parish)?;
    }
    // Архив, церковь, уезд, губерния — в справочники, как звания при
    // сохранении записи. Заказчик 21.09.2026: «должна сохраниться
    // возможность добавить свой [архив], если его нет в списке, и чтобы
    // он добавлялся в базу». Перечни помечены autoextend в lookup_kind.
    for (kind, value) in [("archive", &case.archive), ("church", &case.church),
                          ("uyezd", &case.uyezd), ("guberniya", &case.guberniya)] {
        if let Some(v) = value.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
            remember(conn, kind, v, id, &parish)?;
        }
    }
    Ok(CaseSaved { id, status: status.into(), existing: None })
}

/// Частоты подсказок «по приходу» — под новый ключ прихода: значение, уже
/// запомненное под новым, получает сумму, строка старого ключа уходит.
/// Общее для «Сохранить дело» и объединения пунктов.
pub fn move_parish_stats(conn: &Connection, old_key: &str, new_key: &str) -> Result<(), String> {
    let e = |err: rusqlite::Error| err.to_string();
    for name in ["place_merge_scope_merge", "place_merge_scope_drop", "place_merge_scope"] {
        conn.execute(&statement(name)?, rusqlite::named_params! { ":new_key": new_key, ":old_key": old_key })
            .map_err(e)?;
    }
    Ok(())
}

/// Первое заполнение частот фамилий: записи, набранные или импортированные до
/// появления подсказки фамилий, должны в неё попасть. Делается один раз — пока
/// в частотах нет ни одной фамилии; дальше их наращивает сохранение записи.
pub fn seed_surnames(conn: &Connection) -> Result<usize, String> {
    let e = |e: rusqlite::Error| e.to_string();
    let has: bool = conn
        .query_row(&statement("usage_has")?, rusqlite::named_params! { ":kind": "surname" }, |r| r.get(0))
        .map_err(e)?;
    if has {
        return Ok(0);
    }
    let parish: String = conn
        .query_row(&statement("case_parish_key")?, rusqlite::named_params! { ":id": 0 },
                   |r| r.get::<_, Option<String>>(0))
        .optional().map_err(e)?.flatten().unwrap_or_default();
    let rows: Vec<(String, i64)> = {
        let mut stmt = conn.prepare(&statement("surname_counts")?).map_err(e)?;
        let found = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(e)?;
        found.collect::<Result<Vec<_>, _>>().map_err(e)?
    };
    let set = statement("usage_set")?;
    // Одной транзакцией: оборвись заполнение посередине, «частоты уже есть»
    // было бы правдой, и остаток фамилий не досчитался бы никогда (ревьюер).
    let tx = conn.unchecked_transaction().map_err(e)?;
    for (surname, n) in &rows {
        for (scope, key) in [("parish", parish.as_str()), ("global", "")] {
            tx.execute(&set, rusqlite::named_params! {
                ":kind": "surname", ":scope": scope, ":scope_key": key,
                ":value": surname, ":value_norm": normalize(surname), ":count": n,
            }).map_err(e)?;
        }
    }
    tx.commit().map_err(e)?;
    Ok(rows.len())
}

/// Первое заполнение частот там, где они до 06.10.2026 не велись:
/// вероисповедание (по записям) и поля карточки пункта (по пунктам). Один раз
/// на приход — отметка `usage_seeded` в его настройках; дальше частоты
/// наращивает сохранение. Уже имеющиеся частоты (уезд и губерния дела) не
/// занижаются: берётся большее. Записи и пункты не меняются.
pub fn seed_usage(conn: &Connection) -> Result<(), String> {
    const MARK: &str = "usage_seeded";
    const VERSION: &str = "1";
    let e = |e: rusqlite::Error| e.to_string();
    let done: Option<String> = conn
        .query_row(&statement("setting_get")?, rusqlite::named_params! { ":key": MARK }, |r| r.get(0))
        .optional().map_err(e)?;
    if done.as_deref() == Some(VERSION) {
        return Ok(());
    }
    let mut rows: Vec<(String, String, i64)> = Vec::new();
    {
        let mut stmt = conn.prepare(&statement("confession_counts")?).map_err(e)?;
        let found = stmt.query_map([], |r| Ok(("confession".to_string(), r.get(0)?, r.get(1)?))).map_err(e)?;
        rows.extend(found.collect::<Result<Vec<_>, _>>().map_err(e)?);
        let mut stmt = conn.prepare(&statement("place_field_counts")?).map_err(e)?;
        let found = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?))).map_err(e)?;
        rows.extend(found.collect::<Result<Vec<_>, _>>().map_err(e)?);
    }
    let parish: String = conn
        .query_row(&statement("case_parish_key")?, rusqlite::named_params! { ":id": 0 },
                   |r| r.get::<_, Option<String>>(0))
        .optional().map_err(e)?.flatten().unwrap_or_default();
    let raise = statement("usage_raise")?;
    // Одной транзакцией вместе с отметкой: оборвись подсчёт посередине —
    // отметки нет, и при следующем открытии он пройдёт заново целиком.
    let tx = conn.unchecked_transaction().map_err(e)?;
    for (kind, value, n) in &rows {
        for (scope, key) in [("parish", parish.as_str()), ("global", "")] {
            tx.execute(&raise, rusqlite::named_params! {
                ":kind": kind, ":scope": scope, ":scope_key": key,
                ":value": value, ":value_norm": normalize(value), ":count": n,
            }).map_err(e)?;
        }
    }
    tx.execute(&statement("setting_put")?, rusqlite::named_params! { ":key": MARK, ":value": VERSION }).map_err(e)?;
    tx.commit().map_err(e)
}

/// Поля карточки нового пункта — в перечни и в частоты: следующая карточка
/// предложит самое частое первым.
pub fn remember_card(conn: &Connection, kind: &str, value: Option<&str>) -> Result<(), String> {
    let Some(v) = value.map(str::trim).filter(|v| !v.is_empty()) else { return Ok(()) };
    let parish: String = conn
        .query_row(&statement("case_parish_key")?, rusqlite::named_params! { ":id": 0 },
                   |r| r.get::<_, Option<String>>(0))
        .optional().map_err(|e| e.to_string())?.flatten().unwrap_or_default();
    extend_lookup(conn, kind, Some(v))?;
    let bump = statement("usage_bump")?;
    for (scope, key) in [("parish", parish.as_str()), ("global", "")] {
        conn.execute(&bump, rusqlite::named_params! {
            ":kind": kind, ":scope": scope, ":scope_key": key, ":value": v, ":value_norm": normalize(v),
        }).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Набранное в карточке пункта — в перечни (губерния, уезд, волость), чтобы
/// следующая карточка их подсказала (Роман 02.10.2026). Без частот: это не
/// подсказка по привычке, а список.
pub fn extend_lookup(conn: &Connection, kind: &str, value: Option<&str>) -> Result<(), String> {
    let Some(v) = value.map(str::trim).filter(|v| !v.is_empty()) else { return Ok(()) };
    conn.execute(&statement("lookup_extend")?, rusqlite::named_params! {
        ":kind": kind, ":value": v, ":value_norm": normalize(v),
    }).map(|_| ()).map_err(|e| e.to_string())
}

#[derive(Serialize, Deserialize, Clone)]
pub struct PersonInput {
    pub role_code: String,
    pub sort_order: i64,
    pub surname: Option<String>,
    pub first_name: Option<String>,
    pub patronymic: Option<String>,
    pub surname_modern: Option<String>,
    pub first_name_modern: Option<String>,
    pub patronymic_modern: Option<String>,
    pub maiden_surname: Option<String>,
    pub gender: Option<String>,
    pub rank: Option<String>,
    pub confession: Option<String>,
    pub place: Option<String>,
    pub note: Option<String>,
    /// Пометку написания из книги, которую выбор персоны дописал из памяти,
    /// стёрли руками (п. 115): сохранение забывает её и в памяти. Шлёт окно;
    /// импорт, слияние и замена — нет.
    #[serde(default)]
    pub doc_dropped: bool,
    pub uncertain: Option<String>,
    // Браки (25.09.2026). У рождений не приходят — serde отдаёт None.
    #[serde(default)]
    pub age_years: Option<i64>,
    #[serde(default)]
    pub marriage_order: Option<String>,
    #[serde(default)]
    pub kinship: Option<String>,
    /// Чей родственник: «восприемника №2», «поручителя №1» (схема 14,
    /// задача 7) — у ролей kin_godparent*, kin_witness*.
    #[serde(default)]
    pub kin_of: Option<String>,
    // Смерти (27.09.2026): возраст как в книге и разобранный, причина смерти.
    #[serde(default)]
    pub age_months: Option<i64>,
    #[serde(default)]
    pub age_weeks: Option<i64>,
    #[serde(default)]
    pub age_days: Option<i64>,
    #[serde(default)]
    pub age_text: Option<String>,
    #[serde(default)]
    pub death_cause: Option<String>,
}

/// Поле пришло (пусть и `null`) — `Some`: так его отличают от отсутствующего.
fn present<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

// Serialize — для слияния приходов: запись помощника ждёт решения в списке
// на сверку целиком (merge_origin.pending).
#[derive(Serialize, Deserialize, Clone)]
pub struct EntryInput {
    pub id: Option<i64>,
    pub case_id: i64,
    pub section: i64,
    pub page: Option<String>,
    pub no_male: Option<i64>,
    pub no_female: Option<i64>,
    pub event_day: Option<i64>,
    pub event_month: Option<i64>,
    pub event_year: Option<i64>,
    pub rite_day: Option<i64>,
    pub rite_month: Option<i64>,
    pub rite_year: Option<i64>,
    pub note: Option<String>,
    pub uncertain: Option<String>,
    /// Файл скана разворота — имя без пути (схема 11). Три случая: поля нет
    /// (`None`) — при правке привязка записи остаётся как была; `null`
    /// (`Some(None)`) — привязка снимается; имя — записывается. До 12.10.2026
    /// «поля нет» и «null» не различались, и вызов без поля стёр бы привязку.
    #[serde(default, deserialize_with = "present", skip_serializing_if = "Option::is_none")]
    pub scan_file: Option<Option<String>>,
    /// Где погребён (схема 20, п. 113) — только у смертей.
    #[serde(default)]
    pub burial_place: Option<String>,
    pub persons: Vec<PersonInput>,
}

/// Сохранение записи со всеми упомянутыми персонами.
///
/// Попутно происходит три вещи, ради которых всё и затевалось: населённые
/// пункты заводятся по первому упоминанию, введённые вручную звания попадают
/// в справочник, а частота использования растёт — на ней держится порядок
/// подсказок.
#[derive(Serialize)]
pub struct Saved {
    pub id: i64,
    /// Дело, к которому привязана запись, — дело её года книги.
    pub case_id: i64,
    /// Год, которому при этом сохранении заведено новое дело (копией
    /// прежнего): форма напомнит проверить фонд, опись и дело.
    pub new_case_year: Option<i64>,
    /// Запись без года, а дела, которое назвала форма, уже нет: запись легла
    /// в первое дело прихода. Форма скажет об этом — молча нельзя.
    pub fallback_case: bool,
    /// Год дела, к которому привязана запись без года (для того же сообщения).
    pub fallback_year: Option<i64>,
    /// Запись легла в новое дело, а у её года уже есть дело с другими
    /// реквизитами — его реквизиты («Ф.56 Оп.6 Д.11»): окно скажет громко
    /// (задача 16, ревьюер 23.11.2026).
    pub year_other: Option<String>,
}

/// Дело года книги: есть — оно; нет — дело без года получает этот год; нет и
/// такого — копия дела, с которым работали (вторым значением — true).
pub fn case_for_year(conn: &Connection, year: i64) -> Result<(i64, bool), String> {
    let find = statement("case_for_year")?;
    let get = |conn: &Connection| -> Result<Option<i64>, String> {
        conn.query_row(&find, rusqlite::named_params! { ":year": year }, |r| r.get(0))
            .optional().map_err(|e| e.to_string())
    };
    if let Some(id) = get(conn)? {
        return Ok((id, false));
    }
    // Своего дела у года нет, но записи года уже лежат в деле с реквизитами
    // (импорт: «одни реквизиты — одно дело», Кондратьевка 1913 — в деле
    // 1914): новая запись — туда же, а не в копию с теми же реквизитами
    // (ревьюер 27.10.2026).
    let by_entries: Option<i64> = conn.query_row(&statement("case_by_entries_of_year")?, rusqlite::named_params! { ":year": year },
                                                 |r| r.get(0)).optional().map_err(|e| e.to_string())?;
    if let Some(id) = by_entries {
        return Ok((id, false));
    }
    let adopted = conn.execute(&statement("case_adopt_year")?, rusqlite::named_params! { ":year": year })
        .map_err(|e| e.to_string())?;
    if adopted > 0 {
        if let Some(id) = get(conn)? {
            return Ok((id, false));
        }
    }
    conn.execute(&statement("case_copy_for_year")?, rusqlite::named_params! { ":year": year })
        .map_err(|e| e.to_string())?;
    match get(conn)? {
        Some(id) => Ok((id, true)),
        None => Err("дело не заведено: сначала заполните и сохраните экран «Дело»".into()),
    }
}

/// Ключ настройки прихода: текущие реквизиты (задача 16).
pub const CASE_REQS: &str = "case_reqs";

/// Дело по номеру — реквизиты и год.
pub fn case_by_id(conn: &Connection, id: i64) -> Result<Option<Case>, String> {
    conn.query_row(&statement("case_by_id")?, rusqlite::named_params! { ":id": id }, |r| Ok(Case {
        id: r.get(0)?, archive: r.get(1)?, fond: r.get(2)?, opis: r.get(3)?, delo: r.get(4)?,
        church: r.get(5)?, village: r.get(6)?, uyezd: r.get(7)?, guberniya: r.get(8)?,
        year: r.get(9)?, indexer: r.get(10)?,
    })).optional().map_err(|e| e.to_string())
}

/// Текущие реквизиты прихода (задача 16, Роман 23.11.2026): то, что набрано
/// на «Деле»; меняются только руками и действуют на новые записи. Настройки
/// ещё нет (база до задачи 16) — реквизиты дела, с которым работали (дело
/// последней записи, `case_current`); нет и его — пусто. Год и номер — 0/None:
/// это не дело, а образец.
pub fn current_reqs(conn: &Connection) -> Result<Case, String> {
    if let Some(json) = crate::parish::setting_get(conn, CASE_REQS)? {
        if let Ok(mut c) = serde_json::from_str::<Case>(&json) {
            c.id = 0;
            c.year = None;
            return Ok(c);
        }
    }
    let row = conn.query_row(&statement("case_current")?, rusqlite::named_params! { ":year": None::<i64> }, |r| Ok(Case {
        id: 0, archive: r.get(1)?, fond: r.get(2)?, opis: r.get(3)?, delo: r.get(4)?,
        church: r.get(5)?, village: r.get(6)?, uyezd: r.get(7)?, guberniya: r.get(8)?,
        year: None, indexer: r.get(10)?,
    })).optional().map_err(|e| e.to_string())?;
    Ok(row.unwrap_or_default())
}

/// Текущие реквизиты закрепляются в настройке при первом чтении (ревьюер
/// 23.11.2026): без неё они вычислялись бы заново от дела последней записи —
/// и «изменить» у последней записи молча сменило бы реквизиты всех новых.
pub fn ensure_reqs(conn: &Connection) -> Result<Case, String> {
    let reqs = current_reqs(conn)?;
    if crate::parish::setting_get(conn, CASE_REQS)?.is_none() {
        let cases: i64 = conn.query_row(&statement("case_count")?, [], |r| r.get(0)).map_err(|e| e.to_string())?;
        if cases > 0 {
            let json = serde_json::to_string(&reqs).map_err(|e| e.to_string())?;
            crate::parish::setting_set(conn, CASE_REQS, &json)?;
        }
    }
    Ok(reqs)
}

/// Объединение пунктов переименовало село в делах (`place_merge::repoint`) —
/// текущие реквизиты тоже (Бэклог р. 3 п. 44, Олег 30.11.2026): иначе новая
/// запись искала дело со старым селом, не находила, заводила своё, а сверка
/// переименовывала и его — новое дело на каждую запись.
pub fn reqs_rename_village(conn: &Connection, old_norm: &str, new_name: &str) -> Result<(), String> {
    let Some(json) = crate::parish::setting_get(conn, CASE_REQS)? else { return Ok(()) };
    let Ok(mut c) = serde_json::from_str::<Case>(&json) else { return Ok(()) };
    if c.village.as_deref().map(normalize).as_deref() != Some(old_norm) {
        return Ok(());
    }
    c.village = Some(new_name.to_string());
    let json = serde_json::to_string(&c).map_err(|e| e.to_string())?;
    crate::parish::setting_set(conn, CASE_REQS, &json)
}

/// Починка прихода (п. 44): село текущих реквизитов когда-то объединили в
/// другой пункт — реквизиты переходят на оставшийся (по памяти объединений,
/// цепочкой, не дальше десяти шагов). Зовётся при открытии базы.
pub fn reqs_follow_merges(conn: &Connection) -> Result<(), String> {
    let e = |e: rusqlite::Error| e.to_string();
    let Some(json) = crate::parish::setting_get(conn, CASE_REQS)? else { return Ok(()) };
    let Ok(c) = serde_json::from_str::<Case>(&json) else { return Ok(()) };
    let Some(village) = c.village.as_deref().map(normalize).filter(|v| !v.is_empty()) else { return Ok(()) };
    let mut target = village.clone();
    for _ in 0..10 {
        let next: Option<String> = conn
            .query_row(&statement("place_merged_into")?, rusqlite::named_params! { ":old_norm": target }, |r| r.get(0))
            .optional().map_err(e)?;
        match next {
            Some(n) if n != target => target = n,
            _ => break,
        }
    }
    if target == village {
        return Ok(());
    }
    let name: Option<String> = conn
        .query_row(&statement("place_find")?, rusqlite::named_params! { ":name_norm": target }, |r| r.get(1))
        .optional().map_err(e)?;
    match name {
        Some(name) => reqs_rename_village(conn, &village, &name),
        None => Ok(()),
    }
}

/// Слить дела одного года с одинаковыми реквизитами (п. 44): записи — в
/// дело с бо́льшим числом записей. Зовётся при открытии базы; одинаковых
/// дел нет — ничего не делает. Возвращает число слитых дел.
pub fn merge_twin_cases(conn: &Connection) -> Result<usize, String> {
    let e = |e: rusqlite::Error| e.to_string();
    let pairs: Vec<(i64, i64)> = {
        let mut stmt = conn.prepare(&statement("case_twins")?).map_err(e)?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(e)?;
        rows.collect::<Result<Vec<(i64, i64)>, _>>().map_err(e)?.into_iter().filter(|(id, keep)| id != keep).collect()
    };
    if pairs.is_empty() {
        return Ok(0);
    }
    conn.execute_batch("SAVEPOINT case_twins").map_err(e)?;
    let run = || -> Result<(), String> {
        for (id, keep) in &pairs {
            conn.execute(&statement("case_twin_move")?, rusqlite::named_params! { ":id": id, ":keep": keep }).map_err(e)?;
            conn.execute(&statement("case_twin_clergy")?, rusqlite::named_params! { ":id": id, ":keep": keep }).map_err(e)?;
            conn.execute(&statement("case_twin_fill")?, rusqlite::named_params! { ":id": id, ":keep": keep }).map_err(e)?;
            conn.execute(&statement("case_twin_drop")?, rusqlite::named_params! { ":id": id }).map_err(e)?;
        }
        Ok(())
    };
    match run() {
        Ok(()) => conn.execute_batch("RELEASE case_twins").map_err(e)?,
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO case_twins; RELEASE case_twins");
            return Err(err);
        }
    }
    Ok(pairs.len())
}

/// «Сохранить» на «Деле» (задача 16): только текущие реквизиты — уже
/// набранные записи и их дела не меняются. Ключ прихода и индексатор — на
/// все дела (как прежнее «Сохранить дело»); сменился ключ (другая церковь,
/// село) — частоты «по приходу» переходят под новый (п. 139). Архив,
/// церковь, уезд, губерния — в справочники.
pub fn set_current_reqs(conn: &Connection, reqs: &Case) -> Result<(), String> {
    conn.execute_batch("SAVEPOINT case_reqs").map_err(|e| e.to_string())?;
    match set_current_reqs_in(conn, reqs) {
        Ok(()) => conn.execute_batch("RELEASE case_reqs").map_err(|e| e.to_string()),
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK TO case_reqs; RELEASE case_reqs");
            Err(err)
        }
    }
}

fn set_current_reqs_in(conn: &Connection, reqs: &Case) -> Result<(), String> {
    let e = |e: rusqlite::Error| e.to_string();
    let clean = |v: &Option<String>| v.as_deref().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
    let r = Case {
        id: 0, archive: clean(&reqs.archive), fond: clean(&reqs.fond), opis: clean(&reqs.opis), delo: clean(&reqs.delo),
        church: clean(&reqs.church), village: clean(&reqs.village), uyezd: clean(&reqs.uyezd),
        guberniya: clean(&reqs.guberniya), year: None, indexer: clean(&reqs.indexer),
    };
    let parish = r.parish_key();
    let old_keys: Vec<String> = {
        let mut stmt = conn.prepare(&statement("case_parish_keys")?).map_err(e)?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0)).map_err(e)?;
        rows.collect::<Result<_, _>>().map_err(e)?
    };
    conn.execute(&statement("case_spread_key")?, rusqlite::named_params! {
        ":parish_key": parish, ":indexer": r.indexer,
    }).map_err(e)?;
    for old in old_keys.iter().filter(|k| **k != parish) {
        move_parish_stats(conn, old, &parish)?;
    }
    for (kind, value) in [("archive", &r.archive), ("church", &r.church),
                          ("uyezd", &r.uyezd), ("guberniya", &r.guberniya)] {
        if let Some(v) = value.as_deref() {
            remember(conn, kind, v, 0, &parish)?;
        }
    }
    let json = serde_json::to_string(&r).map_err(|e| e.to_string())?;
    crate::parish::setting_set(conn, CASE_REQS, &json)
}

/// «Исправить реквизиты» дела (задача 16): у всех его записей; год, ключ
/// прихода и индексатор дела — прежние. Архив, церковь, уезд, губерния — в
/// справочники.
pub fn fix_case(conn: &Connection, c: &Case) -> Result<(), String> {
    let e = |e: rusqlite::Error| e.to_string();
    let nz = |v: &Option<String>| v.as_deref().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
    conn.execute(&statement("case_fix")?, rusqlite::named_params! {
        ":id": c.id, ":archive": nz(&c.archive), ":fond": nz(&c.fond), ":opis": nz(&c.opis),
        ":delo": nz(&c.delo), ":church": nz(&c.church), ":village": nz(&c.village),
        ":uyezd": nz(&c.uyezd), ":guberniya": nz(&c.guberniya),
    }).map_err(e)?;
    let parish: String = conn
        .query_row(&statement("case_parish_key")?, rusqlite::named_params! { ":id": c.id }, |r| r.get::<_, Option<String>>(0))
        .optional().map_err(e)?.flatten().unwrap_or_default();
    for (kind, value) in [("archive", nz(&c.archive)), ("church", nz(&c.church)),
                          ("uyezd", nz(&c.uyezd)), ("guberniya", nz(&c.guberniya))] {
        if let Some(v) = value {
            remember(conn, kind, &v, c.id, &parish)?;
        }
    }
    Ok(())
}

/// Дело года с этими реквизитами; нет — заводится (вторым значением — true).
/// Ключ прихода нового дела — общий (первого дела), индексатор — из
/// реквизитов.
pub fn case_for_reqs(conn: &Connection, year: i64, r: &Case) -> Result<(i64, bool), String> {
    let e = |e: rusqlite::Error| e.to_string();
    let t = |v: &Option<String>| v.as_deref().map(str::trim).unwrap_or("").to_string();
    let found: Option<i64> = conn.query_row(&statement("case_find_reqs")?, rusqlite::named_params! {
        ":year": year, ":archive": t(&r.archive), ":fond": t(&r.fond), ":opis": t(&r.opis), ":delo": t(&r.delo),
        ":church": t(&r.church), ":village": t(&r.village), ":uyezd": t(&r.uyezd), ":guberniya": t(&r.guberniya),
    }, |row| row.get(0)).optional().map_err(e)?;
    if let Some(id) = found {
        return Ok((id, false));
    }
    let id: i64 = conn.query_row(&statement("case_new_id")?, [], |row| row.get(0)).map_err(e)?;
    let key: String = conn
        .query_row(&statement("case_parish_key")?, rusqlite::named_params! { ":id": 0 }, |row| row.get::<_, Option<String>>(0))
        .optional().map_err(e)?.flatten().filter(|k| !k.is_empty())
        .unwrap_or_else(|| r.parish_key());
    let nz = |v: &Option<String>| v.as_deref().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
    conn.execute(&statement("case_upsert")?, rusqlite::named_params! {
        ":id": id, ":archive": nz(&r.archive), ":fond": nz(&r.fond), ":opis": nz(&r.opis), ":delo": nz(&r.delo),
        ":church": nz(&r.church), ":village": nz(&r.village), ":uyezd": nz(&r.uyezd), ":guberniya": nz(&r.guberniya),
        ":year": year, ":parish_key": key, ":indexer": nz(&r.indexer),
    }).map_err(e)?;
    Ok((id, true))
}

/// Сохранение записи из окна (схема 15, спека 2026-12-01-dela-arhivnye, Г):
/// запись ложится в дело года выбранного архивного дела и своего года.
/// Новая запись — `arch` — дело вкладки; запись на правке — своё дело, а с
/// `arch` («изменить» у записи) — это. Дело года нет — заводится внутри дела
/// (новое архивное дело само не заводится никогда). Ушла последняя запись
/// из прежнего дела года — оно убирается (по номеру).
pub fn save_entry_window(conn: &Connection, entry: &EntryInput, arch: Option<i64>) -> Result<Saved, String> {
    let year = entry.rite_year.or(entry.event_year);
    let e = |e: rusqlite::Error| e.to_string();
    conn.execute_batch("BEGIN").map_err(e)?;
    let run = || -> Result<Saved, String> {
        let stored: Option<(i64, Option<i64>)> = match entry.id {
            Some(id) => conn.query_row(&statement("entry_place_in_book")?, rusqlite::named_params! { ":id": id },
                                       |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(e)?,
            None => None,
        };
        let own = match stored { Some((was, _)) => crate::cases::of_year_case(conn, was)?, None => None };
        let case_id = match (stored, arch) {
            // Правка в своём деле без смены года — дело года прежнее (запись
            // импорта живёт в деле своих реквизитов, хоть год и другой).
            (Some((was, y)), a) if y == year && (a.is_none() || a == own) => was,
            (Some((was, _)), None) => match own {
                Some(o) => crate::cases::year_case(conn, o, year)?,
                None => was,
            },
            (_, Some(a)) => crate::cases::year_case(conn, a, year)?,
            (None, None) => return Err("не выбрано дело — выберите его над формой".into()),
        };
        let parish: String = conn
            .query_row(&statement("case_parish_key")?, rusqlite::named_params! { ":id": case_id },
                       |r| r.get::<_, Option<String>>(0))
            .optional().map_err(e)?.flatten().unwrap_or_default();
        let saved = save_entry_in_case(conn, entry, &parish, Some(case_id))?;
        if let Some((was, _)) = stored.filter(|(was, _)| *was != case_id) {
            conn.execute(&statement("case_drop_if_empty")?, rusqlite::named_params! { ":id": was }).map_err(e)?;
        }
        crate::cases::refresh_titles(conn)?;
        Ok(saved)
    };
    match run() {
        Ok(saved) => {
            conn.execute_batch("COMMIT").map_err(e)?;
            Ok(saved)
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(err)
        }
    }
}

pub fn save_entry(conn: &Connection, entry: &EntryInput) -> Result<Saved, String> {
    let parish: String = conn
        .query_row(&statement("case_parish_key")?, rusqlite::named_params! { ":id": entry.case_id },
                   |r| r.get::<_, Option<String>>(0))
        .optional()
        .map_err(|e| e.to_string())?
        .flatten()
        .unwrap_or_default();

    conn.execute_batch("BEGIN").map_err(|e| e.to_string())?;
    match save_entry_in_tx(conn, entry, &parish) {
        Ok(saved) => {
            conn.execute_batch("COMMIT").map_err(|e| e.to_string())?;
            Ok(saved)
        }
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(e)
        }
    }
}

/// Само сохранение — без своей транзакции: импорт из Excel кладёт тысячи
/// записей одной общей (спека 2026-10-02, п. 4.5). `parish` — ключ прихода
/// для частот подсказок.
pub fn save_entry_in_tx(conn: &Connection, entry: &EntryInput, parish: &str) -> Result<Saved, String> {
    save_entry_in_case(conn, entry, parish, None)
}

/// То же, но дело может назначить вызывающий (`forced`) — сохранение из окна
/// по текущим реквизитам (`save_entry_window`, задача 16). Импорт, слияние и
/// замена зовут без него — их правило «дело года» не меняется.
fn save_entry_in_case(conn: &Connection, entry: &EntryInput, parish: &str, forced: Option<i64>) -> Result<Saved, String> {
    // Младенец без отца — с фамилией матери, при любом сохранении: форма,
    // правка, слияние, импорт, замена (Роман 30.11.2026, Бэклог р. 3 п. 58).
    let with_surname;
    let entry = match with_mother_surname(entry) {
        Some(e) => { with_surname = e; &with_surname }
        None => entry,
    };
    {
        // Запись привязывается к делу своего года книги (год обряда, у браков
        // — год венчания), а не к тому, что прислала форма: дело — на год.
        let mut fallback: Option<Option<i64>> = None;
        // Правка записи без смены года — дело прежнее: импорт кладёт запись в
        // дело её реквизитов, и декабрьская запись живёт в книге следующего
        // года (Роман 26.10.2026: «одни и те же архивные реквизиты… = одно
        // цельное дело»). Правка не должна уводить её в дело года.
        let year_now = entry.rite_year.or(entry.event_year);
        let stored: Option<(i64, Option<i64>)> = match entry.id {
            Some(id) => conn.query_row(&statement("entry_place_in_book")?, rusqlite::named_params! { ":id": id },
                                       |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(|e| e.to_string())?,
            None => None,
        };
        let (case_id, new_case_year) = match year_now {
            _ if forced.is_some() => (forced.unwrap_or(entry.case_id), None),
            Some(year) if stored.is_some_and(|(_, y)| y == Some(year)) => (stored.map(|s| s.0).unwrap_or(entry.case_id), None),
            Some(year) => {
                let (id, created) = case_for_year(conn, year)?;
                (id, created.then_some(year))
            }
            // Записи без года дело назначает форма; если его уже убрали
            // («Убрать дело этого года»), берём первое дело прихода — иначе
            // сохранение упало бы на внешнем ключе. Не молча: `fallback`.
            None => {
                let found: Option<(i64, Option<i64>)> = conn
                    .query_row(&statement("case_or_first")?, rusqlite::named_params! { ":id": entry.case_id },
                               |r| Ok((r.get(0)?, r.get(1)?)))
                    .optional().map_err(|e| e.to_string())?;
                if let Some((id, year)) = found {
                    if id != entry.case_id {
                        fallback = Some(year);
                    }
                }
                (found.map(|f| f.0).unwrap_or(entry.case_id), None)
            }
        };
        // Путь внутри папки дела: путь к самой папке у каждого компьютера
        // свой. С 01.12.2026 (схема 15) — и с вложенной папкой
        // («Рождения/0012.jpg»); что-то другое (полный путь) — только имя файла.
        let keep_scan = entry.scan_file.is_none();
        let scan_file = entry.scan_file.as_ref().and_then(|f| f.as_deref()).map(str::trim).filter(|f| !f.is_empty())
            .map(|f| if crate::scans::sheet_file(std::path::Path::new(""), f).is_ok() { f.to_string() }
                     else { f.rsplit(['/', '\\']).next().unwrap_or(f).to_string() });
        // Правка: вклад прежних людей записи в память подсказок снимается до
        // правки записи — она может перейти в дело другого года, а частота
        // снимается с прежнего (ревьюер 20.10.2026). Новые прибавляются ниже.
        // Пометки написания из книги до правки — по ИОФ (п. 115): стёрли в
        // этой записи — память забывает, иначе прежняя остаётся.
        let old_docs: Vec<String> = match entry.id {
            Some(id) => {
                let mut stmt = conn.prepare(&statement("mention_notes_before_edit")?).map_err(|e| e.to_string())?;
                let rows = stmt.query_map(rusqlite::named_params! { ":entry_id": id },
                                          |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))
                    .map_err(|e| e.to_string())?;
                let mut out = Vec::new();
                for row in rows {
                    let (iof, note) = row.map_err(|e| e.to_string())?;
                    if doc_notes(note.as_deref().unwrap_or("")).is_some() { out.push(iof); }
                }
                out
            }
            None => Vec::new(),
        };
        let forgotten = match entry.id { Some(id) => forget_entry(conn, id, parish)?, None => Vec::new() };
        let burial_place = entry.burial_place.as_deref().map(str::trim).filter(|v| !v.is_empty());
        let entry_id = match entry.id {
            Some(id) => {
                conn.execute(&statement("entry_update")?, rusqlite::named_params! {
                    ":id": id, ":case_id": case_id, ":page": entry.page, ":no_male": entry.no_male,
                    ":no_female": entry.no_female, ":event_day": entry.event_day,
                    ":event_month": entry.event_month, ":event_year": entry.event_year,
                    ":rite_day": entry.rite_day, ":rite_month": entry.rite_month,
                    ":rite_year": entry.rite_year, ":note": entry.note,
                    ":uncertain": entry.uncertain, ":scan_file": scan_file, ":keep_scan": keep_scan,
                    ":burial_place": burial_place,
                }).map_err(|e| e.to_string())?;
                id
            }
            None => {
                conn.execute(&statement("entry_insert")?, rusqlite::named_params! {
                    ":case_id": case_id, ":section": entry.section, ":page": entry.page,
                    ":no_male": entry.no_male, ":no_female": entry.no_female,
                    ":event_day": entry.event_day, ":event_month": entry.event_month,
                    ":event_year": entry.event_year, ":rite_day": entry.rite_day,
                    ":rite_month": entry.rite_month, ":rite_year": entry.rite_year,
                    ":note": entry.note, ":uncertain": entry.uncertain,
                    ":created_by": Option::<String>::None, ":scan_file": scan_file, ":burial_place": burial_place,
                }).map_err(|e| e.to_string())?;
                conn.last_insert_rowid()
            }
        };

        conn.execute(&statement("mentions_clear")?,
                     rusqlite::named_params! { ":entry_id": entry_id })
            .map_err(|e| e.to_string())?;

        if let Some(v) = burial_place {
            remember(conn, "burial_place", v, case_id, parish)?;
        }

        // НП родственникам жениха и невесты — фоном, по жениху и невесте (Роман
        // 16.10.2026, ответ 8: «чтобы в выгрузки Familio и Excel эти люди
        // попадали с заполненным НП»). Только пустой НП; на форме ничего.
        let place_of = |role: &str| entry.persons.iter().find(|p| p.role_code == role)
            .and_then(|p| p.place.as_deref()).map(str::trim).filter(|p| !p.is_empty()).map(str::to_string);
        let (groom_place, bride_place) = (place_of("groom"), place_of("bride"));
        for person in &entry.persons {
            let side = if person.role_code.starts_with("groom_relative") || person.role_code.starts_with("groom_parent") { &groom_place }
                       else if person.role_code.starts_with("bride_relative") || person.role_code.starts_with("bride_parent") { &bride_place }
                       else { &None };
            // И родственник одним родством, без имени («отец» — у всех записей
            // Романа): в Excel его НП стоял пустым (долг п. 73, проверяющий 17.10).
            let named = [&person.first_name, &person.surname, &person.kinship].iter()
                .any(|v| v.as_deref().is_some_and(|v| !v.trim().is_empty()));
            let filled;
            let person = if named && side.is_some() && person.place.as_deref().map_or(true, |p| p.trim().is_empty()) {
                filled = PersonInput { place: side.clone(), ..person.clone() };
                &filled
            } else {
                person
            };
            let place_id = match person.place.as_deref().map(str::trim) {
                Some(name) if !name.is_empty() => Some(place_id_for(conn, name)?),
                _ => None,
            };
            // В память персон, пар и частот идёт написание справочника, а не
            // набранное: Ctrl+Enter прямо из поля НП сохраняет «березовка
            // (нежитино)» как есть — поле привести его не успело, — и одна
            // персона получала в подсказке два написания пункта, а поиск жены
            // по НП мужа промахивался (ревьюер 09.10.2026). Сам пункт записи
            // от клавиши не зависел никогда — он ищется по ключу.
            let place_name = place_spelling(conn, person.place.as_deref())?;

            conn.execute(&statement("mention_insert")?, rusqlite::named_params! {
                ":entry_id": entry_id, ":role_code": person.role_code,
                ":sort_order": person.sort_order, ":surname": person.surname,
                ":first_name": person.first_name, ":patronymic": person.patronymic,
                ":surname_modern": person.surname_modern,
                ":first_name_modern": person.first_name_modern,
                ":patronymic_modern": person.patronymic_modern,
                ":maiden_surname": person.maiden_surname, ":gender": person.gender,
                ":rank": person.rank, ":confession": person.confession,
                ":place_id": place_id, ":note": person.note, ":uncertain": person.uncertain,
                ":birth_year_from": Option::<i64>::None, ":birth_year_to": Option::<i64>::None,
                ":age_years": person.age_years, ":marriage_order": person.marriage_order,
                ":kinship": person.kinship, ":kin_of": person.kin_of,
                ":age_months": person.age_months, ":age_weeks": person.age_weeks,
                ":age_days": person.age_days, ":age_text": person.age_text,
                ":death_cause": person.death_cause,
            }).map_err(|e| e.to_string())?;
            if let Some(v) = person.marriage_order.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
                remember(conn, "marriage_order", v, case_id, parish)?;
            }
            if let Some(v) = person.kinship.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
                remember(conn, "kinship", v, case_id, parish)?;
            }
            if let Some(v) = person.kin_of.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
                remember(conn, "kin_of", v, case_id, parish)?;
            }
            if let Some(v) = person.death_cause.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
                remember(conn, "death_cause", v, case_id, parish)?;
            }

            // Звание — в справочник и в статистику. Перечень выбирается
            // по полу: у женщин свой список, это разные перечни.
            if let Some(rank) = person.rank.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
                // У причта свой перечень — из него и подсказка ClergyBlock
                // (ревьюер #37: звания причта засоряли мужские).
                let kind = if is_clergy(&person.role_code) { "rank_clergy" }
                           else if person.gender.as_deref() == Some("Ж") { "rank_f" } else { "rank_m" };
                remember(conn, kind, rank, case_id, parish)?;
            }
            if let Some(place) = place_name.as_deref() {
                remember(conn, "place", place, case_id, parish)?;
            }
            // Вероисповедание — тоже в частоты: без них подсказка шла по
            // алфавиту (Роман 06.10.2026: самое частое первым «абсолютно во
            // всех полях»).
            if let Some(v) = person.confession.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
                remember(conn, "confession", v, case_id, parish)?;
            }
            // «***» (имя не указано) — не имя: в частоты и память персон не идёт.
            let nameless = person.first_name.as_deref().map(str::trim) == Some(NO_NAME);
            if let Some(name) = person.first_name.as_deref().map(str::trim).filter(|v| !v.is_empty() && !nameless && !v.contains('*')) {
                remember(conn, "first_name", name, case_id, parish)?;
            }
            // Фамилии прихода — для подсказки третьим словом ИОФ (Роман
            // 05.10.2026: «чтобы не плодить дубли вроде „Томилин“ и „Тамилин“»).
            // Причт не считаем: он повторяется в каждой записи, и фамилия
            // священника стояла бы первой на свою букву (ревьюер).
            // Обрывок со звёздочками («Яготи***») — не фамилия: в частоты не
            // идёт (Роман 20.10.2026). Форма сама превращает его в «***».
            if let Some(surname) = person.surname.as_deref().map(str::trim)
                .filter(|v| !v.is_empty() && !v.contains('*') && !is_clergy(&person.role_code))
            {
                remember(conn, "surname", surname, case_id, parish)?;
            }
            if let Some(patr) = person.patronymic.as_deref().map(str::trim).filter(|v| !v.is_empty() && !v.contains('*')) {
                remember(conn, "patronymic", patr, case_id, parish)?;
            }

            // Причт — в свою память, чтобы его можно было выбрать списком,
            // а не набирать заново в каждом деле.
            if is_clergy(&person.role_code) {
                let iof = person_iof(person);
                if !iof.is_empty() && !nameless {
                    conn.execute(&statement("clergy_remember")?, rusqlite::named_params! {
                        ":iof": iof, ":iof_norm": normalize(&iof), ":rank": person.rank,
                        ":name_surname": name_surname(person),
                    }).map_err(|e| e.to_string())?;
                }
            }

            // Персона целиком — вместе с населённым пунктом и званием.
            // Заказчик 17.08.2026: выбор персоны должен заполнять все три
            // поля разом, а не заставлять набирать каждое.
            // Умерший — нет: живым в следующих записях он не встретится, а в
            // подсказках отцов и восприемников мешал бы (ревьюер 27.09.2026).
            let iof = person_iof(person);
            // Обрывок со звёздочками («Даниил Филиппов ***») — не человек для
            // подсказки (ревьюер 20.10.2026).
            if !iof.is_empty() && person.role_code != "deceased" && !nameless && !iof.contains('*') {
                conn.execute(&statement("person_remember")?, rusqlite::named_params! {
                    ":iof": iof, ":iof_norm": normalize(&iof),
                    ":place": place_name, ":rank": person.rank, ":gender": person.gender,
                    ":name_surname": name_surname(person),
                    ":confession": person.confession.as_deref().map(str::trim).filter(|v| !v.is_empty()),
                    ":doc_note": doc_notes(person.note.as_deref().unwrap_or("")),
                    ":doc_clear": doc_notes(person.note.as_deref().unwrap_or("")).is_none() && (old_docs.contains(&iof) || person.doc_dropped),
                }).map_err(|e| e.to_string())?;
            }
        }

        // Кто чья жена: чтобы выбор отца заполнял мать.
        let father = entry.persons.iter().find(|p| p.role_code == "father");
        let mother = entry.persons.iter().find(|p| p.role_code == "mother");
        if let (Some(f), Some(m)) = (father, mother) {
            let husband = person_iof(f);
            let wife = person_iof(m);
            // Супруг без имени («***») в память пар не идёт: иначе выбор мужа
            // подставлял бы жену со звёздочками (ревьюер 05.10.2026).
            if !husband.is_empty() && !wife.is_empty() && !no_first_name(f) && !no_first_name(m) {
                // Та же жена, теперь с фамилией, — дополнить строку, не заводить вторую.
                let wife_place = place_spelling(conn, m.place.as_deref())?;
                conn.execute(&statement("spouse_extend")?, rusqlite::named_params! {
                    ":husband_norm": normalize(&husband), ":wife_iof": wife, ":wife_place": wife_place,
                }).map_err(|e| e.to_string())?;
                conn.execute(&statement("spouse_remember")?, rusqlite::named_params! {
                    ":husband_norm": normalize(&husband), ":wife_iof": wife,
                    ":wife_place": wife_place, ":wife_rank": m.rank,
                }).map_err(|e| e.to_string())?;
            }
        }
        // Венчание — тоже пара: в рождениях после него жена подставится
        // по мужу. Жить она будет у мужа — НП жениха; звание невесты
        // («дочь-девица») жене не годится — пусто, форма поставит своё.
        let groom = entry.persons.iter().find(|p| p.role_code == "groom");
        let bride = entry.persons.iter().find(|p| p.role_code == "bride");
        if let (Some(g), Some(b)) = (groom, bride) {
            let husband = person_iof(g);
            let wife = person_iof(b);
            if !husband.is_empty() && !wife.is_empty() && !no_first_name(g) && !no_first_name(b) {
                conn.execute(&statement("spouse_remember")?, rusqlite::named_params! {
                    ":husband_norm": normalize(&husband), ":wife_iof": wife,
                    ":wife_place": place_spelling(conn, g.place.as_deref())?, ":wife_rank": Option::<String>::None,
                }).map_err(|e| e.to_string())?;
            }
        }
        drop_orphan_lookups(conn, &forgotten)?;
        Ok(Saved { id: entry_id, case_id, new_case_year, year_other: None, fallback_case: fallback.is_some(),
                   fallback_year: fallback.flatten() })
    }
}

/// Имя персоны — системное «***» (в книге не указано).
fn no_first_name(p: &PersonInput) -> bool {
    p.first_name.as_deref().map(str::trim) == Some(NO_NAME)
}

/// Сохранён как имя и фамилия без отчества — отметка «ИФ» (Роман 15.10.2026).
/// Правило то же, что у записи на правке (`nameSurnameOf` в `PersonBlock.tsx`)
/// и у обновления старой памяти (`migrate.sql`).
pub fn name_surname(p: &PersonInput) -> bool {
    fn part(v: &Option<String>) -> Option<&str> {
        v.as_deref().map(str::trim).filter(|s| !s.is_empty())
    }
    part(&p.first_name).is_some() && part(&p.patronymic).is_none()
        // Девичья в скобках — не второе слово: «Кузина (Ветрова)» (п. 270).
        && part(&p.surname).is_some_and(|s| s.split('(').next().unwrap_or("").split_whitespace().count() == 1)
}

/// Собирает ИОФ из частей — в том порядке, в каком он записан в книге.
pub fn person_iof(p: &PersonInput) -> String {
    [&p.first_name, &p.patronymic, &p.surname]
        .iter()
        .filter_map(|v| v.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Название пункта так, как оно стоит в справочнике: набранное «березовка
/// (нежитино)» → «Берёзовка (Нежитино)». Пункта ещё нет или название пусто —
/// как набрано (без пробелов по краям) или ничего.
pub fn place_spelling(conn: &Connection, typed: Option<&str>) -> Result<Option<String>, String> {
    let Some(name) = typed.map(str::trim).filter(|v| !v.is_empty()) else { return Ok(None) };
    let known: Option<String> = conn
        .query_row(&statement("place_find")?, rusqlite::named_params! { ":name_norm": normalize(name) },
                   |r| r.get(1))
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(Some(known.unwrap_or_else(|| name.to_string())))
}

/// Находит населённый пункт по названию или заводит новый.
pub fn place_id_for(conn: &Connection, name: &str) -> Result<i64, String> {
    let norm = normalize(name);
    if let Some(id) = conn
        .query_row(&statement("place_find")?, rusqlite::named_params! { ":name_norm": norm },
                   |r| r.get::<_, i64>(0))
        .optional()
        .map_err(|e| e.to_string())?
    {
        return Ok(id);
    }
    conn.execute(&statement("place_insert")?,
                 rusqlite::named_params! { ":name": name, ":name_norm": norm })
        .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

/// Священнослужитель: место причта (`clergy1..3`) или исповедовавший в
/// «Смертях» (`confessor`, п. 113) — своё место в форме, а память и правила
/// те же, что у причта.
pub fn is_clergy(role: &str) -> bool {
    role.starts_with("clergy") || role == "confessor"
}

/// Обратное `remember`: частота значения минус один в трёх охватах.
fn unbump(conn: &Connection, kind: &str, value: &str, case_id: i64, parish: &str) -> Result<(), String> {
    for (scope, key) in [("case", case_id.to_string()), ("parish", parish.to_string()), ("global", String::new())] {
        conn.execute(&statement("usage_unbump")?, rusqlite::named_params! {
            ":kind": kind, ":scope": scope, ":scope_key": key, ":value": value,
        }).map_err(|e| e.to_string())?;
    }
    conn.execute(&statement("usage_drop_empty")?, rusqlite::named_params! { ":kind": kind, ":value": value })
        .map(|_| ()).map_err(|e| e.to_string())
}

/// Снять вклад людей записи в память подсказок — то же, что прибавляет
/// сохранение (имена, отчества, фамилии, память персон и причта), с теми же
/// условиями. Звания и прочие перечни не трогаются.
fn forget_entry(conn: &Connection, entry_id: i64, parish: &str) -> Result<Vec<(&'static str, String)>, String> {
    struct Old { role: String, first: Option<String>, patr: Option<String>, surname: Option<String>,
                 rank: Option<String>, place: Option<String>, case_id: i64, gender: Option<String>,
                 kinship: Option<String>, death_cause: Option<String>, marriage_order: Option<String>,
                 confession: Option<String>, kin_of: Option<String> }
    let old: Vec<Old> = {
        let mut stmt = conn.prepare(&statement("mentions_before_edit")?).map_err(|e| e.to_string())?;
        let rows = stmt.query_map(rusqlite::named_params! { ":entry_id": entry_id }, |r| Ok(Old {
            role: r.get(0)?, first: r.get(1)?, patr: r.get(2)?, surname: r.get(3)?, rank: r.get(4)?,
            place: r.get(5)?, case_id: r.get(6)?, gender: r.get(7)?, kinship: r.get(8)?, death_cause: r.get(9)?,
            marriage_order: r.get(10)?, confession: r.get(11)?, kin_of: r.get(12)?,
        })).map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())?
    };
    let old_iof = |o: &Old| [&o.first, &o.patr, &o.surname].iter()
        .filter_map(|v| v.as_deref().map(str::trim).filter(|s| !s.is_empty()))
        .collect::<Vec<_>>().join(" ");
    let clean = |v: &Option<String>| v.as_deref().map(str::trim).filter(|v| !v.is_empty() && !v.contains('*')).map(str::to_string);
    let mut names: Vec<(&'static str, String)> = Vec::new();
    // Где погребён (п. 113) — у самой записи, не у человека.
    let burial: Option<(Option<String>, i64)> = conn
        .query_row(&statement("burial_before_edit")?, rusqlite::named_params! { ":id": entry_id }, |r| Ok((r.get(0)?, r.get(1)?)))
        .optional().map_err(|e| e.to_string())?;
    if let Some((Some(place), case_id)) = burial.filter(|(p, _)| p.as_deref().is_some_and(|p| !p.trim().is_empty())) {
        let place = place.trim().to_string();
        unbump(conn, "burial_place", &place, case_id, parish)?;
        names.push(("burial_place", place));
    }
    for o in &old {
        let nameless = o.first.as_deref().map(str::trim) == Some(NO_NAME);
        let mut kinds: Vec<(&'static str, String)> = Vec::new();
        if let Some(v) = clean(&o.first).filter(|_| !nameless) { kinds.push(("first_name", v)); }
        if let Some(v) = clean(&o.surname).filter(|_| !is_clergy(&o.role)) { kinds.push(("surname", v)); }
        if let Some(v) = clean(&o.patr) { kinds.push(("patronymic", v)); }
        // Остальное — теми же правилами, что `save_entry_in_tx` прибавляет
        // (п. 150, аудит 15.11.2026: каждое пересохранение давало им +1).
        let filled = |v: &Option<String>| v.as_deref().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
        if let Some(v) = filled(&o.marriage_order) { kinds.push(("marriage_order", v)); }
        if let Some(v) = filled(&o.kinship) { kinds.push(("kinship", v)); }
        if let Some(v) = filled(&o.kin_of) { kinds.push(("kin_of", v)); }
        if let Some(v) = filled(&o.death_cause) { kinds.push(("death_cause", v)); }
        if let Some(v) = filled(&o.rank) {
            let kind = if is_clergy(&o.role) { "rank_clergy" }
                       else if o.gender.as_deref() == Some("Ж") { "rank_f" } else { "rank_m" };
            kinds.push((kind, rank_canonical(conn, kind, &v)?));
        }
        if let Some(v) = filled(&o.place) { kinds.push(("place", v)); }
        if let Some(v) = filled(&o.confession) { kinds.push(("confession", v)); }
        names.extend(kinds.iter().cloned());
        for (kind, value) in kinds {
            unbump(conn, kind, &value, o.case_id, parish)?;
        }
        let iof = old_iof(o);
        if iof.is_empty() || nameless {
            continue;
        }
        if is_clergy(&o.role) {
            conn.execute(&statement("clergy_unremember")?, rusqlite::named_params! { ":iof": iof, ":rank": o.rank })
                .map_err(|e| e.to_string())?;
            conn.execute(&statement("clergy_drop_empty")?, rusqlite::named_params! { ":iof": iof })
                .map_err(|e| e.to_string())?;
        }
        // Причт сохранение кладёт и в память персон (как любого живого
        // человека): снимать оттуда тоже, иначе каждое пересохранение
        // прибавляло ему единицу (п. 124, ревьюер 05.11.2026).
        if o.role != "deceased" && !iof.contains('*') {
            conn.execute(&statement("person_unremember")?, rusqlite::named_params! {
                ":iof": iof, ":place": o.place, ":rank": o.rank,
            }).map_err(|e| e.to_string())?;
            conn.execute(&statement("person_drop_empty")?, rusqlite::named_params! { ":iof": iof })
                .map_err(|e| e.to_string())?;
        }
    }
    // Пары «муж — жена» (отец — мать, жених — невеста): так же, как их
    // запоминает сохранение.
    for (h, w) in [("father", "mother"), ("groom", "bride")] {
        let (Some(h), Some(w)) = (old.iter().find(|o| o.role == h), old.iter().find(|o| o.role == w)) else { continue };
        // Как `no_first_name` при сохранении: не в счёт только «***».
        let named = |o: &Old| o.first.as_deref().map(str::trim) != Some(NO_NAME);
        let (husband, wife) = (old_iof(h), old_iof(w));
        if husband.is_empty() || wife.is_empty() || !named(h) || !named(w) {
            continue;
        }
        let pair = rusqlite::named_params! { ":husband_norm": normalize(&husband), ":wife_iof": wife };
        conn.execute(&statement("spouse_unremember")?, pair).map_err(|e| e.to_string())?;
        conn.execute(&statement("spouse_drop_empty")?, pair).map_err(|e| e.to_string())?;
    }
    Ok(names)
}

/// Удалить запись (Роман 11.11.2026: «критически нужна» — разбирать
/// конфликты слияния и свои ошибки). Одной транзакцией: вклад людей записи
/// в память подсказок снимается, как при правке (`forget_entry`); перечни
/// чистятся от значений, которых больше нигде нет; упоминания уходят
/// каскадом. Память слияния не теряется: номер записи в `merge_origin`
/// обнуляется — следующее слияние покажет «у вас удалено, у помощника есть»,
/// а не вернёт запись молча; номер, который SQLite может отдать новой записи,
/// туда не попадёт. Строки списка на сверку об этой записи — в сделанные.
/// Возвращает раздел удалённой записи.
pub fn delete_entry(conn: &Connection, entry_id: i64) -> Result<i64, String> {
    let e = |e: rusqlite::Error| e.to_string();
    let (section, case_id): (i64, i64) = conn
        .query_row(&statement("entry_place_in_book")?, rusqlite::named_params! { ":id": entry_id },
                   |r| Ok((r.get(2)?, r.get(0)?)))
        .optional().map_err(e)?
        .ok_or("этой записи уже нет — список перечитан")?;
    let parish: String = conn
        .query_row(&statement("case_parish_key")?, rusqlite::named_params! { ":id": case_id }, |r| r.get::<_, Option<String>>(0))
        .optional().map_err(e)?.flatten().unwrap_or_default();
    let tx = conn.unchecked_transaction().map_err(e)?;
    let forgotten = forget_entry(&tx, entry_id, &parish)?;
    tx.execute(&statement("entry_delete")?, rusqlite::named_params! { ":id": entry_id }).map_err(e)?;
    tx.execute(&statement("entry_delete_origin")?, rusqlite::named_params! { ":id": entry_id }).map_err(e)?;
    tx.execute(&statement("entry_delete_review")?, rusqlite::named_params! { ":id": entry_id }).map_err(e)?;
    drop_orphan_lookups(&tx, &forgotten)?;
    // Опустевший год уходит из дела и из названия (Олег 03.12.2026, Бэклог
    // р. 3 п. 75: удалил единственную запись 1861 года — название осталось
    // «1860–1861»).
    tx.execute(&statement("case_drop_if_empty")?, rusqlite::named_params! { ":id": case_id }).map_err(e)?;
    crate::cases::refresh_titles(&tx)?;
    tx.commit().map_err(e)?;
    Ok(section)
}

/// Значения, которые правка убрала из записи и которых больше нет нигде, —
/// из перечней, пополненных набором (после сохранения новых людей).
fn drop_orphan_lookups(conn: &Connection, values: &[(&str, String)]) -> Result<(), String> {
    for (kind, value) in values {
        conn.execute(&statement("lookup_drop_orphan")?, rusqlite::named_params! { ":kind": kind, ":value": value })
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Звание так, как его считают частоты: прежнее современное написание из
/// перечня, если оно есть («крестьянинъ» → «крестьянин»), иначе как набрано.
fn rank_canonical(conn: &Connection, kind: &str, value: &str) -> Result<String, String> {
    let known: Option<String> = conn
        .query_row(&statement("lookup_by_norm")?,
                   rusqlite::named_params! { ":kind": kind, ":value_norm": normalize_words(value) }, |r| r.get(0))
        .optional().map_err(|e| e.to_string())?;
    Ok(known.unwrap_or_else(|| value.to_string()))
}

/// Запоминает введённое значение: пополняет справочник и наращивает частоту
/// в трёх охватах — дело, приход, вся база. Именно в таком порядке потом
/// выдаются подсказки.
pub fn remember(conn: &Connection, kind: &str, value: &str, case_id: i64, parish: &str)
    -> Result<(), String>
{
    // Звание в старой орфографии, которое в перечне уже есть по-современному,
    // перечень не пополняет и частоту наращивает прежнему («крестьянинъ» →
    // «крестьянин»). В записи остаётся как набрано.
    let canonical = if kind.starts_with("rank") { rank_canonical(conn, kind, value)? } else { value.to_string() };
    let value = canonical.as_str();
    let norm = normalize(value);
    conn.execute(&statement("lookup_extend")?, rusqlite::named_params! {
        ":kind": kind, ":value": value, ":value_norm": norm,
    }).map_err(|e| e.to_string())?;

    let bump = statement("usage_bump")?;
    for (scope, key) in [("case", case_id.to_string()), ("parish", parish.to_string()),
                         ("global", String::new())] {
        conn.execute(&bump, rusqlite::named_params! {
            ":kind": kind, ":scope": scope, ":scope_key": key,
            ":value": value, ":value_norm": norm,
        }).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn person_mask_patterns() {
        assert_eq!(person_mask("*** Иванов Кулаев"), Some(("%".into(), "иванов кулаев%".into())));
        assert_eq!(person_mask("нрзб Кулаев"), Some(("%".into(), "кулаев%".into())));
        assert_eq!(person_mask("Ф*** Иванов"), Some(("ф%".into(), "иванов%".into())));
        assert_eq!(person_mask("*ван Кулаев"), Some(("%ван".into(), "кулаев%".into())));
        assert_eq!(person_mask("Ф*д*р Ив"), Some(("ф%д%р".into(), "ив%".into())));
        assert_eq!(person_mask("*** К"), None, "меньше двух букв после маски");
        assert_eq!(person_mask("***"), None);
        assert_eq!(person_mask("Иван Кулаев"), None, "не маска");
        assert_eq!(person_mask("*** 100%_"), None, "без букв");
        assert_eq!(person_mask("*** Ку_л%"), Some(("%".into(), "ку\\_л\\%%".into())));
    }

    use super::*;
    use std::path::Path;

    #[test]
    fn place_by_surname_counts_both_forms() {
        // Задача 6: «Шишкины» чаще в Шишкино — мужчины и женщины вместе;
        // «Иван Петров» (отчество) фамилией не считается.
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест НП по фамилии пропущен");
            return;
        }
        let dir = std::env::temp_dir().join(format!("genmetric-np-surname-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("p.sqlite");
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("
            INSERT INTO person_index (iof, iof_norm, place, uses) VALUES
              ('Иван Петров Шишкин', 'иван петров шишкин', 'Шишкино', 2),
              ('Анна Иванова Шишкина', 'анна иванова шишкина', 'Шишкино', 2),
              ('Петр Ильин Шишкинъ', 'петр ильин шишкинъ', 'Бухарино', 3),
              ('Иван Шишкин', 'иван шишкин', 'Лубяны', 9),
              ('Мария Шишкина', 'мария шишкина', 'Лубяны', 9);
            INSERT INTO person_index (iof, iof_norm, place, uses, name_surname) VALUES
              ('Ольга Попова', 'ольга попова', 'Жары', 1, 1);
            INSERT INTO person_index (iof, iof_norm, place, uses) VALUES
              ('Семен Иванов Толстой', 'семен иванов толстой', 'Горелое', 1);
        ").unwrap();
        let at = |s: &str| place_by_surname(&conn, s).unwrap();
        assert_eq!(at("Шишкин").as_deref(), Some("Шишкино"), "мужская и женская формы вместе: 4 против 3");
        assert_eq!(at("Шишкина").as_deref(), Some("Шишкино"));
        assert_eq!(at("Шишкинъ").as_deref(), Some("Шишкино"));
        assert_eq!(at("Попов").as_deref(), Some("Жары"), "«ИФ» — два слова, фамилия");
        assert_eq!(at("Толстая").as_deref(), Some("Горелое"), "-ая ↔ -ой");
        assert_eq!(at("Петров"), None, "отчество в старой форме — не фамилия");
        assert_eq!(at("Неизвестнов"), None);
        assert_eq!(at(""), None);
        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fathers_by_patronymic_forms() {
        // Бэклог р. 2 п. 2: «Васильевъ» и «Иванова» (отец «Иоанн»).
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест отчества младенца пропущен");
            return;
        }
        let conn = Connection::open_with_flags(&seed, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let has = |typed: &str, name: &str| fathers_by_patronymic(&conn, typed).unwrap().contains(&normalize(name));
        assert!(has("Васильев", "Василий"));
        assert!(has("Васильевъ", "Василий"), "конечный «ъ» не мешает");
        assert!(has("Иванова", "Иван"));
        assert!(has("Иванова", "Иоанн"), "вариант имени по словарю");
        assert!(has("Иоаннова", "Иван"), "и обратно");
        assert!(!has("Иванова", "Василий"));
        // Бэклог р. 3 п. 43: «Ан» — не отец Никита (Никита ≠ Аникита у Романа).
        assert!(!has("Ан", "Никита"), "«Ан» не даёт Никиту");
        assert!(has("Ан", "Андрей"));
        assert!(fathers_by_patronymic(&conn, "  ").unwrap().is_empty());
    }

    #[test]
    fn rank_by_years() {
        // Задача 12: звание по годам формы, без записей рядом — по приходу.
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест звания по годам пропущен");
            return;
        }
        let dir = std::env::temp_dir().join(format!("genmetric-rank-years-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("p.sqlite");
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let mut sql = String::from("INSERT INTO mk_case (id, year) VALUES (1, 1858), (2, 1914);");
        // 1858: два однодворца; 1914: пять крестьян — по приходу крестьяне чаще.
        let mut id = 0;
        for (case, rank, n) in [(1, "однодворец", 2), (2, "крестьянин", 5)] {
            for _ in 0..n {
                id += 1;
                sql += &format!("INSERT INTO entry (id, case_id, section) VALUES ({id}, {case}, 1);
                    INSERT INTO person_mention (entry_id, role_code, sort_order, gender, rank) VALUES ({id}, 'father', 1, 'М', '{rank}');");
            }
        }
        conn.execute_batch(&sql).unwrap();
        let rank = |year| default_rank(&conn, "father", Some("М"), year).unwrap();
        assert_eq!(rank(Some(1858)).as_deref(), Some("однодворец"), "год формы");
        assert_eq!(rank(Some(1859)).as_deref(), Some("однодворец"), "± 1 год");
        assert_eq!(rank(Some(1915)).as_deref(), Some("крестьянин"));
        assert_eq!(rank(Some(1890)).as_deref(), Some("крестьянин"), "рядом записей нет — по приходу");
        assert_eq!(rank(None).as_deref(), Some("крестьянин"), "без года — по приходу");
        let rows = vec!["крестьянин", "мещанин", "однодворецъ"];
        assert_eq!(rank_years_first(&conn, "rank_m", 1858, rows.clone(), |r| r).unwrap(),
                   ["однодворецъ", "крестьянин", "мещанин"], "в 1858 — однодворец первым (и в старой орфографии)");
        assert_eq!(rank_years_first(&conn, "rank_m", 1914, rows.clone(), |r| r).unwrap(), rows);
        assert_eq!(rank_years_first(&conn, "rank_f", 1858, rows.clone(), |r| r).unwrap(), rows, "женщин в 1858 нет");
        assert_eq!(rank_years_first(&conn, "rank_clergy", 1858, rows.clone(), |r| r).unwrap(), rows);
        // «Каким браком» — закрытый перечень: порядок перечня, не частоты (п. 64).
        let by_freq = vec!["Вторым браком", "Иное", "Третьим браком", "Первым браком"];
        assert_eq!(closed_list_order(&conn, "marriage_order", by_freq, |r| r).unwrap(),
                   ["Первым браком", "Вторым браком", "Третьим браком", "Иное"], "первым, вторым, третьим; чужое — ниже");
        assert_eq!(closed_list_order(&conn, "rank_m", rows.clone(), |r| r).unwrap(), rows, "открытый перечень — как был");
        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Задача 5 (Роман 25.11.2026): жёны отца для строк подсказки — разные
    /// жёны раздельно, одна жена в разных написаниях — одна, с фамилией; жена
    /// чужого пункта не попадает; больше трёх — три. Имена выдуманы.
    #[test]
    fn wives_of_collapses_spellings() {
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест жён отца пропущен");
            return;
        }
        let path = std::env::temp_dir().join(format!("genmetric-wives-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let add = |husband: &str, wife: &str, place: Option<&str>, at: &str| {
            conn.execute("INSERT INTO spouse_index (husband_norm, wife_iof, wife_place, wife_rank, uses, last_used_at)
                          VALUES (?1, ?2, ?3, 'законная жена его', 1, ?4)",
                         rusqlite::params![normalize(husband), wife, place, at]).unwrap();
        };
        let names = |w: Vec<Wife>| w.into_iter().map(|w| w.iof).collect::<Vec<_>>();

        // Два тёзки одного пункта: последняя набранная — первой.
        add("Иван Петров Пробов", "Анна Сидорова Пробова", Some("Тестово"), "2026-01-01");
        add("Иван Петров Пробов", "Евдокия Иванова Пробова", Some("Тестово"), "2026-01-02");
        // Жена тёзки из другой деревни — не наша.
        add("Иван Петров Пробов", "Ольга Ильина Пробова", Some("Другое"), "2026-01-03");
        // Первая — она же без фамилии и в старом написании имени.
        add("Иван Петров Пробов", "Анна Сидорова", Some("Тестово"), "2026-01-04");
        assert_eq!(names(wives_of(&conn, &["Иван Петров Пробов"], Some("Тестово")).unwrap()),
                   ["Анна Сидорова Пробова", "Евдокия Иванова Пробова"],
                   "написание без фамилии — та же жена, берётся с фамилией");

        // «Марья» и «Мария» — одно имя.
        add("Петр Иванов Опытов", "Марья Ильина Опытова", Some("Тестово"), "2026-01-01");
        add("Петр Иванов Опытов", "Мария Ильина Опытова", Some("Тестово"), "2026-01-02");
        let one = wives_of(&conn, &["Петр Иванов Опытов"], Some("Тестово")).unwrap();
        assert_eq!(one.len(), 1, "старое и новое написание имени — одна жена: {one:?}");

        // Венчание — с девичьей, рождение — с мужниной: одна жена (24.12.2026,
        // п. 224), в любом порядке; рядом вторая жена — остаётся.
        add("Климент Ильин Опытов", "Феодора Иванова Девичья", Some("Тестово"), "2026-01-03");
        add("Климент Ильин Опытов", "Анна Петрова Опытова", Some("Тестово"), "2026-01-02");
        add("Климент Ильин Опытов", "Феодора Иванова Опытова", Some("Тестово"), "2026-01-01");
        assert_eq!(names(wives_of(&conn, &["Климент Ильин Опытов"], Some("Тестово")).unwrap()),
                   ["Феодора Иванова Опытова", "Анна Петрова Опытова"], "девичья и мужнина — одна жена, с фамилией мужа");
        // Мужнина новее девичьей; сведённая пара не занимает место третьей жены.
        for (w, at) in [("Феодора Иванова Опытова", "05"), ("Феодора Иванова Девичья", "04"),
                        ("Анна Петрова Опытова", "03"), ("Ольга Петрова Опытова", "02")] {
            add("Карп Ильин Опытов", w, Some("Тестово"), &format!("2026-01-{at}"));
        }
        assert_eq!(names(wives_of(&conn, &["Карп Ильин Опытов"], Some("Тестово")).unwrap()),
                   ["Феодора Иванова Опытова", "Анна Петрова Опытова", "Ольга Петрова Опытова"]);
        // Две разные девичьи — жёны тёзок: не сводим.
        add("Фока Ильин Опытов", "Анна Иванова Девичья", Some("Тестово"), "2026-01-01");
        add("Фока Ильин Опытов", "Анна Иванова Другая", Some("Тестово"), "2026-01-02");
        assert_eq!(wives_of(&conn, &["Фока Ильин Опытов"], Some("Тестово")).unwrap().len(), 2);
        add("Фока Ильин Опытов", "Анна Иванова Опытова", Some("Тестово"), "2026-01-03");
        assert_eq!(wives_of(&conn, &["Фока Ильин Опытов"], Some("Тестово")).unwrap().len(), 3);

        // Больше трёх — три.
        for (i, w) in ["Анна", "Евдокия", "Ольга", "Татьяна"].iter().enumerate() {
            add("Семен Ильин Многов", &format!("{w} Петрова Многова"), Some("Тестово"), &format!("2026-01-0{}", i + 1));
        }
        assert_eq!(wives_of(&conn, &["Семен Ильин Многов"], Some("Тестово")).unwrap().len(), WIVES_SHOWN);

        // Муж в другом написании отчества — свой ключ в памяти пар; строка
        // подсказки одна, жёны — обоих написаний (ревьюер 25.11.2026).
        add("Иван Петрович Пробов", "Татьяна Ильина Пробова", Some("Тестово"), "2026-01-05");
        assert_eq!(names(wives_of(&conn, &["Иван Петров Пробов", "Иван Петрович Пробов"], Some("Тестово")).unwrap()),
                   ["Татьяна Ильина Пробова", "Анна Сидорова Пробова", "Евдокия Иванова Пробова"],
                   "жёны всех написаний мужа, последняя набранная — первой");

        // НП мужа неизвестен, жёны из разных пунктов — никого (как spouse_lookup).
        assert!(wives_of(&conn, &["Иван Петров Пробов"], None).unwrap().is_empty());
        // То же, когда пункты разные у разных написаний мужа.
        add("Илья Петров Сводов", "Анна Петрова Сводова", Some("Тестово"), "2026-01-01");
        add("Илья Петрович Сводов", "Ольга Петрова Сводова", Some("Другое"), "2026-01-02");
        assert!(wives_of(&conn, &["Илья Петров Сводов"], None).unwrap().len() <= 1);
        assert!(wives_of(&conn, &["Илья Петров Сводов", "Илья Петрович Сводов"], None).unwrap().is_empty(),
                "жёны из разных пунктов у разных написаний — никого");
        drop(conn);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn infant_gets_mother_surname() {
        // Роман 30.11.2026 (Бэклог р. 3 п. 58): младенец без отца — с фамилией
        // матери при сохранении и в уже набранных записях. Имена выдуманы.
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест фамилии матери пропущен");
            return;
        }
        let path = std::env::temp_dir().join(format!("genmetric-mother-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("INSERT OR IGNORE INTO mk_case (id, year) VALUES (1, 1897);").unwrap();
        let p = |role: &str, first: &str, patr: &str, surname: &str, sex: &str, kin: Option<&str>| PersonInput { doc_dropped: false,
            role_code: role.into(), sort_order: if role == "deceased" { 10 } else { 40 },
            surname: Some(surname.into()).filter(|s: &String| !s.is_empty()), first_name: Some(first.into()),
            patronymic: Some(patr.into()).filter(|s: &String| !s.is_empty()), surname_modern: None, first_name_modern: None,
            patronymic_modern: None, maiden_surname: None, gender: Some(sex.into()), rank: None, confession: None,
            place: None, note: None, uncertain: None, age_years: None, marriage_order: None, kinship: kin.map(Into::into),
            kin_of: None, age_months: None, age_weeks: None, age_days: None, age_text: None, death_cause: None,
        };
        let death = |no: i64, persons: Vec<PersonInput>| EntryInput {
            id: None, case_id: 1, section: 3, page: None, no_male: Some(no), no_female: None,
            event_day: None, event_month: None, event_year: Some(1897), rite_day: None, rite_month: None,
            rite_year: Some(1897), note: None, uncertain: None, burial_place: None, scan_file: None, persons,
        };
        let dead_surname = |id: i64| -> Option<String> {
            conn.query_row("SELECT surname FROM person_mention WHERE entry_id = ?1 AND role_code = 'deceased'", [id], |r| r.get(0)).unwrap()
        };
        let son = save_entry(&conn, &death(1, vec![p("deceased", "Федор", "", "", "М", None),
                                                   p("deceased_relative", "Анна", "Петрова", "Пробова (Тестова)", "Ж", Some("мать"))])).unwrap().id;
        assert_eq!(dead_surname(son).as_deref(), Some("Пробов"), "сыну — мужская форма, без девичьей");
        let girl = save_entry(&conn, &death(2, vec![p("deceased", "Мария", "", "", "Ж", None),
                                                    p("deceased_relative", "Анна", "Петрова", "Пробова", "Ж", Some("мать"))])).unwrap().id;
        assert_eq!(dead_surname(girl).as_deref(), Some("Пробова"));
        for (mother, son) in [("Королёва", "Королёв"), ("Иванова-Петрова", "Иванов-Петров"), ("Белая", "Белая"),
                              ("Сова", "Сова"), ("Тестовская", "Тестовский"), ("Ильина", "Ильин"), ("Шевченко", "Шевченко")] {
            assert_eq!(masculine_surname(mother), son, "{mother}");
        }
        let modern: Option<String> = conn.query_row("SELECT surname_modern FROM person_mention WHERE entry_id = ?1 AND role_code = 'deceased'",
                                                    [son], |r| r.get(0)).unwrap();
        assert_eq!(modern, None, "современную фамилию не пишем");
        let adult = save_entry(&conn, &death(3, vec![p("deceased", "Мария", "Ивановна", "", "Ж", None),
                                                     p("deceased_relative", "Анна", "Петрова", "Пробова", "Ж", Some("мать"))])).unwrap().id;
        assert_eq!(dead_surname(adult), None, "с отчеством — не трогаем");
        let with_father = save_entry(&conn, &death(4, vec![p("deceased", "Илья", "", "", "М", None),
                                                           p("deceased_relative", "Петр", "Иванов", "", "М", Some("отец")),
                                                           p("deceased_relative", "Анна", "Петрова", "Пробова", "Ж", Some("мать"))])).unwrap().id;
        assert_eq!(dead_surname(with_father), None, "отец записан — фамилия не по матери");
        // Набранное раньше (фамилии нет) — дописывается и без копии в тесте.
        conn.execute("UPDATE person_mention SET surname = NULL, surname_modern = NULL WHERE entry_id = ?1 AND role_code = 'deceased'", [son]).unwrap();
        assert_eq!(mother_surname_pending(&conn).unwrap(), vec![son]);
        assert_eq!(mother_surnames_fill(&conn, &[son]).unwrap(), 1);
        assert_eq!(dead_surname(son).as_deref(), Some("Пробов"));
        assert!(mother_surname_pending(&conn).unwrap().is_empty(), "второй раз — нечего");

        // Рождения (Роман 07.12.2026, п. 93): незаконнорожденный — отца нет.
        let birth = |male: Option<i64>, female: Option<i64>, persons: Vec<PersonInput>| EntryInput {
            id: None, case_id: 1, section: 1, page: None, no_male: male, no_female: female,
            event_day: None, event_month: None, event_year: Some(1897), rite_day: None, rite_month: None,
            rite_year: Some(1897), note: None, uncertain: None, burial_place: None, scan_file: None, persons,
        };
        let child_surname = |id: i64| -> Option<String> {
            conn.query_row("SELECT surname FROM person_mention WHERE entry_id = ?1 AND role_code = 'child'", [id], |r| r.get(0)).unwrap()
        };
        let girl = save_entry(&conn, &birth(None, Some(1), vec![p("child", "Христина", "", "", "Ж", None),
                                                               p("mother", "Домника", "Ефимова", "Пробова", "Ж", None)])).unwrap().id;
        assert_eq!(child_surname(girl).as_deref(), Some("Пробова"), "дочери без отца — фамилия матери");
        let boy = save_entry(&conn, &birth(Some(1), None, vec![p("child", "Евдоким", "", "", "М", None),
                                                              p("mother", "Домника", "Ефимова", "Пробова", "Ж", None)])).unwrap().id;
        assert_eq!(child_surname(boy).as_deref(), Some("Пробов"), "сыну — мужская форма");
        let mut no_sex = p("child", "Савва", "", "", "М", None);
        no_sex.gender = None;
        let by_col = save_entry(&conn, &birth(Some(2), None, vec![no_sex, p("mother", "Анна", "Петрова", "Пробова", "Ж", None)])).unwrap().id;
        assert_eq!(child_surname(by_col).as_deref(), Some("Пробов"), "пола нет — по колонке номера");
        let fathered = save_entry(&conn, &birth(Some(3), None, vec![p("child", "Илья", "", "", "М", None),
                                                                   p("father", "Петр", "Иванов", "Тестов", "М", None),
                                                                   p("mother", "Анна", "Петрова", "Тестова", "Ж", None)])).unwrap().id;
        assert_eq!(child_surname(fathered), None, "отец записан — фамилия ребёнку не пишется");
        conn.execute("UPDATE person_mention SET surname = NULL WHERE entry_id = ?1 AND role_code = 'child'", [girl]).unwrap();
        assert_eq!(mother_surname_pending(&conn).unwrap(), vec![girl], "набранное раньше рождение — к дописыванию");
        assert_eq!(mother_surnames_fill(&conn, &[girl]).unwrap(), 1);
        assert_eq!(child_surname(girl).as_deref(), Some("Пробова"));
        drop(conn);
        let _ = std::fs::remove_file(&path);
    }

    /// На копии настоящей базы: `GENMETRIC_MOTHER_DB=/копия cargo test -p
    /// genmetric-core mother_real -- --ignored --nocapture` — сколько младенцев
    /// получат фамилию матери. Базу меняет — только копию.
    #[test]
    #[ignore]
    fn mother_real() {
        let Some(path) = std::env::var_os("GENMETRIC_MOTHER_DB") else { return };
        let conn = Connection::open(path).unwrap();
        let ids = mother_surname_pending(&conn).unwrap();
        println!("к дописыванию: {}", ids.len());
        let before: i64 = conn.query_row("SELECT count(*) FROM person_mention", [], |r| r.get(0)).unwrap();
        assert_eq!(mother_surnames_fill(&conn, &ids).unwrap(), ids.len());
        let after: i64 = conn.query_row("SELECT count(*) FROM person_mention", [], |r| r.get(0)).unwrap();
        assert_eq!(before, after, "людей в записях столько же");
        assert!(mother_surname_pending(&conn).unwrap().is_empty());
        let mut stmt = conn.prepare("SELECT d.first_name, d.surname, r.surname FROM person_mention d JOIN person_mention r ON r.entry_id = d.entry_id AND r.kinship LIKE 'мать%' WHERE d.role_code = 'deceased' LIMIT 8").unwrap();
        for row in stmt.query_map([], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?))).unwrap() {
            println!("  {:?}", row.unwrap());
        }
    }

    #[test]
    fn merge_of_village_keeps_one_case() {
        // Бэклог р. 3 п. 44 (Олег 30.11.2026): объединили пункт «с.Талинка» в
        // «Талинка» — следующие записи года ложатся в то же дело, а не каждая в
        // своё; уже разведённые одинаковые дела сливаются при открытии.
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест дел после объединения пропущен");
            return;
        }
        let path = std::env::temp_dir().join(format!("genmetric-twins-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let reqs = Case {
            id: 0, archive: Some("ГА".into()), fond: Some("1".into()), opis: Some("5".into()), delo: Some("9".into()),
            church: Some("Преображенская".into()), village: Some("с.Талинка".into()), uyezd: None, guberniya: None,
            year: None, indexer: None,
        };
        set_current_reqs(&conn, &reqs).unwrap();
        conn.execute_batch("INSERT INTO place (id, name, name_norm, origin) VALUES (801, 'с.Талинка', 'с.талинка', 'user'), (802, 'Талинка', 'талинка', 'user');").unwrap();
        let entry = |no: i64| EntryInput {
            id: None, case_id: 0, section: 3, page: None, no_male: Some(no), no_female: None,
            event_day: Some(1), event_month: Some(2), event_year: Some(1800),
            rite_day: None, rite_month: None, rite_year: None, note: None, uncertain: None, burial_place: None, scan_file: None, persons: vec![],
        };
        let cases = || -> i64 { conn.query_row("SELECT count(*) FROM mk_case WHERE year = 1800", [], |r| r.get(0)).unwrap() };
        let arch = crate::cases::save(&conn, &crate::cases::ArchCase {
            archive: reqs.archive.clone(), fond: reqs.fond.clone(), opis: reqs.opis.clone(), delo: reqs.delo.clone(),
            church: reqs.church.clone(), village: reqs.village.clone(), ..Default::default()
        }, false).unwrap().id;
        save_entry_window(&conn, &entry(1), Some(arch)).unwrap();
        crate::place_merge::merge(&conn, 802, 801).unwrap();
        assert_eq!(current_reqs(&conn).unwrap().village.as_deref(), Some("Талинка"), "реквизиты — за делами");
        assert_eq!(crate::cases::by_id(&conn, arch).unwrap().unwrap().village.as_deref(), Some("Талинка"), "и село архивного дела");
        for no in 2..5 {
            save_entry_window(&conn, &entry(no), Some(arch)).unwrap();
        }
        assert_eq!(cases(), 1, "все записи 1800 года — в одном деле");
        // Приход, где дела уже развелись: три одинаковых дела — одно.
        conn.execute_batch("INSERT INTO mk_case (id, year, archive, fond, opis, delo, church, village)
                            SELECT 900 + id, year, archive, fond, opis, delo, church, village FROM mk_case WHERE year = 1800;
                            UPDATE entry SET case_id = 900 + case_id WHERE id = (SELECT max(id) FROM entry);").unwrap();
        assert_eq!(cases(), 2);
        // Причт и примечание — только у дубля (ревьюер 30.11.2026): не теряются.
        conn.execute_batch("PRAGMA foreign_keys = ON;
                            INSERT INTO clergy (case_id, slot, fio) SELECT id, 1, 'Петр Тестов' FROM mk_case WHERE id > 900 AND year = 1800;
                            UPDATE mk_case SET note = 'пометка' WHERE id > 900 AND year = 1800;").unwrap();
        assert_eq!(merge_twin_cases(&conn).unwrap(), 1);
        assert_eq!(cases(), 1, "одинаковые дела слиты");
        let (fio, note): (String, String) = conn.query_row(
            "SELECT c.fio, k.note FROM clergy c JOIN mk_case k ON k.id = c.case_id WHERE k.year = 1800", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!((fio.as_str(), note.as_str()), ("Петр Тестов", "пометка"), "причт и примечание дубля — у оставшегося дела");
        let in_case: i64 = conn.query_row("SELECT count(*) FROM entry WHERE section = 3", [], |r| r.get(0)).unwrap();
        assert_eq!(in_case, 4, "записи на месте");
        assert_eq!(merge_twin_cases(&conn).unwrap(), 0, "повторно — нечего");
        // Приход, где реквизиты уже остались со старым селом (сборка 1.0.3):
        // при открытии они переходят на оставшийся пункт.
        set_current_reqs(&conn, &reqs).unwrap();
        assert_eq!(current_reqs(&conn).unwrap().village.as_deref(), Some("с.Талинка"));
        reqs_follow_merges(&conn).unwrap();
        assert_eq!(current_reqs(&conn).unwrap().village.as_deref(), Some("Талинка"), "по памяти объединений");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Ловля Олега на настоящей копии: GENMETRIC_TWINS_DB=/путь/копия.sqlite.
    #[test]
    #[ignore]
    fn twins_real() {
        let Ok(path) = std::env::var("GENMETRIC_TWINS_DB") else { return };
        let conn = Connection::open(&path).unwrap();
        let before: i64 = conn.query_row("SELECT count(*) FROM mk_case", [], |r| r.get(0)).unwrap();
        reqs_follow_merges(&conn).unwrap();
        println!("село реквизитов: {:?}", current_reqs(&conn).unwrap().village);
        let merged = merge_twin_cases(&conn).unwrap();
        let after: i64 = conn.query_row("SELECT count(*) FROM mk_case", [], |r| r.get(0)).unwrap();
        println!("дел было {before}, слито {merged}, стало {after}");
        let mut st = conn.prepare("SELECT c.year, count(e.id) FROM mk_case c LEFT JOIN entry e ON e.case_id = c.id GROUP BY c.id ORDER BY c.year").unwrap();
        for r in st.query_map([], |r| Ok((r.get::<_, Option<i64>>(0)?, r.get::<_, i64>(1)?))).unwrap() {
            println!("  {:?}", r.unwrap());
        }
    }

    /// Удаление последней записи года (Бэклог р. 3 п. 75): дело года уходит,
    /// другие годы дела остаются. Причт — у записи (упоминания clergy1..3),
    /// уходит вместе с ней: таблицу clergy программа не пишет (п. 80 —
    /// ложная тревога, ревьюер 03.12.2026).
    #[test]
    fn delete_drops_empty_year() {
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест удаления последней записи года пропущен");
            return;
        }
        let path = std::env::temp_dir().join(format!("genmetric-year-del-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let d = crate::cases::save(&conn, &crate::cases::ArchCase {
            archive: Some("ГАКО".into()), fond: Some("56".into()), opis: Some("6".into()), delo: Some("6".into()),
            village: Some("Борисоглебское".into()), ..Default::default()
        }, false).unwrap().id;
        let entry = |year: i64| EntryInput {
            id: None, case_id: 0, section: 3, page: None, no_male: Some(1), no_female: None,
            event_day: Some(1), event_month: Some(2), event_year: Some(year),
            rite_day: None, rite_month: None, rite_year: None, note: None, uncertain: None, burial_place: None, scan_file: None, persons: vec![],
        };
        let exists = |id: i64| -> bool { conn.query_row("SELECT count(*) FROM mk_case WHERE id = ?1", [id], |r| r.get::<_, i64>(0)).unwrap() > 0 };
        save_entry_window(&conn, &entry(1910), Some(d)).unwrap();
        let gone = save_entry_window(&conn, &entry(1911), Some(d)).unwrap();
        delete_entry(&conn, gone.id).unwrap();
        assert!(!exists(gone.case_id), "дело года без записей ушло");
        assert_eq!(crate::cases::list(&conn).unwrap().iter().find(|r| r.case.id == d).unwrap().shown, "Борисоглебское 1910",
                   "в названии — только год с записями");
        let bare = save_entry_window(&conn, &entry(1912), Some(d)).unwrap();
        delete_entry(&conn, bare.id).unwrap();
        assert!(!exists(bare.case_id), "и следующий год тоже");
        std::mem::drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Архивные дела (схема 15, спека 2026-12-01-dela-arhivnye, Г): запись
    /// ложится в дело года выбранного дела; новое архивное дело само не
    /// заводится; правка без «изменить» — своё дело (и при смене года);
    /// «изменить» переносит запись, пустое прежнее дело года убирается.
    #[test]
    fn window_by_arch() {
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест архивных дел пропущен");
            return;
        }
        let path = std::env::temp_dir().join(format!("genmetric-arch-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let arch = |delo: &str| crate::cases::save(&conn, &crate::cases::ArchCase {
            archive: Some("ГАКО".into()), fond: Some("56".into()), opis: Some("6".into()), delo: Some(delo.into()),
            church: Some("Христорождественская".into()), village: Some("Борисоглебское".into()), ..Default::default()
        }, false).unwrap().id;
        let entry = |id: Option<i64>, section: i64, year: i64, no: i64| EntryInput {
            id, case_id: 0, section, page: None, no_male: Some(no), no_female: None,
            event_day: Some(1), event_month: Some(2), event_year: Some(year),
            rite_day: None, rite_month: None, rite_year: None, note: None, uncertain: None, burial_place: None, scan_file: None, persons: vec![],
        };
        let delo_of = |entry_id: i64| -> String {
            conn.query_row("SELECT c.delo FROM entry e JOIN mk_case c ON c.id = e.case_id WHERE e.id = ?1", [entry_id], |r| r.get(0)).unwrap()
        };
        let archs = || -> i64 { conn.query_row("SELECT count(*) FROM arch_case", [], |r| r.get(0)).unwrap() };
        let years = || -> i64 { conn.query_row("SELECT count(*) FROM mk_case", [], |r| r.get(0)).unwrap() };
        assert!(save_entry_window(&conn, &entry(None, 1, 1910, 1), None).is_err(), "без дела — отказ, а не новое дело");
        let d4 = arch("4");
        let d6 = arch("6");
        // Два дела одного года: рождения — в Д.4, смерти — в Д.6.
        let birth = save_entry_window(&conn, &entry(None, 1, 1910, 1), Some(d4)).unwrap();
        let death = save_entry_window(&conn, &entry(None, 3, 1910, 1), Some(d6)).unwrap();
        assert_eq!((delo_of(birth.id), delo_of(death.id)), ("4".to_string(), "6".to_string()));
        // Новый год — новое дело года внутри дела, архивных дел столько же.
        let next = save_entry_window(&conn, &entry(None, 3, 1911, 1), Some(d6)).unwrap();
        assert_eq!((delo_of(next.id), archs(), years()), ("6".to_string(), 2, 3));
        assert_eq!(crate::cases::list(&conn).unwrap().iter().find(|r| r.case.id == d6).unwrap().shown,
                   "Борисоглебское 1910–1911");
        // Правка без «изменить» — дело прежнее; со сменой года — своё дело.
        let again = save_entry_window(&conn, &entry(Some(birth.id), 1, 1910, 1), None).unwrap();
        assert_eq!(again.case_id, birth.case_id);
        let year_moved = save_entry_window(&conn, &entry(Some(birth.id), 1, 1912, 1), None).unwrap();
        assert_eq!(delo_of(year_moved.id), "4");
        let left: i64 = conn.query_row("SELECT count(*) FROM mk_case WHERE id = ?1", [birth.case_id], |r| r.get(0)).unwrap();
        assert_eq!(left, 0, "пустое дело года 1910 у Д.4 убрано");
        // «изменить»: рождение — в Д.6 того же года.
        let moved = save_entry_window(&conn, &entry(Some(birth.id), 1, 1912, 1), Some(d6)).unwrap();
        assert_eq!((delo_of(moved.id), archs()), ("6".to_string(), 2));
        let keys: i64 = conn.query_row("SELECT count(DISTINCT parish_key) FROM mk_case", [], |r| r.get(0)).unwrap();
        assert!(keys <= 1, "ключ прихода общий");
        drop(conn);
        let _ = std::fs::remove_file(&path);
    }

    /// Старая база (как у Романа до схемы 15): дела года с разными номерами
    /// — разные архивные дела; запись нового года в выбранное дело — в его
    /// дело года, не в дело года с другим шифром.
    #[test]
    fn old_base_attach_then_window() {
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест перехода на архивные дела пропущен");
            return;
        }
        let path = std::env::temp_dir().join(format!("genmetric-attach-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch("INSERT INTO mk_case (id, fond, opis, delo, church, village, year, parish_key) VALUES
            (1, '56', '31', '11', 'Х', 'Бухарино', 1889, 'Х|Бухарино||'),
            (2, '56', '31', '12', 'Х', 'Бухарино', 1890, 'Х|Бухарино||');").unwrap();
        let entry = |year: i64| EntryInput {
            id: None, case_id: 0, section: 1, page: None, no_male: Some(1), no_female: None,
            event_day: Some(1), event_month: Some(2), event_year: Some(year),
            rite_day: None, rite_month: None, rite_year: None, note: None, uncertain: None, burial_place: None, scan_file: None, persons: vec![],
        };
        save_entry(&conn, &entry(1889)).unwrap();
        save_entry(&conn, &entry(1890)).unwrap();
        assert_eq!(crate::cases::attach(&conn).unwrap(), 2);
        let d11 = crate::cases::of_year_case(&conn, 1).unwrap().unwrap();
        let d12 = crate::cases::of_year_case(&conn, 2).unwrap().unwrap();
        assert_ne!(d11, d12);
        let n = save_entry_window(&conn, &entry(1890), Some(d11)).unwrap();
        let delo: String = conn.query_row("SELECT c.delo FROM entry e JOIN mk_case c ON c.id = e.case_id WHERE e.id = ?1",
                                          [n.id], |r| r.get(0)).unwrap();
        assert_eq!(delo, "11", "1890 год в деле Д.11 — его дело года, не Д.12");
        drop(conn);
        let _ = std::fs::remove_file(&path);
    }

    /// «Сохранить дело»: три ветки спеки 2026-10-03, п. 1, и сценарий Романа —
    /// сначала реквизиты и год, потом запись.
    #[test]
    fn case_free_order() {
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест дела пропущен");
            return;
        }
        let path = std::env::temp_dir().join(format!("genmetric-case-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let case = |id: i64, year: Option<i64>, delo: &str| Case {
            id, archive: Some("ГА".into()), fond: Some("56".into()), opis: Some("31".into()),
            delo: Some(delo.into()), church: Some("Никольская".into()), village: Some("Тестово".into()),
            uyezd: None, guberniya: None, year, indexer: None,
        };
        let fod = |year: i64| -> String {
            conn.query_row("SELECT delo FROM mk_case WHERE year = ?1", [year], |r| r.get(0)).unwrap()
        };
        let count = || -> i64 { conn.query_row("SELECT count(*) FROM mk_case", [], |r| r.get(0)).unwrap() };

        // Первое дело — без года, потом с годом: то же дело.
        let first = save_case(&conn, &case(0, None, "11"), false).unwrap();
        assert_eq!((first.id, first.status.as_str()), (1, "saved"));
        let same = save_case(&conn, &case(1, Some(1897), "11"), false).unwrap();
        assert_eq!((same.id, same.status.as_str(), count()), (1, "saved", 1));

        // Сценарий Романа: поправил дело, поставил новый год, сохранил.
        let new = save_case(&conn, &case(1, Some(1898), "12"), false).unwrap();
        assert_eq!((new.status.as_str(), count()), ("created", 2));
        assert_eq!((fod(1897), fod(1898)), ("11".to_string(), "12".to_string()), "прежний год не тронут");

        // Запись нового года ложится в это дело, копии не заводится.
        let entry = EntryInput {
            id: None, case_id: 1, section: 2, page: None, no_male: Some(1), no_female: None,
            event_day: Some(1), event_month: Some(2), event_year: Some(1898),
            rite_day: None, rite_month: None, rite_year: None, note: None, uncertain: None, burial_place: None, scan_file: None, persons: vec![],
        };
        let saved = save_entry(&conn, &entry).unwrap();
        assert_eq!((saved.case_id, saved.new_case_year, count()), (new.id, None, 2));

        // Год другого дела: без согласия — вопрос, ничего не записано.
        let asked = save_case(&conn, &case(new.id, Some(1897), "99"), false).unwrap();
        assert_eq!((asked.status.as_str(), asked.existing.as_deref()), ("exists", Some("Ф.56 Оп.31 Д.11")));
        assert_eq!((fod(1897), fod(1898)), ("11".to_string(), "12".to_string()));
        let forced = save_case(&conn, &case(new.id, Some(1897), "99"), true).unwrap();
        assert_eq!((forced.id, forced.status.as_str(), fod(1897), fod(1898)), (1, "saved", "99".to_string(), "12".to_string()));

        // Второе дело того же года (импорт с разными номерами дел, п. 94):
        // его реквизиты правятся на месте, без вопроса о первом деле.
        conn.execute("UPDATE mk_case SET year = 1897 WHERE id = ?1", [new.id]).unwrap();
        let second = save_case(&conn, &case(new.id, Some(1897), "13"), false).unwrap();
        assert_eq!((second.id, second.status.as_str()), (new.id, "saved"));
        let delos: String = conn.query_row("SELECT group_concat(delo, ' ') FROM (SELECT delo FROM mk_case WHERE year = 1897 ORDER BY id)",
                                           [], |r| r.get(0)).unwrap();
        assert_eq!(delos, "99 13", "первое дело года не тронуто");
        // Выбор в списке «Дело» открывает именно это дело (`case_by_id`
        // исполняет настоящий rusqlite, ревьюер 28.10.2026).
        let picked: (String, i64) = conn.query_row(&statement("case_by_id").unwrap(), rusqlite::named_params! { ":id": new.id },
                                                   |r| Ok((r.get(4)?, r.get(9)?))).unwrap();
        assert_eq!(picked, ("13".to_string(), 1897));
        conn.execute("UPDATE mk_case SET year = 1898, delo = '12' WHERE id = ?1", [new.id]).unwrap();

        // Пустой год уходит, год с записями и последнее дело — нет.
        save_case(&conn, &case(1, Some(1987), "1"), false).unwrap();
        let drop = |year: i64| conn.execute(&statement("case_delete_empty").unwrap(),
                                             rusqlite::named_params! { ":year": year }).unwrap();
        assert_eq!((drop(1987), drop(1898), count()), (1, 0, 2));
        drop(1897);
        assert_eq!((count(), drop(1898)), (1, 0), "последнее дело прихода не убирается");

        std::mem::drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// П. 139 (Роман 12.11.2026): церковь нового года не переписывает дела
    /// других лет; ключ прихода общий, частоты «по приходу» идут за ним.
    #[test]
    fn church_stays_with_its_year() {
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест церкви дела пропущен");
            return;
        }
        let path = std::env::temp_dir().join(format!("genmetric-church-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let case = |id: i64, year: i64, church: &str| Case {
            id, archive: Some("ГА".into()), fond: Some("1".into()), opis: Some("1".into()), delo: Some(year.to_string()),
            church: Some(church.into()), village: Some("Горелое".into()), uyezd: None, guberniya: None,
            year: Some(year), indexer: None,
        };
        let first = save_case(&conn, &case(0, 1914, "Воскресенская"), false).unwrap();
        let old_key: String = conn.query_row("SELECT parish_key FROM mk_case WHERE id = ?1", [first.id], |r| r.get(0)).unwrap();
        conn.execute("INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count)
                      VALUES ('rank_m', 'parish', ?1, 'однодворец', 'однодворец', 5)", [&old_key]).unwrap();
        let next = save_case(&conn, &case(first.id, 1858, "Николаевская"), false).unwrap();
        assert_eq!(next.status, "created");
        let church = |id: i64| -> String { conn.query_row("SELECT church FROM mk_case WHERE id = ?1", [id], |r| r.get(0)).unwrap() };
        assert_eq!((church(first.id), church(next.id)), ("Воскресенская".to_string(), "Николаевская".to_string()),
                   "церковь 1858 года не затёрла церковь 1914");
        // П. 158: село тоже у своего года.
        save_case(&conn, &Case { village: Some("Николаевка".into()), ..case(next.id, 1858, "Николаевская") }, false).unwrap();
        let village = |id: i64| -> String { conn.query_row("SELECT village FROM mk_case WHERE id = ?1", [id], |r| r.get(0)).unwrap() };
        assert_eq!((village(first.id), village(next.id)), ("Горелое".to_string(), "Николаевка".to_string()),
                   "село 1858 года не затёрло село 1914");
        let keys: Vec<String> = conn.prepare("SELECT DISTINCT parish_key FROM mk_case").unwrap()
            .query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
        assert_eq!(keys.len(), 1, "ключ прихода общий для всех лет");
        let moved: i64 = conn.query_row("SELECT count FROM usage_stat WHERE kind = 'rank_m' AND scope = 'parish' AND scope_key = ?1",
                                        [&keys[0]], |r| r.get(0)).unwrap();
        assert_eq!(moved, 5, "частоты прихода перешли под новый ключ");
        assert_eq!(conn.query_row("SELECT count(*) FROM usage_stat WHERE scope_key = ?1", [&old_key], |r| r.get::<_, i64>(0)).unwrap(), 0);
        std::mem::drop(conn);
        let _ = std::fs::remove_file(path);
    }
    #[test]
    fn burial_default_is_most_common_nearby() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!("../../../db/schema.sql")).unwrap();
        conn.execute_batch(
            "INSERT INTO arch_case (id, village) VALUES (1, 'Горелое'), (2, 'Бухарино');
             INSERT INTO mk_case (id, year, arch_id) VALUES (1, 1890, 1), (2, 1891, 1), (3, 1895, 1), (4, 1890, 2);
             INSERT INTO entry (case_id, section, burial_place) VALUES
               (1, 3, 'у церкви'), (2, 3, ' у церкви '), (1, 3, 'у деревни'), (1, 3, NULL), (1, 3, ' '),
               (3, 3, 'за рекой'), (3, 3, 'на горе'), (4, 3, 'в другом деле'), (4, 3, 'в другом деле'), (4, 3, 'в другом деле');").unwrap();
        let place = |arch, year| default_burial(&conn, arch, year).unwrap();
        assert_eq!(place(1, 1890).as_deref(), Some("у церкви"), "разовое другое место не сбивает");
        assert_eq!(place(1, 1892).as_deref(), Some("у церкви"), "соседний год");
        assert_eq!(place(1, 1895).as_deref(), Some("на горе"), "поровну — последнее");
        assert_eq!(place(1, 1900), None, "рядом ничего нет — пусто");
        assert_eq!(place(2, 1890).as_deref(), Some("в другом деле"));
    }

    /// П. 150 (аудит 15.11.2026): пересохранение не завышает частоты звания,
    /// НП, причины, родства, вероисповедания; удаление снимает их совсем.
    #[test]
    fn resave_keeps_counts() {
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест частот пропущен");
            return;
        }
        let path = std::env::temp_dir().join(format!("genmetric-resave-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let case = Case { id: 0, archive: None, fond: None, opis: None, delo: None, church: Some("Ц".into()),
                          village: Some("Тестово".into()), uyezd: None, guberniya: None, year: Some(1897), indexer: None };
        save_case(&conn, &case, false).unwrap();
        let dead = PersonInput { doc_dropped: false,
            role_code: "deceased".into(), sort_order: 10, surname: Some("Пробов".into()), first_name: Some("Иван".into()),
            patronymic: None, surname_modern: None, first_name_modern: None, patronymic_modern: None,
            maiden_surname: None, gender: Some("М".into()), rank: Some("крестьянинъ".into()), confession: Some("правосл.".into()),
            place: Some("Тестово".into()), note: None, uncertain: None, age_years: None, marriage_order: None,
            kinship: None, kin_of: None, age_months: None, age_weeks: None, age_days: None, age_text: None,
            death_cause: Some("головая бол".into()),
        };
        let kin = PersonInput { role_code: "deceased_relative".into(), first_name: Some("Петр".into()), rank: None, death_cause: None,
                                kinship: Some("брат".into()), ..dead.clone() };
        // Кто исповедовал (п. 113): память причта, а не фамилий и людей.
        let confessor = PersonInput { role_code: "confessor".into(), sort_order: 50, surname: Some("Лесков".into()), first_name: Some("Павел".into()),
                                      rank: Some("иеромонахъ".into()), place: None, confession: None, death_cause: None, ..dead.clone() };
        let priest = PersonInput { role_code: "clergy1".into(), sort_order: 60, surname: Some("Крестов".into()), rank: Some("священникъ".into()), ..confessor.clone() };
        let mut e = EntryInput {
            id: None, case_id: 1, section: 3, page: None, no_male: Some(1), no_female: None,
            event_day: None, event_month: None, event_year: Some(1897), rite_day: None, rite_month: None,
            rite_year: Some(1897), note: None, uncertain: None, burial_place: Some("за оградой".into()), scan_file: None, persons: vec![dead, kin, confessor, priest],
        };
        let counts = |conn: &Connection| -> Vec<(String, String, i64)> {
            conn.prepare("SELECT kind, value, count FROM usage_stat WHERE scope = 'global'
                           AND kind IN ('rank_m', 'rank_clergy', 'place', 'death_cause', 'kinship', 'confession', 'burial_place') ORDER BY kind, value")
                .unwrap().query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().map(Result::unwrap).collect()
        };
        let before = counts(&conn);
        let saved = save_entry(&conn, &e).unwrap();
        let once = counts(&conn);
        assert!(once.iter().any(|(k, v, _)| k == "death_cause" && v == "головая бол"));
        assert!(once.contains(&("burial_place".into(), "за оградой".into(), 1)));
        assert!(once.iter().any(|(k, v, _)| k == "rank_clergy" && v == "иеромонахъ"));
        let one = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        const CONFESSOR: &str = "SELECT coalesce(sum(uses), 0) FROM clergy_index WHERE iof LIKE '%Лесков%'";
        assert_eq!(one(CONFESSOR), 1);
        // П. 238: подсказка людей вычитает причт — его память и строка людей
        // без НП с тем же ИОФ и званием обязаны меняться вместе.
        let pairs = || (one("SELECT coalesce(sum(uses), 0) FROM clergy_index"),
                        one("SELECT coalesce(sum(p.uses), 0) FROM person_index p JOIN clergy_index c ON c.iof = p.iof AND c.rank = p.rank WHERE p.place = ''"));
        assert_eq!(pairs(), (2, 2), "сохранили");
        assert_eq!(one("SELECT count(*) FROM usage_stat WHERE kind = 'surname' AND value = 'Лесков'"), 0);
        e.id = Some(saved.id);
        for _ in 0..3 {
            save_entry(&conn, &e).unwrap();
        }
        assert_eq!(counts(&conn), once, "три пересохранения — частоты прежние");
        assert_eq!(one(CONFESSOR), 1, "и память причта тоже");
        assert_eq!(pairs(), (2, 2), "пересохранили");
        delete_entry(&conn, saved.id).unwrap();
        assert_eq!(counts(&conn), before, "удаление снимает вклад записи");
        assert_eq!(one(CONFESSOR), 0);
        assert_eq!(one("SELECT count(*) FROM person_index WHERE iof LIKE '%Лесков%' OR iof LIKE '%Крестов%'"), 0);
        assert_eq!(pairs(), (0, 0), "удалили");
        let typo: i64 = conn.query_row("SELECT count(*) FROM lookup WHERE value = 'головая бол'", [], |r| r.get(0)).unwrap();
        assert_eq!(typo, 0, "опечатка удалённой записи ушла из перечня");
        std::mem::drop(conn);
        let _ = std::fs::remove_file(path);
    }
    /// Жена по мужу с учётом НП, память пар без второй строки, строка
    /// подсказки без НП (спека 2026-10-09, пп. 1, 2, 16). Запросы исполняет
    /// настоящий rusqlite — как в программе.
    #[test]
    fn spouse_by_place_and_person_rows() {
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест пропущен");
            return;
        }
        let path = std::env::temp_dir().join(format!("genmetric-spouse-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let case = Case { id: 0, archive: None, fond: None, opis: None, delo: None, church: Some("Ц".into()),
                          village: Some("Тестово".into()), uyezd: None, guberniya: None, year: Some(1897), indexer: None };
        save_case(&conn, &case, false).unwrap();
        let person = |role: &str, first: &str, patr: &str, surname: Option<&str>, place: Option<&str>, sex: &str| PersonInput { doc_dropped: false,
            role_code: role.into(), sort_order: 10, surname: surname.map(Into::into), first_name: Some(first.into()),
            patronymic: Some(patr.into()), surname_modern: None, first_name_modern: None,
            patronymic_modern: None, maiden_surname: None, gender: Some(sex.into()),
            rank: None, confession: None, place: place.map(Into::into), note: None, uncertain: None, age_years: None,
            marriage_order: None, kinship: None, kin_of: None, age_months: None, age_weeks: None, age_days: None,
            age_text: None, death_cause: None,
        };
        let birth = |persons: Vec<PersonInput>| EntryInput {
            id: None, case_id: 1, section: 1, page: None, no_male: Some(1), no_female: None,
            event_day: None, event_month: None, event_year: Some(1897), rite_day: None, rite_month: None,
            rite_year: Some(1897), note: None, uncertain: None, burial_place: None, scan_file: None, persons,
        };
        // Два тёзки «Иван Капитонов»: в Фетинине жена Анна, в Воспице — Олимпиада (дважды).
        save_entry(&conn, &birth(vec![person("father", "Иван", "Капитонов", None, Some("Фетинино"), "М"),
                                      person("mother", "Анна", "Петрова", None, Some("Фетинино"), "Ж")])).unwrap();
        for _ in 0..2 {
            save_entry(&conn, &birth(vec![person("father", "Иван", "Капитонов", None, Some("Воспица"), "М"),
                                          person("mother", "Олимпиада", "Иванова", None, Some("Воспица"), "Ж")])).unwrap();
        }
        let wife = |place: Option<&str>| -> Option<String> {
            conn.query_row(&statement("spouse_lookup").unwrap(),
                           rusqlite::named_params! { ":husband_norm": normalize("Иван Капитонов"), ":place": place },
                           |r| r.get(0)).optional().unwrap()
        };
        assert_eq!(wife(Some("Фетинино")).as_deref(), Some("Анна Петрова"), "жена из пункта мужа, а не самая частая");
        assert_eq!(wife(Some("Воспица")).as_deref(), Some("Олимпиада Иванова"));
        assert_eq!(wife(Some("Малово")), None, "в этом пункте жены нет — чужую не подставляем");
        assert_eq!(wife(None), None, "НП мужа неизвестен, жёны из разных пунктов — не угадываем");

        // Жена получила фамилию отца — строка памяти дополняется, второй нет.
        save_entry(&conn, &birth(vec![person("father", "Пётр", "Сидоров", Some("Томилин"), Some("Малово"), "М"),
                                      person("mother", "Мария", "Иванова", None, Some("Малово"), "Ж")])).unwrap();
        save_entry(&conn, &birth(vec![person("father", "Пётр", "Сидоров", Some("Томилин"), Some("Малово"), "М"),
                                      person("mother", "Мария", "Иванова", Some("Томилина"), Some("Малово"), "Ж")])).unwrap();
        // Тёзка мужа из другого пункта с женой-тёзкой: чужую строку не трогаем.
        save_entry(&conn, &birth(vec![person("father", "Пётр", "Сидоров", Some("Томилин"), Some("Воспица"), "М"),
                                      person("mother", "Мария", "Иванова", Some("Орлова"), Some("Воспица"), "Ж")])).unwrap();
        let rows: Vec<(String, i64)> = conn
            .prepare("SELECT wife_iof, uses FROM spouse_index WHERE husband_norm = ?1 AND wife_place = 'Малово'").unwrap()
            .query_map([normalize("Пётр Сидоров Томилин")], |r| Ok((r.get(0)?, r.get(1)?))).unwrap()
            .map(Result::unwrap).collect();
        assert_eq!(rows, vec![("Мария Иванова Томилина".to_string(), 2)], "одна жена, одна строка");

        // Название пункта набрано по-своему (Ctrl+Enter прямо из поля НП): в
        // память персон и пар идёт написание справочника.
        save_entry(&conn, &birth(vec![person("father", "Семён", "Иванов", None, Some("воспица"), "М"),
                                      person("mother", "Дарья", "Петрова", None, Some(" ВОСПИЦА "), "Ж")])).unwrap();
        let spelled = |sql: &str| -> String { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(spelled("SELECT place FROM person_index WHERE iof = 'Семён Иванов'"), "Воспица");
        assert_eq!(spelled("SELECT wife_place FROM spouse_index WHERE wife_iof = 'Дарья Петрова'"), "Воспица");
        assert_eq!(wife(Some("Воспица")).as_deref(), Some("Олимпиада Иванова"), "прежние пары не задеты");

        // Роман 26.10.2026: «Давид» и «Давыд» — один муж; жена находится и
        // при другом написании отчества, тёзка с другим отцом — нет.
        save_entry(&conn, &birth(vec![person("father", "Григорий", "Давидов", Some("Дудин"), Some("Малово"), "М"),
                                      person("mother", "Анна", "Петрова", Some("Дудина"), Some("Малово"), "Ж")])).unwrap();
        assert_eq!(spouse_husband_alias(&conn, "Григорий Давыдов Дудин").unwrap().as_deref(), Some(normalize("Григорий Давидов Дудин").as_str()));
        assert_eq!(spouse_husband_alias(&conn, "Григорий Иванов Дудин").unwrap(), None, "другой отец — другой человек");
        assert_eq!(spouse_husband_alias(&conn, "Григорий Давидов Дудин").unwrap(), None, "точное — не сюда");

        // Подсказка: строка без НП спрятана, когда у того же ИОФ есть строка с НП.
        for (place, rank) in [("", "псаломщик"), ("Борисоглебское", "псаломщик"), ("", "дьячок")] {
            conn.execute("INSERT INTO person_index (iof, iof_norm, place, rank, gender, uses) VALUES (?1, ?2, ?3, ?4, 'М', 3)",
                         rusqlite::params!["Александр Флегонтов Златоустовский",
                                           normalize("Александр Флегонтов Златоустовский"), place, rank]).unwrap();
        }
        conn.execute("INSERT INTO person_index (iof, iof_norm, place, rank, gender, uses) VALUES ('Александр Рождественский', ?1, '', 'священник', 'М', 1)",
                     [normalize("Александр Рождественский")]).unwrap();
        for (block, sql) in [("person_suggest", statement("person_suggest").unwrap()),
                             ("person_suggest_infant", statement("person_suggest_infant").unwrap())] {
            let got: Vec<(String, Option<String>, i64)> = conn
                .prepare(&sql).unwrap()
                .query_map(rusqlite::named_params! { ":prefix": "александр%", ":limit": 10, ":gender": "М" },
                           |r| Ok((r.get(0)?, r.get(1)?, r.get(4)?))).unwrap()
                .map(Result::unwrap).collect();
            assert_eq!(got, vec![
                ("Александр Флегонтов Златоустовский".to_string(), Some("Борисоглебское".to_string()), 9),
                ("Александр Рождественский".to_string(), None, 1),
            ], "{block}");
        }
        // П. 238: частота без НП — одному пункту, а не каждому тёзке; причт —
        // не в счёт (3 из 9 — из памяти причта).
        conn.execute("INSERT INTO clergy_index (iof, iof_norm, rank, uses) VALUES ('Александр Флегонтов Златоустовский', ?1, 'псаломщик', 3)",
                     [normalize("Александр Флегонтов Златоустовский")]).unwrap();
        conn.execute("INSERT INTO person_index (iof, iof_norm, place, rank, gender, uses) VALUES ('Александр Флегонтов Златоустовский', ?1, 'Юрьевец', 'столоначальник', 'М', 1)",
                     [normalize("Александр Флегонтов Златоустовский")]).unwrap();
        for (block, sql) in [("person_suggest", statement("person_suggest").unwrap()),
                             ("person_suggest_infant", statement("person_suggest_infant").unwrap())] {
            let got: Vec<(Option<String>, i64)> = conn.prepare(&sql).unwrap()
                .query_map(rusqlite::named_params! { ":prefix": "александр ф%", ":limit": 10, ":gender": "М" },
                           |r| Ok((r.get(1)?, r.get(4)?))).unwrap().map(Result::unwrap).collect();
            assert_eq!(got, vec![(Some("Борисоглебское".to_string()), 6), (Some("Юрьевец".to_string()), 1)], "{block}");
        }

        // Девичья в скобках — не второе слово (п. 270).
        let if_mark = |surname: &str| name_surname(&serde_json::from_value(serde_json::json!({
            "role_code": "mother", "sort_order": 30, "first_name": "Марфа", "surname": surname })).unwrap());
        assert!(if_mark("Кузина (Ветрова)") && if_mark("Кузина(Ветрова)") && !if_mark("фон Мекк") && !if_mark("(Ветрова)"));
        // Отметка «ИФ» в памяти (Роман 15.10.2026): имя и фамилия без отчества — 1.
        save_entry(&conn, &birth(vec![person("father", "Иван", "", Some("Кулаев"), Some("Воспица"), "М")])).unwrap();
        let flag = |iof: &str| -> i64 {
            conn.query_row("SELECT name_surname FROM person_index WHERE iof = ?1", [iof], |r| r.get(0)).unwrap()
        };
        assert_eq!(flag("Иван Кулаев"), 1, "сохранён без отчества — «ИФ»");
        assert_eq!(flag("Семён Иванов"), 0, "второе слово — отчество");
        // Жена по мужу приходит с отметкой из памяти персон (ревьюер 15.10.2026).
        save_entry(&conn, &birth(vec![person("father", "Семён", "Петров", Some("Кулаев"), Some("Воспица"), "М"),
                                      person("mother", "Анна", "", Some("Кулаева"), Some("Воспица"), "Ж")])).unwrap();
        let wife_iof: String = conn.query_row(&statement("spouse_lookup").unwrap(),
            rusqlite::named_params! { ":husband_norm": normalize("Семён Петров Кулаев"), ":place": "Воспица" },
            |r| r.get(0)).unwrap();
        let wife_flag: i64 = conn.query_row(&statement("person_name_surname").unwrap(),
            rusqlite::named_params! { ":iof": wife_iof, ":place": "Воспица" }, |r| r.get(0)).unwrap();
        assert_eq!((wife_iof.as_str(), wife_flag), ("Анна Кулаева", 1), "жена по мужу — с «ИФ»");
        // Вероисповедание в памяти (Олег, Роман 02.12.2026, п. 69): мать-католичка
        // сохранена — жена по мужу и подсказка приходят с ним; пустое не стирает;
        // набрали другое — последнее.
        let catholic = PersonInput { confession: Some("римско-католического".into()),
                                     ..person("mother", "Анна", "", Some("Кулаева"), Some("Воспица"), "Ж") };
        save_entry(&conn, &birth(vec![person("father", "Семён", "Петров", Some("Кулаев"), Some("Воспица"), "М"), catholic])).unwrap();
        assert_eq!(person_confession(&conn, "Анна Кулаева", Some("Воспица")).unwrap().as_deref(), Some("римско-католического"),
                   "жена по мужу — с вероисповеданием из памяти");
        save_entry(&conn, &birth(vec![person("mother", "Анна", "", Some("Кулаева"), Some("Воспица"), "Ж")])).unwrap();
        assert_eq!(person_confession(&conn, "Анна Кулаева", Some("Воспица")).unwrap().as_deref(), Some("римско-католического"),
                   "пустое вероисповедание память не стирает");
        let hint: Option<String> = conn.query_row(&statement("person_suggest").unwrap(),
            rusqlite::named_params! { ":prefix": "анна кул%", ":limit": 5, ":gender": "Ж", ":place": "Воспица" },
            |r| r.get(6)).unwrap();
        assert_eq!(hint.as_deref(), Some("римско-католического"), "подсказка персон отдаёт вероисповедание");
        let orthodox = PersonInput { confession: Some("православного".into()),
                                     ..person("mother", "Анна", "", Some("Кулаева"), Some("Воспица"), "Ж") };
        save_entry(&conn, &birth(vec![orthodox])).unwrap();
        assert_eq!(person_confession(&conn, "Анна Кулаева", Some("Воспица")).unwrap().as_deref(), Some("православного"),
                   "набрали другое — последнее");
        // Список причта — настоящим rusqlite: строка без отметки (архив Excel)
        // берёт её у того же человека (e2e 15.10.2026).
        save_entry(&conn, &birth(vec![person("father", "Лука", "Петров", None, Some("Воспица"), "М"),
                                      person("clergy1", "Александр", "", Some("Рождественский"), None, "М")])).unwrap();
        conn.execute("INSERT INTO clergy_index (iof, iof_norm, rank, uses) VALUES ('Александр Рождественский', ?1, 'иерей', 9)",
                     [normalize("Александр Рождественский")]).unwrap();
        let flags: Vec<i64> = conn.prepare(&statement("clergy_list").unwrap()).unwrap()
            .query_map(rusqlite::named_params! { ":limit": 20 }, |r| Ok((r.get::<_, String>(0)?, r.get(3)?))).unwrap()
            .map(Result::unwrap).filter(|(iof, _)| iof == "Александр Рождественский").map(|(_, f)| f).collect();
        assert_eq!(flags, vec![1, 1], "строка из архива берёт «ИФ» у того же человека");

        // Подсказка по маске — настоящим rusqlite (спека 2026-10-15, п. 3).
        for (first, patr) in [("Иван", "Иванов"), ("Фёдор", "Иванов"), ("Пётр", "Сидоров")] {
            save_entry(&conn, &birth(vec![person("father", first, patr, Some("Кулаев"), Some("Воспица"), "М")])).unwrap();
        }
        let masked = |typed: &str| -> Vec<String> {
            let Some((name, rest)) = person_mask(typed) else { return vec![] };
            let mut got: Vec<String> = conn.prepare(&statement("person_suggest_mask").unwrap()).unwrap()
                .query_map(rusqlite::named_params! { ":name": name, ":rest": rest, ":limit": 10, ":gender": "М" },
                           |r| r.get(0)).unwrap()
                .map(Result::unwrap).collect();
            got.sort();
            got
        };
        assert_eq!(masked("*** Иванов Кулаев"), vec!["Иван Иванов Кулаев", "Фёдор Иванов Кулаев"]);
        assert_eq!(masked("Ф*** Иванов Кулаев"), vec!["Фёдор Иванов Кулаев"]);
        assert_eq!(masked("ф*д*р иванов"), vec!["Фёдор Иванов Кулаев"], "«ё» как «е», без регистра");
        assert_eq!(masked("*** Кулаев"), vec!["Иван Иванов Кулаев", "Иван Кулаев", "Пётр Сидоров Кулаев", "Семён Петров Кулаев", "Фёдор Иванов Кулаев"],
                   "фамилия и после имени, и после отчества");
        assert!(masked("*** К").is_empty() && masked("***").is_empty());
        drop(conn);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn book_spelling_finds_person() {
        // Бэклог р. 3 п. 115 (Евгения): «пишу Агафью Галофтифонову, то
        // программа ее не видит» — написание книги находит документальную.
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест пропущен");
            return;
        }
        let path = std::env::temp_dir().join(format!("genmetric-bookspell-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let save = |kind: &str, form: &str, target: Option<&str>, book: Option<i64>| {
            conn.execute(&statement("alias_save").unwrap(), rusqlite::named_params! {
                ":kind": kind, ":form": form, ":form_norm": normalize_name(form), ":target": target, ":gender": None::<String>,
                ":book": book }).unwrap();
        };
        save("patr", "Галофтифонова", Some("Галактионова"), None);
        save("name", "Семион", Some("Симеон"), None);
        save("name", "Семенъ", Some("Семенъ"), Some(1));
        assert_eq!(book_spellings(&conn, "Агафья Галоф", false).unwrap(),
                   vec![("агафья галактионова".to_string(), "Отчество в документе: Галофтифонова".to_string())]);
        assert_eq!(book_spellings(&conn, "Семион ", false).unwrap(),
                   vec![("симеон ".to_string(), "Имя в документе: Семион".to_string())], "слово целиком — точно, пробел остаётся");
        assert!(book_spellings(&conn, "Семен", false).unwrap().is_empty(), "«как в книге» — не замена");
        assert!(book_spellings(&conn, "Агафья Галактионова", false).unwrap().is_empty());
        // ФИО списка: фамилия первой, имя вторым.
        assert_eq!(book_spellings(&conn, "Кулаева Агафья Галофтифонова", true).unwrap(),
                   vec![("кулаева агафья галактионова".to_string(), "Отчество в документе: Галофтифонова".to_string())]);
        // Память помнит пометки последнего сохранения (и только их).
        assert_eq!(doc_notes("Имя в документе: Семион; грамотен; Отчество в документе: Галофтифонова").as_deref(),
                   Some("Имя в документе: Семион; Отчество в документе: Галофтифонова"));
        assert_eq!(doc_notes("грамотен"), None);
        let remember = |note: Option<String>, clear: bool| {
            conn.execute(&statement("person_remember").unwrap(), rusqlite::named_params! {
                ":iof": "Агафья Галактионова Кулаева", ":iof_norm": "агафья галактионова кулаева", ":place": "Горелое",
                ":rank": None::<String>, ":gender": "Ж", ":name_surname": false, ":confession": None::<String>, ":doc_note": note,
                ":doc_clear": clear,
            }).unwrap();
        };
        let hint = || -> Option<String> {
            conn.query_row(&statement("person_suggest").unwrap(), rusqlite::named_params! {
                ":prefix": "агафья галактионова%", ":limit": 5, ":gender": None::<String>, ":place": None::<String>,
            }, |r| r.get(7)).unwrap()
        };
        remember(doc_notes("Отчество в документе: Галофтифонова"), false);
        assert_eq!(hint().as_deref(), Some("Отчество в документе: Галофтифонова"));
        remember(None, false);
        assert_eq!(hint().as_deref(), Some("Отчество в документе: Галофтифонова"),
                   "пересохранение записи без пометки память не стирает (ревьюер 16.12.2026)");
        remember(None, true);
        assert_eq!(hint(), None, "стёрли пометку в записи — память забыла");
        // Сохранение записи целиком: правка без пометки — память та же,
        // стёрли пометку в этой записи — забыла.
        assert!(conn.query_row(&statement("mention_note").unwrap(), rusqlite::named_params! { ":id": -1 }, |r| r.get::<_, Option<String>>(0)).optional().unwrap().is_none());
        assert_eq!(conn.prepare(&statement("mention_notes_before_edit").unwrap()).unwrap().column_count(), 2);
        let _ = std::fs::remove_file(&path);
    }

    /// Современное отчество незнакомого слова — по окончанию (п. 241).
    #[test]
    fn patronymic_modern_by_ending() {
        for (book, modern) in [
            ("Стафеев", "Стафеевич"), ("Стафеева", "Стафеевна"), ("Стафеевъ", "Стафеевич"),
            ("Фетисонов", "Фетисонович"), ("Фетисонова", "Фетисоновна"), ("Соловьёв", "Соловьёвич"),
            ("Ильин", "Ильич"), ("Ильина", "Ильинична"),
            // Уже современное и прочие окончания — как есть.
            ("Стафеевич", "Стафеевич"), ("Стафеевна", "Стафеевна"), ("Ильинична", "Ильинична"),
            ("Агеевны", "Агеевны"), ("Черных", "Черных"), ("Жданъ", "Ждан"), ("Лев", "Лев"), ("Ева", "Ева"), ("Нина", "Нина"),
        ] {
            assert_eq!(patr_modern_by_ending(book), modern, "{book}");
        }
    }

    /// «Оставить как в книге» (Бэклог р. 3 п. 116, Роман 14.12.2026):
    /// соответствие написания самому себе — слово известно, ни с чем не
    /// связано, окно сверки не нужно, замены и пометки нет.
    #[test]
    fn kept_as_in_book() {
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест пропущен");
            return;
        }
        let path = std::env::temp_dir().join(format!("genmetric-asis-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let before = parse_iof_in(&conn, "Гаврюша Фетисонов Кулаев").unwrap();
        assert!(!before.known_name, "до решения — окно сверки");
        let save = |kind: &str, form: &str, target: Option<&str>, gender: Option<&str>| {
            conn.execute(&statement("alias_save").unwrap(), rusqlite::named_params! {
                ":kind": kind, ":form": form, ":form_norm": normalize_name(form), ":target": target, ":gender": gender }).unwrap();
        };
        save("name", "Гаврюша", Some("Гаврюша"), Some("М"));
        let p = parse_iof_in(&conn, "Гаврюша Фетисонов Кулаев").unwrap();
        assert!(p.known_name && p.name_alias.is_none(), "имя как в книге — без замены");
        assert_eq!((p.first_name_modern.as_deref(), p.gender.as_deref()), (Some("Гаврюша"), Some("М")));
        assert_eq!(p.patr_unknown.as_deref(), Some("Фетисонов"), "отчество спрашивается отдельно");
        // Незнакомое перед фамилией — тоже по окончанию (п. 241), но второе имя
        // остаётся именем (ревьюер 28.12.2026).
        assert_eq!(p.patronymic_modern.as_deref(), Some("Фетисонович"));
        for (iof, second) in [("Анна Екатерина Шмидт", "Екатерина"), ("Иван Константин Мекк", "Константин")] {
            let two = parse_iof_in(&conn, iof).unwrap();
            assert_eq!((two.patronymic.as_deref(), two.patronymic_modern.as_deref(), two.surname.is_some()), (Some(second), Some(second), true), "{iof}");
        }
        save("patr", "Екатерина", Some("Екатерина"), None);
        assert_eq!(parse_iof_in(&conn, "Анна Екатерина Шмидт").unwrap().patronymic_modern.as_deref(), Some("Екатерина"),
                   "второе имя, оставленное «как в книге»");
        save("patr", "Фетисонов", Some("Фетисонов"), None);
        let p = parse_iof_in(&conn, "Гаврюша Фетисонов Кулаев").unwrap();
        assert_eq!((p.patronymic.as_deref(), p.patronymic_modern.as_deref(), p.surname.as_deref(), p.patr_unknown.as_deref(),
                    p.patr_alias.as_deref(), p.father_name.as_deref()),
                   (Some("Фетисонов"), Some("Фетисонович"), Some("Кулаев"), None, None, None),
                   "поле — книга, современное — по окончанию (п. 241)");
        // Пол отчество «как в книге» не даёт — не угадывается (п. 120,
        // Роман 14.12.2026); «ъ» на конце не мешает; пол — от имени.
        save("patr", "Фетисонова", Some("Фетисонова"), None);
        let w = parse_iof_in(&conn, "*** Фетисонова").unwrap();
        assert_eq!((w.patronymic.as_deref(), w.patronymic_modern.as_deref(), w.gender.as_deref(), w.surname.as_deref()),
                   (Some("Фетисонова"), Some("Фетисоновна"), None, None));
        // Пол, выбранный в окне отчества (имя пола не дало), — берётся
        // (ревьюер 14.12.2026).
        save("patr", "Агеевны", Some("Агеевны"), Some("Ж"));
        let k = parse_iof_in(&conn, "*** Агеевны").unwrap();
        assert_eq!(k.gender.as_deref(), Some("Ж"), "пол — из окна отчества");
        save("patr", "Ивановны", Some("Ивановны"), None);
        let g = parse_iof_in(&conn, "*** Ивановны").unwrap();
        assert_eq!((g.patronymic.as_deref(), g.gender.as_deref()), (Some("Ивановны"), None), "«Ивановны» — не мужской");
        save("patr", "Фетисоновъ", Some("Фетисоновъ"), None);
        let m = parse_iof_in(&conn, "Петр Фетисоновъ").unwrap();
        assert_eq!((m.patronymic_modern.as_deref(), m.gender.as_deref()), (Some("Фетисонович"), Some("М")));
        // «Это не отчество» (цели нет) — по-прежнему фамилия.
        save("patr", "Кулаев", None, None);
        let f = parse_iof_in(&conn, "Петр Кулаев").unwrap();
        assert_eq!((f.patronymic.as_deref(), f.surname.as_deref()), (None, Some("Кулаев")));
        // Окно сверки: по началу старой формы находится её основа с пометкой
        // («Иул» — «Юлиания», у Марии была только «Иулитта»).
        let found: Vec<(String, Option<String>)> = {
            let mut st = conn.prepare(&statement("dict_name_prefix").unwrap()).unwrap();
            st.query_map(rusqlite::named_params! { ":prefix": "иул%", ":gender": "Ж", ":limit": 12 },
                         |r| Ok((r.get(0)?, r.get(2)?))).unwrap().map(Result::unwrap).collect()
        };
        assert!(found.contains(&("Юлиания".to_string(), Some("Иулиания — старая форма".to_string()))), "{found:?}");
        assert!(found.contains(&("Иулитта".to_string(), None)), "{found:?}");
        // Отнесённое «как в книге» (п. 140, 15.12.2026): «Кирей» → «Кириак».
        // В записи — написание книги, поле не заменяется; современное и пол —
        // словарные; отчество детей «Поиск» выведет по «Кириак».
        let link = |kind: &str, form: &str, target: &str, gender: Option<&str>| {
            conn.execute(&statement("alias_save").unwrap(), rusqlite::named_params! {
                ":kind": kind, ":form": form, ":form_norm": normalize_name(form), ":target": target, ":gender": gender, ":book": 1 }).unwrap();
        };
        assert!(!parse_iof_in(&conn, "Кирей Петров Лаптев").unwrap().known_name, "до решения — окно");
        link("name", "Кирей", "Кириак", Some("М"));
        let k = parse_iof_in(&conn, "Кирей Петров Лаптев").unwrap();
        assert_eq!((k.known_name, k.first_name.as_deref(), k.first_name_modern.as_deref(), k.name_alias.as_deref(), k.gender.as_deref()),
                   (true, Some("Кирей"), Some("Кириак"), None, Some("М")), "запись — книга, современное — словарь");
        // Отчество, отнесённое к словарному: «Киреев» → «Кириаков».
        link("patr", "Киреев", "Кириаков", None);
        let s2 = parse_iof_in(&conn, "Андрей Киреев Лаптев").unwrap();
        assert_eq!((s2.patronymic.as_deref(), s2.patronymic_modern.as_deref(), s2.father_name.as_deref(), s2.patr_alias.as_deref(), s2.surname.as_deref()),
                   (Some("Киреев"), Some("Кириакович"), Some("Кириак"), None, Some("Лаптев")));
        // Окно отчества узнаёт «Киреев» через соответствие имени.
        conn.execute("DELETE FROM name_alias WHERE kind = 'patr' AND form_norm = 'киреев'", []).unwrap();
        let offered = crate::docnames::resolve_patr(&conn, "Киреев").unwrap();
        assert_eq!(offered.first().map(|d| d.name.as_str()), Some("Кириаков"), "{:?}", offered.iter().map(|d| &d.name).collect::<Vec<_>>());
        assert!(offered[0].comment.contains("Кирей → Кириак"), "{}", offered[0].comment);
        // Прежнее «как в книге» без связи — как было.
        link("name", "Жербил", "Жербил", Some("Ж"));
        let j = parse_iof_in(&conn, "Жербил").unwrap();
        assert_eq!((j.known_name, j.first_name_modern.as_deref(), j.gender.as_deref()), (true, Some("Жербил"), Some("Ж")));
        let patr: i64 = conn.prepare(&statement("dict_patr_prefix").unwrap()).unwrap()
            .query_map(rusqlite::named_params! { ":prefix": "иул%", ":gender": "Ж", ":limit": 12 },
                       |r| r.get::<_, Option<String>>(2)).unwrap().count() as i64;
        assert!(patr > 0, "окно отчеств — с той же третьей колонкой");
        // Связь со словарём («Изменить» на «ⓘ О программе») — снова замена.
        save("name", "Гаврюша", Some("Гавриил"), Some("М"));
        assert_eq!(parse_iof_in(&conn, "Гаврюша").unwrap().name_alias.as_deref(), Some("Гавриил"));
        drop(conn);
        let _ = std::fs::remove_file(&path);
    }

    /// «Имя не указано» и фамилии прихода (спека 2026-10-05, часть Б).
    /// П. 198 (Надежда, Роман 21.12.2026): отчество не из словаря не уходит в
    /// фамилию — «Артемьевич» узнаётся как «Артемиевич», а незнакомое слово на
    /// месте отчества перед фамилией — отчество как набрано, фамилия — одно
    /// слово. Двойная — только через дефис или скобки.
    #[test]
    fn patronymic_never_joins_surname() {
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест пропущен");
            return;
        }
        let path = std::env::temp_dir().join(format!("genmetric-p198-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let p = parse_iof_in(&conn, "Антоний Артемьевич Тестосумов").unwrap();
        assert_eq!((p.patronymic.as_deref(), p.father_name.is_some(), p.surname.as_deref(), p.patr_unknown.as_deref()),
                   (Some("Артемьевич"), true, Some("Тестосумов"), None), "«‑ьевич» = «‑иевич»");
        let w = parse_iof_in(&conn, "Домника Васильевна Тестосумова").unwrap();
        assert_eq!(w.surname.as_deref(), Some("Тестосумова"));
        let w2 = parse_iof_in(&conn, "Домника Василиевна Тестосумова").unwrap();
        assert_eq!((w2.father_name.is_some(), w2.surname.as_deref()), (true, Some("Тестосумова")), "и наоборот");
        // Отчества нет в словаре — окно спросит, а в фамилию оно не уходит.
        let u = parse_iof_in(&conn, "Иван Пискарев Сидоров").unwrap();
        assert_eq!((u.patronymic.as_deref(), u.surname.as_deref(), u.patr_unknown.as_deref()),
                   (Some("Пискарев"), Some("Сидоров"), Some("Пискарев")));
        // Два слова — по-прежнему: второе слово — фамилия, окно спрашивает.
        let two = parse_iof_in(&conn, "Иван Пискарев").unwrap();
        assert_eq!((two.patronymic.as_deref(), two.surname.as_deref(), two.patr_unknown.as_deref()), (None, Some("Пискарев"), Some("Пискарев")));
        // Слово, не похожее на отчество (частица), и заглушка после
        // отчества — как раньше: в фамилии, без окна (ревьюер 21.12.2026).
        let von = parse_iof_in(&conn, "Карл фон Мекк").unwrap();
        assert_eq!((von.patronymic.as_deref(), von.surname.as_deref(), von.patr_unknown.as_deref()), (None, Some("фон Мекк"), None));
        let stub = parse_iof_in(&conn, "Иван Пискарев ?").unwrap();
        assert_eq!((stub.patronymic.as_deref(), stub.surname.as_deref()), (None, Some("Пискарев ?")));
        // Скобки и дефис — двойная фамилия.
        let br = parse_iof_in(&conn, "Иван Иванович Иванов (Петров)").unwrap();
        assert_eq!(br.surname.as_deref(), Some("Иванов (Петров)"));
        let dash = parse_iof_in(&conn, "Иван Иванович Иванов-Петров").unwrap();
        assert_eq!(dash.surname.as_deref(), Some("Иванов-Петров"));
        // «Это не отчество» — решение человека: слово остаётся в фамилии.
        conn.execute(&statement("alias_save").unwrap(), rusqlite::named_params! {
            ":kind": "patr", ":form": "Пискарев", ":form_norm": "пискарев", ":target": None::<String>, ":gender": None::<String>, ":book": 0 }).unwrap();
        let np = parse_iof_in(&conn, "Иван Пискарев Сидоров").unwrap();
        assert_eq!((np.patronymic.as_deref(), np.surname.as_deref(), np.patr_unknown.as_deref()), (None, Some("Пискарев Сидоров"), None));
        assert_eq!(patr_spelling("артемьевич"), "артемиевич");
        assert_eq!(patr_spelling("василиевна"), "васильевна");
        assert_eq!(patr_spelling("иванович"), "иванович");
        drop(conn);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn no_name_and_surnames() {
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест пропущен");
            return;
        }
        let path = std::env::temp_dir().join(format!("genmetric-noname-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        for stub in ["*** Иванова Петрова", "* Иванова Петрова", "— Иванова Петрова", "Имя Иванова Петрова"] {
            let p = parse_iof_in(&conn, stub).unwrap();
            assert!(p.known_name && p.name_missing, "{stub}");
            assert_eq!((p.first_name.as_deref(), p.first_name_modern.as_deref()), (Some("***"), None), "{stub}");
            assert_eq!((p.patronymic.as_deref(), p.surname.as_deref(), p.gender.as_deref()),
                       (Some("Иванова"), Some("Петрова"), Some("Ж")), "{stub}");
        }
        // Роман 26.10.2026: «для отчества „Кузьмич“ система пишет отец: Казьма,
        // а для „Ефимович“ — отец: Евфим» — имя отца в современной форме.
        for (iof, father) in [("Яков Кузьмич Гузанов", "Кузьма"), ("Василий Ефимович Гузанов", "Ефим"), ("Наталия Андреевна", "Андрей")] {
            assert_eq!(parse_iof_in(&conn, iof).unwrap().father_name.as_deref(), Some(father), "{iof}");
        }
        let plain = parse_iof_in(&conn, "Мария Иванова").unwrap();
        assert!(plain.known_name && !plain.name_missing);
        // Отчество не читается (Роман 16.10.2026): «***» не прилипает к фамилии.
        for (text, surname) in [("Петр *** Поздняков", Some("Поздняков")), ("Петр ***", None), ("Петр нрзб Поздняков", Some("Поздняков"))] {
            let p = parse_iof_in(&conn, text).unwrap();
            assert_eq!((p.first_name.as_deref(), p.patronymic.as_deref(), p.surname.as_deref(), p.patr_unknown.as_deref()),
                       (Some("Петр"), Some("***"), surname, None), "{text}");
            assert!(p.known_name && p.gender.as_deref() == Some("М"), "{text}");
        }
        // Те же примеры — в scripts/test_names.mjs для копии правила в окне.
        for word in ["***", "*", "—", "?", "-", "Имя", "имя", "ИМЯ", "_", "...", "нрзб", "Нрзб.", "н/д", "Н/Д",
                     "неизвестно", "Неизв", "неизв.", "нет", "Нет", "б/и", "Б/и"] {
            assert!(is_no_name(word), "{word}");
        }
        for word in ["Иван", "2", "", "Имярек", "Им", "N", "*а", "Нета", "Неизвестнов", "нд"] {
            assert!(!is_no_name(word), "{word}");
        }

        let case = Case { id: 0, archive: None, fond: None, opis: None, delo: None, church: Some("Ц".into()),
                          village: Some("Тестово".into()), uyezd: None, guberniya: None, year: Some(1897), indexer: None };
        save_case(&conn, &case, false).unwrap();
        let person = |role: &str, first: &str, surname: &str| PersonInput { doc_dropped: false,
            role_code: role.into(), sort_order: 10, surname: Some(surname.into()), first_name: Some(first.into()),
            patronymic: Some("Иванова".into()), surname_modern: None, first_name_modern: None,
            patronymic_modern: Some("Ивановна".into()), maiden_surname: None, gender: Some("Ж".into()),
            rank: None, confession: None, place: None, note: None, uncertain: None, age_years: None,
            marriage_order: None, kinship: None, kin_of: None, age_months: None, age_weeks: None, age_days: None,
            age_text: None, death_cause: None,
        };
        let entry = EntryInput {
            id: None, case_id: 1, section: 1, page: None, no_male: None, no_female: Some(1),
            event_day: None, event_month: None, event_year: Some(1897), rite_day: None, rite_month: None,
            rite_year: Some(1897), note: None, uncertain: None, burial_place: None, scan_file: None,
            persons: vec![person("mother", "***", "Томилина"), person("godparent1", "Анна", "Томилина")],
        };
        save_entry(&conn, &entry).unwrap();
        let num = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(num("SELECT count(*) FROM person_index WHERE iof LIKE '***%'"), 0, "«***» в память персон не идёт");
        assert_eq!(num("SELECT count(*) FROM spouse_index WHERE wife_iof LIKE '***%'"), 0, "…и в память пар");
        assert_eq!(num("SELECT count(*) FROM usage_stat WHERE kind = 'first_name' AND value = '***'"), 0);
        assert_eq!(num("SELECT count FROM usage_stat WHERE kind = 'surname' AND scope = 'parish' AND value = 'Томилина'"), 2);
        let surnames_then = num("SELECT count(*) FROM person_mention WHERE surname = 'Томилина'");
        assert_eq!(surnames_then, 2);
        assert_eq!(seed_surnames(&conn).unwrap(), 0, "частоты фамилий уже есть — второй раз не заполняются");
        // Приход, набранный до подсказки фамилий: частоты считаются по записям.
        conn.execute("DELETE FROM usage_stat WHERE kind = 'surname'", []).unwrap();
        assert_eq!(seed_surnames(&conn).unwrap(), 1);
        assert_eq!(num("SELECT count FROM usage_stat WHERE kind = 'surname' AND scope = 'parish' AND value_norm = 'томилина'"), 2);
        // Отметка «такой фамилии ещё не было»: набранная фамилия известна в
        // обеих формах, опечатка — нет.
        assert!(!parse_iof_in(&conn, "Иван Петров Томилин").unwrap().surname_new, "мужская форма набранной «Томилина»");
        assert!(!parse_iof_in(&conn, "Анна Иванова Томилина").unwrap().surname_new);
        assert!(parse_iof_in(&conn, "Иван Петров Тамилин").unwrap().surname_new, "опечатка видна");
        assert!(!parse_iof_in(&conn, "Иван Петров").unwrap().surname_new, "нет фамилии — нет отметки");
        // Отметка «ИФ» (14.10.2026): второе слово — фамилия, даже если такое
        // отчество есть в справочнике; без отметки — как было.
        let plain = parse_iof_in(&conn, "Иван Петров").unwrap();
        assert!(plain.patronymic.is_some() && plain.surname.is_none(), "без отметки «Петров» — отчество");
        let marked = parse_iof_with(&conn, "Иван Петров", true).unwrap();
        assert_eq!((marked.patronymic.as_deref(), marked.patronymic_modern.as_deref(), marked.surname.as_deref(), marked.patr_unknown.as_deref()),
                   (None, None, Some("Петров"), None), "с отметкой — фамилия, сверки отчества нет");
        assert_eq!(marked.first_name_modern.as_deref(), Some("Иван"), "имя разбирается как обычно");
        let three = parse_iof_with(&conn, "Анна Ивановна Петрова", true).unwrap();
        assert_eq!(three.surname.as_deref(), Some("Ивановна Петрова"), "отметка при трёх словах — всё после имени фамилия (флажок для двух слов)");
        for known in ["Толстой", "Белый", "Ивановъ"] {
            conn.execute("INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count) VALUES ('surname', 'global', '', ?1, ?2, 1)",
                         rusqlite::params![known, normalize(known)]).unwrap();
        }
        for typed in ["Анна Иванова Толстая", "Анна Иванова Белая", "Иван Петров Иванов", "Анна Иванова Иванова"] {
            assert!(!parse_iof_in(&conn, typed).unwrap().surname_new, "{typed}");
        }
        conn.execute("DELETE FROM usage_stat WHERE kind = 'surname' AND value IN ('Толстой', 'Белый', 'Ивановъ')", []).unwrap();
        assert_eq!(surname_pair("Томский"), ("томский".into(), "томская".into()));
        assert_eq!(surname_pair("Томская"), ("томский".into(), "томская".into()));
        assert_eq!(surname_pair("Ивановъ"), ("иванов".into(), "иванова".into()));
        assert_eq!(surname_pair("Шевченко"), ("шевченко".into(), "шевченко".into()));
        assert_eq!(surname_pair("Толстой"), ("толстой".into(), "толстая".into()));
        assert_eq!(surname_pair("Белая"), ("белый".into(), "белая".into()));
        // Звание по умолчанию — по роли и полу, не по общим частотам перечня.
        let ranked = |role: &str, first: &str, gender: &str, rank: &str| PersonInput {
            rank: Some(rank.into()), gender: Some(gender.into()), confession: Some("православного".into()),
            ..person(role, first, "Томилина")
        };
        for (i, people) in [
            vec![ranked("mother", "Анна", "Ж", "законная жена его"), ranked("godparent1", "Мария", "Ж", "крестьянская девица")],
            vec![ranked("mother", "Дарья", "Ж", "законная жена его"), ranked("godparent1", "Иван", "М", "крестьянин")],
            vec![ranked("mother", "Анна", "Ж", "законная жена его"), ranked("godparent2", "Мария", "Ж", "крестьянская девица")],
        ].into_iter().enumerate() {
            save_entry(&conn, &EntryInput { id: None, case_id: 1, section: 1, page: None, no_male: None,
                no_female: Some(i as i64 + 2), event_day: None, event_month: None, event_year: Some(1897),
                rite_day: None, rite_month: None, rite_year: Some(1897), note: None, uncertain: None, burial_place: None, scan_file: None, persons: people }).unwrap();
        }
        assert_eq!(default_rank(&conn, "godparent%", Some("Ж"), None).unwrap().as_deref(), Some("крестьянская девица"));
        assert_eq!(default_rank(&conn, "godparent%", Some("М"), None).unwrap().as_deref(), Some("крестьянин"));
        assert_eq!(default_rank(&conn, "witness%", Some("М"), None).unwrap(), None, "поручителей ещё нет — подставлять нечего");
        // Вероисповедание идёт в частоты; у набранного раньше — считается один
        // раз на приход, имеющиеся частоты не занижаются, строки шаблона Excel
        // в частоты не идут.
        assert_eq!(num("SELECT count FROM usage_stat WHERE kind = 'confession' AND scope = 'parish' AND value = 'православного'"), 6);
        conn.execute("DELETE FROM usage_stat WHERE kind = 'confession'", []).unwrap();
        // Родственник умершего (п. 48, Олег 30.11.2026): своё звание — по своим
        // упоминаниям; общий шаблон родственников его по-прежнему не берёт.
        save_entry(&conn, &EntryInput { id: None, case_id: 1, section: 3, page: None, no_male: Some(40),
            no_female: None, event_day: None, event_month: None, event_year: Some(1897),
            rite_day: None, rite_month: None, rite_year: Some(1897), note: None, uncertain: None, burial_place: None, scan_file: None,
            persons: vec![PersonInput { confession: None, ..ranked("deceased_relative", "Петр", "М", "отставной рядовой") }] }).unwrap();
        assert_eq!(default_rank(&conn, "deceased_relative", Some("М"), None).unwrap().as_deref(), Some("отставной рядовой"));
        assert_eq!(default_rank(&conn, "deceased_relative", Some("М"), Some(1897)).unwrap().as_deref(), Some("отставной рядовой"));
        assert_eq!(default_rank(&conn, "%_relative", Some("М"), None).unwrap(), None, "родственника умершего общий шаблон не берёт");
        conn.execute_batch(
            "INSERT INTO place (id, name, name_norm, np_type, guberniya, uyezd, volost, origin)
             VALUES (7001, 'Лодзь', 'лодзь', 'г.', 'Петровская', 'Лодзинский', NULL, 'seed'),
                    (7002, 'Выселки Тестовые', 'выселки тестовые', 'д.', 'Костромская', 'Макарьевский', 'Завражная', 'user');
             UPDATE person_mention SET place_id = 7001 WHERE id = (SELECT min(id) FROM person_mention);
             INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count)
             VALUES ('uyezd', 'global', '', 'Макарьевский', 'макарьевский', 5);").unwrap();
        seed_usage(&conn).unwrap();
        assert_eq!(num("SELECT count FROM usage_stat WHERE kind = 'confession' AND scope = 'global' AND value = 'православного'"), 6);
        assert_eq!(num("SELECT count FROM usage_stat WHERE kind = 'uyezd' AND scope = 'global' AND value = 'Макарьевский'"), 5,
                   "частота от «Сохранить дело» не занижена подсчётом по пунктам");
        assert_eq!(num("SELECT count(*) FROM usage_stat WHERE kind = 'volost' AND value = 'Завражная'"), 2, "уезд был — волость всё равно посчитана");
        assert_eq!(num("SELECT count(*) FROM usage_stat WHERE value IN ('Петровская', 'Лодзинский')"), 0, "строки шаблона в частоты не идут");
        assert_eq!(num("SELECT count(*) FROM usage_stat WHERE kind = 'np_type' AND value = 'г.'"), 2, "а тип занятого пункта — идёт");
        conn.execute("DELETE FROM usage_stat WHERE kind = 'confession'", []).unwrap();
        seed_usage(&conn).unwrap();
        assert_eq!(num("SELECT count(*) FROM usage_stat WHERE kind = 'confession'"), 0, "второй раз не заполняется");
        conn.execute("UPDATE person_mention SET place_id = NULL WHERE place_id = 7001", []).unwrap();
        // Поля карточки пункта: частота растёт, самое частое — первым.
        for _ in 0..2 {
            remember_card(&conn, "volost", Some("Завражная")).unwrap();
        }
        remember_card(&conn, "volost", Some("Абрамовская")).unwrap();
        assert_eq!(num("SELECT count FROM usage_stat WHERE kind = 'volost' AND scope = 'global' AND value = 'Завражная'"), 3);
        // В выгрузке Familio имени у «***» нет.
        crate::export::familio_rows(&conn).unwrap();
        assert_eq!(num("SELECT count(*) FROM x_person WHERE role_code = 'mother' AND first_m IS NULL"), 1);
        assert_eq!(num("SELECT count(*) FROM x_person WHERE role_code = 'godparent1' AND first_m = 'Анна'"), 1);
        // Запись без года с убранным делом не падает.
        let mut loose = EntryInput { id: None, case_id: 999, section: 2, page: None, no_male: None, no_female: None,
            event_day: None, event_month: None, event_year: None, rite_day: None, rite_month: None, rite_year: None,
            note: None, uncertain: None, burial_place: None, scan_file: None, persons: vec![] };
        let moved = save_entry(&conn, &loose).unwrap();
        assert_eq!((moved.case_id, moved.fallback_case, moved.fallback_year), (1, true, Some(1897)));
        // Своё дело на месте — оговорки нет.
        loose.case_id = 1;
        let own = save_entry(&conn, &loose).unwrap();
        assert_eq!((own.case_id, own.fallback_case, own.fallback_year), (1, false, None));
        std::mem::drop(conn);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn wife_rank_by_husband() {
        // Примеры — из перечня званий заказчика.
        for (husband, wife) in [
            (Some("крестьянин"), "крестьянская жена"), (Some("крестьянский сын"), "крестьянская жена"),
            (Some("Крестьянин того же дому"), "крестьянская жена"), (Some("мещанин"), "мещанская жена"),
            (Some("солдат"), "солдатская жена"), (Some("отставной рядовой"), "солдатская жена"),
            (Some("уволенный в запас армии"), "солдатская жена"), (Some("запасной нижний чин"), "солдатская жена"),
            (Some("отставной унтер-офицер"), "солдатская жена"), (Some("запасной бомбардир наводчик"), "солдатская жена"),
            (Some("состоящий в военной службе"), "солдатская жена"),
            // Необычное звание — программа не выдумывает: просто «жена».
            (Some("священник"), "жена"), (Some("потомственный почетный гражданин"), "жена"),
            (Some("дворянин"), "жена"), (Some("умерший крестьянин"), "жена"), (Some("умерший солдат"), "жена"),
            (Some("отставной фельдшер"), "жена"), (Some("отставной церковник"), "жена"),
            (Some(""), "жена"), (None, "жена"),
        ] {
            assert_eq!(wife_rank(husband), wife, "муж: {husband:?}");
        }
    }

    /// П. 273 (Роман 29.12.2026): НП поля — книги ± 3 года — общая частота —
    /// последний набранный; причт и записи дальних лет — не в счёт.
    #[test]
    fn people_by_near_years() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!("../../../db/schema.sql")).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = OFF;").unwrap();
        conn.execute_batch("INSERT INTO place (id, name, name_norm) VALUES (901, 'Малово', 'малово'), (902, 'Дальнее', 'дальнее');
            INSERT INTO mk_case (id, year) VALUES (901, 1890), (902, 1908);
            INSERT INTO entry (id, case_id, section) VALUES (901, 901, 1), (902, 901, 1), (903, 902, 1), (904, 902, 1);
            INSERT INTO person_mention (entry_id, role_code, sort_order, first_name, patronymic, surname, place_id) VALUES
              (901, 'father', 20, 'Федор', 'Иванов', NULL, 902), (902, 'father', 20, 'Федор', 'Иванов', NULL, 902),
              (903, 'father', 20, ' Федор ', 'Иванов', 'Зайцев', 901), (904, 'clergy1', 100, 'Федор', 'Иванов', 'Попов', 901);").unwrap();
        let near = near_people(&conn, 1905).unwrap();
        assert_eq!(near.get(&("Федор Иванов Зайцев".into(), "Малово".into())), Some(&1), "{near:?}");
        assert_eq!(near.len(), 1, "дальние годы и причт — не в счёт: {near:?}");
        let order = |year: i64, place: Option<&str>, keep: usize| {
            // Порядок запроса: частые за все годы — первыми.
            let mut rows = vec![("Федор Иванов", Some("Дальнее")), ("Федор Иванов Зайцев", Some("Малово")), ("Федор Ильин", None)];
            nearest_first(&mut rows, &near_people(&conn, year).unwrap(), place, keep, |r| (r.0, r.1));
            rows.into_iter().map(|r| r.0).collect::<Vec<_>>()
        };
        assert_eq!(order(1908, None, 9), ["Федор Иванов Зайцев", "Федор Иванов", "Федор Ильин"]);
        assert_eq!(order(1890, None, 9), ["Федор Иванов", "Федор Иванов Зайцев", "Федор Ильин"]);
        assert_eq!(order(1908, Some("Дальнее"), 2), ["Федор Иванов", "Федор Иванов Зайцев"], "НП поля — главнее");
        assert_eq!(order(1950, None, 9)[0], "Федор Иванов", "рядом записей нет — порядок запроса");
    }

    /// П. 275 (Надежда, Роман 30.12.2026): звание выбранного жениха и невесты —
    /// как пишут в приходе; солдат, вдов и прочих не трогать.
    #[test]
    fn role_rank_by_parish() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(include_str!("../../../db/schema.sql")).unwrap();
        conn.execute_batch("PRAGMA foreign_keys = OFF;").unwrap();
        let rank = |role: &str, r: &str, y: Option<i64>| role_rank(&conn, role, r, y).unwrap();
        assert_eq!(rank("groom", "крестьянин", Some(1880)).as_deref(), Some("крестьянский сын"), "женихов ещё нет — как раньше");
        assert_eq!(rank("bride", "крестьянская девица", Some(1880)), None);
        conn.execute_batch("INSERT INTO mk_case (id, year) VALUES (901, 1880), (902, 1905);").unwrap();
        let mut id = 900;
        let mut add = |case: i64, role: &str, sex: &str, r: &str, n: i64| for _ in 0..n {
            id += 1;
            conn.execute("INSERT INTO entry (id, case_id, section) VALUES (?1, ?2, 2)", [id, case]).unwrap();
            conn.execute("INSERT INTO person_mention (entry_id, role_code, sort_order, first_name, gender, rank) VALUES (?1, ?2, 10, 'А', ?3, ?4)",
                         rusqlite::params![id, role, sex, r]).unwrap();
        };
        add(901, "groom", "М", "крестьянинъ", 2);
        add(901, "groom", "М", "отрок", 5);
        add(902, "groom", "М", "крестьянский сын", 3);
        add(902, "bride", "Ж", "крестьянская дочь-девица", 2);
        assert_eq!(rank("groom", "крестьянский сын", Some(1881)).as_deref(), Some("крестьянин"));
        assert_eq!(rank("groom", "Крестьянин", Some(1905)).as_deref(), Some("крестьянский сын"));
        assert_eq!(rank("groom", "крестьянин", Some(1893)).as_deref(), Some("крестьянский сын"), "рядом нет — по приходу");
        assert_eq!(rank("groom", "мещанин", Some(1880)).as_deref(), Some("мещанский сын"), "мещан не было — как раньше");
        for r in ["отставной рядовой", "псаломщик", "умершего крестьянина сын"] {
            assert_eq!(rank("groom", r, Some(1880)), None, "{r}");
        }
        assert_eq!(rank("bride", "крестьянская девица", Some(1905)).as_deref(), Some("крестьянская дочь-девица"));
        for r in ["крестьянская вдова", "крестьянская жена", "умершего крестьянина дочь-девица", "солдатская дочь", "мещанская дочь", "дочь псаломщика"] {
            assert_eq!(rank("bride", r, Some(1905)), None, "{r}");
        }
        assert_eq!(rank("witness1", "крестьянский сын", Some(1880)), None);
        // Рядом одни вдовы — девице звание по приходу, а не «вдова».
        conn.execute_batch("INSERT INTO mk_case (id, year) VALUES (903, 1915);
            INSERT INTO entry (id, case_id, section) VALUES (990, 903, 2);
            INSERT INTO person_mention (entry_id, role_code, sort_order, first_name, gender, rank) VALUES (990, 'bride', 10, 'А', 'Ж', 'крестьянская вдова');").unwrap();
        assert_eq!(rank("bride", "крестьянская девица", Some(1915)).as_deref(), Some("крестьянская дочь-девица"));
    }

    /// Порядок подсказки на копии прихода: время и верность. GENMETRIC_NEAR_DB=/копия
    /// cargo test -p genmetric-core --release near_real -- --ignored --nocapture
    #[test]
    #[ignore]
    fn near_real() {
        let conn = Connection::open(std::env::var("GENMETRIC_NEAR_DB").unwrap()).unwrap();
        let ms = |t: std::time::Instant| t.elapsed().as_secs_f64() * 1000.0;
        let t = std::time::Instant::now();
        let near = near_people(&conn, 1902).unwrap();
        println!("память лет: {} человек, {:.1} мс (раз после сохранения)", near.len(), ms(t));
        for prefix in ["и", "ив", "иван ", "федор иванов", "м"] {
            let mut took = [0.0, 0.0];
            let mut n = 0;
            for (slot, limit) in [(0, 20i64), (1, -1)] {
                for _ in 0..10 {
                    let t = std::time::Instant::now();
                    let mut stmt = conn.prepare(&statement("person_suggest").unwrap()).unwrap();
                    let mut rows = stmt.query_map(rusqlite::named_params! { ":prefix": format!("{prefix}%"), ":limit": limit, ":gender": Option::<String>::None, ":place": Option::<String>::None },
                        |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, i64>(4)?))).unwrap().collect::<Result<Vec<_>, _>>().unwrap();
                    if slot == 1 {
                        n = rows.len();
                        nearest_first(&mut rows, &near, None, 20, |r| (r.0.as_str(), r.1.as_deref()));
                    }
                    took[slot] += ms(t) / 10.0;
                }
            }
            println!("«{prefix}»: было {:.1} мс, стало {:.1} мс, строк {n}", took[0], took[1]);
        }
        let t = std::time::Instant::now();
        for r in ["крестьянин", "крестьянский сын"] { println!("жених «{r}» 1902 — {:?}", role_rank(&conn, "groom", r, Some(1902)).unwrap()); }
        println!("звание роли: {:.1} мс", ms(t) / 2.0);
    }
}
