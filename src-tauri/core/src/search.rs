//! Поиск персоны по приходу и её досье (спека 2026-10-09-okno-poiska-persony).
//!
//! Роман 09.10.2026: «Я хочу просто вбить интересующего человека и мгновенно
//! увидеть всё о нем… увидеть полный список всех его детей, а также все
//! события, где он был поручителем или восприемником». Сейчас это три
//! фильтра в выгрузке Excel: ИОФ → НП → галочки ролей.
//!
//! Записи в базе между собой не связаны (`person_id` пуст): «персона» здесь —
//! совпадение ИОФ в современном написании и НП, а не установленная личность.
//! В досье попадает то, где стоит её ИОФ: она — жених, отец, умершая,
//! восприемник, поручитель, родственник. С 17.10.2026 к этому прикрепляются
//! её собственное рождение и смерть младенцем, когда они однозначны
//! (`family.rs`, спека 2026-10-15-semya-celikom).
//!
//! Только чтение. Сопоставление слов — здесь, а не в SQL: сравнение без учёта
//! регистра в SQLite кириллицу не понимает (грабля про COLLATE NOCASE).

use std::collections::{BTreeMap, BTreeSet, HashMap};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::statement;
use crate::text::{normalize, normalize_name, normalize_words};

mod family;
mod reasons;
pub(crate) mod synonyms;
/// Словарь отчеств (`patronymics`): имя → мужское и женское.
pub use family::Patronymics;
use family::Person;

/// Что набрано на экране «Поиск».
#[derive(Deserialize, Default, Clone, Debug)]
pub struct Filter {
    /// Слова ИОФ — в любом порядке; каждое — начало имени, отчества или
    /// фамилии, а слово из трёх и более букв — и середина (`word_match`).
    pub query: String,
    /// Название пункта как в справочнике; пусто — все пункты.
    pub place: Option<String>,
    /// «Свои события»: жених или невеста, отец или мать, умерший.
    pub own: bool,
    /// «Участие»: восприемник, поручитель, родственник.
    pub part: bool,
    /// Причт — стоит в каждой записи, изначально выключен.
    pub clergy: bool,
    /// Роли, выключенные по отдельности (Роман 12.10.2026: «отдельные галочки
    /// по каждой конкретной роли»), — как их называет `role_class`.
    #[serde(default)]
    pub skip: Vec<String>,
    pub year_from: Option<i64>,
    pub year_to: Option<i64>,
}

/// Строка списка найденных: один ИОФ в одном НП.
#[derive(Serialize, Debug, PartialEq)]
pub struct PersonHit {
    /// Ключ персоны — с ним спрашивают досье.
    pub key: String,
    /// ИОФ в современном написании.
    pub iof: String,
    pub place: String,
    pub mentions: usize,
    pub year_from: Option<i64>,
    pub year_to: Option<i64>,
    /// Как ещё человек записан (женщина — с девичьей фамилией и фамилией
    /// мужа): до двух написаний, кроме заглавного.
    pub also: Vec<String>,
    /// Супруг, с которым он чаще всего записан: тёзки в строке «Возможно»
    /// различимы по нему (долг п. 71, проверяющий 17.10.2026).
    pub spouse: Option<String>,
    /// Роль первого упоминания: по ней экран включает нужную группу ролей,
    /// когда переходит к этой персоне (ссылка «Возможно»).
    pub role: String,
    /// Год собственного рождения, если оно прикреплено.
    pub born: Option<i64>,
    /// Своего рождения нет — примерные годы рождения [от, до] по возрасту
    /// или ролям (задача 8, `family::born_about`).
    pub born_about: Option<(i64, i64)>,
    /// Год смерти, если она есть и событий после неё нет.
    pub died: Option<i64>,
}

#[derive(Serialize, Debug)]
pub struct Found {
    pub persons: Vec<PersonHit>,
    /// Сколько персон подошло всего (в `persons` — не больше предела).
    pub total: usize,
}

/// Человек в записи — сама персона или тот, кто стоит рядом.
#[derive(Serialize, Debug, Clone)]
pub struct Mention {
    /// Ключ персоны — по нему (и по НП) открывают досье именно этого человека,
    /// а не самого частого из тех, кого находит его ИОФ.
    pub key: String,
    pub role_code: String,
    /// ИОФ как в записи.
    pub iof: String,
    /// ИОФ в современном написании — им ищут досье этого человека.
    pub iof_modern: String,
    pub place: String,
    pub rank: Option<String>,
    pub gender: Option<String>,
    /// Возраст как в книге («3 мес») или число лет.
    pub age: Option<String>,
    pub death_cause: Option<String>,
    pub marriage_order: Option<String>,
    pub kinship: Option<String>,
    /// Чей родственник: «восприемника №2» (задача 7).
    pub kin_of: Option<String>,
    /// У поручителя — сторона («по жениху»), у прочих — примечание.
    pub note: Option<String>,
    /// Строка документа-списка: «Список избирателей» 1917 (этап 2а).
    pub list: Option<String>,
    /// Год смерти этого человека (его досье), если он умер: «†» у детей в
    /// «Семье» (Роман 16.10.2026: смерти детей-младенцев «абсолютно
    /// необходимо сохранить»).
    pub died: Option<i64>,
}

/// Событие досье: запись, в которой персона упомянута.
#[derive(Serialize, Debug)]
pub struct Event {
    pub entry_id: i64,
    /// 1 — рождение, 2 — брак, 3 — смерть.
    pub section: i64,
    pub year: Option<i64>,
    pub day: Option<i64>,
    pub month: Option<i64>,
    pub page: Option<String>,
    pub note: Option<String>,
    /// Файл скана разворота этой записи — ссылка «скан» в досье.
    pub scan_file: Option<String>,
    /// Год книги записи (её дело): папка сканов — у дела.
    pub book_year: Option<i64>,
    /// Архивное дело записи (схема 15): скан — из папки её дела.
    pub book_arch: Option<i64>,
    /// Сама персона в этой записи.
    pub me: Mention,
    /// Остальные люди записи, кроме причта, — в порядке записи.
    pub others: Vec<Mention>,
}

#[derive(Serialize, Debug)]
pub struct Dossier {
    pub iof: String,
    pub place: String,
    /// Звания, какие встречались, — от частого к редкому.
    pub ranks: Vec<String>,
    pub mentions: usize,
    pub events: Vec<Event>,
    /// Год собственного рождения, если оно прикреплено, и год смерти.
    pub born: Option<i64>,
    pub born_about: Option<(i64, i64)>,
    pub died: Option<i64>,
    /// «Возможно, тот же человек» — без слияния (спека, «Общее»).
    pub possible: Vec<PersonHit>,
    /// Доводы к каждой строке «Возможно», в том же порядке (`reasons.rs`).
    pub reasons: Vec<reasons::Reasons>,
    /// Дети, у которых мать не записана, — «возможно» (Олег, Бэклог р. 3
    /// п. 105, Роман 11.12.2026): жене — дети мужа от венчания до её смерти;
    /// тёзке отца подходящего возраста без своей семьи — дети отца.
    pub maybe_children: Vec<MaybeChild>,
    /// Свои дети без записанной матери, которые могут быть детьми тёзки, —
    /// номера записей: в своём досье они тоже «возможно».
    pub maybe_own: Vec<i64>,
}

/// Больше персон список не показывает — «уточните запрос».
pub const PERSON_LIMIT: usize = 200;

struct Row {
    entry_id: i64,
    /// Место человека в записи — с номером записи это ключ досье ребёнка и
    /// частей (`family::stable`): номер упоминания меняется при пересохранении.
    sort_order: i64,
    /// Девичья фамилия из поля «Девичья фамилия» — заголовок досье женщины.
    maiden: String,
    role: String,
    first: String,
    patr: String,
    surname: String,
    first_modern: String,
    patr_modern: String,
    gender: Option<String>,
    rank: Option<String>,
    place: String,
    age: Option<String>,
    death_cause: Option<String>,
    marriage_order: Option<String>,
    kinship: Option<String>,
    kin_of: Option<String>,
    note: Option<String>,
    section: i64,
    year: Option<i64>,
    day: Option<i64>,
    month: Option<i64>,
    page: Option<String>,
    entry_note: Option<String>,
    scan_file: Option<String>,
    book_year: Option<i64>,
    book_arch: Option<i64>,
    /// Строка списка (роль «list», `entry_id` — номер строки со знаком
    /// минус: номера строк и записей пересекаются): «Список избирателей» 1917.
    list: Option<String>,
    /// Ключ персоны и слова, по которым её находят, — считаются один раз при
    /// чтении: поиск идёт на каждую набранную букву.
    key: String,
    words: Vec<String>,
    place_norm: String,
    /// Возраст годами и «младенец» (месяцы, недели, дни без лет) — для связей.
    age_years: Option<i64>,
    age_small: bool,
    /// Имя и отчество в современном написании, основа фамилии — нормализованные.
    first_n: String,
    /// Имя, сведённое к общему корню вариантов словаря (`search_name_links`).
    first_c: String,
    patr_n: String,
    /// Отчество старого вида («Емельянова») у ребёнка, которому оно выведено
    /// по отцу: в записи его нет (Олег 28.12.2026, п. 254). Нормализованное.
    patr_old: Vec<String>,
    sur_base: String,
    /// Полное ИОФ ребёнка и умершего младенца (`family::derive`).
    full: Option<String>,
    /// ИО отца и матери в записи (у умершего — родственника) — `family.rs`.
    father_io: String,
    mother_io: String,
    /// Персона (досье), к которой относится упоминание.
    person: usize,
}

/// Упоминания прихода в памяти. До 10.10.2026 поиск и досье читали их из
/// базы каждый раз — на ста тысячах упоминаний по 0,3 с на каждую букву.
/// Кто держит `Index` между вызовами, сам следит, что база не изменилась
/// (`changes`). Персоны и связи между записями (`family.rs`) считаются здесь
/// же, при чтении.
pub struct Index {
    rows: Vec<Row>,
    persons: Vec<Person>,
    /// (ключ, НП) → персона.
    by_key: HashMap<(String, String), usize>,
    /// (ИОФ как в книге, НП) → персоны: подсказка ищет по нему умерших.
    by_book: HashMap<(String, String), Vec<usize>>,
    /// Супруг упоминания (`family::spouses`): строка «Возможно» называет его.
    spouse: Vec<Option<usize>>,
    /// Фамилия мужа у женщины, записанной после венчания под девичьей
    /// (`married_of`, п. 180) — по персоне.
    married: Vec<Option<String>>,
    /// Имя → другие его написания из словаря («Агафия» — «Агафья», п. 256).
    spellings: HashMap<String, Vec<String>>,
}

/// Пары словаря, которые на деле разные имена (Роман 29.12.2026: «Виктор и
/// Викторин, Флор и Флорентий, Герман и Германик — все имена разные»; остальные —
/// по тому же признаку, п. 256).
const APART: &[(&str, &str)] = &[("виктор", "викторин"), ("виктор", "викторий"), ("герман", "германик"), ("флор", "флорентий"),
    ("флор", "флориан"), ("филимон", "филон"), ("феолент", "феопемпт"), ("силван", "сильвиан"), ("фома", "фомаида")];

/// Другое написание того же имени по словарю (оба нормализованы): не короче
/// четырёх букв — по «Ива», недописанному «Ивану», нашлись бы «Иов» и «Фива»;
/// решения Романа (Никита ≠ Аникита) важнее словаря.
fn same_by_dict(a: &str, b: &str) -> bool {
    let long = |w: &str| w.chars().count() >= 4;
    a != b && long(a) && long(b) && !synonyms::synonyms().differ(a, b) && !APART.iter().any(|&p| p == (a, b) || p == (b, a))
}

impl Index {
    pub fn load(conn: &Connection) -> Result<Index, String> {
        let mut rows = load(conn)?;
        let mut dict = family::Patronymics::new();
        {
            let mut stmt = conn.prepare(&statement("search_patronymics")?).map_err(|e| e.to_string())?;
            let found = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?)))
                .map_err(|e| e.to_string())?;
            for row in found {
                let (name, m, f) = row.map_err(|e| e.to_string())?;
                dict.insert(normalize_name(&name), (m.unwrap_or_default(), f.unwrap_or_default()));
            }
        }
        let old = old_patronymics(conn)?;
        // Варианты имён — одним корнем (union-find по связям словаря).
        let mut roots: HashMap<String, String> = HashMap::new();
        let mut spellings: HashMap<String, Vec<String>> = HashMap::new();
        {
            fn find(roots: &mut HashMap<String, String>, x: &str) -> String {
                let mut cur = x.to_string();
                while let Some(next) = roots.get(&cur).filter(|n| **n != cur).cloned() {
                    cur = next;
                }
                cur
            }
            let mut stmt = conn.prepare(&statement("search_name_links")?).map_err(|e| e.to_string())?;
            let links = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?)))
                .map_err(|e| e.to_string())?;
            for link in links {
                let (name, base, variant) = link.map_err(|e| e.to_string())?;
                let raw_a = normalize_name(&name);
                for b in base.iter().chain(variant.iter()).flat_map(|v| v.split(',')).map(normalize_name).filter(|b| same_by_dict(&raw_a, b)) {
                    for (x, y) in [(&raw_a, &b), (&b, &raw_a)] {
                        let list = spellings.entry(x.clone()).or_default();
                        if !list.contains(y) { list.push(y.clone()) }
                    }
                }
                let a = find(&mut roots, &raw_a);
                for other in [base, variant].into_iter().flatten().filter(|v| !v.trim().is_empty()) {
                    // Таблица синонимов считает их разными — связь не берём (п. 43).
                    if synonyms::synonyms().differ(&raw_a, &normalize_name(&other)) {
                        continue;
                    }
                    let b = find(&mut roots, &normalize_name(&other));
                    if a != b {
                        let (lo, hi) = if a < b { (a.clone(), b) } else { (b, a.clone()) };
                        roots.insert(hi, lo);
                    }
                }
            }
            let names: Vec<String> = roots.keys().cloned().collect();
            for n in names {
                let r = find(&mut roots, &n);
                roots.insert(n, r);
            }
        }
        for row in rows.iter_mut() {
            // Корень вариантов — от записанного имени: сведённое синонимами
            // (задача 13) может не входить в словарь, и связь вариантов
            // терялась бы (ревьюер 27.11.2026).
            let raw = normalize_name(row.modern()[0]);
            row.first_c = roots.get(&raw).cloned().unwrap_or(raw);
        }
        family::derive(&mut rows, &dict, &old);
        let (mut persons, mut spouse) = family::build(&mut rows);
        // Люди из списков — после склейки записей: с метриками — «возможно»
        // (этап 2а), единственный подходящий — одно досье (п. 186).
        family::add_lists(&mut rows, &mut persons, load_lists(conn)?);
        spouse.resize(rows.len(), None);
        let mut by_key = HashMap::new();
        for (n, p) in persons.iter().enumerate() {
            by_key.insert((p.key.clone(), p.place.clone()), n);
        }
        let mut by_book: HashMap<(String, String), Vec<usize>> = HashMap::new();
        // Люди списков — не в «†» подсказки: года смерти у них нет, и тёзка
        // из списка снимал бы отметку с умершего (проверяющий 16.12.2026).
        for row in rows.iter().filter(|r| r.role != "list" && !matches!(kind_of(&r.role), Kind::Child | Kind::Clergy)) {
            let list = by_book.entry((normalize_words(&row.iof()), row.place_norm.clone())).or_default();
            if !list.contains(&row.person) {
                list.push(row.person);
            }
        }
        let married = (0..persons.len()).map(|n| married_of(&rows, &persons[n], &spouse)).collect();
        Ok(Index { rows, persons, by_key, by_book, spouse, married, spellings })
    }
    pub fn len(&self) -> usize {
        self.rows.len()
    }
    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }
}

/// Фамилия мужа в женской форме — у женщины с венчанием, чьё последнее
/// событие записано без фамилии или под той же, что у невесты (Олег, п. 34 и
/// доп. 3; Бэклог р. 3 п. 180, спека 2026-12-17-spisok-i-metrika-familiya-muzha:
/// все её записи под девичьей — заголовок и поиск по фамилии мужа молчали).
/// Последний муж; фамилия жениха с «?» или не из букв — нет.
fn married_of(rows: &[Row], p: &Person, spouse: &[Option<usize>]) -> Option<String> {
    if p.merged_into.is_some() {
        return None;
    }
    let all: Vec<&Row> = p.rows.iter().map(|&i| &rows[i]).collect();
    let last = Index::woman_last(&all)?;
    let wed = p.rows.iter().copied().filter(|&i| rows[i].role == "bride")
        .max_by_key(|&i| (rows[i].year.unwrap_or(i64::MIN), rows[i].month.unwrap_or(0), rows[i].day.unwrap_or(0), i))?;
    let groom = spouse.get(wed).copied().flatten().map(|g| rows[g].surname.trim())?;
    if groom.is_empty() || !groom.chars().all(|c| c.is_alphabetic() || c == '-') {
        return None;
    }
    let wife = crate::wife_surnames::feminine(groom);
    let key = |s: &str| crate::records::surname_pair(s).0;
    let (now, had) = (last.surname.trim(), rows[wed].surname.trim());
    (key(now) != key(&wife) && (now.is_empty() || key(now) == key(had))).then_some(wife)
}

/// Сколько строк изменило это соединение с открытия: число растёт с каждым
/// сохранением, правкой и импортом — по нему видно, что память поиска
/// устарела. У нового соединения счёт свой, поэтому при смене прихода память
/// сбрасывают отдельно.
pub fn changes(conn: &Connection) -> Result<i64, String> {
    conn.query_row("SELECT total_changes()", [], |r| r.get(0)).map_err(|e| e.to_string())
}

/// К какой из трёх групп относится роль. Ребёнок в записи о рождении — не
/// «персона»: у него одно имя, и по нему его не отличить от сотен тёзок.
#[derive(PartialEq, Clone, Copy)]
enum Kind { Own, Part, Clergy, Child }

/// Группа упоминания: как у роли, но смерть своего ребёнка (родственник
/// умершего «отец», «мать») — «свои события», не «участие» (Роман
/// 19.10.2026).
fn row_kind(row: &Row) -> Kind {
    if row.role.starts_with("deceased_") {
        let kin = normalize(row.kinship.as_deref().unwrap_or(""));
        if kin.starts_with("отец") || kin.starts_with("мать") {
            return Kind::Own;
        }
    }
    kind_of(&row.role)
}

fn kind_of(role: &str) -> Kind {
    match role {
        "child" => Kind::Child,
        "groom" | "bride" | "father" | "mother" | "deceased" => Kind::Own,
        r if crate::records::is_clergy(r) => Kind::Clergy,
        _ => Kind::Part,
    }
}

/// Роль без номера: «godparent2» → «godparent», «clergy1» → «clergy». По этим
/// именам экран выключает роли по отдельности (`Filter::skip`).
/// Родители и супруги из импорта Excel («bride_parent», «deceased_spouse»)
/// идут с родственниками своей стороны — отдельной галочки у них нет.
pub fn role_class(role: &str) -> &str {
    match role.trim_end_matches(|c: char| c.is_ascii_digit()) {
        // Исповедовавший (п. 113) — с причтом: отдельной галочки нет.
        "confessor" => "clergy",
        "groom_parent" => "groom_relative",
        "bride_parent" => "bride_relative",
        "deceased_parent" | "deceased_spouse" => "deceased_relative",
        other => other,
    }
}

/// Как набранное слово подходит слову персоны: 2 — с начала, 1 — в середине,
/// 0 — никак. В середине ищем только слово из трёх и более букв: по обрывку
/// «рьева» находится «Григорьева» (второй тестировщик, 12.10.2026 — текст,
/// ушедший в корешок), а «ив» в середине нашло бы половину прихода.
fn word_match(have: &str, typed: &str) -> u8 {
    if have.starts_with(typed) { 2 }
    else if typed.chars().count() >= 3 && have.contains(typed) { 1 }
    else { 0 }
}

fn blank(v: Option<String>) -> Option<String> {
    v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn load(conn: &Connection) -> Result<Vec<Row>, String> {
    let mut stmt = conn.prepare(&statement("search_mentions")?).map_err(|e| e.to_string())?;
    let text = |r: &rusqlite::Row, i: usize| -> rusqlite::Result<String> {
        Ok(r.get::<_, Option<String>>(i)?.unwrap_or_default().trim().to_string())
    };
    let rows = stmt
        .query_map([], |r| {
            let years: Option<i64> = r.get(12)?;
            let (months, weeks, days): (Option<i64>, Option<i64>, Option<i64>) = (r.get(13)?, r.get(14)?, r.get(15)?);
            let age_text = blank(r.get(16)?);
            // Возраст — как в книге, если он записан текстом; иначе по частям.
            // Одни годы — числом (слово «лет» допишет окно); годы с месяцами —
            // с единицей у каждой части, иначе вышло бы «1 2 мес».
            let age = age_text.or_else(|| {
                let only_years = months.is_none() && weeks.is_none() && days.is_none();
                let parts: Vec<String> = [(years, "г."), (months, "мес"), (weeks, "нед"), (days, "дн")]
                    .iter()
                    .filter_map(|(v, unit)| v.map(|n| if *unit == "г." && only_years { n.to_string() } else { format!("{n} {unit}") }))
                    .collect();
                if parts.is_empty() { None } else { Some(parts.join(" ")) }
            });
            let mut row = Row {
                entry_id: r.get(1)?,
                sort_order: r.get::<_, Option<i64>>(3)?.unwrap_or(0),
                maiden: String::new(),
                role: r.get(2)?,
                first: text(r, 4)?,
                patr: text(r, 5)?,
                surname: text(r, 6)?,
                first_modern: text(r, 7)?,
                patr_modern: text(r, 8)?,
                gender: blank(r.get(9)?),
                rank: blank(r.get(10)?),
                place: text(r, 11)?,
                age,
                death_cause: blank(r.get(17)?),
                marriage_order: blank(r.get(18)?),
                kinship: blank(r.get(19)?),
                kin_of: blank(r.get(31)?),
                book_arch: r.get(32)?,
                note: blank(r.get(20)?),
                section: r.get(21)?,
                year: r.get(22)?,
                day: r.get(23)?,
                month: r.get(24)?,
                page: blank(r.get(25)?),
                entry_note: blank(r.get(26)?),
                scan_file: blank(r.get(27)?),
                book_year: r.get(28)?,
                list: None,
                key: String::new(),
                words: Vec::new(),
                place_norm: String::new(),
                age_years: years,
                age_small: years.unwrap_or(0) == 0 && (months.is_some() || weeks.is_some() || days.is_some()),
                first_n: String::new(),
                first_c: String::new(),
                patr_n: String::new(),
                patr_old: Vec::new(),
                sur_base: String::new(),
                full: None,
                father_io: String::new(),
                mother_io: String::new(),
                person: usize::MAX,
            };
            // Причт — с селом церкви из «Дела», только при чтении: в запись и
            // выгрузки его НП не идёт (Роман 16.10.2026, ответ 8).
            if row.place.is_empty() && crate::records::is_clergy(&row.role) {
                row.place = text(r, 30)?;
            }
            row.maiden = text(r, 29)?;
            row.keyed();
            Ok(row)
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// Люди из документов-списков (этап 2а, спека 2026-12-16-spiski-v-poiske-i-pravki):
/// строка с разобранным именем — упоминание с ролью «list». Год — год
/// списка, примечание — значения колонок строки, кроме ФИО.
fn load_lists(conn: &Connection) -> Result<Vec<Row>, String> {
    let mut stmt = conn.prepare(&statement("search_list_rows")?).map_err(|e| e.to_string())?;
    let text = |r: &rusqlite::Row, i: usize| -> rusqlite::Result<String> {
        Ok(r.get::<_, Option<String>>(i)?.unwrap_or_default().trim().to_string())
    };
    let rows = stmt
        .query_map([], |r| {
            let years: Option<i64> = r.get(8)?;
            let months: Option<i64> = r.get(9)?;
            let vals = crate::lists::parse_vals(&text(r, 13)?);
            let columns = crate::lists::parse_columns(r.get::<_, Option<String>>(14)?.as_deref());
            let value = |kind: &str| columns.iter().find(|c| c.kind == kind).and_then(|c| vals.get(&c.id)).cloned().filter(|v| !v.trim().is_empty());
            // Строка досье: значения колонок по порядку, кроме ФИО и пола.
            let shown: Vec<String> = columns.iter()
                .filter(|c| !matches!(c.kind.as_str(), "fio" | "sex"))
                .filter_map(|c| vals.get(&c.id).map(|v| v.trim().to_string()).filter(|v| !v.is_empty()))
                .collect();
            let title = text(r, 15)?;
            let year: Option<i64> = r.get(16)?;
            let label = [if title.is_empty() { "Список".to_string() } else { format!("«{title}»") },
                         year.map(|y| y.to_string()).unwrap_or_default()]
                .into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
            let mut row = Row {
                entry_id: -r.get::<_, i64>(0)?,
                sort_order: 0,
                maiden: String::new(),
                role: "list".into(),
                first: text(r, 1)?,
                patr: text(r, 2)?,
                surname: text(r, 3)?,
                first_modern: text(r, 4)?,
                patr_modern: text(r, 5)?,
                gender: blank(r.get(6)?),
                rank: value("estate"),
                place: text(r, 7)?,
                age: value("age"),
                death_cause: None,
                marriage_order: None,
                kinship: None,
                kin_of: None,
                book_arch: r.get(17)?,
                note: (!shown.is_empty()).then(|| shown.join(", ")),
                section: 4,
                year,
                day: None,
                month: None,
                page: blank(r.get(10)?),
                entry_note: blank(r.get(11)?),
                scan_file: blank(r.get(12)?),
                book_year: year,
                list: Some(label),
                key: String::new(),
                words: Vec::new(),
                place_norm: String::new(),
                age_years: years,
                age_small: years.unwrap_or(0) == 0 && months.is_some(),
                first_n: String::new(),
                first_c: String::new(),
                patr_n: String::new(),
                patr_old: Vec::new(),
                sur_base: String::new(),
                full: None,
                father_io: String::new(),
                mother_io: String::new(),
                person: usize::MAX,
            };
            row.keyed();
            Ok(row)
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

impl Row {
    /// Слова поиска, нормализованный НП и ключ персоны — один раз при
    /// чтении (поиск идёт на каждую букву).
    fn keyed(&mut self) {
        self.words = [&self.first, &self.patr, &self.surname, &self.first_modern, &self.patr_modern]
            .iter().filter(|s| !s.is_empty()).map(|s| normalize_name(s)).collect();
        self.place_norm = normalize(&self.place);
        // Девичья фамилия — ещё одно слово, по которому женщину находят.
        if !self.maiden.is_empty() {
            self.words.push(normalize_name(&self.maiden));
        }
        // Синонимы имён (задача 13): имя и отчество — к представителю
        // группы, только для сравнения; ключ персоны — из них.
        let syn = synonyms::synonyms();
        let female = self.female();
        let [first, patr, surname] = self.modern().map(normalize_name);
        // Записи до п. 241 хранят «Стафеев» и в современном — ключ у них тот
        // же, что у новых «Стафеевич»; на экран — записанное.
        let patr = crate::records::patr_modern_by_ending(&patr);
        (self.first_n, self.patr_n) = (syn.first(&first, female), syn.patronymic(&patr));
        self.key = [self.first_n.clone(), self.patr_n.clone(), surname]
            .into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
        self.sur_base = if self.surname.is_empty() { String::new() } else { crate::records::surname_pair(&self.surname).0 };
    }
    /// Слово запроса — старое отчество ребёнка, выведенное по отцу (п. 254):
    /// «Емельянова», «Никитин»; или той же группы имён: отец Иоанн — «Иванова».
    /// Слово — целиком (без последней «а» — ещё не дописано): иначе «Сидор
    /// Лапин» находил бы и сына Сидора — «Сидоров».
    /// Зовётся только для запроса из двух слов и больше: по одному «Иванова»
    /// вышли бы дочери всех Иванов.
    fn old_patr_fits(&self, w: &str) -> bool {
        !self.patr_old.is_empty()
            && (self.patr_old.iter().any(|p| p == w || p.strip_suffix('а') == Some(w))
                || synonyms::synonyms().patronymic(w) == self.patr_n)
    }
    /// Пол для синонимов имени: записанный, иначе по роли.
    fn female(&self) -> Option<bool> {
        match self.gender.as_deref() {
            Some("Ж") => Some(true),
            Some("М") => Some(false),
            _ => match self.role.trim_end_matches(|c: char| c.is_ascii_digit()) {
                "mother" | "bride" => Some(true),
                "father" | "groom" => Some(false),
                _ => None,
            },
        }
    }
    fn modern(&self) -> [&str; 3] {
        [if self.first_modern.is_empty() { &self.first } else { &self.first_modern },
         if self.patr_modern.is_empty() { &self.patr } else { &self.patr_modern },
         &self.surname]
    }
    fn iof(&self) -> String {
        [self.first.as_str(), &self.patr, &self.surname].iter().filter(|s| !s.is_empty()).cloned().collect::<Vec<_>>().join(" ")
    }
    fn iof_modern(&self) -> String {
        if let Some(full) = &self.full {
            return full.clone();
        }
        self.modern().iter().filter(|s| !s.is_empty()).cloned().collect::<Vec<_>>().join(" ")
    }
    /// Ключ персоны: ИОФ в современном написании, без регистра, «ё» и «ъ».
    /// Слова, по которым её находят, — книжное и современное написание
    /// (`words`). Оба считает `load`.
    fn key(&self) -> String {
        self.key.clone()
    }
    fn mention(&self, persons: &[Person]) -> Mention {
        let person = persons.get(self.person);
        Mention {
            key: person.map_or_else(|| self.key(), |p| p.key.clone()), role_code: self.role.clone(), iof: self.iof(), iof_modern: self.iof_modern(),
            // Место — персоны: с ним досье и спрашивают (ревьюер 17.10.2026).
            place: person.map_or_else(|| self.place.clone(), |p| p.place.clone()),
            rank: self.rank.clone(), gender: self.gender.clone(), age: self.age.clone(),
            death_cause: self.death_cause.clone(), marriage_order: self.marriage_order.clone(),
            kinship: self.kinship.clone(), kin_of: self.kin_of.clone(), note: self.note.clone(),
            list: self.list.clone(),
            died: person.and_then(|p| p.died),
        }
    }
}

/// Подходит ли упоминание под отборы экрана (кроме слов ИОФ).
fn passes(row: &Row, f: &Filter, place: &Option<String>) -> bool {
    let wanted = match row_kind(row) {
        Kind::Own => f.own,
        Kind::Part => f.part,
        Kind::Clergy => f.clergy,
        // Своё рождение — «свои события» (спека 2026-10-15-semya-celikom, п. 1.1).
        Kind::Child => f.own,
    };
    if !wanted || row.first.is_empty() || row.first == crate::records::NO_NAME {
        return false;
    }
    if f.skip.iter().any(|s| s == role_class(&row.role)) {
        return false;
    }
    if let Some(p) = place {
        if &row.place_norm != p {
            return false;
        }
    }
    if let Some(from) = f.year_from {
        if row.year.map_or(true, |y| y < from) { return false; }
    }
    if let Some(to) = f.year_to {
        if row.year.map_or(true, |y| y > to) { return false; }
    }
    true
}

fn place_key(f: &Filter) -> Option<String> {
    f.place.as_deref().map(normalize).filter(|p| !p.is_empty())
}

/// Найденные персоны: одна строка — один ИОФ в одном НП. Запрос короче двух
/// букв — пусто: по одной букве подошла бы половина прихода.
pub fn find(conn: &Connection, f: &Filter) -> Result<Found, String> {
    Ok(find_in(&Index::load(conn)?, f))
}

/// То же по упоминаниям, уже прочитанным в память.
pub fn find_in(index: &Index, f: &Filter) -> Found {
    let words: Vec<String> = f.query.split_whitespace().map(normalize_name).filter(|w| !w.is_empty()).collect();
    if words.iter().map(|w| w.chars().count()).sum::<usize>() < 2 {
        return Found { persons: Vec::new(), total: 0 };
    }
    let place = place_key(f);
    // Слово запроса — и синонимом (Бэклог р. 3 п. 135, Роман 14.12.2026: по
    // «Юзеф» не находился «Иосиф»): целое имя из таблицы синонимов подходит
    // персоне той же группы имени, отчество — той же группы отчества. Такое
    // попадание — как в середине слова: написанное точно идёт выше.
    let syn = synonyms::synonyms();
    let alt: Vec<(Vec<String>, Option<String>)> = words.iter()
        // Отчество — только нынешней формы («…ич», «…вна», «…ична»): старая
        // «Иванова» — и фамилия, иначе запрос «иванова» находил всех
        // «Ивановн» (ревьюер 15.12.2026).
        // Другое написание по словарю («Агафия» — «Агафья», п. 256) — так же, со
        // своей группой синонимов.
        .map(|w| (syn.groups_of(w).into_iter()
                      .chain(index.spellings.get(w).into_iter().flatten().flat_map(|o| syn.groups_of(o).into_iter().chain([o.clone()]))).collect(),
                  Some(syn.patronymic(w)).filter(|p| p != w && ["ич", "вна", "ична"].iter().any(|e| w.ends_with(e)))))
        .collect();
    // Каждое набранное слово должно подойти какому-то слову персоны. Персоны,
    // у которых все слова совпали с начала, идут выше тех, у кого хоть одно
    // нашлось в середине: точное попадание не должно тонуть среди обрывков.
    let mut hits: Vec<(bool, PersonHit)> = Vec::new();
    for n in 0..index.persons.len() {
        let mine: Vec<&Row> = index.mine(n, f, &place);
        if mine.is_empty() {
            continue;
        }
        let mut have: BTreeSet<&String> = mine.iter().flat_map(|r| r.words.iter()).collect();
        // Фамилия мужа — тоже слово досье (п. 180).
        let married = index.married[n].as_deref().map(normalize_name);
        have.extend(married.as_ref());
        let mut exact = true;
        let mut fits = true;
        for (w, (names, patr)) in words.iter().zip(&alt) {
            let by_synonym = mine.iter().any(|r| names.contains(&r.first_n) || patr.as_ref() == Some(&r.patr_n))
                || (words.len() > 1 && mine.iter().any(|r| r.old_patr_fits(w)));
            match have.iter().map(|h| word_match(h, w)).max().unwrap_or(0).max(u8::from(by_synonym)) {
                0 => { fits = false; break; }
                1 => exact = false,
                _ => {}
            }
        }
        if fits {
            hits.push((exact, index.hit(n, &mine)));
        }
    }
    hits.sort_by(|(ea, a), (eb, b)| eb.cmp(ea).then(b.mentions.cmp(&a.mentions)).then(a.iof.cmp(&b.iof)).then(a.place.cmp(&b.place)));
    let total = hits.len();
    hits.truncate(PERSON_LIMIT);
    Found { persons: hits.into_iter().map(|(_, h)| h).collect(), total }
}

impl Index {
    /// Упоминания персоны, прошедшие отборы экрана; влитая персона — пусто.
    fn mine(&self, n: usize, f: &Filter, place: &Option<String>) -> Vec<&Row> {
        let p = &self.persons[n];
        if p.merged_into.is_some() {
            return Vec::new();
        }
        p.rows.iter().map(|&i| &self.rows[i]).filter(|r| passes(r, f, place)).collect()
    }

    /// Примерные годы рождения — только без своего рождения; по всем
    /// упоминаниям персоны, а не по отобранным экраном (как `born`, `died`).
    fn born_about(&self, n: usize) -> Option<(i64, i64)> {
        let p = &self.persons[n];
        if p.birth.is_some() { None } else { family::born_about(&self.rows, &p.rows) }
    }

    /// Строка списка персоны. ИОФ — как у взрослого, если он есть: у
    /// рождения фамилия отца, а сам он мог записываться без неё.
    fn hit(&self, n: usize, mine: &[&Row]) -> PersonHit {
        let p = &self.persons[n];
        let years: Vec<i64> = mine.iter().filter_map(|r| r.year).collect();
        PersonHit {
            key: p.key.clone(),
            iof: Self::title(mine, self.married[n].as_deref()),
            also: {
                let title = Self::title(mine, self.married[n].as_deref());
                let mut seen: Vec<String> = Vec::new();
                for r in mine.iter().filter(|r| r.role != "child") {
                    let v = r.iof_modern();
                    if v != title && !seen.contains(&v) && seen.len() < 2 {
                        seen.push(v);
                    }
                }
                seen
            },
            role: mine.first().map(|r| r.role.clone()).unwrap_or_default(),
            spouse: {
                let mut count: BTreeMap<String, usize> = BTreeMap::new();
                for &i in &p.rows {
                    if let Some(s) = self.spouse.get(i).copied().flatten() {
                        *count.entry(self.rows[s].iof_modern()).or_default() += 1;
                    }
                }
                count.into_iter().max_by(|a, b| a.1.cmp(&b.1).then(b.0.cmp(&a.0))).map(|(name, _)| name)
            },
            place: p.place.clone(),
            mentions: mine.len(),
            year_from: years.iter().min().copied(),
            year_to: years.iter().max().copied(),
            born: p.birth.and_then(|i| self.rows[i].year),
            born_about: self.born_about(n),
            died: p.died,
        }
    }

    /// Заголовок досье. Женщина — по последнему событию, прежние фамилии (и
    /// девичья из поля «Девичья фамилия») — в скобках по порядку (Роман
    /// 19.10.2026: «Мария Васильева Королева (Алдашкина)»; п. 146).
    fn dossier_title(mine: &[&Row], married: Option<&str>) -> String {
        // Женщина: фамилия — по последнему событию, все прежние — в скобках
        // (Олег, Роман, Бэклог р. 3 п. 146: «основная фамилия должна быть по
        // последнему событию, а в скобках все фамилии, с которыми она
        // фигурировала ранее»). Мужская и женская формы одной фамилии — одна.
        // Мужчина под разными фамилиями (описка, п. 188: «Ипполитов», потом
        // «Политов») — так же: последняя, прежние — в скобках.
        let (last, base) = match Self::woman_last(mine) {
            Some(last) => (last, Self::woman_name(last, married)),
            None => match Self::man_last(mine) {
                Some(last) => (last, last.iof_modern()),
                None => return Self::title(mine, married),
            },
        };
        let base_key = crate::records::surname_pair(married.unwrap_or(&last.surname)).0;
        let mut earlier: Vec<(String, String)> = Vec::new();
        for r in Self::by_time(mine) {
            for s in [r.maiden.trim(), r.surname.trim()] {
                if s.is_empty() || s.contains('?') {
                    continue;
                }
                let k = crate::records::surname_pair(s).0;
                if k != base_key && !earlier.iter().any(|(x, _)| *x == k) {
                    earlier.push((k, s.to_string()));
                }
            }
        }
        if earlier.is_empty() {
            base
        } else {
            format!("{base} ({})", earlier.into_iter().map(|(_, s)| s).collect::<Vec<_>>().join(", "))
        }
    }

    /// Мужчина, записанный под разными фамилиями, — последнее по времени
    /// упоминание с фамилией (не своё рождение); одна фамилия — нет.
    fn man_last<'a>(mine: &[&'a Row]) -> Option<&'a Row> {
        let mut keys = mine.iter().filter(|r| r.role != "child" && !r.surname.trim().is_empty() && !r.surname.contains('?'))
            .map(|r| crate::records::surname_pair(r.surname.trim()).0);
        let first = keys.next()?;
        if keys.all(|k| k == first) {
            return None;
        }
        Self::by_time(mine).into_iter().rev().find(|r| r.role != "child" && !r.surname.trim().is_empty() && !r.surname.contains('?'))
    }

    /// Упоминания по дате события: год, месяц, день (ревьюер 16.12.2026:
    /// венчание и крещение одного года набирают в разном порядке). Без года
    /// — в начале: строка списка без года не «последнее событие».
    fn by_time<'a>(mine: &[&'a Row]) -> Vec<&'a Row> {
        let mut out: Vec<&Row> = mine.to_vec();
        out.sort_by_key(|r| (r.year.unwrap_or(i64::MIN), r.month.unwrap_or(0), r.day.unwrap_or(0)));
        out
    }

    /// Женщина — последнее по времени упоминание (не своё рождение); фамилии
    /// в нём может не быть («законная жена его Марья Семеновна») — тогда все
    /// известные фамилии — в скобках.
    fn woman_last<'a>(mine: &[&'a Row]) -> Option<&'a Row> {
        let woman = mine.iter().any(|r| r.gender.as_deref() == Some("Ж") || matches!(r.role.as_str(), "mother" | "bride"));
        if !woman {
            return None;
        }
        let rows = Self::by_time(mine);
        rows.iter().rev().find(|r| r.role != "child").copied()
    }

    /// Имя женщины по последнему событию; после венчания под девичьей — с
    /// фамилией мужа (п. 180).
    fn woman_name(last: &Row, married: Option<&str>) -> String {
        match married {
            Some(m) => { let [f, p, _] = last.modern(); [f, p, m].iter().filter(|s| !s.is_empty()).cloned().collect::<Vec<_>>().join(" ") }
            None => last.iof_modern(),
        }
    }

    /// Строка списка: женщина — как в заголовке досье, фамилия последнего
    /// события (п. 146; проверяющий 19.10.2026: заголовок и список не должны
    /// расходиться), прежние — в «также».
    fn title(mine: &[&Row], married: Option<&str>) -> String {
        if let Some(last) = Self::woman_last(mine) {
            return Self::woman_name(last, married);
        }
        if let Some(last) = Self::man_last(mine) {
            return last.iof_modern();
        }
        mine.iter().rev().find(|r| r.role == "mother")
            .or_else(|| mine.iter().find(|r| r.role != "child")).or(mine.first())
            .map(|r| r.iof_modern()).unwrap_or_default()
    }

    /// Персона по ключу и НП; ключ влитой ведёт к той, в которую она влилась.
    fn person(&self, key: &str, place: &str) -> Option<usize> {
        let mut n = *self.by_key.get(&(key.to_string(), place.to_string()))?;
        while let Some(m) = self.persons[n].merged_into {
            n = m;
        }
        Some(n)
    }

    /// Год смерти персоны из подсказки (ИОФ как в книге и НП), если умерли
    /// все персоны с этим ИОФ и НП: живого тёзку в конец не уводим (спека,
    /// п. 1.6). Часть умершего, отрезанная только пределом возраста роли,
    /// — не живой тёзка (`old_part`, п. 238).
    pub fn died_of(&self, iof: &str, place: Option<&str>) -> Option<i64> {
        let list = self.by_book.get(&(normalize_words(iof), normalize(place.unwrap_or(""))))?;
        Self::died_in(&self.persons, list)
    }

    fn died_in(persons: &[Person], list: &[usize]) -> Option<i64> {
        let mut year = None;
        for &n in list {
            year = Some(year.unwrap_or(i64::MIN).max(persons[n].died.or(persons[n].old_part)?));
        }
        year
    }

    /// Только годы смерти для подсказки — без всей памяти поиска (долг п. 68,
    /// ревьюер 17.10.2026: память держалась с начала набора, на 100 тысячах
    /// упоминаний — десятки МБ). Тот же ответ, что `died_of`.
    pub fn deaths(&self) -> Deaths {
        Deaths(self.by_book.iter()
            .filter_map(|(k, list)| Self::died_in(&self.persons, list).map(|y| (k.clone(), y)))
            .collect())
    }
}

/// Годы смерти по ИОФ (как в книге) и НП — для «†» в подсказке (`Index::deaths`).
#[derive(Default)]
pub struct Deaths(HashMap<(String, String), i64>);

impl Deaths {
    pub fn of(&self, iof: &str, place: Option<&str>) -> Option<i64> {
        self.0.get(&(normalize_words(iof), normalize(place.unwrap_or("")))).copied()
    }
}

/// Полное ИОФ ребёнка для показа под полем (спека 2026-10-15-semya-celikom,
/// п. 1.5): имя ребёнка (современное) + отчество по имени отца + фамилия отца
/// в форме пола ребёнка — то же правило, что у памяти поиска (`family.rs`).
/// Нечего дописать (нет отца, имя не прочитано) — None.
pub fn child_full_iof(conn: &Connection, child: &str, gender: Option<&str>, father: &str, father_name_surname: bool)
    -> Result<Option<String>, String>
{
    child_full_iof_in(conn, None, child, gender, father, father_name_surname)
}

/// Отчества словаря: имя (ключ сверки) → мужское и женское. `only` — одно
/// имя; без него — весь словарь, для списка, где младенцев много (ревьюер
/// 20.10.2026: словарь читался заново на каждого).
pub fn patronymics(conn: &Connection, only: Option<&str>) -> Result<Patronymics, String> {
    let mut dict = family::Patronymics::new();
    let mut stmt = conn.prepare(&statement("search_patronymics")?).map_err(|e| e.to_string())?;
    let found = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?)))
        .map_err(|e| e.to_string())?;
    for row in found {
        let (name, m, f) = row.map_err(|e| e.to_string())?;
        let key = normalize_name(&name);
        if only.is_none_or(|w| w == key) {
            dict.insert(key, (m.unwrap_or_default(), f.unwrap_or_default()));
        }
    }
    Ok(dict)
}

/// Отчества старого вида по имени отца: «никита» → мужские и женские
/// («никитин», «никитов»; «никитина», «никитова»), нормализованные.
fn old_patronymics(conn: &Connection) -> Result<family::OldPatronymics, String> {
    let mut stmt = conn.prepare(&statement("patronymic_forms")?).map_err(|e| e.to_string())?;
    let found = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?)))
        .map_err(|e| e.to_string())?;
    let mut out = family::OldPatronymics::new();
    for row in found {
        let (name, m, f) = row.map_err(|e| e.to_string())?;
        let forms = out.entry(normalize_name(&name)).or_default();
        for (list, word) in [(&mut forms.0, m), (&mut forms.1, f)] {
            let word = normalize_name(&word.unwrap_or_default());
            if !word.is_empty() && !list.contains(&word) {
                list.push(word);
            }
        }
    }
    Ok(out)
}

/// Другие написания имени для подсказки умершего (Олег 28.12.2026, п. 255:
/// набрано «Иван», а в рождениях «Иоанн»): имена той же группы синонимов и
/// прямые варианты словаря («Илья» — «Илия», «Агафья» — «Агафия»: в таблице
/// синонимов их нет), с «ъ» и без. Варианты словаря — только у имён от
/// четырёх букв: по «Ива», недописанному «Ивану», он дал бы «Иова» и «Фиву».
/// Набрано с «ъ» — и само имя без него: «Иоаннъ» находит «Иоанна» (ревьюер
/// 28.12.2026). Копия — в шиме стенда.
pub fn name_variants(conn: &Connection, word: &str, gender: Option<&str>) -> Result<Vec<String>, String> {
    let female = match gender { Some("Ж") => Some(true), Some("М") => Some(false), _ => None };
    let (syn, name) = (synonyms::synonyms(), normalize_name(word));
    if name.is_empty() {
        return Ok(Vec::new());
    }
    let mut names = syn.variants(&name, female);
    if name.chars().count() >= 4 {
        let mut stmt = conn.prepare(&statement("search_name_links")?).map_err(|e| e.to_string())?;
        let links = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?)))
            .map_err(|e| e.to_string())?;
        for link in links {
            let (a, base, variant) = link.map_err(|e| e.to_string())?;
            let a = normalize_name(&a);
            for b in base.iter().chain(variant.iter()).flat_map(|v| v.split(',')).map(normalize_name) {
                let other = if a == name { &b } else if b == name { &a } else { continue };
                if !names.contains(other) && same_by_dict(&name, other) {
                    names.push(other.clone());
                }
            }
        }
    }
    let mut out: Vec<String> = names.into_iter().flat_map(|w| [format!("{w}ъ"), w]).collect();
    if normalize(word) != name {
        out.push(name);
    }
    Ok(out)
}

/// `child_full_iof` со словарём отчеств, прочитанным заранее (`patronymics`).
pub fn child_full_iof_in(conn: &Connection, dict: Option<&Patronymics>, child: &str, gender: Option<&str>,
                         father: &str, father_name_surname: bool) -> Result<Option<String>, String>
{
    let child = child.trim();
    if child.is_empty() || child.starts_with(crate::records::NO_NAME) || father.trim().is_empty() {
        return Ok(None);
    }
    let kid = crate::records::parse_iof_with(conn, child, false)?;
    let dad = crate::records::parse_iof_with(conn, father, father_name_surname)?;
    let Some(dad_first) = dad.first_name_modern.or(dad.first_name).filter(|s| !s.is_empty() && !s.starts_with(crate::records::NO_NAME)) else {
        return Ok(None);
    };
    let female = gender.or(kid.gender.as_deref()) == Some("Ж");
    let first = kid.first_name_modern.or(kid.first_name).unwrap_or_else(|| child.to_string());
    let dict = match dict {
        Some(d) => std::borrow::Cow::Borrowed(d),
        None => std::borrow::Cow::Owned(patronymics(conn, Some(&normalize_name(&dad_first)))?),
    };
    let patr = family::patronymic(&dict, &dad_first, female);
    let surname = dad.surname.filter(|s| !s.trim().is_empty()).map(|s| family::gendered(&s, female));
    if patr.is_none() && surname.is_none() {
        return Ok(None);
    }
    Ok(Some([Some(first), patr, surname].into_iter().flatten().collect::<Vec<_>>().join(" ")))
}

/// Досье персоны: все записи, где стоит её ИОФ (ключ) в этом НП, с теми, кто
/// рядом в записи. Отборы по ролям и годам — те же, что у списка; слова
/// запроса и отбор по НП здесь не действуют — персона уже выбрана.
pub fn dossier(conn: &Connection, key: &str, place: &str, f: &Filter) -> Result<Dossier, String> {
    Ok(dossier_in(&Index::load(conn)?, key, place, f))
}

/// Ребёнок «возможно» (п. 105): запись о рождении глазами отца.
#[derive(Debug, Serialize)]
pub struct MaybeChild {
    pub event: Event,
    /// «wife» — ребёнок мужа, мать не записана; «namesake» — ребёнок тёзки.
    pub why: &'static str,
}

impl Index {
    fn resolve(&self, mut n: usize) -> usize {
        while let Some(m) = self.persons[n].merged_into {
            n = m;
        }
        n
    }

    /// Строки «отец» персоны в записях о рождении без записанной матери.
    fn motherless(&self, n: usize) -> Vec<usize> {
        self.persons[n].rows.iter().copied()
            .filter(|&i| self.rows[i].section == 1 && self.rows[i].role == "father" && self.spouse[i].is_none() && self.rows[i].year.is_some())
            .collect()
    }

    /// Ключ без номера записи или части («…#12.3», «…~12.3»). Метку
    /// отчества синонимов («кузьма#м») не трогать: после неё — фамилия
    /// (ревьюер 14.12.2026 — тёзками выходили люди с разными фамилиями).
    fn base_key(mut key: &str) -> &str {
        while let Some((head, tail)) = key.rsplit_once(['#', '~']) {
            let stamp = tail.split_once('.').is_some_and(|(a, b)| !a.is_empty() && !b.is_empty()
                && a.bytes().all(|c| c.is_ascii_digit()) && b.bytes().all(|c| c.is_ascii_digit()));
            if !stamp {
                break;
            }
            key = head;
        }
        key
    }

    /// Тёзки отца (тот же ИОФ и НП), которые могли быть отцом ребёнка года
    /// `year`: мужчина, жив, возраст 17–70 (Роман 16.12.2026), без своей семьи (ни одного
    /// упоминания с супругом) — или уже венчанный к этому году (Олег, п. 185:
    /// дети после венчания младшего тёзки, на 40 лет моложе, — его, а стояли у
    /// старшего). Без сведений о годах рождения — не тёзка: ложная связь хуже
    /// пустого места.
    fn namesakes(&self, father: usize, year: i64) -> Vec<usize> {
        let (key, place) = (Self::base_key(&self.persons[father].key), &self.persons[father].place);
        (0..self.persons.len()).filter(|&m| {
            let p = &self.persons[m];
            m != father && p.merged_into.is_none() && &p.place == place && Self::base_key(&p.key) == key
                && !p.rows.iter().any(|&i| self.rows[i].gender.as_deref() == Some("Ж"))
                && (!p.rows.iter().any(|&i| self.spouse[i].is_some())
                    || p.rows.iter().any(|&i| self.rows[i].role == "groom" && self.rows[i].year.is_some_and(|w| w <= year)))
                && p.died.is_none_or(|d| d + 1 >= year)
                && match p.birth.and_then(|b| self.rows[b].year).map(|y| (y, y))
                    .or_else(|| if p.birth.is_some() { None } else { family::born_span(&self.rows, &p.rows) }) {
                    Some((b0, b1)) => year - b1 <= 70 && year - b0 >= 17,
                    None => false,
                }
        }).collect()
    }

    /// Событие записи глазами строки `me` (как в досье).
    fn event_of(&self, me: usize) -> Event {
        let me = &self.rows[me];
        let others = self.rows.iter()
            .filter(|r| r.entry_id == me.entry_id && !std::ptr::eq(*r, me) && kind_of(&r.role) != Kind::Clergy
                        && (!r.first.is_empty() || !r.surname.is_empty()))
            .map(|r| r.mention(&self.persons))
            .collect();
        Event {
            entry_id: me.entry_id, section: me.section, year: me.year, day: me.day, month: me.month,
            page: me.page.clone(), note: me.entry_note.clone(), scan_file: me.scan_file.clone(), book_year: me.book_year, book_arch: me.book_arch,
            me: me.mention(&self.persons), others,
        }
    }

    /// Дети «возможно» для досье персоны `n` и её свои неуверенные дети.
    fn maybe_children(&self, n: usize) -> (Vec<MaybeChild>, Vec<i64>) {
        let mut out: Vec<MaybeChild> = Vec::new();
        let mut seen: BTreeSet<i64> = BTreeSet::new();
        let p = &self.persons[n];
        // (а) Жена: дети мужа от венчания до её смерти (её смерти нет —
        // до следующего венчания мужа).
        for &i in p.rows.iter().filter(|&&i| self.rows[i].role == "bride") {
            let (Some(j), Some(y0)) = (self.spouse[i], self.rows[i].year) else { continue };
            let h = self.resolve(self.rows[j].person);
            let next = self.persons[h].rows.iter()
                .filter(|&&k| self.rows[k].role == "groom" && self.rows[k].year.is_some_and(|y| y > y0))
                .filter_map(|&k| self.rows[k].year).min();
            let end = p.died.or(next);
            for c in self.motherless(h) {
                let y = self.rows[c].year.unwrap_or_default();
                if y >= y0 && end.is_none_or(|e| y <= e) && seen.insert(self.rows[c].entry_id) {
                    out.push(MaybeChild { event: self.event_of(c), why: "wife" });
                }
            }
        }
        // (б) Тёзка отца: дети отцов-тёзок, которые могут быть и его.
        let key = Self::base_key(&p.key);
        for h in (0..self.persons.len()).filter(|&h| h != n && self.persons[h].merged_into.is_none()
                                               && self.persons[h].place == p.place && Self::base_key(&self.persons[h].key) == key) {
            for c in self.motherless(h) {
                let y = self.rows[c].year.unwrap_or_default();
                if self.namesakes(h, y).contains(&n) && seen.insert(self.rows[c].entry_id) {
                    out.push(MaybeChild { event: self.event_of(c), why: "namesake" });
                }
            }
        }
        out.sort_by_key(|c| (c.event.year, c.event.month, c.event.day, c.event.entry_id));
        let own = self.motherless(n).into_iter()
            .filter(|&c| !self.namesakes(n, self.rows[c].year.unwrap_or_default()).is_empty())
            .map(|c| self.rows[c].entry_id).collect();
        (out, own)
    }
}

/// То же по упоминаниям, уже прочитанным в память.
pub fn dossier_in(index: &Index, key: &str, place: &str, f: &Filter) -> Dossier {
    let rows = &index.rows;
    let only = Filter { place: None, ..f.clone() };
    let n = index.person(key, place);
    let mine: Vec<&Row> = n.map(|n| index.mine(n, &only, &None)).unwrap_or_default();
    let mut by_entry: BTreeMap<i64, Vec<&Row>> = BTreeMap::new();
    let wanted: BTreeSet<i64> = mine.iter().map(|r| r.entry_id).collect();
    for row in rows.iter().filter(|r| wanted.contains(&r.entry_id)) {
        by_entry.entry(row.entry_id).or_default().push(row);
    }
    let mut ranks: BTreeMap<String, usize> = BTreeMap::new();
    let mut events: Vec<Event> = Vec::new();
    for me in &mine {
        if let Some(rank) = &me.rank {
            *ranks.entry(rank.clone()).or_default() += 1;
        }
        let others = by_entry.get(&me.entry_id).map(|all| {
            all.iter()
                .filter(|r| !std::ptr::eq(**r, *me) && kind_of(&r.role) != Kind::Clergy
                            && (!r.first.is_empty() || !r.surname.is_empty() || r.role == "deceased"))
                .map(|r| r.mention(&index.persons))
                .collect()
        }).unwrap_or_default();
        events.push(Event {
            // Строка списка — своим номером (в памяти он со знаком минус).
            entry_id: me.entry_id.abs(), section: me.section,
            year: me.year, day: me.day, month: me.month,
            page: me.page.clone(), note: me.entry_note.clone(), scan_file: me.scan_file.clone(), book_year: me.book_year, book_arch: me.book_arch,
            me: me.mention(&index.persons), others,
        });
    }
    events.sort_by_key(|e| (e.year.unwrap_or(i64::MAX), e.month.unwrap_or(13), e.day.unwrap_or(32), e.entry_id));
    let mut ranks: Vec<(String, usize)> = ranks.into_iter().collect();
    ranks.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let person = n.map(|n| &index.persons[n]);
    // «Возможно» — без отборов по словам, годам и пункту: это подсказка, где
    // ещё посмотреть. Но роли — как на экране: выключили «причт» — причта в
    // «Возможно» нет (долг п. 72, проверяющий 17.10.2026).
    let everything = Filter { own: f.own, part: f.part, clergy: f.clergy, skip: f.skip.clone(), ..Filter::default() };
    let (maybe_children, maybe_own) = n.map(|n| index.maybe_children(n)).unwrap_or_default();
    let near = n.filter(|&n| !index.persons[n].possible.is_empty()).map(|n| reasons::neighbours(index, n)).unwrap_or_default();
    let (possible, reasons) = n.map(|n| index.persons[n].possible.iter().filter_map(|&m| {
        let theirs = index.mine(m, &everything, &None);
        (!theirs.is_empty()).then(|| (index.hit(m, &theirs), reasons::reasons(index, &near, n, m)))
    }).unzip()).unwrap_or_default();
    Dossier {
        iof: Index::dossier_title(&mine, n.and_then(|n| index.married[n].as_deref())),
        place: place.to_string(),
        ranks: ranks.into_iter().map(|r| r.0).collect(),
        mentions: mine.len(),
        events,
        born: person.and_then(|p| p.birth).and_then(|i| rows[i].year),
        born_about: n.and_then(|n| index.born_about(n)),
        died: person.and_then(|p| p.died),
        possible,
        reasons,
        maybe_children,
        maybe_own,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::{save_case, save_entry, Case, EntryInput, PersonInput};
    use std::path::Path;

    fn person(role: &str, order: i64, iof: (&str, &str, &str), modern: (&str, &str), place: &str, rank: &str, sex: &str) -> PersonInput {
        let opt = |v: &str| if v.is_empty() { None } else { Some(v.to_string()) };
        PersonInput { doc_dropped: false,
            role_code: role.into(), sort_order: order, surname: opt(iof.2), first_name: opt(iof.0), patronymic: opt(iof.1),
            surname_modern: None, first_name_modern: opt(modern.0), patronymic_modern: opt(modern.1),
            maiden_surname: None, gender: opt(sex), rank: opt(rank), confession: None, place: opt(place), note: None,
            uncertain: None, age_years: None, marriage_order: None, kinship: None, kin_of: None, age_months: None, age_weeks: None,
            age_days: None, age_text: None, death_cause: None,
        }
    }

    fn entry(section: i64, year: i64, day: i64, month: i64, page: &str, persons: Vec<PersonInput>) -> EntryInput {
        EntryInput {
            id: None, case_id: 1, section, page: Some(page.into()), no_male: Some(1), no_female: None,
            event_day: Some(day), event_month: Some(month), event_year: Some(year), rite_day: None, rite_month: None,
            rite_year: if section == 2 { None } else { Some(year) }, note: None, uncertain: None, burial_place: None, scan_file: None, persons,
        }
    }

    fn fresh(tag: &str) -> Option<(std::path::PathBuf, Connection)> {
        let seed = Path::new(env!("CARGO_MANIFEST_DIR")).join("../resources/seed.sqlite");
        if !seed.exists() {
            crate::seed_missing("тест поиска пропущен");
            return None;
        }
        let path = std::env::temp_dir().join(format!("genmetric-search-{tag}-{}.sqlite", std::process::id()));
        let _ = std::fs::remove_file(&path);
        std::fs::copy(&seed, &path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let case = Case { id: 0, archive: None, fond: None, opis: None, delo: None, church: Some("Ц".into()),
                          village: Some("Тестово".into()), uyezd: None, guberniya: None, year: Some(1889), indexer: None };
        save_case(&conn, &case, false).unwrap();
        Some((path, conn))
    }

    fn all() -> Filter {
        Filter { own: true, part: true, ..Filter::default() }
    }

    /// Жизнь «Ивана Капитонова» из Фетинина и его тёзки из Воспицы.
    fn story(conn: &Connection) {
        let ivan = |role: &str, order: i64, place: &str| person(role, order, ("Иоаннъ", "Капитоновъ", ""), ("Иван", "Капитонович"), place, "крестьянин", "М");
        let priest = person("clergy1", 100, ("Александр", "", "Рождественский"), ("Александр", ""), "", "священник", "М");
        // 1889 — рождение дочери Марии; 1891 — сына Петра от той же жены.
        for (year, day, month, child, sex, page) in [(1889, 12, 3, "Мария", "Ж", "14"), (1891, 2, 11, "Пётр", "М", "40об")] {
            save_entry(conn, &entry(1, year, day, month, page, vec![
                person("child", 10, (child, "", ""), (child, ""), "", "", sex),
                ivan("father", 20, "Фетинино"),
                person("mother", 30, ("Анна", "Петрова", ""), ("Анна", "Петровна"), "Фетинино", "законная жена его", "Ж"),
                person("godparent1", 40, ("Пётр", "Сидоров", "Орлов"), ("Пётр", "Сидорович"), "Малово", "крестьянин", "М"),
                priest_clone(&priest),
            ])).unwrap();
        }
        // 1890 — он восприемник у чужого ребёнка.
        save_entry(conn, &entry(1, 1890, 5, 6, "20", vec![
            person("child", 10, ("Фёдор", "", ""), ("Фёдор", ""), "", "", "М"),
            person("father", 20, ("Семён", "Иванов", ""), ("Семён", "Иванович"), "Фетинино", "крестьянин", "М"),
            ivan("godparent1", 40, "Фетинино"),
            priest_clone(&priest),
        ])).unwrap();
        // 1893 — поручитель на свадьбе; 1897 — умер.
        let mut witness = ivan("witness1", 60, "Фетинино");
        witness.note = Some("по жениху".into());
        let mut groom = person("groom", 10, ("Фёдор", "Иванов", ""), ("Фёдор", "Иванович"), "Малово", "крестьянский сын", "М");
        groom.age_years = Some(22);
        groom.marriage_order = Some("Первым браком".into());
        save_entry(conn, &entry(2, 1893, 20, 1, "3", vec![
            groom, person("bride", 20, ("Дарья", "Петрова", ""), ("Дарья", "Петровна"), "Воспица", "крестьянская дочь-девица", "Ж"),
            witness, priest_clone(&priest),
        ])).unwrap();
        let mut dead = ivan("deceased", 10, "Фетинино");
        dead.age_years = Some(60);
        dead.age_text = Some("60".into());
        dead.death_cause = Some("чахотка".into());
        save_entry(conn, &entry(3, 1897, 5, 5, "51", vec![dead, priest_clone(&priest)])).unwrap();
        // Тёзка из другой деревни — один раз отцом.
        save_entry(conn, &entry(1, 1895, 7, 7, "22", vec![
            person("child", 10, ("Олимпиада", "", ""), ("Олимпиада", ""), "", "", "Ж"),
            person("father", 20, ("Иван", "Капитонов", ""), ("Иван", "Капитонович"), "Воспица", "крестьянин", "М"),
        ])).unwrap();
    }

    fn priest_clone(p: &PersonInput) -> PersonInput {
        person(&p.role_code, p.sort_order, (p.first_name.as_deref().unwrap_or(""), "", p.surname.as_deref().unwrap_or("")),
               (p.first_name_modern.as_deref().unwrap_or(""), ""), "", p.rank.as_deref().unwrap_or(""), "М")
    }

    /// Задача 8 (спека 2026-11-25-primernyj-god-rozhdeniya): примерные годы
    /// рождения — по записанному возрасту, иначе по ролям; имена выдуманы.
    #[test]
    fn born_about_by_age_and_roles() {
        let Some((path, conn)) = fresh("about") else { return };
        let man = |role: &str, order: i64, first: &str, place: &str| person(role, order, (first, "Пробов", "Опытов"), (first, "Пробович"), place, "крестьянин", "М");
        let woman = |role: &str, order: i64, first: &str, place: &str| person(role, order, (first, "Пробова", "Опытова"), (first, "Пробовна"), place, "крестьянка", "Ж");
        let aged = |mut p: PersonInput, age: i64| { p.age_years = Some(age); p.age_text = Some(age.to_string()); p };
        let bride = |place: &str| person("bride", 20, ("Дарья", "Иванова", "Сводова"), ("Дарья", "Ивановна"), place, "", "Ж");
        let marry = |year: i64, groom: PersonInput, more: Vec<PersonInput>| {
            let place = groom.place.clone().unwrap();
            let mut people = vec![groom, bride(&place)];
            people.extend(more);
            save_entry(&conn, &entry(2, year, 10, 1, "1", people)).unwrap();
        };
        let die = |year: i64, p: PersonInput| save_entry(&conn, &entry(3, year, 5, 5, "2", vec![p])).unwrap();
        let birth = |year: i64, child: &str, people: Vec<PersonInput>| {
            let mut all = vec![person("child", 10, (child, "", ""), (child, ""), "", "", "М")];
            all.extend(people);
            save_entry(&conn, &entry(1, year, 3, 3, "3", all)).unwrap();
        };
        // Пример Романа: брак «25 лет» 1915 (1887–1893) + смерть «60 лет» 1954
        // (1888–1900) — пересечение 1888–1893.
        marry(1915, aged(man("groom", 10, "Агафон", "Аново"), 25), vec![]);
        die(1954, aged(man("deceased", 10, "Агафон", "Аново"), 60));
        // Брак «22 лет» 1900 (1875–1881) + смерть «30 лет» 1915 (1882–1888):
        // склейка (± 5) держит их одним досье, на экране не сходятся.
        marry(1900, aged(man("groom", 10, "Борис", "Борово"), 22), vec![]);
        die(1915, aged(man("deceased", 10, "Борис", "Борово"), 30));
        // Одна смерть «48 лет» 1950 — 1897–1907.
        die(1950, aged(man("deceased", 10, "Влас", "Вилово"), 48));
        // Граница разлёта: 10 лет — ± 1, 11 лет — уже ± 3.
        die(1900, aged(man("deceased", 10, "Ипат", "Ивово"), 10));
        die(1900, aged(man("deceased", 10, "Кирилл", "Киево"), 11));
        // Родители в рождениях 1890 и 1910: отец 17–70, мать 17–55.
        for (year, child) in [(1890, "Илья"), (1910, "Кузьма")] {
            birth(year, child, vec![man("father", 20, "Гордей", "Гарино"), woman("mother", 30, "Глафира", "Гарино")]);
        }
        // Восприемник 6–60 в рождении 1890, поручитель 17–60 в браке 1890.
        birth(1890, "Лука", vec![man("father", 20, "Евсей", "Ежово"), man("godparent1", 40, "Демид", "Дубово")]);
        marry(1890, man("groom", 10, "Ерофей", "Ежово"), vec![man("witness1", 60, "Ждан", "Жарово")]);
        // Отец, умерший с возрастом: возраст важнее роли.
        birth(1890, "Макар", vec![man("father", 20, "Зосим", "Зотово")]);
        die(1920, aged(man("deceased", 10, "Зосим", "Зотово"), 60));

        let about = |first: &str, place: &str| -> (Option<i64>, Option<(i64, i64)>) {
            let f = Filter { query: format!("{first} пробович"), place: Some(place.into()), ..all() };
            let hits = find(&conn, &f).unwrap().persons;
            assert_eq!(hits.len(), 1, "{first} из {place} — одна персона: {hits:?}");
            (hits[0].born, hits[0].born_about)
        };
        assert_eq!(about("Агафон", "Аново"), (None, Some((1888, 1893))), "возраст ± 10 %, не меньше 3 лет; пересечение");
        assert_eq!(about("Борис", "Борово"), (None, None), "диапазоны по возрасту не сходятся — года нет");
        assert_eq!(about("Влас", "Вилово"), (None, Some((1897, 1907))), "48 лет — разлёт 5");
        assert_eq!((about("Ипат", "Ивово"), about("Кирилл", "Киево")), ((None, Some((1889, 1891))), (None, Some((1886, 1892)))),
                   "10 лет — ± 1 год, 11 — ± 3");
        assert_eq!(about("Гордей", "Гарино"), (None, Some((1840, 1873))), "отец 17–70 по двум рождениям");
        assert_eq!(about("Демид", "Дубово"), (None, Some((1830, 1884))), "восприемник 6–60");
        assert_eq!(about("Ждан", "Жарово"), (None, Some((1830, 1873))), "поручитель 17–60");
        assert_eq!(about("Зосим", "Зотово"), (None, Some((1854, 1866))), "возраст в смерти, роль отца не сужает");
        let glafira = find(&conn, &Filter { query: "глафира".into(), ..all() }).unwrap().persons;
        assert_eq!(glafira.iter().map(|h| h.born_about).collect::<Vec<_>>(), vec![Some((1855, 1873))], "мать 17–55");
        // Ребёнок со своим рождением — точный год, примерного нет.
        let ilya = find(&conn, &Filter { query: "илья гордеевич".into(), ..all() }).unwrap().persons;
        assert_eq!(ilya.iter().map(|h| (h.born, h.born_about)).collect::<Vec<_>>(), vec![(Some(1890), None)]);
        // Досье — те же годы.
        let key = find(&conn, &Filter { query: "агафон пробович".into(), ..all() }).unwrap().persons[0].key.clone();
        assert_eq!(dossier(&conn, &key, "Аново", &all()).unwrap().born_about, Some((1888, 1893)));
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Ребёнок находится и по отчеству старого вида (Олег 28.12.2026, п. 254).
    #[test]
    fn child_by_old_patronymic() {
        let Some((path, conn)) = fresh("oldpatr") else { return };
        let dads = [(("Емельян", "Лаврентьев", "Тестов"), ("Емельян", "Лаврентьевич")),
                    (("Никита", "Петров", "Пробов"), ("Никита", "Петрович")),
                    (("Иоанн", "Петров", "Пробов"), ("Иван", "Петрович"))];
        for (day, kid, sex, dad) in [(1, "Надежда", "Ж", 0), (2, "Анна", "Ж", 1), (3, "Лука", "М", 1), (4, "Мария", "Ж", 2)] {
            save_entry(&conn, &entry(1, 1840, day, 9, "1", vec![
                person("child", 10, (kid, "", ""), (kid, ""), "", "", sex),
                person("father", 20, dads[dad].0, dads[dad].1, "Фетинино", "крестьянин", "М")])).unwrap();
        }
        // Однофамилица: своё отчество и фамилия «Иванова» — выше выведенного.
        save_entry(&conn, &entry(1, 1841, 1, 9, "1", vec![
            person("child", 10, ("Петр", "", ""), ("Петр", ""), "", "", "М"),
            person("mother", 30, ("Мария", "Сидорова", "Иванова"), ("Мария", "Сидоровна"), "Фетинино", "", "Ж")])).unwrap();
        let hits = |text: &str| -> Vec<String> {
            find(&conn, &Filter { query: text.into(), ..all() }).unwrap().persons.into_iter().map(|p| p.iof).collect()
        };
        for (typed, want) in [("Надежда Емельяновна", "Надежда Емельяновна Тестова"), ("Надежда Емельянова", "Надежда Емельяновна Тестова"),
                              ("Надежда Емельянова Тестова", "Надежда Емельяновна Тестова"), ("Анна Никитина", "Анна Никитична Пробова"),
                              ("Лука Никитин", "Лука Никитич Пробов"), ("Мария Иоаннова", "Мария Ивановна Пробова")] {
            let got = hits(typed);
            assert_eq!(got.len(), 1, "{typed}: {got:?}");
            assert_eq!(got[0], want, "{typed}");
        }
        let maria = hits("Мария Иванова");
        assert_eq!((maria.len(), maria[0].as_str()), (2, "Мария Сидоровна Иванова"), "точное — выше: {maria:?}");
        assert_eq!(hits("Иванова"), vec!["Мария Сидоровна Иванова"], "одно слово — однофамилицы, не дочери Иванов");
        assert_eq!(hits("Надежда Никитина"), Vec::<String>::new(), "чужое отчество не подходит");
        assert_eq!(hits("Анна Никитин"), vec!["Анна Никитична Пробова"], "последняя буква ещё не набрана");
        assert_eq!(hits("Лука Никитина"), Vec::<String>::new(), "сыну — мужское отчество");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Другие написания имени для подсказки умершего (п. 255).
    #[test]
    fn name_variants_for_infant() {
        let Some((path, conn)) = fresh("variants") else { return };
        let has = |typed: &str, g: Option<&str>, want: &str| name_variants(&conn, typed, g).unwrap().iter().any(|w| w == want);
        assert!(has("Иван", Some("М"), "иоанн") && has("иоаннъ", None, "иван") && has("Иван", None, "иоаннъ"));
        assert!(has("Семен", Some("М"), "симеон") && has("Матрона", Some("Ж"), "матрена"));
        assert!(!has("Никита", Some("М"), "аникита"), "Роман: разные имена");
        // Словарь пола у связи не даёт: детей другого пола отсекает `:gender` запроса.
        assert!(synonyms::synonyms().variants("иван", Some(true)).is_empty(), "женской группы у «Ивана» нет");
        assert!(has("Илья", Some("М"), "илия") && has("Илия", None, "илья") && has("Агафья", Some("Ж"), "агафия"),
                "варианты словаря, которых нет в таблице синонимов (проверяющий 28.12.2026)");
        assert!(has("Иоаннъ", None, "иоанн"), "набрано с «ъ» — и само имя без него (ревьюер 28.12.2026)");
        assert!(!has("Иоанн", None, "иоанн"), "записанное так же — не «другое»");
        assert!(!has("Виктор", None, "викторин") && !has("Флор", None, "флорентий"), "похожи на разные имена (п. 256)");
        assert!(name_variants(&conn, "Ива", None).unwrap().is_empty(), "недописанный «Иван» — ничего");
        assert!(name_variants(&conn, "", None).unwrap().is_empty());
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn finds_person_by_words() {
        let Some((path, conn)) = fresh("find") else { return };
        story(&conn);
        let hits = |f: Filter| -> Vec<(String, String, usize)> {
            find(&conn, &f).unwrap().persons.into_iter().map(|p| (p.iof, p.place, p.mentions)).collect()
        };
        let q = |text: &str| Filter { query: text.into(), ..all() };
        let both = vec![("Иван Капитонович".to_string(), "Фетинино".to_string(), 5),
                        ("Иван Капитонович".to_string(), "Воспица".to_string(), 1)];
        assert_eq!(hits(q("кап ив")), both, "слова в любом порядке и не целиком; одна строка — ИОФ в одном НП");
        // С 15.12.2026 (п. 135) «Иоанн» — синоним «Ивана»: находится и
        // записанный «Иваном», но ниже того, кто записан так, как набрано.
        assert_eq!(hits(q("ИОАНН капитонов")), both, "книжное написание, регистр, «ъ» — записанный так первым");
        assert_eq!(hits(q("иван капитонович")), both, "современное написание");
        assert_eq!(hits(q("иван сидор")), vec![], "каждое слово должно найтись у одной персоны");
        assert_eq!(hits(q("и")), vec![], "с одной буквы поиск не идёт");
        // С 17.10.2026 ребёнок — персона с полным ИОФ: отчество по отцу.
        assert_eq!(hits(q("фёдор")).iter().map(|h| h.0.as_str()).collect::<Vec<_>>(), vec!["Фёдор Иванович", "Фёдор Семенович"],
                   "жених и ребёнок «Фёдор» Семёна Иванова — разные персоны");
        assert_eq!(hits(q("федор"))[0].0, "Фёдор Иванович", "«ё» и «е» — одно");

        assert_eq!(hits(Filter { place: Some("фетинино".into()), ..q("иван кап") }),
                   vec![("Иван Капитонович".to_string(), "Фетинино".to_string(), 5)], "отбор по НП отсекает тёзку");
        assert_eq!(hits(Filter { part: false, ..q("иван кап") })[0].2, 3, "только свои события: дважды отец и умер");
        assert_eq!(hits(Filter { own: false, ..q("иван кап") }),
                   vec![("Иван Капитонович".to_string(), "Фетинино".to_string(), 2)], "только участие: восприемник и поручитель");
        assert_eq!(hits(Filter { year_from: Some(1890), year_to: Some(1893), ..q("иван кап") })[0].2, 3, "годы от и до");
        assert_eq!(hits(q("рождеств")), vec![], "причт без переключателя не ищется");
        assert_eq!(hits(Filter { clergy: true, ..q("рождеств") }),
                   vec![("Александр Рождественский".to_string(), "Тестово".to_string(), 5)], "с переключателем — ищется, с селом «Дела» (п. 2.5)");
        // Слово в середине (12.10.2026): обрывок из трёх и более букв.
        assert_eq!(hits(q("питон ив")), both, "обрывок «питон» находит «Капитонович»");
        assert_eq!(hits(q("ит ив")), vec![], "две буквы в середине слова не ищутся");
        assert_eq!((word_match("григорьева", "рьева"), word_match("иванов", "ив"), word_match("крапивин", "ив"), word_match("крапивин", "пив")),
                   (1, 2, 0, 1), "с начала — 2, в середине с трёх букв — 1");
        // Роли по отдельности.
        assert_eq!(hits(Filter { skip: vec!["father".into()], ..q("иван кап") })[0].2, 3, "без роли «отец»: умер, восприемник, поручитель");
        assert_eq!(hits(Filter { skip: vec!["godparent".into(), "witness".into()], ..q("иван кап") })[0].2, 3, "без восприемника и поручителя");
        assert_eq!((role_class("godparent2"), role_class("clergy1"), role_class("groom_relative"), role_class("deceased_spouse")),
                   ("godparent", "clergy", "groom_relative", "deceased_relative"));
        let found = find(&conn, &q("иван кап")).unwrap();
        assert_eq!((found.total, found.persons[0].year_from, found.persons[0].year_to), (2, Some(1889), Some(1897)));
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn builds_dossier() {
        let Some((path, conn)) = fresh("dossier") else { return };
        story(&conn);
        let key = find(&conn, &Filter { query: "иван кап".into(), ..all() }).unwrap().persons.remove(0).key;
        let d = dossier(&conn, &key, "Фетинино", &all()).unwrap();
        assert_eq!((d.iof.as_str(), d.place.as_str(), d.mentions), ("Иван Капитонович", "Фетинино", 5));
        assert_eq!(d.ranks, vec!["крестьянин".to_string()]);
        let line: Vec<(i64, i64, String)> = d.events.iter().map(|e| (e.year.unwrap(), e.section, e.me.role_code.clone())).collect();
        assert_eq!(line, vec![(1889, 1, "father".into()), (1890, 1, "godparent1".into()), (1891, 1, "father".into()),
                              (1893, 2, "witness1".into()), (1897, 3, "deceased".into())], "события по порядку лет");
        // Рождение дочери: ребёнок, мать, восприемник — рядом; причта и его самого среди «рядом» нет.
        let birth = &d.events[0];
        assert_eq!((birth.day, birth.month, birth.page.as_deref()), (Some(12), Some(3), Some("14")));
        let near: Vec<(&str, &str, &str)> = birth.others.iter().map(|m| (m.role_code.as_str(), m.iof.as_str(), m.place.as_str())).collect();
        assert_eq!(near, vec![("child", "Мария", "Фетинино"), ("mother", "Анна Петрова", "Фетинино"), ("godparent1", "Пётр Сидоров Орлов", "Малово")]);
        assert_eq!(birth.me.iof, "Иоаннъ Капитоновъ", "ИОФ в строке — как в записи");
        assert_eq!(birth.others[2].iof_modern, "Пётр Сидорович Орлов", "по современному ИОФ ищут досье соседа");
        let neighbour = &birth.others[2];
        let his = dossier(&conn, &neighbour.key, &neighbour.place, &all()).unwrap();
        assert_eq!((his.iof.as_str(), his.mentions), ("Пётр Сидорович Орлов", 2), "ключ соседа открывает именно его досье");
        // Чужое рождение: видно, чей ребёнок.
        assert!(d.events[1].others.iter().any(|m| m.role_code == "father" && m.iof == "Семён Иванов"));
        // Свадьба: сторона поручителя, жених с возрастом и «каким браком».
        let wedding = &d.events[3];
        assert_eq!(wedding.me.note.as_deref(), Some("по жениху"));
        let groom = wedding.others.iter().find(|m| m.role_code == "groom").unwrap();
        assert_eq!((groom.age.as_deref(), groom.marriage_order.as_deref()), (Some("22"), Some("Первым браком")));
        // Файл скана записи доезжает до события досье; путь отбрасывается при сохранении.
        let mut with_scan = entry(1, 1898, 3, 3, "60", vec![
            person("child", 10, ("Нил", "", ""), ("Нил", ""), "", "", "М"),
            person("father", 20, ("Нил", "Нилов", "Сканов"), ("Нил", "Нилович"), "Малово", "крестьянин", "М"),
        ]);
        with_scan.scan_file = Some(Some("C:\\сканы\\дело 5\\лист 12.jpg".into()));
        let saved = save_entry(&conn, &with_scan).unwrap();
        let stored: Option<String> = conn.query_row("SELECT scan_file FROM entry WHERE id = ?1", [saved.id], |r| r.get(0)).unwrap();
        assert_eq!(stored.as_deref(), Some("лист 12.jpg"), "в базе — только имя файла");
        let nil = find(&conn, &Filter { query: "сканов".into(), ..all() }).unwrap().persons.remove(0);
        assert_eq!(dossier(&conn, &nil.key, &nil.place, &all()).unwrap().events[0].scan_file.as_deref(), Some("лист 12.jpg"));
        assert_eq!(d.events[0].scan_file, None, "у записи без скана — пусто");
        with_scan.id = Some(saved.id);
        with_scan.scan_file = Some(Some("  ".into()));
        save_entry(&conn, &with_scan).unwrap();
        let cleared: Option<String> = conn.query_row("SELECT scan_file FROM entry WHERE id = ?1", [saved.id], |r| r.get(0)).unwrap();
        assert_eq!(cleared, None, "пустое имя — в базе пусто");
        // Правка без поля скана привязку не трогает; с null — снимает.
        with_scan.scan_file = Some(Some("лист 12.jpg".into()));
        save_entry(&conn, &with_scan).unwrap();
        with_scan.scan_file = None;
        save_entry(&conn, &with_scan).unwrap();
        let kept: Option<String> = conn.query_row("SELECT scan_file FROM entry WHERE id = ?1", [saved.id], |r| r.get(0)).unwrap();
        assert_eq!(kept.as_deref(), Some("лист 12.jpg"), "поля нет — привязка осталась");
        let from_window: EntryInput = serde_json::from_str(r#"{"id":1,"section":1,"case_id":1,"page":null,"no_male":null,"no_female":null,"event_day":null,"event_month":null,"event_year":null,"rite_day":null,"rite_month":null,"rite_year":null,"note":null,"uncertain":null,"scan_file":null,"persons":[]}"#).unwrap();
        assert_eq!(from_window.scan_file, Some(None), "null от окна — «снять привязку», а не «поля нет»");
        let old_window: EntryInput = serde_json::from_str(r#"{"id":1,"section":1,"case_id":1,"page":null,"no_male":null,"no_female":null,"event_day":null,"event_month":null,"event_year":null,"rite_day":null,"rite_month":null,"rite_year":null,"note":null,"uncertain":null,"persons":[]}"#).unwrap();
        assert_eq!(old_window.scan_file, None, "поля нет вовсе");
        with_scan.scan_file = Some(None);
        save_entry(&conn, &with_scan).unwrap();
        let gone: Option<String> = conn.query_row("SELECT scan_file FROM entry WHERE id = ?1", [saved.id], |r| r.get(0)).unwrap();
        assert_eq!(gone, None, "null — привязка снята");
        // Смерть: возраст и причина.
        assert_eq!((d.events[4].me.age.as_deref(), d.events[4].me.death_cause.as_deref()), (Some("60"), Some("чахотка")));

        let own = dossier(&conn, &key, "Фетинино", &Filter { part: false, ..all() }).unwrap();
        assert_eq!(own.events.len(), 3, "переключатель ролей действует и в досье");
        let twin = dossier(&conn, &key, "Воспица", &all()).unwrap();
        assert_eq!((twin.mentions, twin.events[0].others[0].iof.as_str()), (1, "Олимпиада"), "тёзка из Воспицы — своё досье");
        assert_eq!(dossier(&conn, "нет такого", "Фетинино", &all()).unwrap().mentions, 0);
        // Рождение 30 декабря 1899 года, крещение уже в 1900-м: год события —
        // 1899, по нему и отбор, и строка.
        let mut late = entry(1, 1899, 30, 12, "99", vec![
            person("child", 10, ("Тит", "", ""), ("Тит", ""), "", "", "М"),
            person("father", 20, ("Савва", "Титов", "Позднев"), ("Савва", "Титович"), "Малово", "крестьянин", "М"),
        ]);
        late.rite_year = Some(1900);
        save_entry(&conn, &late).unwrap();
        // Ребёнок «Тит Саввич Позднев» — тоже персона (17.10.2026); здесь — отец.
        let savva = Filter { query: "позднев".into(), skip: vec!["child".into()], ..all() };
        assert_eq!(find(&conn, &Filter { year_to: Some(1899), ..savva.clone() }).unwrap().total, 1, "отбор «до 1899» видит событие 1899 года");
        assert_eq!(find(&conn, &Filter { year_from: Some(1900), ..savva.clone() }).unwrap().total, 0);
        let hit = find(&conn, &savva).unwrap().persons.remove(0);
        assert_eq!((hit.year_from, hit.year_to), (Some(1899), Some(1899)));
        assert_eq!(dossier(&conn, &hit.key, &hit.place, &all()).unwrap().events[0].year, Some(1899));
        // Присоединение взрослого (п. 262): родилась в 1895, обряд в 1913 —
        // у ребёнка год рождения, у восприемника год и день обряда.
        let mut adult = entry(1, 1895, 27, 8, "5", vec![
            person("child", 10, ("Васса", "", ""), ("Васса", ""), "", "", "Ж"),
            person("godparent1", 40, ("Нил", "Титов", "Кружилин"), ("Нил", "Титович"), "Малово", "крестьянин", "М"),
        ]);
        (adult.rite_year, adult.rite_month, adult.rite_day) = (Some(1913), Some(4), Some(11));
        save_entry(&conn, &adult).unwrap();
        let when = |q: &str| {
            let hit = find(&conn, &Filter { query: q.into(), ..all() }).unwrap().persons.remove(0);
            let e = dossier(&conn, &hit.key, &hit.place, &all()).unwrap().events.remove(0);
            (e.day, e.month, e.year)
        };
        assert_eq!(when("васса"), (Some(27), Some(8), Some(1895)));
        assert_eq!(when("кружилин"), (Some(11), Some(4), Some(1913)));
        // Женщина с фамилией и без — разные персоны одного пункта; ключ ведёт к своей.
        for (surname, times) in [("", 1), ("Иванова", 3)] {
            for i in 0..times {
                save_entry(&conn, &entry(1, 1894, 1 + i, 2, "5", vec![
                    person("child", 10, ("Яков", "", ""), ("Яков", ""), "", "", "М"),
                    person("mother", 30, ("Анна", "Петрова", surname), ("Анна", "Петровна"), "Малово", "", "Ж"),
                ])).unwrap();
            }
        }
        let annas = find(&conn, &Filter { query: "анна петровна".into(), place: Some("Малово".into()), ..all() }).unwrap().persons;
        assert_eq!(annas.iter().map(|p| (p.iof.as_str(), p.mentions)).collect::<Vec<_>>(),
                   vec![("Анна Петровна Иванова", 3), ("Анна Петровна", 1)], "запрос находит обеих, частая — первой");
        let plain = annas.iter().find(|p| p.iof == "Анна Петровна").unwrap();
        assert_eq!(dossier(&conn, &plain.key, "Малово", &all()).unwrap().mentions, 1, "ключ различает их");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Память поиска: по прочитанным упоминаниям ответы те же, что из базы, а
    /// счётчик изменений растёт с каждым сохранением — по нему память и
    /// сбрасывают. Без сброса новая запись в поиске не появилась бы.
    #[test]
    fn index_answers_and_goes_stale() {
        let Some((path, conn)) = fresh("index") else { return };
        story(&conn);
        let q = Filter { query: "иван кап".into(), ..all() };
        let index = Index::load(&conn).unwrap();
        assert!(!index.is_empty() && index.len() >= 20, "{}", index.len());
        assert_eq!(find_in(&index, &q).persons, find(&conn, &q).unwrap().persons);
        let direct = dossier(&conn, "иван капитонович", "Фетинино", &all()).unwrap();
        let cached = dossier_in(&index, "иван капитонович", "Фетинино", &all());
        assert_eq!((cached.mentions, cached.events.len(), cached.ranks.clone()), (direct.mentions, direct.events.len(), direct.ranks));
        assert_eq!(cached.mentions, 5);

        let before = changes(&conn).unwrap();
        assert_eq!(changes(&conn).unwrap(), before, "чтение счётчик не двигает");
        let _ = find(&conn, &q).unwrap();
        assert_eq!(changes(&conn).unwrap(), before, "поиск базу не меняет");
        save_entry(&conn, &entry(1, 1896, 9, 9, "30", vec![
            person("child", 10, ("Анна", "", ""), ("Анна", ""), "", "", "Ж"),
            person("father", 20, ("Иоаннъ", "Капитоновъ", ""), ("Иван", "Капитонович"), "Фетинино", "крестьянин", "М"),
        ])).unwrap();
        assert!(changes(&conn).unwrap() > before, "сохранение записи видно по счётчику");
        assert_eq!(find_in(&index, &q).persons[0].mentions, 5, "старая память новой записи не знает");
        assert_eq!(find_in(&Index::load(&conn).unwrap(), &q).persons[0].mentions, 6, "прочитанная заново — знает");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Семья целиком, часть 1 (спека 2026-10-15-semya-celikom): ребёнок —
    /// персона с полным ИОФ, смерть младенца — в его досье, взрослый получает
    /// своё рождение; неоднозначное — «возможно»; база не меняется.
    #[test]
    fn links_birth_death_and_adult() {
        let Some((path, conn)) = fresh("family") else { return };
        let ivan = |role: &str| person(role, 20, ("Иоаннъ", "Капитоновъ", ""), ("Иван", "Капитонович"), "Фетинино", "крестьянин", "М");
        let anna = || person("mother", 30, ("Анна", "Петрова", ""), ("Анна", "Петровна"), "Фетинино", "законная жена его", "Ж");
        let child = |name: &str, sex: &str| person("child", 10, (name, "", ""), (name, ""), "", "", sex);
        let born = |year: i64, name: &str, sex: &str, father: PersonInput| {
            save_entry(&conn, &entry(1, year, 1, 2, "1", vec![child(name, sex), father, anna()])).unwrap();
        };
        let infant_death = |year: i64, name: &str, sex: &str, months: Option<i64>| {
            let mut dead = person("deceased", 10, (name, "", ""), (name, ""), "Фетинино", "", sex);
            dead.age_months = months;
            let mut rel = ivan("deceased_relative");
            rel.sort_order = 40;
            rel.kinship = Some("отец".into());
            save_entry(&conn, &entry(3, year, 3, 4, "9", vec![dead, rel])).unwrap();
        };
        // Мария 1886 умерла в 1887-м пяти месяцев; вторая Мария 1888 — жива.
        born(1886, "Мария", "Ж", ivan("father"));
        infant_death(1887, "Мария", "Ж", Some(5));
        born(1888, "Мария", "Ж", ivan("father"));
        // Анна 1890 и Анна 1891, смерть «Анны» 1892 без возраста — неоднозначно.
        born(1890, "Анна", "Ж", ivan("father"));
        born(1891, "Анна", "Ж", ivan("father"));
        infant_death(1892, "Анна", "Ж", None);
        // Пётр Семёнович Кулаев родился в 1868-м; женихом в 1890-м (22 года),
        // отцом в 1892-м, умер в 1896-м — без фамилии в записях.
        let semyon = || person("father", 20, ("Семёнъ", "Иванов", "Кулаевъ"), ("Семён", "Иванович"), "Фетинино", "крестьянин", "М");
        born(1868, "Пётр", "М", semyon());
        let petr = |role: &str| person(role, 10, ("Петр", "Семенов", ""), ("Пётр", "Семенович"), "Фетинино", "крестьянин", "М");
        let mut groom = petr("groom");
        groom.age_years = Some(22);
        save_entry(&conn, &entry(2, 1890, 5, 5, "3", vec![groom,
            person("bride", 20, ("Дарья", "Петрова", ""), ("Дарья", "Петровна"), "Воспица", "", "Ж")])).unwrap();
        // Мать Ирины — та же Дарья, что невеста (с 17.10.2026 жёны сверяются, п. 2.1).
        save_entry(&conn, &entry(1, 1892, 1, 2, "1", vec![child("Ирина", "Ж"), petr("father"),
            person("mother", 30, ("Дарья", "Петрова", ""), ("Дарья", "Петровна"), "Фетинино", "", "Ж")])).unwrap();
        let mut dead = petr("deceased");
        dead.age_years = Some(28);
        save_entry(&conn, &entry(3, 1896, 1, 1, "50", vec![dead])).unwrap();
        // Два Николая Семёновича родились в Фетинине — у взрослого «возможно».
        born(1870, "Николай", "М", semyon());
        born(1871, "Николай", "М", person("father", 20, ("Семёнъ", "Иванов", ""), ("Семён", "Иванович"), "Фетинино", "", "М"));
        born(1895, "Ольга", "Ж", person("father", 20, ("Николай", "Семенов", ""), ("Николай", "Семенович"), "Фетинино", "", "М"));

        // Отцы-тёзки по ИО с разными фамилиями: смерть Марфы Сидоровой к
        // рождению Марфы Кулаевой не цепляется (ревьюер 17.10.2026).
        born(1893, "Марфа", "Ж", person("father", 20, ("Иван", "Ильин", "Кулаев"), ("Иван", "Ильич"), "Малово", "", "М"));
        let mut marfa = person("deceased", 10, ("Марфа", "", ""), ("Марфа", ""), "Малово", "", "Ж");
        marfa.age_months = Some(2);
        let mut sid = person("deceased_relative", 40, ("Иван", "Ильин", "Сидоров"), ("Иван", "Ильич"), "Малово", "", "М");
        sid.kinship = Some("отец".into());
        save_entry(&conn, &entry(3, 1893, 9, 9, "70", vec![marfa, sid])).unwrap();
        // Неженатый сын 25 лет с отцом-родственником — рождение по возрасту ± 5.
        born(1871, "Яков", "М", ivan("father"));
        let mut yakov = person("deceased", 10, ("Яков", "", ""), ("Яков", ""), "Фетинино", "", "М");
        yakov.age_years = Some(25);
        let mut rel = ivan("deceased_relative");
        rel.sort_order = 40;
        rel.kinship = Some("отец".into());
        save_entry(&conn, &entry(3, 1897, 2, 2, "71", vec![yakov, rel])).unwrap();
        // Младенец без отца, родственник «мать» с фамилией — фамилия матери в
        // форме пола (Роман 30.11.2026, п. 48).
        let mut fedor = person("deceased", 10, ("Федор", "", ""), ("Федор", ""), "Малово", "", "М");
        fedor.age_months = Some(3);
        let mut mom = person("deceased_relative", 40, ("Анна", "Петрова", "Опытова (Петрова)"), ("Анна", "Петровна"), "Малово", "", "Ж");
        mom.kinship = Some("мать".into());
        save_entry(&conn, &entry(3, 1894, 4, 4, "72", vec![fedor, mom])).unwrap();

        // Ребёнок двух лет с записанным отчеством («Ксения Иванова») и отцом-
        // родственником — к своему рождению (Олег 16.12.2026, п. 145).
        born(1880, "Ксения", "Ж", ivan("father"));
        let mut ksenia = person("deceased", 10, ("Ксения", "Иванова", ""), ("Ксения", "Ивановна"), "Фетинино", "", "Ж");
        ksenia.age_years = Some(2);
        let mut rel = ivan("deceased_relative");
        rel.sort_order = 40;
        rel.kinship = Some("отец".into());
        save_entry(&conn, &entry(3, 1882, 6, 6, "73", vec![ksenia, rel])).unwrap();

        let before = changes(&conn).unwrap();
        let index = Index::load(&conn).unwrap();
        assert_eq!(changes(&conn).unwrap(), before, "связи считаются в памяти, база не меняется");
        let ksenias = find_in(&index, &Filter { query: "ксения".into(), ..all() }).persons;
        assert_eq!(ksenias.iter().map(|h| (h.born, h.died)).collect::<Vec<_>>(), vec![(Some(1880), Some(1882))],
                   "смерть с записанным отчеством — к рождению (п. 145)");
        let marfas = find_in(&index, &Filter { query: "марфа ивановна".into(), ..all() }).persons;
        assert_eq!(marfas.iter().map(|h| (h.born, h.died)).collect::<Vec<_>>(), vec![(Some(1893), None), (None, Some(1893))],
                   "разные фамилии отцов — смерть отдельно");
        let fedors = find_in(&index, &Filter { query: "федор опытов".into(), ..all() }).persons;
        assert_eq!(fedors.iter().map(|h| (h.iof.as_str(), h.died)).collect::<Vec<_>>(), vec![("Федор Опытов", Some(1894))],
                   "младенец без отца — с фамилией матери, без девичьей в скобках (ревьюер 30.11.2026)");
        let yakovs = find_in(&index, &Filter { query: "яков иванович".into(), ..all() }).persons;
        assert_eq!(yakovs.iter().map(|h| (h.born, h.died)).collect::<Vec<_>>(), vec![(Some(1871), Some(1897))]);
        let find = |text: &str| find_in(&index, &Filter { query: text.into(), ..all() }).persons;
        let open = |h: &PersonHit| dossier_in(&index, &h.key, &h.place, &all());

        let maria = find("мария ивановна");
        assert_eq!(maria.iter().map(|h| (h.iof.as_str(), h.place.as_str(), h.born, h.died)).collect::<Vec<_>>(),
                   vec![("Мария Ивановна", "Фетинино", Some(1886), Some(1887)), ("Мария Ивановна", "Фетинино", Some(1888), None)],
                   "две Марии одной семьи — разные персоны, первая умерла");
        let first = open(&maria[0]);
        assert_eq!(first.events.iter().map(|e| (e.year.unwrap(), e.me.role_code.as_str())).collect::<Vec<_>>(),
                   vec![(1886, "child"), (1887, "deceased")], "своё рождение и смерть младенцем");
        assert!(first.events[0].others.iter().any(|m| m.role_code == "father" && m.iof == "Иоаннъ Капитоновъ"));

        // У отца — дети с «†» и его родство в смерти дочери, как было.
        let father = open(&find("иван капитонович")[0]);
        let kids: Vec<(i64, Option<i64>)> = father.events.iter().filter(|e| e.me.role_code == "father")
            .map(|e| (e.year.unwrap(), e.others.iter().find(|m| m.role_code == "child").unwrap().died)).collect();
        assert_eq!(kids, vec![(1871, Some(1897)), (1880, Some(1882)), (1886, Some(1887)), (1888, None), (1890, None), (1891, None)]);
        assert!(father.events.iter().any(|e| e.year == Some(1887) && e.me.role_code == "deceased_relative"),
                "смерть ребёнка в досье отца сохраняется (Роман 16.10.2026)");
        let link = father.events[0].others.iter().find(|m| m.role_code == "child").unwrap();
        assert_eq!(dossier_in(&index, &link.key, &link.place, &all()).events.len(), 2, "ссылка с ребёнка — его досье");

        // Анна: две кандидатки — смерть отдельно, «возможно» у обеих сторон.
        let annas = find("анна ивановна");
        assert_eq!(annas.len(), 3, "две родившиеся и одна умершая");
        let lone = annas.iter().find(|h| h.born.is_none()).unwrap();
        assert_eq!((lone.died, open(lone).possible.len()), (Some(1892), 2));
        assert!(annas.iter().filter(|h| h.born.is_some()).all(|h| h.died.is_none() && open(h).possible.len() == 1));

        // Пётр: рождение влилось во взрослого; умер в 1896-м.
        let petr_hits = find("петр семенович");
        assert_eq!(petr_hits.iter().map(|h| (h.iof.as_str(), h.mentions, h.born, h.died)).collect::<Vec<_>>(),
                   vec![("Пётр Семенович", 4, Some(1868), Some(1896))]);
        let pd = open(&petr_hits[0]);
        assert_eq!(pd.events[0].me.role_code, "child");
        assert!(pd.events[0].others.iter().any(|m| m.role_code == "father" && m.iof == "Семёнъ Иванов Кулаевъ"));
        assert_eq!(find("петр кулаев").len(), 1, "по фамилии отца находится тот же Пётр");
        assert_eq!(index.died_of("Петр Семенов", Some("Фетинино")), Some(1896), "подсказка узнаёт умершего");
        assert_eq!(index.died_of("Иоаннъ Капитоновъ", Some("Фетинино")), None, "живой — нет");
        assert_eq!(index.died_of("Петр Семенов", Some("Воспица")), None, "в другом пункте — не он");
        // Подсказке хватает годов смерти без всей памяти (долг п. 68) — тот же ответ.
        let deaths = index.deaths();
        for (iof, place) in [("Петр Семенов", "Фетинино"), ("Иоаннъ Капитоновъ", "Фетинино"), ("Петр Семенов", "Воспица")] {
            assert_eq!(deaths.of(iof, Some(place)), index.died_of(iof, Some(place)), "{iof}, {place}");
        }

        // Николай: два рождения — не сливаем.
        let nik = find("николай семенович");
        let adult = nik.iter().find(|h| h.born.is_none()).unwrap();
        assert_eq!((nik.len(), open(adult).possible.len()), (3, 2), "взрослый и два рождения, связи «возможно»");
        // Полное ИОФ под полем — то же правило (п. 1.5).
        let full = |child: &str, sex: Option<&str>, father: &str| child_full_iof(&conn, child, sex, father, false).unwrap();
        assert_eq!(full("Мария", Some("Ж"), "Семёнъ Иванов Кулаевъ").as_deref(), Some("Мария Семеновна Кулаева"));
        assert_eq!(full("Пётр", Some("М"), "Иоаннъ Капитоновъ").as_deref(), Some("Петр Иванович"), "имя — современное, как в словаре");
        assert_eq!((full("", None, "Иван"), full("Петр", None, ""), full("***", None, "Иван")), (None, None, None), "нечего показать");
        // Список смертей читает словарь отчеств один раз (ревьюер 20.10.2026) —
        // ответ тот же.
        let dict = patronymics(&conn, None).unwrap();
        for (child, sex, father) in [("Мария", Some("Ж"), "Семёнъ Иванов Кулаевъ"), ("Пётр", Some("М"), "Иоаннъ Капитоновъ")] {
            assert_eq!(child_full_iof_in(&conn, Some(&dict), child, sex, father, false).unwrap(), full(child, sex, father));
        }
        // Своё рождение выключается ролью, как другие.
        let no_birth = find_in(&index, &Filter { query: "петр семенович".into(), skip: vec!["child".into()], ..all() }).persons;
        assert_eq!(no_birth[0].mentions, 3);
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    fn open_any(index: &Index, h: &PersonHit) -> Dossier {
        dossier_in(index, &h.key, &h.place, &all())
    }

    /// Заголовок досье женщины (Олег, Роман, Бэклог р. 3 п. 146): фамилия —
    /// по последнему событию, все прежние — в скобках, по порядку.
    #[test]
    fn woman_title_by_last_event() {
        let Some((path, conn)) = fresh("title146") else { return };
        let mut groom = person("groom", 20, ("Петр", "Ильин", "Сидоров"), ("Петр", "Ильич"), "Ушаково", "крестьянин", "М");
        groom.marriage_order = Some("Вторым браком".into());
        let mut bride = person("bride", 30, ("Анна", "Иванова", "Козлова"), ("Анна", "Ивановна"), "Ушаково", "вдова", "Ж");
        bride.maiden_surname = Some("Петрова".into());
        save_entry(&conn, &entry(2, 1886, 1, 2, "2", vec![groom, bride])).unwrap();
        save_entry(&conn, &entry(1, 1888, 1, 3, "1", vec![
            person("child", 10, ("Нил", "", ""), ("Нил", ""), "", "", "М"),
            person("father", 20, ("Петр", "Ильин", "Сидоров"), ("Петр", "Ильич"), "Ушаково", "крестьянин", "М"),
            person("mother", 30, ("Анна", "Иванова", "Сидорова"), ("Анна", "Ивановна"), "Ушаково", "", "Ж"),
        ])).unwrap();
        let index = Index::load(&conn).unwrap();
        let found = find_in(&index, &Filter { query: "анна ивановна".into(), ..all() }).persons;
        assert_eq!(found.len(), 1, "невеста и мать — одна женщина: {:?}", found.iter().map(|h| h.iof.clone()).collect::<Vec<_>>());
        assert_eq!(found[0].iof, "Анна Ивановна Сидорова", "в списке — по последнему событию");
        let d = dossier_in(&index, &found[0].key, &found[0].place, &all());
        assert_eq!(d.iof, "Анна Ивановна Сидорова (Петрова, Козлова)");
        // Тот же год: крещение в ноябре набрано раньше венчания в январе —
        // последнее событие всё равно крещение (ревьюер 16.12.2026: порядок
        // ввода внутри года — не порядок событий).
        let olga = |c: &Connection| Index::load(c).map(|ix| {
            let h = find_in(&ix, &Filter { query: "ольга ильинична".into(), ..all() }).persons;
            (h.iter().map(|x| x.iof.clone()).collect::<Vec<_>>(), h.first().map(|x| dossier_in(&ix, &x.key, &x.place, &all()).iof))
        }).unwrap();
        save_entry(&conn, &entry(1, 1890, 5, 11, "3", vec![
            person("child", 10, ("Иван", "", ""), ("Иван", ""), "", "", "М"),
            person("father", 20, ("Илья", "Петров", "Носов"), ("Илья", "Петрович"), "Ушаково", "крестьянин", "М"),
            person("mother", 30, ("Ольга", "Ильина", "Носова"), ("Ольга", "Ильинична"), "Ушаково", "", "Ж"),
        ])).unwrap();
        save_entry(&conn, &entry(2, 1890, 10, 1, "4", vec![
            person("groom", 20, ("Илья", "Петров", "Носов"), ("Илья", "Петрович"), "Ушаково", "крестьянин", "М"),
            person("bride", 30, ("Ольга", "Ильина", "Кротова"), ("Ольга", "Ильинична"), "Ушаково", "", "Ж"),
        ])).unwrap();
        assert_eq!(olga(&conn), (vec!["Ольга Ильинична Носова".to_string()], Some("Ольга Ильинична Носова (Кротова)".to_string())));
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Замер п. 180 на копии базы: сколько женщин получают фамилию мужа.
    /// `GENMETRIC_SEARCH_DB=/копия.sqlite cargo test -p genmetric-core --release married_real -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn married_real() {
        let Ok(path) = std::env::var("GENMETRIC_SEARCH_DB") else { return };
        let conn = Connection::open(path).unwrap();
        let index = Index::load(&conn).unwrap();
        let women = (0..index.persons.len()).filter(|&n| index.persons[n].merged_into.is_none()
            && index.persons[n].rows.iter().any(|&i| index.rows[i].role == "bride")).count();
        let got: Vec<usize> = (0..index.persons.len()).filter(|&n| index.married[n].is_some()).collect();
        println!("невест-досье {women}, с фамилией мужа {}", got.len());
        for &n in got.iter().take(8) {
            let mine: Vec<&Row> = index.persons[n].rows.iter().map(|&i| &index.rows[i]).collect();
            println!("  {}", Index::dossier_title(&mine, index.married[n].as_deref()));
        }
    }

    /// П. 188 (Роман 17.12.2026: «Иполитов», потом «Политов», жена та же):
    /// мужчина, фамилия которого — описка другой, при той же жене по имени и
    /// отчеству — одно досье с обеими фамилиями, и жена одна; совсем другая
    /// фамилия — «возможно».
    #[test]
    fn same_man_misspelled_surname() {
        let Some((path, conn)) = fresh("family188") else { return };
        let man = |first: &str, patr: (&str, &str), sur: &str, age: i64| person("father", age, (first, patr.0, sur), (first, patr.1), "Тестово", "крестьянин", "М");
        let wife = |first: &str, patr: (&str, &str), sur: &str, age: i64| PersonInput { sort_order: 20, ..person("mother", age, (first, patr.0, sur), (first, patr.1), "Тестово", "", "Ж") };
        let kid = |name: &str| person("child", 10, (name, "", ""), (name, ""), "", "", "М");
        let birth = |year: i64, k: &str, f: PersonInput, m: PersonInput| { save_entry(&conn, &entry(1, year, 1, 3, "1", vec![kid(k), f, m])).unwrap(); };
        let (ilya, ivan, petr) = (("Ильин", "Ильич"), ("Иванова", "Ивановна"), ("Петрова", "Петровна"));
        // Отпало начало фамилии: одно досье, и жена одна.
        birth(1890, "Илья", man("Петр", ilya, "Ипполитов", 30), wife("Анна", ivan, "Ипполитова", 25));
        birth(1894, "Иван", man("Петр", ilya, "Политов", 34), wife("Анна", ivan, "Политова", 29));
        // Совсем другая фамилия при той же жене — «возможно».
        birth(1890, "Илья", man("Семен", ilya, "Носов", 30), wife("Марфа", petr, "Носова", 25));
        birth(1894, "Иван", man("Семен", ilya, "Кротов", 34), wife("Марфа", petr, "Кротова", 29));
        // Похожая фамилия, но жёны разные — разные люди, без «возможно».
        birth(1890, "Илья", man("Павел", ilya, "Сиротин", 30), wife("Дарья", ivan, "Сиротина", 25));
        birth(1894, "Иван", man("Павел", ilya, "Сироткин", 34), wife("Ольга", petr, "Сироткина", 29));

        let index = Index::load(&conn).unwrap();
        let find = |text: &str| find_in(&index, &Filter { query: text.into(), ..all() }).persons;
        let open = |h: &PersonHit| dossier_in(&index, &h.key, &h.place, &all());
        let petr_hits = find("петр ильич");
        assert_eq!(petr_hits.iter().map(|h| (h.iof.clone(), h.mentions)).collect::<Vec<_>>(), vec![("Петр Ильич Политов".to_string(), 2)]);
        assert_eq!(open(&petr_hits[0]).iof, "Петр Ильич Политов (Ипполитов)");
        assert_eq!(find("ипполитов").len(), 3, "по прежней фамилии находятся он, жена и сын 1890 года");
        assert_eq!(find("анна ивановна").iter().map(|h| h.mentions).collect::<Vec<_>>(), vec![2], "жена — одна");
        let semen = find("семен ильич");
        assert_eq!(semen.len(), 2, "другая фамилия — два досье");
        assert!(semen.iter().all(|h| open(h).possible.len() == 1), "и «возможно» друг к другу");
        let pavel = find("павел ильич");
        assert_eq!(pavel.len(), 2);
        assert!(pavel.iter().all(|h| open(h).possible.is_empty()), "жёны разные — не тот же");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Доводы к «Возможно» (спека 2026-12-28-odin-chelovek-dovody, часть 1):
    /// каждый факт — на своей паре; пары в разных пунктах, чтобы правила
    /// склейки их не свели. Имена выдуманы.
    #[test]
    fn reasons_name_every_fact() {
        let Some((path, conn)) = fresh("reasons") else { return };
        let ilya = ("Ильин", "Ильич");
        let who = |role: &str, first: &str, sur: &str, place: &str, rank: &str| person(role, 20, (first, ilya.0, sur), (first, ilya.1), place, rank, "М");
        let aged = |p: PersonInput, age: i64| PersonInput { age_years: Some(age), ..p };
        let wife = |first: &str, patr: (&str, &str), place: &str| person("mother", 30, (first, patr.0, ""), (first, patr.1), place, "законная жена его", "Ж");
        let kid = |name: &str| person("child", 10, (name, "", ""), (name, ""), "", "", "М");
        let put = |section: i64, year: i64, list: Vec<PersonInput>| save_entry(&conn, &entry(section, year, 1, 3, "1", list)).unwrap().id;
        let dad = |sur: &str, place: &str| person("father", 20, ("Илья", "Фомин", sur), ("Илья", "Фомич"), place, "крестьянин", "М");
        let (ivan, petr) = (("Иванова", "Ивановна"), ("Петрова", "Петровна"));
        let (t, m) = ("Тестово", "Малово");

        // Случай Романа: у одного не написана фамилия, больше ничего не мешает.
        put(1, 1890, vec![kid("Нил"), who("father", "Лука", "", t, "дьячек")]);
        put(1, 1892, vec![kid("Нил"), who("father", "Лука", "Пробов", t, "дьячек")]);
        // Тёзки: без фамилии — и к Носову, и к Кротову.
        put(1, 1890, vec![kid("Нил"), who("father", "Захар", "", t, "крестьянин")]);
        put(1, 1890, vec![kid("Нил"), who("father", "Захар", "Носов", t, "крестьянин")]);
        put(1, 1890, vec![kid("Нил"), who("father", "Захар", "Кротов", t, "крестьянин")]);
        // Жена та же, фамилии разные; жёны разные; описка фамилии.
        put(1, 1890, vec![kid("Нил"), who("father", "Семен", "Носов", t, ""), wife("Марфа", petr, t)]);
        put(1, 1894, vec![kid("Нил"), who("father", "Семен", "Кротов", t, ""), wife("Марфа", petr, t)]);
        put(1, 1890, vec![kid("Нил"), who("father", "Павел", "Политов", t, ""), wife("Дарья", ivan, t)]);
        put(1, 1894, vec![kid("Нил"), who("father", "Павел", "Ипполитов", m, ""), wife("Ольга", petr, m)]);
        // Родился 1885: в 1880 записан поручителем, в 1892 — восприемник в 7 лет.
        put(1, 1885, vec![kid("Прокл"), dad("Пробов", t)]);
        let witness_1880 = put(2, 1880, vec![who("groom", "Ждан", "Орлов", m, ""), who("witness1", "Прокл", "Пробов", m, "")]);
        put(1, 1885, vec![kid("Клим"), dad("Пробов", t)]);
        put(1, 1892, vec![kid("Нил"), who("godparent1", "Клим", "Пробов", m, "")]);
        put(1, 1885, vec![kid("Назар"), dad("Пробов", t)]);
        put(1, 1898, vec![kid("Нил"), who("godparent1", "Назар", "Пробов", m, "дьячек")]);
        // «Священника сын» — звание отца, не его.
        put(1, 1885, vec![kid("Марк"), dad("Пробов", t)]);
        put(1, 1898, vec![kid("Нил"), who("godparent1", "Марк", "Пробов", m, "священника сын")]);
        // Смерть и отцовство: через пять лет — сомнительно, через год — нет.
        put(3, 1890, vec![aged(who("deceased", "Гурий", "Пробов", t, ""), 40)]);
        put(1, 1895, vec![kid("Нил"), who("father", "Гурий", "Пробов", m, "")]);
        put(3, 1890, vec![aged(who("deceased", "Тит", "Пробов", t, ""), 40)]);
        put(1, 1891, vec![kid("Нил"), who("father", "Тит", "Пробов", m, "")]);
        put(1, 1890, vec![kid("Нил"), who("father", "Аким", "Пробов", t, "умерший крестьянин")]);
        put(1, 1895, vec![kid("Нил"), who("godparent1", "Аким", "Пробов", m, "")]);
        // Две смерти; два рождения; годы не сходятся; годы сходятся.
        put(3, 1890, vec![aged(who("deceased", "Влас", "Пробов", t, ""), 40)]);
        put(3, 1892, vec![aged(who("deceased", "Влас", "Пробов", m, ""), 42)]);
        put(1, 1885, vec![kid("Ефим"), dad("Пробов", t)]);
        put(1, 1887, vec![kid("Ефим"), dad("Пробов", m)]);
        put(3, 1890, vec![aged(who("deceased", "Карп", "Пробов", t, ""), 30)]);
        put(2, 1889, vec![aged(who("groom", "Карп", "Пробов", m, ""), 60)]);
        for sur in ["", "Носов"] { put(1, 1890, vec![kid("Нил"), who("father", "Ерема", sur, "", "")]); }
        put(1, 1890, vec![kid("Нил"), who("father", "Фока", "", t, ""), who("godparent1", "Фока", "Носов", t, "")]);
        put(1, 1890, vec![kid("Нил"), who("father", "Кузьма", "Носов", t, ""), wife("Анна", ivan, t)]);
        put(1, 1892, vec![kid("Нил"), who("father", "Кузьма", "Носов", m, ""), wife("Анна", ("", ""), m)]);
        // Женщина под разными фамилиями; без отчества.
        put(1, 1890, vec![kid("Нил"), person("godparent2", 40, ("Агния", "Иванова", "Носова"), ("Агния", "Ивановна"), t, "", "Ж")]);
        put(1, 1891, vec![kid("Нил"), person("godparent2", 40, ("Агния", "Иванова", "Кротова"), ("Агния", "Ивановна"), m, "", "Ж")]);
        put(1, 1890, vec![kid("Нил"), person("godparent1", 40, ("Наум", "", "Носов"), ("Наум", ""), t, "", "М")]);

        let index = Index::load(&conn).unwrap();
        let persons = |first: &str| index.persons.iter().enumerate()
            .filter(|(_, p)| p.merged_into.is_none() && p.rows.first().is_some_and(|&i| index.rows[i].iof_modern().split(' ').next() == Some(first)))
            .map(|(n, _)| n).collect::<Vec<_>>();
        let why = |first: &str| { let p = persons(first); assert_eq!(p.len(), 2, "{first}: двое"); reasons::reasons(&index, &reasons::neighbours(&index, p[0]), p[0], p[1]) };
        let codes = |list: &[reasons::Fact]| list.iter().map(|f| f.code).collect::<Vec<_>>();
        let doubts = |first: &str| codes(&why(first).doubts);

        let luka = why("Лука");
        assert_eq!((codes(&luka.fits), codes(&luka.lacks), codes(&luka.doubts)),
                   (vec!["name_place", "rank", "only"], vec!["no_surname", "no_spouse", "no_age"], vec![]));
        assert_eq!((luka.fits[1].here.as_str(), luka.lacks[0].here.as_str(), luka.lacks[0].there.as_str()), ("дьячек", "", "Пробов"));
        // То же — в досье: доводы стоят в том же порядке, что «возможно».
        for h in find_in(&index, &Filter { query: "лука ильич".into(), ..all() }).persons {
            let d = dossier_in(&index, &h.key, &h.place, &all());
            assert_eq!((d.possible.len(), d.reasons.len()), (1, 1));
            assert_eq!(d.reasons[0].lacks[0].here.is_empty(), !d.iof.contains("Пробов"), "«здесь» — открытое досье");
        }
        let zakhar = persons("Захар");
        assert_eq!(zakhar.len(), 3);
        let z = reasons::reasons(&index, &reasons::neighbours(&index, zakhar[0]), zakhar[0], zakhar[1]);
        assert_eq!(z.lacks.iter().find(|f| f.code == "namesakes").and_then(|f| f.n), Some(1));
        assert!(!codes(&z.fits).contains(&"only"));

        let semen = why("Семен");
        assert!(codes(&semen.fits).contains(&"spouse") && codes(&semen.doubts) == ["surnames"], "{semen:?}");
        let pavel = why("Павел");
        assert!(codes(&pavel.fits).contains(&"surname_variant") && codes(&pavel.lacks).contains(&"place"), "{pavel:?}");
        assert_eq!((codes(&pavel.doubts), pavel.doubts[0].proofs.len()), (vec!["spouses"], 2));

        let prokl = why("Прокл");
        assert_eq!(codes(&prokl.doubts), ["before_birth"]);
        assert_eq!((prokl.doubts[0].here.as_str(), prokl.doubts[0].proofs[1].entry_id, prokl.doubts[0].proofs[1].section), ("1885", witness_1880, 2));
        let klim = why("Клим");
        assert_eq!((codes(&klim.doubts), klim.doubts[0].n, klim.doubts[0].role.as_str()), (vec!["role_age"], Some(7), "godparent1"));
        assert_eq!(doubts("Назар"), ["rank_age"]);
        assert_eq!(doubts("Марк"), Vec::<&str>::new(), "звание отца — не его");
        assert_eq!(doubts("Гурий"), ["after_death"]);
        assert_eq!(doubts("Тит"), Vec::<&str>::new(), "ребёнок после смерти отца, в пределах года");
        assert_eq!(doubts("Аким"), ["after_mark"]);
        let vlas = why("Влас");
        assert_eq!(codes(&vlas.doubts), ["two_deaths"]);
        assert!(codes(&vlas.fits).contains(&"years") && codes(&vlas.fits).contains(&"surname"));
        assert!(doubts("Ефим").contains(&"two_births"));
        assert_eq!(doubts("Карп"), ["years_apart"]);
        let agnia = why("Агния");
        assert!(codes(&agnia.lacks).contains(&"surname_woman") && agnia.doubts.is_empty() && agnia.lacks.iter().all(|f| f.female), "{agnia:?}");
        let naum = persons("Наум");
        let first = reasons::reasons(&index, &reasons::neighbours(&index, naum[0]), naum[0], zakhar[0]);
        assert_eq!((first.fits[0].code, first.lacks[0].code), ("first_place", "no_patronymic"));
        // Двое из одной записи — разные люди; родственник бывает назван дважды.
        let foka = why("Фока");
        assert_eq!((foka.doubts[0].code, foka.doubts[0].proofs.len()), ("same_entry", 1));
        // Жена записана по-разному — видны оба вида; у разных жён — годы.
        assert_eq!(pavel.doubts[0].here.contains("(18"), true);
        let kuzma = why("Кузьма");
        let mate = kuzma.fits.iter().find(|f| f.code == "spouse").unwrap();
        assert!(!mate.there.is_empty() && mate.here != mate.there, "{mate:?}");
        assert_eq!(semen.doubts[0].proofs.len(), 2, "у разных фамилий — «Открыть»");
        // Пункт не записан у обоих — не «сходится», а «не хватает».
        let nowhere = why("Ерема");
        assert_eq!((nowhere.fits[0].code, nowhere.lacks[0].code, nowhere.lacks[0].here.as_str()), ("name", "place", ""));
        assert!(!codes(&nowhere.fits).contains(&"only") && !codes(&nowhere.lacks).contains(&"namesakes"), "пункта нет — и тёзок в нём не считаем");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Пп. 189, 190 (23.12.2026): тёзка прежней жены и жена без отчества —
    /// не доказательство, что мужья с похожими фамилиями один человек.
    #[test]
    fn misspelled_surname_needs_same_wife() {
        let Some((path, conn)) = fresh("family189") else { return };
        let ilya = ("Ильин", "Ильич");
        let man = |role: &str, first: &str, sur: &str| person(role, 20, (first, ilya.0, sur), (first, ilya.1), "Тестово", "крестьянин", "М");
        let wife = |role: &str, first: &str, patr: (&str, &str)| person(role, 30, (first, patr.0, ""), (first, patr.1), "Тестово", "", "Ж");
        let birth = |year: i64, f: PersonInput, m: PersonInput| { save_entry(&conn, &entry(1, year, 1, 3, "1", vec![person("child", 10, ("Нил", "", ""), ("Нил", ""), "", "", "М"), f, m])).unwrap(); };
        let wedding = |year: i64, g: PersonInput, b: PersonInput| { save_entry(&conn, &entry(2, year, 1, 2, "2", vec![g, b])).unwrap(); };
        let ivan = ("Иванова", "Ивановна");
        // 189: Ипполитов уже был женат на Анне, а Политов венчался с Анной позже.
        birth(1890, man("father", "Петр", "Ипполитов"), wife("mother", "Анна", ivan));
        wedding(1893, man("groom", "Петр", "Политов"), wife("bride", "Анна", ivan));
        // Венчание раньше детей — та же жена, одно досье.
        wedding(1889, man("groom", "Павел", "Ипполитов"), wife("bride", "Анна", ivan));
        birth(1891, man("father", "Павел", "Политов"), wife("mother", "Анна", ivan));
        // 190: у жены нет отчества.
        birth(1890, man("father", "Семен", "Балашев"), wife("mother", "Марфа", ivan));
        birth(1892, man("father", "Семен", "Балашов"), wife("mother", "Марфа", ("", "")));
        // Фамилия другая — без отчества жены пары нет.
        birth(1890, man("father", "Фома", "Носов"), wife("mother", "Марфа", ivan));
        birth(1892, man("father", "Фома", "Кротов"), wife("mother", "Марфа", ("", "")));
        let index = Index::load(&conn).unwrap();
        let look = |q: &str| find_in(&index, &Filter { query: q.into(), ..all() }).persons.iter()
            .map(|h| dossier_in(&index, &h.key, &h.place, &all()).possible.len()).collect::<Vec<_>>();
        assert_eq!(look("петр ильич"), vec![1, 1], "тёзка прежней жены — «возможно»");
        assert_eq!(look("павел ильич"), vec![0], "та же жена — одно досье");
        assert_eq!(look("семен ильич"), vec![1, 1], "жена без отчества — «возможно»");
        assert_eq!(look("фома ильич"), vec![0, 0]);
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// П. 188: что описка фамилии, а что другая фамилия — пары с копий баз
    /// (ревьюер 17.12.2026).
    #[test]
    fn surname_variants() {
        for (a, b) in [("ипполитов", "политов"), ("воспин", "оспин"), ("балашев", "балашов"), ("кандаков", "кондаков"),
                       ("флеров", "флоров"), ("нехорошев", "нехорошей"), ("комаров", "комарое"), ("сиротин", "сироткин"), ("карсаков", "корсаков")] {
            assert!(family::surname_variant(a, b) && family::surname_variant(b, a), "описка: {a} — {b}");
        }
        for (a, b) in [("бусин", "русин"), ("комков", "котков"), ("белков", "белов"), ("горельцов", "стрельцов"), ("мызников", "мымриков"),
                       ("кулаев", "кулагин"), ("носов", "кротов")] {
            assert!(!family::surname_variant(a, b) && !family::surname_variant(b, a), "разные: {a} — {b}");
        }
    }

    /// Замер п. 188 на копии базы: мужчины под разными фамилиями — сколько
    /// досье и какие заголовки.
    /// `GENMETRIC_SEARCH_DB=/копия.sqlite cargo test -p genmetric-core --release surnames_real -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn surnames_real() {
        let Ok(path) = std::env::var("GENMETRIC_SEARCH_DB") else { return };
        let conn = Connection::open(path).unwrap();
        let index = Index::load(&conn).unwrap();
        let got: Vec<usize> = (0..index.persons.len()).filter(|&n| index.persons[n].merged_into.is_none() && {
            let mine: Vec<&Row> = index.persons[n].rows.iter().map(|&i| &index.rows[i]).collect();
            Index::woman_last(&mine).is_none() && Index::man_last(&mine).is_some()
        }).collect();
        println!("мужчин под разными фамилиями: {}", got.len());
        for &n in &got {
            let mine: Vec<&Row> = index.persons[n].rows.iter().map(|&i| &index.rows[i]).collect();
            println!("  {}", Index::dossier_title(&mine, None));
        }
    }

    /// П. 180 (Олег, п. 34 и доп. 3): венчание есть, все записи женщины — под
    /// девичьей фамилией. Заголовок — «Мужняя (Девичья)», поиск находит и
    /// по фамилии мужа; последнее событие уже под фамилией мужа — как было.
    #[test]
    fn married_woman_under_maiden_name() {
        let Some((path, conn)) = fresh("married180") else { return };
        save_entry(&conn, &entry(2, 1886, 1, 2, "2", vec![
            person("groom", 20, ("Петр", "Ильин", "Сидоров"), ("Петр", "Ильич"), "Ушаково", "крестьянин", "М"),
            person("bride", 30, ("Анна", "Иванова", "Козлова"), ("Анна", "Ивановна"), "Ушаково", "девица", "Ж"),
        ])).unwrap();
        save_entry(&conn, &entry(1, 1890, 5, 6, "3", vec![
            person("child", 10, ("Мария", "", ""), ("Мария", ""), "Ушаково", "", "Ж"),
            person("godparent2", 30, ("Анна", "Иванова", "Козлова"), ("Анна", "Ивановна"), "Ушаково", "", "Ж"),
        ])).unwrap();
        let index = Index::load(&conn).unwrap();
        let by = |q: &str| find_in(&index, &Filter { query: q.into(), ..all() }).persons;
        let found = by("анна ивановна сидорова");
        assert_eq!(found.iter().map(|h| h.iof.clone()).collect::<Vec<_>>(), vec!["Анна Ивановна Сидорова".to_string()],
                   "находится по фамилии мужа");
        assert_eq!(dossier_in(&index, &found[0].key, &found[0].place, &all()).iof, "Анна Ивановна Сидорова (Козлова)");
        assert_eq!(by("анна козлова").len(), 1, "и по девичьей");
        // Муж с «?» в фамилии — фамилии мужа нет.
        save_entry(&conn, &entry(2, 1887, 1, 2, "4", vec![
            person("groom", 20, ("Иван", "Ильин", "Лап?ин"), ("Иван", "Ильич"), "Ушаково", "крестьянин", "М"),
            person("bride", 30, ("Ольга", "Петрова", "Носова"), ("Ольга", "Петровна"), "Ушаково", "девица", "Ж"),
        ])).unwrap();
        let index = Index::load(&conn).unwrap();
        let olga = find_in(&index, &Filter { query: "ольга петровна".into(), ..all() }).persons;
        assert_eq!(olga.iter().map(|h| h.iof.clone()).collect::<Vec<_>>(), vec!["Ольга Петровна Носова".to_string()]);
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Семья целиком, часть 2 (спека 2026-10-15-semya-celikom, п. 2.1–2.3):
    /// тёзки с разными жёнами, вдовый второй брак, с фамилией и без,
    /// женщина после замужества, долг п. 69.
    #[test]
    fn links_spouses_and_married_women() {
        let Some((path, conn)) = fresh("family2") else { return };
        let man = |role: &str, first: &str, patr: (&str, &str), sur: &str, place: &str| {
            let order = if role == "father" || role == "groom" { 20 } else { 40 };
            person(role, order, (first, patr.0, sur), (first, patr.1), place, "крестьянин", "М")
        };
        let woman = |role: &str, first: &str, patr: (&str, &str), sur: &str, place: &str| {
            person(role, if role == "bride" { 30 } else { 30 }, (first, patr.0, sur), (first, patr.1), place, "", "Ж")
        };
        let kid = |name: &str, sex: &str| person("child", 10, (name, "", ""), (name, ""), "", "", sex);
        let birth = |year: i64, p: Vec<PersonInput>| { save_entry(&conn, &entry(1, year, 1, 3, "1", p)).unwrap(); };
        let wedding = |year: i64, groom: PersonInput, bride: PersonInput| { save_entry(&conn, &entry(2, year, 1, 2, "2", vec![groom, bride])).unwrap(); };
        let ilin = ("Ильин", "Ильич");
        // 1. Иван Петрович из Ушакова: две жены одновременно — два человека;
        //    восприемником — отдельно, «возможно» к обоим.
        birth(1885, vec![kid("Петр", "М"), man("father", "Иван", ("Петров", "Петрович"), "", "Ушаково"), woman("mother", "Мария", ("Иванова", "Ивановна"), "", "Ушаково")]);
        birth(1886, vec![kid("Павел", "М"), man("father", "Иван", ("Петров", "Петрович"), "", "Ушаково"), woman("mother", "Ольга", ("Семенова", "Семеновна"), "", "Ушаково")]);
        birth(1887, vec![kid("Нил", "М"), man("godparent1", "Иван", ("Петров", "Петрович"), "", "Ушаково")]);
        // 2. Семён Ильич: жена Анна умерла в 1882-м, в 1883-м — Ксения: один человек.
        birth(1880, vec![kid("Лука", "М"), man("father", "Семен", ilin, "", "Ушаково"), woman("mother", "Анна", ("Петрова", "Петровна"), "", "Ушаково")]);
        let mut anna = woman("deceased", "Анна", ("Петрова", "Петровна"), "", "Ушаково");
        anna.age_years = Some(30);
        save_entry(&conn, &entry(3, 1882, 5, 5, "3", vec![anna])).unwrap();
        wedding(1883, man("groom", "Семен", ilin, "", "Ушаково"), woman("bride", "Ксения", ("Федорова", "Федоровна"), "", "Ушаково"));
        birth(1884, vec![kid("Фока", "М"), man("father", "Семен", ilin, "", "Ушаково"), woman("mother", "Ксения", ("Федорова", "Федоровна"), "", "Ушаково")]);
        //    Пётр Ильич: «вторым браком» — тоже один.
        birth(1880, vec![kid("Агния", "Ж"), man("father", "Петр", ilin, "", "Ушаково"), woman("mother", "Анна", ("Иванова", "Ивановна"), "", "Ушаково")]);
        let mut second = man("groom", "Петр", ilin, "", "Ушаково");
        second.marriage_order = Some("Вторым браком".into());
        wedding(1884, second, woman("bride", "Евдокия", ("Карпова", "Карповна"), "", "Ушаково"));
        birth(1885, vec![kid("Зоя", "Ж"), man("father", "Петр", ilin, "", "Ушаково"), woman("mother", "Евдокия", ("Карпова", "Карповна"), "", "Ушаково")]);
        // 3. Николай Ильич с фамилией и без, жена та же — одно досье;
        //    Андрей Ильич без жены — «возможно».
        birth(1890, vec![kid("Анна", "Ж"), man("father", "Николай", ilin, "Кулаев", "Ушаково"), woman("mother", "Дарья", ("Иванова", "Ивановна"), "Кулаева", "Ушаково")]);
        birth(1892, vec![kid("Илья", "М"), man("father", "Николай", ilin, "", "Ушаково"), woman("mother", "Дарья", ("Иванова", "Ивановна"), "", "Ушаково")]);
        birth(1890, vec![kid("Ия", "Ж"), man("godparent1", "Андрей", ilin, "Кулаев", "Ушаково")]);
        birth(1891, vec![kid("Ия", "Ж"), man("godparent1", "Андрей", ilin, "", "Ушаково")]);
        // 4. Марья Семёновна Сидорова из Воспицы: родилась в 1866-м, в 1886-м
        //    вышла за Фому Ильича в Ушаково, в 1888-м — мать.
        birth(1866, vec![kid("Марья", "Ж"), man("father", "Семен", ("Иванов", "Иванович"), "Сидоров", "Воспица")]);
        let mut bride = woman("bride", "Марья", ("Семенова", "Семеновна"), "Сидорова", "Воспица");
        bride.age_years = Some(20);
        wedding(1886, man("groom", "Фома", ilin, "", "Ушаково"), bride);
        let mut mother = woman("mother", "Марья", ("Семенова", "Семеновна"), "", "Ушаково");
        mother.maiden_surname = Some("Сидорова".into());
        birth(1888, vec![kid("Петр", "М"), man("father", "Фома", ilin, "", "Ушаково"), mother]);
        // 5. Долг п. 69: Ольга Петровна известна только матерью — своё рождение
        //    в Ушакове ей не прикрепляется.
        birth(1860, vec![kid("Ольга", "Ж"), man("father", "Петр", ("Иванов", "Иванович"), "", "Ушаково")]);
        birth(1889, vec![kid("Яков", "М"), man("father", "Лука", ilin, "", "Ушаково"), woman("mother", "Ольга", ("Петрова", "Петровна"), "", "Ушаково")]);
        // Долг п. 69, невеста: Анна Фомина без фамилии венчается в Ушакове, где
        // родилась тёзка — рождение только «возможно».
        birth(1862, vec![kid("Анна", "Ж"), man("father", "Фома", ("Иванов", "Иванович"), "", "Ушаково")]);
        wedding(1884, man("groom", "Савва", ilin, "", "Ушаково"), woman("bride", "Анна", ("Фомина", "Фоминична"), "", "Ушаково"));

        // Ревьюер 17.10.2026: жена — «Васса» и «Василиса» (варианты одного
        // имени в словаре) — один муж, не два.
        birth(1881, vec![kid("Агафья", "Ж"), man("father", "Кузьма", ("Власов", "Власович"), "", "Ушаково"), woman("mother", "Васса", ("Петрова", "Петровна"), "", "Ушаково")]);
        birth(1883, vec![kid("Агапит", "М"), man("father", "Кузьма", ("Власов", "Власович"), "", "Ушаково"), woman("mother", "Василиса", ("Иванова", "Ивановна"), "", "Ушаково")]);
        // Безфамильный «Захар Ильич» с женой Марией Ивановной подходит и
        // Кулаеву, и Сидорову с такими же жёнами — не сливаем ни с кем.
        for sur in ["Кулаев", "Сидоров", ""] {
            birth(1893, vec![kid("Ия", "Ж"), man("father", "Захар", ilin, sur, "Ушаково"), woman("mother", "Мария", ("Иванова", "Ивановна"), "", "Ушаково")]);
        }

        // Ж1.1 (19.10.2026): «Третьим браком» при жене, у которой дети и после
        // брака, — двое мужчин; смерть ребёнка — в семье, где он родился.
        let stepan = |role: &str| man(role, "Степан", ilin, "", "Ушаково");
        birth(1885, vec![kid("Ульяна", "Ж"), stepan("father"), woman("mother", "Мария", ("Петрова", "Петровна"), "", "Ушаково")]);
        let mut third = stepan("groom");
        third.marriage_order = Some("Третьим браком".into());
        wedding(1886, third, woman("bride", "Анна", ("Осипова", "Осиповна"), "", "Ушаково"));
        birth(1887, vec![kid("Ульян", "М"), stepan("father"), woman("mother", "Мария", ("Петрова", "Петровна"), "", "Ушаково")]);
        let mut ul = person("deceased", 10, ("Ульян", "", ""), ("Ульян", ""), "Ушаково", "", "М");
        ul.age_months = Some(3);
        let mut dad = stepan("deceased_relative");
        dad.kinship = Some("отец".into());
        save_entry(&conn, &entry(3, 1887, 5, 6, "8", vec![ul, dad])).unwrap();
        birth(1888, vec![kid("Осип", "М"), stepan("father"), woman("mother", "Анна", ("Осипова", "Осиповна"), "", "Ушаково")]);
        // Ж1.2: умершая 2 лет и восприемница-тёзка — разные люди.
        birth(1890, vec![kid("Илья", "М"), woman("godparent2", "Агния", ("Петрова", "Петровна"), "Сизова", "Ушаково")]);
        let mut agnia = woman("deceased", "Агния", ("Петрова", "Петровна"), "Сизова", "Ушаково");
        agnia.age_years = Some(2);
        save_entry(&conn, &entry(3, 1891, 1, 1, "9", vec![agnia])).unwrap();
        // Ж1.3: «Соломония» невестой и «Соломонида» матерью у того же мужа —
        // одна (в словаре они не связаны, отчество то же).
        wedding(1886, man("groom", "Семен", ("Алексеев", "Алексеевич"), "", "Ушаково"),
                woman("bride", "Соломония", ("Яковлева", "Яковлевна"), "", "Унжанка"));
        birth(1888, vec![kid("Анна", "Ж"), man("father", "Семен", ("Алексеев", "Алексеевич"), "", "Ушаково"),
                         woman("mother", "Соломонида", ("Яковлева", "Яковлевна"), "", "Ушаково")]);

        // Ревьюер 19.10.2026: вдовец Тимофей Ильич — Наталья Ивановна умерла,
        // вторым браком Анна Ивановна; то же отчество при разных именах — две жены.
        let tim = |role: &str| man(role, "Тимофей", ilin, "", "Ушаково");
        wedding(1880, tim("groom"), woman("bride", "Наталья", ("Иванова", "Ивановна"), "", "Ушаково"));
        birth(1881, vec![kid("Лев", "М"), tim("father"), woman("mother", "Наталья", ("Иванова", "Ивановна"), "", "Ушаково")]);
        let mut nat = woman("deceased", "Наталья", ("Иванова", "Ивановна"), "", "Ушаково");
        nat.age_years = Some(22);
        save_entry(&conn, &entry(3, 1882, 1, 1, "10", vec![nat])).unwrap();
        let mut second = tim("groom");
        second.marriage_order = Some("Вторым браком".into());
        wedding(1883, second, woman("bride", "Анна", ("Иванова", "Ивановна"), "", "Ушаково"));
        birth(1884, vec![kid("Нил", "М"), tim("father"), woman("mother", "Анна", ("Иванова", "Ивановна"), "", "Ушаково")]);
        // Жених с опиской в возрасте («70» вместо «20») не отрезает у отца
        // полжизни. («50» с 20.10.2026 уже не описка: отцу можно до 70 лет.)
        let mut old = man("groom", "Ефим", ilin, "", "Ушаково");
        old.age_years = Some(70);
        wedding(1880, old, woman("bride", "Ирина", ("Петрова", "Петровна"), "", "Ушаково"));
        for y in [1882, 1885, 1890, 1895, 1900] {
            birth(y, vec![kid("Ия", "Ж"), man("father", "Ефим", ilin, "", "Ушаково"), woman("mother", "Ирина", ("Петрова", "Петровна"), "", "Ушаково")]);
        }

        // Спека 2026-10-20-dosye-i-dovodka, п. 1 (Роман 20.10.2026, «Жары»):
        // Петр Михайлов из Лубян — брак 1888 «42 года, третьим браком», отец
        // до 64 лет с той же женой, смерть 1913 «71 год», своё рождение 1843.
        // Один человек со своим рождением, а не три досье.
        let mut petr = person("child", 10, ("Петр", "", ""), ("Петр", ""), "", "", "М");
        petr.age_years = None;
        save_entry(&conn, &entry(1, 1843, 6, 23, "100", vec![petr, man("father", "Михаил", ("Захаров", "Захарович"), "", "Лубяны"),
                                                          woman("mother", "Варвара", ("Иванова", "Ивановна"), "", "Лубяны")])).unwrap();
        let pm = |role: &str| man(role, "Петр", ("Михайлов", "Михайлович"), "", "Лубяны");
        let favsta = || woman("mother", "Фавста", ("Яковлева", "Яковлевна"), "", "Лубяны");
        birth(1886, vec![kid("Александр", "М"), pm("father"), woman("mother", "Ольга", ("Тихонова", "Тихоновна"), "", "Лубяны")]);
        let mut groom = pm("groom");
        groom.age_years = Some(42);
        groom.marriage_order = Some("Третьим браком".into());
        let mut fb = woman("bride", "Фавста", ("Яковлева", "Яковлевна"), "", "Лубяны");
        fb.age_years = Some(21);
        wedding(1888, groom, fb);
        for y in [1891, 1893, 1896, 1897, 1901, 1902, 1906, 1910] {
            birth(y, vec![kid("Ия", "Ж"), pm("father"), favsta()]);
        }
        let mut dead = pm("deceased");
        dead.age_years = Some(71);
        save_entry(&conn, &entry(3, 1913, 1, 1, "493", vec![dead])).unwrap();
        // Та же жена сильнее ролевых диапазонов: невеста «40 лет» (описка) —
        // и мать через 23 года всё равно одна женщина у того же мужа.
        let lav = |role: &str| man(role, "Лаврентий", ilin, "", "Лубяны");
        let pel = |role: &str| woman(role, "Пелагея", ("Петрова", "Петровна"), "", "Лубяны");
        let mut old_bride = pel("bride");
        old_bride.age_years = Some(40);
        wedding(1880, lav("groom"), old_bride);
        for y in [1882, 1890, 1903] {
            birth(y, vec![kid("Ия", "Ж"), lav("father"), pel("mother")]);
        }

        let index = Index::load(&conn).unwrap();
        let in_lubyany = |text: &str| find_in(&index, &Filter { query: text.into(), place: Some("Лубяны".into()), ..all() }).persons;
        let petrs = in_lubyany("петр михайлович");
        assert_eq!(petrs.iter().map(|h| (h.mentions, h.born)).collect::<Vec<_>>(), vec![(12, Some(1843))],
                   "Петр Михайлов — одно досье со своим рождением");
        let pelageya = in_lubyany("пелагея петровна");
        assert_eq!(pelageya.iter().map(|h| h.mentions).collect::<Vec<_>>(), vec![4], "та же жена — одна женщина, хоть возраст невесты и не сходится");
        let find = |text: &str| find_in(&index, &Filter { query: text.into(), place: Some("Ушаково".into()), ..all() }).persons;
        assert_eq!(find("тимофей ильич").len(), 1, "вдовец — один человек");
        let wives: Vec<usize> = find("ивановна").iter().filter(|h| h.iof.starts_with("Наталья") || h.iof.starts_with("Анна Ивановна")).map(|h| h.mentions).collect();
        assert!(wives.len() >= 2, "Наталья и Анна Ивановны — разные жёны: {wives:?}");
        let efim = find("ефим ильич");
        assert_eq!(efim.iter().map(|h| h.mentions).max(), Some(5), "отец с пятью детьми — одним досье: {:?}", efim.iter().map(|h| h.mentions).collect::<Vec<_>>());
        assert!(efim.iter().filter(|h| h.mentions == 1).all(|h| open_any(&index, h).possible.len() == 1), "отрезанный жених — «возможно»");
        let st = find("степан ильич");
        assert_eq!(st.len(), 2, "одновременные жёны — двое мужчин, даже при «Третьим браком»");
        let maria_side = st.iter().map(|h| open_any(&index, h)).find(|d| d.events.iter().any(|e| e.others.iter().any(|m| m.iof == "Мария Петрова"))).unwrap();
        assert!(maria_side.events.iter().any(|e| e.me.role_code == "deceased_relative"), "смерть Ульяна — в семье с Марией");
        let spouses: Vec<Option<String>> = st.iter().map(|h| h.spouse.clone()).collect();
        assert!(spouses.contains(&Some("Мария Петровна".into())) && spouses.contains(&Some("Анна Осиповна".into())),
                "в строке — с кем человек записан: {spouses:?}");
        // Смерть своего ребёнка — «свои события» (Роман 19.10.2026).
        let own_only = find_in(&index, &Filter { query: "степан ильич".into(), part: false, ..all() }).persons;
        assert!(own_only.iter().any(|h| dossier_in(&index, &h.key, &h.place, &Filter { part: false, ..all() })
            .events.iter().any(|e| e.me.role_code == "deceased_relative")), "без «участия» смерть ребёнка видна");
        let ag = find("агния петровна сизова");
        assert_eq!(ag.iter().map(|h| h.mentions).collect::<Vec<_>>(), vec![1, 1], "двухлетняя умершая и восприемница — разные");
        assert!(ag.iter().all(|h| open_any(&index, h).possible.iter().all(|q| !ag.iter().any(|o| o.key == q.key))),
                "между ними «возможно» нет: однозначно разные");
        let sol = find_in(&index, &Filter { query: "соломон яковлевна".into(), ..all() }).persons;
        assert_eq!(sol.iter().map(|h| h.mentions).collect::<Vec<_>>(), vec![2], "Соломония и Соломонида — одна женщина");
        assert_eq!(find("кузьма власович").iter().map(|h| h.mentions).collect::<Vec<_>>(), vec![2], "варианты имени жены — один человек");
        let zakhar = find("захар ильич");
        assert_eq!(zakhar.len(), 3, "безфамильный подходит двоим — не сливаем");
        assert!(zakhar.iter().any(|h| h.iof == "Захар Ильич" && open_any(&index, h).possible.len() == 2));
        let open = |h: &PersonHit| dossier_in(&index, &h.key, &h.place, &all());

        let ivans = find("иван петрович");
        assert_eq!(ivans.iter().map(|h| h.mentions).collect::<Vec<_>>(), vec![1, 1, 1], "две жены одновременно и восприемник — три досье");
        assert!(ivans.iter().all(|h| open(h).possible.len() == 2), "у каждого «возможно» к двум другим: {:?}", ivans.iter().map(|h| (h.iof.clone(), open(h).possible.len())).collect::<Vec<_>>());
        // Долг п. 72: роли «Возможно» — как на экране. Без «участия»
        // восприемник-тёзка там не показывается, отец с другой женой — да.
        let own_f = Filter { own: true, part: false, ..Filter::default() };
        let father_ivan = ivans.iter().find(|h| open(h).events.iter().any(|e| e.me.role_code == "father")).unwrap();
        assert_eq!(dossier_in(&index, &father_ivan.key, &father_ivan.place, &own_f).possible.len(), 1,
                   "без «участия» в «Возможно» нет восприемника");

        let semyon = find("семен ильич");
        assert_eq!((semyon.len(), semyon[0].mentions), (1, 3), "жена умерла до второго брака — один человек");
        assert_eq!(find("петр ильич").iter().map(|h| h.mentions).collect::<Vec<_>>(), vec![3], "«вторым браком» — один человек");

        let nik = find("николай ильич");
        assert_eq!(nik.iter().map(|h| (h.iof.as_str(), h.mentions)).collect::<Vec<_>>(), vec![("Николай Ильич Кулаев", 2)],
                   "с фамилией и без, жена та же — одно досье");
        let andrei = find("андрей ильич");
        assert_eq!(andrei.len(), 2);
        assert!(andrei.iter().all(|h| open(h).possible.len() == 1), "без жены — «возможно»");

        let maria = find_in(&index, &Filter { query: "марья семеновна".into(), ..all() }).persons;
        assert_eq!(maria.iter().filter(|h| h.born.is_none() || h.mentions > 1).map(|h| (h.iof.as_str(), h.mentions, h.born)).collect::<Vec<_>>(),
                   vec![("Марья Семеновна", 3, Some(1866))], "невеста и мать — одна женщина (в списке — как матерью), рождение — по невесте");
        let by_maiden = find_in(&index, &Filter { query: "сидорова фома".into(), ..all() }).persons;
        assert!(by_maiden.is_empty(), "слова одной персоны, не соседей");
        let found = find_in(&index, &Filter { query: "сидорова марья".into(), ..all() }).persons;
        assert_eq!(found.len(), 1, "по девичьей фамилии");
        assert!(found[0].also.iter().any(|a| a == "Марья Семеновна Сидорова"), "строка показывает и девичью запись: {:?}", found[0].also);
        let her = open(&found[0]);
        assert_eq!(her.iof, "Марья Семеновна (Сидорова)", "девичья фамилия — в скобках (Роман 19.10.2026)");
        assert_eq!(her.events.iter().map(|e| e.me.role_code.as_str()).collect::<Vec<_>>(), vec!["child", "bride", "mother"]);

        let olga = find("ольга петровна");
        let mum = olga.iter().find(|h| h.mentions == 1 && h.born.is_none()).unwrap();
        assert_eq!(open(mum).possible.len(), 1, "долг п. 69: только «возможно»");
        let anna = find("анна фоминична");
        let bride = anna.iter().find(|h| h.mentions == 1 && h.born.is_none());
        assert!(bride.is_some_and(|b| open(b).possible.len() == 1), "долг п. 69: невеста без фамилии — рождение только «возможно»: {:?}",
                anna.iter().map(|h| (h.iof.clone(), h.mentions, h.born.clone())).collect::<Vec<_>>());
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Женщина под фамилией мужа без мужа в своих записях — та же невеста
    /// (Олег 10.12.2026, Бэклог р. 3 п. 104; решение Романа 11.12.2026: все
    /// пункты — одна персона, возраст не сходится — «возможно»).
    #[test]
    fn joins_woman_by_husband_surname() {
        let Some((path, conn)) = fresh("family24") else { return };
        let man = |role: &str, first: &str, patr: (&str, &str), sur: &str| person(role, 20, (first, patr.0, sur), (first, patr.1), "Тестово", "крестьянин", "М");
        let woman = |role: &str, first: &str, patr: (&str, &str), sur: &str, age: Option<i64>| PersonInput {
            age_years: age, ..person(role, 30, (first, patr.0, sur), (first, patr.1), "Тестово", "", "Ж")
        };
        let kid = |name: &str| person("child", 10, (name, "", ""), (name, ""), "", "", "М");
        let wedding = |year: i64, groom: PersonInput, bride: PersonInput| { save_entry(&conn, &entry(2, year, 14, 1, "2", vec![groom, bride])).unwrap(); };
        let godmother = |year: i64, w: PersonInput| {
            save_entry(&conn, &entry(1, year, 1, 3, "1", vec![kid("Илья"), man("father", "Федор", ("Григорьев", "Григорьевич"), "Павлов"), w])).unwrap();
        };
        let death = |year: i64, w: PersonInput| { save_entry(&conn, &entry(3, year, 1, 3, "3", vec![w])).unwrap(); };
        let agey = ("Агеева", "Агеевна");
        // Все пункты: невеста с девичьей фамилией, потом восприемница и умершая — с фамилией мужа.
        wedding(1801, man("groom", "Ефим", ("Кузьмин", "Кузьмич"), "Дудин"), woman("bride", "Ирина", agey, "Кулаева", None));
        let irina = |role: &str, age: Option<i64>| PersonInput { sort_order: 40, ..woman(role, "Ирина", agey, "Дудина", age) };
        godmother(1802, irina("godparent2", None));
        death(1825, PersonInput { sort_order: 10, ..irina("deceased", Some(44)) });
        // Возраст не сходится: невеста 20 лет в 1850, умершая 70 лет в 1855.
        let petr = ("Петрова", "Петровна");
        wedding(1850, man("groom", "Иван", ("Иванов", "Иванович"), "Орлов"), woman("bride", "Марфа", petr, "Сидорова", Some(20)));
        death(1855, PersonInput { sort_order: 10, ..woman("deceased", "Марфа", petr, "Орлова", Some(70)) });
        // Две подходящие невесты — «возможно» к обеим.
        let ilya = ("Ильина", "Ильинична");
        wedding(1840, man("groom", "Семен", ("Ильин", "Ильич"), "Козлов"), woman("bride", "Анна", ilya, "", None));
        wedding(1842, man("groom", "Павел", ("Ильин", "Ильич"), "Козлов"), woman("bride", "Анна", ilya, "Белова", None));
        godmother(1845, PersonInput { sort_order: 40, ..woman("godparent2", "Анна", ilya, "Козлова", None) });
        // Венчание позже её записей — не она.
        let foma = ("Фомина", "Фоминична");
        godmother(1830, PersonInput { sort_order: 40, ..woman("godparent2", "Дарья", foma, "Лапина", None) });
        wedding(1835, man("groom", "Олег", ("Иванов", "Иванович"), "Лапин"), woman("bride", "Дарья", foma, "Носова", None));
        // Мария Ивановна Попова может быть и дочерью Ивана Попова — не склеивать.
        save_entry(&conn, &entry(1, 1830, 1, 3, "1", vec![person("child", 10, ("Мария", "", ""), ("Мария", ""), "", "", "Ж"),
            man("father", "Иван", ("Петров", "Петрович"), "Попов")])).unwrap();
        let ivan = ("Иванова", "Ивановна");
        wedding(1850, man("groom", "Петр", ("Петров", "Петрович"), "Попов"), woman("bride", "Мария", ivan, "Носова", None));
        godmother(1852, PersonInput { sort_order: 40, ..woman("godparent2", "Мария", ivan, "Попова", None) });

        let index = Index::load(&conn).unwrap();
        let find = |text: &str| find_in(&index, &Filter { query: text.into(), ..all() }).persons;
        let open = |h: &PersonHit| dossier_in(&index, &h.key, &h.place, &all());
        let irina = find("ирина агеевна");
        assert_eq!(irina.iter().map(|h| h.mentions).collect::<Vec<_>>(), vec![3], "все пункты — одна персона: {:?}",
                   irina.iter().map(|h| (h.iof.clone(), h.mentions)).collect::<Vec<_>>());
        let marfa = find("марфа петровна");
        assert_eq!(marfa.len(), 2, "возраст не сходится — две персоны");
        assert!(marfa.iter().all(|h| open(h).possible.len() == 1), "возраст не сходится — «возможно»");
        let anna = find("анна ильинична");
        let godm = anna.iter().find(|h| open(h).events.iter().any(|e| e.me.role_code == "godparent2")).unwrap();
        assert_eq!((anna.len(), open(godm).possible.len()), (3, 2), "две невесты — «возможно» к обеим");
        let darya = find("дарья фоминична");
        assert_eq!(darya.len(), 2, "записи раньше венчания — не она");
        let maria = find("мария ивановна");
        assert!(!maria.iter().any(|h| { let roles: Vec<String> = open(h).events.iter().map(|e| e.me.role_code.clone()).collect();
            roles.iter().any(|r| r == "bride") && roles.iter().any(|r| r == "godparent2") }), "есть дочь с тем же ИОФ — не склеивать");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }
    /// Отец — до 70 лет (Роман 16.12.2026, Олег: дети 1777–1832 у одного
    /// отца): отец 1860 и 1915 года — 55 лет между детьми — два досье.
    #[test]
    fn father_up_to_seventy() {
        let Some((path, conn)) = fresh("father70") else { return };
        let ivan = ("Иван", "Петров", "Ермолин");
        let dad = || person("father", 20, ivan, ("Иван", "Петрович"), "Тестово", "крестьянин", "М");
        let kid = |name: &str| person("child", 10, (name, "", ""), (name, ""), "", "", "М");
        save_entry(&conn, &entry(1, 1860, 1, 3, "1", vec![kid("Агап"), dad()])).unwrap();
        save_entry(&conn, &entry(1, 1915, 1, 3, "2", vec![kid("Сила"), dad()])).unwrap();
        let index = Index::load(&conn).unwrap();
        let mut counts: Vec<usize> = find_in(&index, &Filter { query: "иван петрович ермолин".into(), ..all() })
            .persons.iter().map(|h| h.mentions).collect();
        counts.sort();
        assert_eq!(counts, vec![1, 1], "55 лет между детьми — разные отцы");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Этап 2а (спека 2026-12-16-spiski-v-poiske-i-pravki): люди из списков —
    /// в «Поиске» своими досье; с тёзкой из метрик — «возможно», если год
    /// рождения сходится; два тёзки одного списка — два досье; строки двух
    /// списков с тем же годом рождения — одно досье.
    #[test]
    fn list_people_in_search() {
        use crate::lists::{columns_set, row_save, Column, RowInput};
        let Some((path, conn)) = fresh("lists2a") else { return };
        let petr = ("Петр", "Сергеев", "Губарев");
        let mut groom = person("groom", 10, petr, ("Петр", "Сергеевич"), "Тестово", "крестьянин", "М");
        groom.age_years = Some(25);
        save_entry(&conn, &entry(2, 1890, 20, 1, "3", vec![groom,
            person("bride", 20, ("Анна", "Ильина", "Лапина"), ("Анна", "Ильинична"), "Тестово", "девица", "Ж")])).unwrap();
        let col = |id: &str, kind: &str, title: &str| Column { id: id.into(), kind: kind.into(), title: title.into(), repeat: false };
        let list = |title: &str, year: i64| {
            let c = crate::cases::ArchCase { village: Some("Тестово".into()), doc_kind: Some("list".into()),
                list_title: Some(title.into()), list_year: Some(year), ..Default::default() };
            let id = crate::cases::save(&conn, &c, false).unwrap().id;
            columns_set(&conn, id, &[col("f", "fio", "ФИО"), col("a", "age", "Возраст"), col("o", "occupation", "Род занятий")]).unwrap();
            id
        };
        let row = |arch: i64, fio: &str, age: &str| row_save(&conn, &RowInput {
            arch, place: Some("Тестово".into()), page: Some("2".into()),
            vals: [("f", fio), ("a", age), ("o", "хлебопашество")].iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            ..Default::default()
        }).unwrap();
        let voters = list("Список избирателей", 1917);
        let old = row(voters, "Губарев Петр Сергеевич", "52");
        row(voters, "Губарев Петр Сергеевич", "20");
        let census = list("Перепись", 1920);
        row(census, "Губарев Петр Сергеевич", "55");
        // Возрасты в двух списках расходятся на 5 лет (1860 и 1865): ± 2 не
        // пересекаются — год не пропадает, остаётся прежний разброс.
        let early_list = list("Посемейный список", 1900);
        row(early_list, "Сомов Нил Петрович", "40");
        row(voters, "Сомов Нил Петрович", "52");

        let index = Index::load(&conn).unwrap();
        let hits = find_in(&index, &Filter { query: "петр губарев".into(), ..all() }).persons;
        let mut roles: Vec<(String, usize)> = hits.iter().map(|h| (h.role.clone(), h.mentions)).collect();
        roles.sort();
        // П. 186 (Роман 17.12.2026): старший из списков (1865) и жених 1890
        // года (25 лет, 1865) — один человек: одно досье, не «возможно».
        assert_eq!(roles, vec![("groom".to_string(), 3), ("list".to_string(), 1)],
                   "жених и старший из двух списков — одно досье, младший — своё");
        let young = hits.iter().find(|h| h.role == "list").unwrap();
        let groom = hits.iter().find(|h| h.role == "groom").unwrap();
        let d = dossier_in(&index, &groom.key, &groom.place, &all());
        assert!(d.possible.is_empty(), "влитый список — не «возможно»");
        let e = d.events.iter().find(|e| e.section == 4 && e.entry_id == old).expect("строка списка в досье жениха");
        assert_eq!((e.me.list.as_deref(), e.me.note.as_deref(), e.page.as_deref()),
                   (Some("«Список избирателей» 1917"), Some("52, хлебопашество"), Some("2")));
        assert_eq!(e.book_arch, Some(voters));
        assert!(dossier_in(&index, &young.key, &young.place, &all()).possible.is_empty(), "р. ок. 1897 — не жених 1890 года");
        // Возраст из списка — ± 2 года, «около» (п. 175, Роман 17.12.2026:
        // у 52 лет в 1917 году было «1859–1871», ждал «около 1865»).
        let yb = dossier_in(&index, &young.key, &young.place, &all()).born_about.unwrap();
        assert_eq!(yb.1 - yb.0, 4, "{yb:?}");
        let nil = find_in(&index, &Filter { query: "нил сомов".into(), ..all() }).persons;
        assert_eq!(nil.iter().map(|h| h.mentions).collect::<Vec<_>>(), vec![2], "два списка — один человек");
        let nb = nil[0].born_about.expect("год не пропал");
        // Пересечение прежних разбросов: 1900−40 ± 4 и 1917−52 ± 6.
        assert_eq!(nb, (1859, 1864));
        // Роль «в списке» выключается по отдельности, как другие.
        let off = Filter { query: "петр губарев".into(), skip: vec!["list".into()], ..all() };
        assert_eq!(find_in(&index, &off).persons.iter().map(|h| h.mentions).collect::<Vec<_>>(), vec![1]);
        // Тёзка из списка не снимает «†» с умершего по метрикам (проверяющий
        // 16.12.2026: у человека списка года смерти нет, и `died_in` молчал).
        let mut dead = person("deceased", 10, ("Иван", "Ильин", "Лапин"), ("Иван", "Ильич"), "Тестово", "крестьянин", "М");
        dead.age_years = Some(60);
        save_entry(&conn, &entry(3, 1900, 5, 5, "4", vec![dead])).unwrap();
        row(census, "Лапин Иван Ильин", "40");
        let index = Index::load(&conn).unwrap();
        assert_eq!(index.died_of("Иван Ильин Лапин", Some("Тестово")), Some(1900), "умерший с тёзкой в списке — «†»");
        assert_eq!(index.deaths().of("Иван Ильин Лапин", Some("Тестово")), Some(1900));
        // П. 238 (Роман 25.12.2026): умерший 67 лет годом раньше — восприемник
        // (66, предел роли 60): запись отдельным досье, но «†» есть. Был
        // восприемником и после смерти или при своём возрасте не сходится — нет.
        let guest = |name: (&str, &str), year: i64| {
            let g = person("godparent1", 30, (name.0, name.1, "Промов"), (name.0, name.1), "Тестово", "псаломщик", "М");
            save_entry(&conn, &entry(1, year, 5, 5, "4", vec![g])).unwrap();
        };
        let died = |name: (&str, &str), year: i64, age: i64| {
            let mut d = person("deceased", 10, (name.0, name.1, "Промов"), (name.0, name.1), "Тестово", "псаломщик", "М");
            d.age_years = Some(age);
            save_entry(&conn, &entry(3, year, 6, 6, "4", vec![d])).unwrap();
        };
        let (old, alive, young, aged) = (("Василий", "Васильевич"), ("Федор", "Васильевич"), ("Лука", "Васильевич"), ("Карп", "Васильевич"));
        for y in [1886, 1890, 1902, 1904] { guest(old, y); }
        died(old, 1905, 67);
        for y in [1886, 1904, 1907] { guest(alive, y); }
        died(alive, 1905, 67);
        guest(young, 1904);
        died(young, 1905, 2);
        guest(aged, 1904);
        died(aged, 1905, 90);
        let index = Index::load(&conn).unwrap();
        let hits = |q: &str| find_in(&index, &Filter { query: q.into(), ..all() }).persons.len();
        assert_eq!(hits("василий промов"), 2, "досье прежние: старый восприемник — отдельно");
        assert_eq!(index.died_of("Василий Васильевич Промов", Some("Тестово")), Some(1905), "предел роли «†» не мешает");
        assert_eq!(index.deaths().of("Василий Васильевич Промов", Some("Тестово")), Some(1905));
        assert_eq!(index.died_of("Федор Васильевич Промов", Some("Тестово")), None, "восприемник после смерти — живой тёзка");
        assert_eq!(index.died_of("Лука Васильевич Промов", Some("Тестово")), None, "умер двухлетним — другой человек");
        assert_eq!(index.died_of("Карп Васильевич Промов", Some("Тестово")), None, "восприемник 89 лет — скорее тёзка моложе");
        // П. 186: умер до года списка — «возможно», не одно досье (в списки
        // попадают и умершие, Олег); двое из списка на одного отца —
        // «возможно» у обоих.
        let mut gone = person("deceased", 10, ("Кузьма", "Ильин", "Лапин"), ("Кузьма", "Ильич"), "Тестово", "крестьянин", "М");
        gone.age_years = Some(60);
        save_entry(&conn, &entry(3, 1900, 6, 6, "4", vec![gone])).unwrap();
        row(voters, "Лапин Кузьма Ильич", "77");
        let mut dad = person("father", 10, ("Сидор", "Ильин", "Лапин"), ("Сидор", "Ильич"), "Тестово", "крестьянин", "М");
        dad.age_years = None;
        save_entry(&conn, &entry(1, 1890, 3, 3, "5", vec![
            person("child", 1, ("Нил", "", ""), ("Нил", ""), "Тестово", "", "М"), dad])).unwrap();
        row(voters, "Лапин Сидор Ильич", "50");
        row(voters, "Лапин Сидор Ильич", "60");
        let index = Index::load(&conn).unwrap();
        let kuzma = find_in(&index, &Filter { query: "кузьма лапин".into(), ..all() }).persons;
        assert_eq!(kuzma.len(), 2, "умерший в 1900 и строка списка 1917 — разные досье");
        assert!(kuzma.iter().all(|h| !dossier_in(&index, &h.key, &h.place, &all()).possible.is_empty()), "но «возможно»");
        let sidor = find_in(&index, &Filter { query: "сидор лапин".into(), ..all() }).persons;
        assert_eq!(sidor.len(), 3, "отец и два тёзки списка — три досье");
        // Годы отца — только по роли (17–70): тёзка из списка — «возможно», не
        // одно досье (ревьюер 17.12.2026: сын влился бы в отца).
        let mut foma = person("father", 10, ("Фома", "Ильин", "Лапин"), ("Фома", "Ильич"), "Тестово", "крестьянин", "М");
        foma.age_years = None;
        save_entry(&conn, &entry(1, 1890, 4, 3, "6", vec![
            person("child", 1, ("Нил", "", ""), ("Нил", ""), "Тестово", "", "М"), foma])).unwrap();
        row(voters, "Лапин Фома Ильич", "60");
        let index = Index::load(&conn).unwrap();
        let foma = find_in(&index, &Filter { query: "фома лапин".into(), ..all() }).persons;
        assert_eq!(foma.len(), 2, "годы отца только по роли — два досье");
        assert!(foma.iter().all(|h| !dossier_in(&index, &h.key, &h.place, &all()).possible.is_empty()), "но «возможно»");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }


    /// «Умерший …» в звании (Андрей, Бэклог р. 3 п. 138, 15.12.2026): живой
    /// тёзка позже — другое досье с «возможно»; отец, умерший до рождения
    /// ребёнка, — со своими прежними записями; тот же год без месяца — одно.
    #[test]
    fn dead_rank_splits_later_living() {
        let Some((path, conn)) = fresh("family138") else { return };
        let man = |role: &str, order: i64, iof: (&str, &str, &str), patr: &str, rank: &str| {
            person(role, order, iof, (iof.0, patr), "Тестово", rank, "М")
        };
        let kid = |name: &str| person("child", 10, (name, "", ""), (name, ""), "", "", "М");
        let other = |n: &str| man("father", 20, (n, "Сидоров", "Лапин"), "Сидорович", "крестьянин");
        let widow = person("godparent2", 40, ("Анна", "Ильина", "Кулаева"), ("Анна", "Ильинична"), "Тестово", "крестьянская вдова", "Ж");
        // Август 1896 — «умерший крестьянин» муж восприемницы; ноябрь — тёзка восприемником.
        let petr = ("Петр", "Иванов", "Кулаев");
        save_entry(&conn, &entry(1, 1896, 3, 8, "10", vec![kid("Илья"), other("Федор"), widow,
            PersonInput { kinship: Some("муж".into()), kin_of: Some("godparent2".into()), ..man("kin_godparent2", 50, petr, "Иванович", "умерший крестьянин") }])).unwrap();
        save_entry(&conn, &entry(1, 1896, 5, 11, "12", vec![kid("Павел"), other("Семен"), man("godparent1", 30, petr, "Иванович", "крестьянин")])).unwrap();
        // Отец умер до рождения сына: прежние записи — его; позже он — родственник
        // «отец» в записи о смерти сына: тот же умерший.
        let semen = ("Семен", "Ильин", "Козлов");
        save_entry(&conn, &entry(1, 1890, 1, 3, "1", vec![kid("Иван"), man("father", 20, semen, "Ильич", "крестьянин")])).unwrap();
        save_entry(&conn, &entry(1, 1892, 1, 3, "2", vec![kid("Петр"), other("Олег"), man("godparent1", 30, semen, "Ильич", "крестьянин")])).unwrap();
        save_entry(&conn, &entry(1, 1894, 1, 3, "3", vec![kid("Никон"), man("father", 20, semen, "Ильич", "умерший крестьянин")])).unwrap();
        save_entry(&conn, &entry(3, 1899, 26, 4, "8", vec![person("deceased", 10, ("Никон", "", ""), ("Никон", ""), "Тестово", "", "М"),
            PersonInput { kinship: Some("отец".into()), ..man("deceased_relative", 20, semen, "Ильич", "крестьянин") }])).unwrap();
        // Тот же год, у «умершего» месяца нет — порядок неизвестен, не разводим.
        let foma = ("Фома", "Лукин", "Носов");
        save_entry(&conn, &EntryInput { event_month: None, event_day: None,
            ..entry(1, 1900, 1, 1, "4", vec![kid("Лука"), other("Иван"), man("godparent1", 30, foma, "Лукич", "умерший крестьянин")]) }).unwrap();
        save_entry(&conn, &entry(1, 1900, 1, 6, "5", vec![kid("Фрол"), other("Павел"), man("godparent1", 30, foma, "Лукич", "крестьянин")])).unwrap();
        // «Умершего крестьянина сын» — умер отец, сын жив: не разводим.
        let ilya = ("Илья", "Федоров", "Гусев");
        save_entry(&conn, &entry(2, 1896, 22, 1, "6", vec![man("groom", 10, ilya, "Федорович", "умершего крестьянина сын"),
            person("bride", 20, ("Анна", "Петрова", "Лапина"), ("Анна", "Петровна"), "Тестово", "крестьянская девица", "Ж")])).unwrap();
        save_entry(&conn, &entry(1, 1897, 17, 2, "7", vec![kid("Федор"), man("father", 20, ilya, "Федорович", "крестьянин")])).unwrap();

        // Роль импорта «супруг умершего» — родственник, тот же умерший (ревьюер 15.12.2026).
        let luka = ("Лука", "Сергеев", "Белов");
        save_entry(&conn, &entry(1, 1891, 1, 3, "9", vec![kid("Сава"), man("father", 20, luka, "Сергеевич", "умерший крестьянин")])).unwrap();
        save_entry(&conn, &entry(3, 1895, 2, 5, "10", vec![person("deceased", 10, ("Анна", "Петрова", "Белова"), ("Анна", "Петровна"), "Тестово", "крестьянская вдова", "Ж"),
            man("deceased_spouse", 20, luka, "Сергеевич", "крестьянин")])).unwrap();

        let index = Index::load(&conn).unwrap();
        let find = |text: &str| find_in(&index, &Filter { query: text.into(), ..all() }).persons;
        let open = |h: &PersonHit| dossier_in(&index, &h.key, &h.place, &all());
        let counts = |text: &str| find(text).iter().map(|h| h.mentions).collect::<Vec<_>>();
        assert_eq!(counts("лука сергеевич белов"), vec![2], "«супруг умершего» позже — тот же умерший");
        let p = find("петр иванович кулаев");
        assert_eq!(p.len(), 2, "умерший и живой позже — два досье: {:?}", p.iter().map(|h| (h.iof.clone(), h.mentions)).collect::<Vec<_>>());
        assert!(p.iter().all(|h| open(h).possible.len() == 1), "между ними — «возможно»");
        assert_eq!(counts("семен ильич козлов"), vec![4], "отец, умерший до рождения сына, и родственник «отец» позже — одно досье");
        assert_eq!(counts("фома лукич носов"), vec![2], "тот же год без месяца — одно досье");
        assert_eq!(counts("илья федорович гусев"), vec![2], "«умершего крестьянина сын» — сам жив");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Тёзка со своей семьёй (Олег, п. 185): дети без матери после венчания
    /// младшего тёзки — «возможно» и у него, до венчания (и до 17 лет) — нет.
    #[test]
    fn married_namesake_after_wedding() {
        let Some((path, conn)) = fresh("family185") else { return };
        let nik = |role: &str, age: Option<i64>| PersonInput { age_years: age, age_text: age.map(|a| a.to_string()),
            ..person(role, 20, ("Никита", "Ильин", "Губин"), ("Никита", "Ильич"), "Тестово", "крестьянин", "М") };
        let bride = |first: &str| person("bride", 30, (first, "Петрова", "Лапина"), (first, "Петровна"), "Тестово", "девица", "Ж");
        let kid = |name: &str| person("child", 10, (name, "", ""), (name, ""), "", "", "М");
        save_entry(&conn, &entry(2, 1795, 14, 1, "1", vec![nik("groom", Some(25)), bride("Анна")])).unwrap();
        save_entry(&conn, &entry(2, 1817, 14, 1, "2", vec![nik("groom", Some(20)), bride("Мария")])).unwrap();
        for (year, name) in [(1812, "Илья"), (1820, "Петр")] {
            save_entry(&conn, &entry(1, year, 1, 3, "3", vec![kid(name), nik("father", None)])).unwrap();
        }
        let index = Index::load(&conn).unwrap();
        let hits = find_in(&index, &Filter { query: "никита ильич губин".into(), ..all() }).persons;
        assert_eq!(hits.len(), 2, "старший и младший тёзки — два досье");
        let ds: Vec<Dossier> = hits.iter().map(|h| dossier_in(&index, &h.key, &h.place, &all())).collect();
        let maybe = |d: &Dossier| d.maybe_children.iter().filter(|c| c.why == "namesake").filter_map(|c| c.event.year).collect::<Vec<_>>();
        let own_maybe = |d: &Dossier| d.events.iter().filter(|e| d.maybe_own.contains(&e.entry_id)).filter_map(|e| e.year).collect::<Vec<_>>();
        // Чьи бы ни были строки «отец», 1820 — «возможно» у другого и с
        // пометкой у владельца; 1812 (младшему 15, не венчан) — ни у кого.
        let all_maybe: Vec<i64> = ds.iter().flat_map(maybe).collect();
        let all_own: Vec<i64> = ds.iter().flat_map(own_maybe).collect();
        assert_eq!((all_maybe, all_own), (vec![1820], vec![1820]));
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Дети без записанной матери (Олег, Бэклог р. 3 п. 105; Роман 11.12.2026):
    /// жене — дети мужа от венчания до её смерти, «возможно»; тёзка отца
    /// подходящего возраста без своей семьи — «возможно» у обоих.
    #[test]
    fn motherless_children_are_maybe() {
        let Some((path, conn)) = fresh("family105") else { return };
        let efim = |role: &str| person(role, 20, ("Ефим", "Кузьмин", "Дудин"), ("Ефим", "Кузьмич"), "Тестово", "крестьянин", "М");
        let irina = |role: &str| person(role, 30, ("Ирина", "Агеева", "Кулаева"), ("Ирина", "Агеевна"), "Тестово", "", "Ж");
        let kid = |name: &str, sex: &str| person("child", 10, (name, "", ""), (name, ""), "", "", sex);
        save_entry(&conn, &entry(2, 1801, 14, 1, "2", vec![efim("groom"), irina("bride")])).unwrap();
        // Дети Ефима без матери: 1802, 1805 — при жене; 1812 — после её смерти.
        for (year, name) in [(1802, "Илья"), (1805, "Анна"), (1812, "Петр")] {
            save_entry(&conn, &entry(1, year, 1, 3, "1", vec![kid(name, "М"), efim("father")])).unwrap();
        }
        save_entry(&conn, &entry(3, 1810, 1, 3, "3", vec![PersonInput { sort_order: 10, age_years: Some(30), ..person("deceased", 10,
            ("Ирина", "Агеева", "Дудина"), ("Ирина", "Агеевна"), "Тестово", "", "Ж") }])).unwrap();
        // Ефим Кузьмич другой фамилии — не тёзка (ревьюер 14.12.2026: метка
        // отчества «кузьма#м» в ключе обрезала фамилию).
        save_entry(&conn, &entry(1, 1790, 2, 4, "8", vec![kid("Ефим", "М"),
            person("father", 20, ("Кузьма", "Ильин", "Сомов"), ("Кузьма", "Ильич"), "Тестово", "крестьянин", "М")])).unwrap();
        // Тёзки: два Ефима, сыновья Кузьмы Дудина, 1784 и 1791 (оговорка Олега).
        let kuzma = person("father", 20, ("Кузьма", "Петров", "Дудин"), ("Кузьма", "Петрович"), "Тестово", "крестьянин", "М");
        for year in [1784, 1791] {
            save_entry(&conn, &entry(1, year, 2, 4, "7", vec![kid("Ефим", "М"), PersonInput { ..kuzma.clone() }])).unwrap();
        }
        let index = Index::load(&conn).unwrap();
        let find = |text: &str| find_in(&index, &Filter { query: text.into(), ..all() }).persons;
        let open = |h: &PersonHit| dossier_in(&index, &h.key, &h.place, &all());
        let years = |d: &Dossier| d.maybe_children.iter().map(|c| (c.event.year.unwrap_or(0), c.why)).collect::<Vec<_>>();
        let wife = find("ирина агеевна").into_iter().find(|h| open(h).events.iter().any(|e| e.me.role_code == "bride")).unwrap();
        let wd = open(&wife);
        assert!(years(&wd).contains(&(1802, "wife")) && years(&wd).contains(&(1805, "wife")), "дети мужа при жене: {:?}", years(&wd));
        assert!(!years(&wd).iter().any(|y| y.0 == 1812), "после её смерти — не её: {:?}", years(&wd));
        let efims = find("ефим кузьмич дудин");
        let husband = efims.iter().find(|h| open(h).events.iter().any(|e| e.me.role_code == "groom")).unwrap();
        let hd = open(husband);
        let own: Vec<i64> = hd.events.iter().filter(|e| hd.maybe_own.contains(&e.entry_id)).filter_map(|e| e.year).collect();
        // Рождение 1784 — сам муж (венчался в 1801); тёзка — Ефим 1791: в 1812
        // ему 21 — «возможно», в 1802 и 1805 ему 11 и 14 — дети отца уверенно.
        assert_eq!(hd.born, Some(1784), "своё рождение мужа");
        assert!(own == vec![1812], "у отца есть тёзка подходящего возраста — его дети «возможно»: {own:?}");
        let other = efims.iter().filter(|h| h.key != husband.key)
            .find(|h| years(&open(h)).iter().any(|y| y.1 == "namesake"));
        let od = open(other.expect("тёзка видит детей отца как «возможно»"));
        assert_eq!((od.born, years(&od)), (Some(1791), vec![(1812, "namesake")]), "тёзке — «возможно», только с 17 лет");
        let somov = find("ефим кузьмич сомов");
        assert!(somov.iter().all(|h| open(h).maybe_children.is_empty()), "другая фамилия — не тёзка");
        assert_eq!(Index::base_key("ефим кузьма#м дудин#12.3"), "ефим кузьма#м дудин");
        assert_eq!(Index::base_key("ефим кузьма#м дудин~12.3"), "ефим кузьма#м дудин");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Исправленная опечатка уходит из памяти подсказок (Роман 20.10.2026:
    /// «Павлоа», «Владимир Ремов» оставались после правки записи), а
    /// неизменённое пересохранение частоты не наращивает.
    #[test]
    fn edit_forgets_typos() {
        let Some((path, conn)) = fresh("forget") else { return };
        let people = |sur: &str, priest: &str| vec![
            person("child", 10, ("Ия", "", ""), ("Ия", ""), "", "", "Ж"),
            person("father", 20, ("Павел", "Петров", sur), ("Павел", "Петрович"), "Ушаково", "крестьянин", "М"),
            person("mother", 30, ("Анна", "Ивановна", "Кулаева"), ("Анна", "Ивановна"), "Ушаково", "", "Ж"),
            person("clergy1", 90, ("Владимир", "", priest), ("Владимир", ""), "", "священник", "М"),
        ];
        let saved = save_entry(&conn, &entry(1, 1915, 1, 1, "1", people("Павлоа", "Ремов"))).unwrap();
        let count = |sql: &str| -> i64 { conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(count("SELECT count(*) FROM usage_stat WHERE value = 'Павлоа'"), 3, "опечатка запомнилась (дело, приход, база)");
        let mut fixed = entry(1, 1915, 1, 1, "1", people("Павлов", "Реморов"));
        fixed.id = Some(saved.id);
        save_entry(&conn, &fixed).unwrap();
        assert_eq!(count("SELECT count(*) FROM usage_stat WHERE value = 'Павлоа'"), 0, "опечатки нет в частотах");
        assert_eq!(count("SELECT count(*) FROM lookup WHERE value = 'Павлоа'"), 0, "и в перечне фамилий");
        assert_eq!(count("SELECT count(*) FROM person_index WHERE iof LIKE '%Павлоа%'"), 0, "и в памяти персон");
        assert_eq!(count("SELECT count(*) FROM clergy_index WHERE iof = 'Владимир Ремов'"), 0, "и в списке причта");
        assert_eq!(count("SELECT count(*) FROM clergy_index WHERE iof = 'Владимир Реморов'"), 1);
        assert_eq!(count("SELECT max(count) FROM usage_stat WHERE value = 'Кулаева' AND scope = 'global'"), 1,
                   "неизменённая фамилия после правки — та же частота");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn synonyms_join_persons_and_infant() {
        // Задача 13: «Сильвестр Георгиевич» и «Сильвестр Егорович» одного
        // пункта — одна персона; Адриан: рождение (отец «Георгиевич») и смерть
        // (отец «Егорович») — одна. Имена выдуманы; Никита ≠ Аникита.
        let Some((path, conn)) = fresh("syn") else { return };
        let sil = |role: &str, patr: &str| person(role, 20, ("Сильвестр", patr, "Белов"), ("Сильвестр", patr), "Лубяны", "крестьянин", "М");
        let mother = || person("mother", 30, ("Анна", "Петрова", ""), ("Анна", "Петровна"), "Лубяны", "законная жена его", "Ж");
        let child = |name: &str| person("child", 10, (name, "", ""), (name, ""), "", "", "М");
        save_entry(&conn, &entry(1, 1913, 1, 2, "1", vec![child("Адриан"), sil("father", "Георгиевич"), mother()])).unwrap();
        let mut dead = person("deceased", 10, ("Адриан", "", ""), ("Адриан", ""), "Лубяны", "", "М");
        dead.age_months = Some(3);
        let mut rel = sil("deceased_relative", "Егорович");
        rel.sort_order = 40;
        rel.kinship = Some("отец".into());
        save_entry(&conn, &entry(3, 1913, 3, 5, "9", vec![dead, rel])).unwrap();
        save_entry(&conn, &entry(1, 1910, 1, 2, "1", vec![child("Иван"), sil("father", "Егорович"), mother()])).unwrap();
        save_entry(&conn, &entry(1, 1911, 1, 2, "1", vec![child("Петр"),
            person("father", 20, ("Никита", "Ильин", "Белов"), ("Никита", "Ильич"), "Лубяны", "", "М"), mother()])).unwrap();
        save_entry(&conn, &entry(1, 1912, 1, 2, "1", vec![child("Павел"),
            person("father", 20, ("Аникита", "Ильин", "Белов"), ("Аникита", "Ильич"), "Лубяны", "", "М"), mother()])).unwrap();
        let hits = |text: &str| -> Vec<(String, usize)> {
            find(&conn, &Filter { query: text.into(), ..all() }).unwrap().persons.into_iter().map(|p| (p.iof, p.mentions)).collect()
        };
        let s: Vec<_> = hits("сильвестр белов").into_iter().filter(|h| h.0.starts_with("Сильвестр ")).collect();
        assert_eq!(s.len(), 1, "Георгиевич и Егорович — одна персона: {s:?}");
        assert_eq!(s[0].1, 3, "все три его упоминания");
        let a = hits("адриан");
        assert_eq!(a.len(), 1, "рождение и смерть Адриана — одна персона: {a:?}");
        assert_eq!(a[0].1, 2, "в ней оба упоминания");
        assert!(s[0].0 == "Сильвестр Георгиевич Белов" || s[0].0 == "Сильвестр Егорович Белов",
                "на экране — записанное отчество, а не метка группы: {s:?}");
        assert_eq!(hits("белов ильич").len(), 2, "Никита и Аникита — разные: {:?}", hits("белов ильич"));
        // Отчество ребёнка — от записанного имени отца: сын Егора — Егорович,
        // а не Георгиевич (сведённое имя — только для сравнения).
        save_entry(&conn, &entry(1, 1914, 1, 2, "1", vec![child("Фома"),
            person("father", 20, ("Егор", "Ильин", "Белов"), ("Егор", "Ильич"), "Лубяны", "", "М"), mother()])).unwrap();
        let foma = hits("фома");
        assert_eq!(foma.len(), 1);
        assert_eq!(foma[0].0, "Фома Егорович Белов", "сын Егора — Егорович");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn query_by_synonym() {
        // П. 135 (Роман 14.12.2026): «Юзеф» не находил «Иосифа» и наоборот —
        // синонимы склеивали досье, а слово запроса сравнивалось с написанным.
        let Some((path, conn)) = fresh("synq") else { return };
        let child = |name: &str| person("child", 10, (name, "", ""), (name, ""), "", "", "М");
        save_entry(&conn, &entry(1, 1910, 1, 2, "1", vec![child("Петр"),
            person("father", 20, ("Иосиф", "Ильин", "Белов"), ("Иосиф", "Ильич"), "Лубяны", "", "М")])).unwrap();
        save_entry(&conn, &entry(1, 1911, 1, 2, "1", vec![child("Павел"),
            person("father", 20, ("Юзеф", "", "Ковальский"), ("Юзеф", ""), "Лубяны", "", "М")])).unwrap();
        save_entry(&conn, &entry(1, 1912, 1, 2, "1", vec![child("Фома"),
            person("father", 20, ("Иосафат", "", "Белов"), ("Иосафат", ""), "Лубяны", "", "М")])).unwrap();
        let hits = |text: &str| -> Vec<String> {
            find(&conn, &Filter { query: text.into(), ..all() }).unwrap().persons.into_iter().map(|p| p.iof).collect()
        };
        assert_eq!(hits("юзеф белов"), vec!["Иосиф Ильич Белов".to_string()], "«Юзеф» находит «Иосифа»");
        assert_eq!(hits("иосиф ковальский"), vec!["Юзеф Ковальский".to_string()], "и наоборот");
        let both = hits("юзеф");
        assert_eq!(both.last().map(String::as_str), Some("Иосиф Ильич Белов"), "написанное точно — выше синонима: {both:?}");
        assert!(both.contains(&"Юзеф Ковальский".to_string()));
        // П. 256: другое написание из словаря — «Агафия» и «Агафья»; похожее на
        // другое имя — нет.
        save_entry(&conn, &entry(1, 1914, 1, 2, "1", vec![child("Флорентий"),
            person("mother", 30, ("Агафья", "Ильина", "Перова"), ("Агафья", "Ильинична"), "Лубяны", "", "Ж"),
            person("godparent1", 40, ("Викторин", "Ильин", "Перов"), ("Викторин", "Ильич"), "Лубяны", "", "М"),
            person("godparent2", 40, ("Агафия", "Ильина", "Орлова"), ("Агафия", "Ильинична"), "Лубяны", "", "Ж")])).unwrap();
        assert_eq!(hits("агафия"), vec!["Агафия Ильинична Орлова".to_string(), "Агафья Ильинична Перова".to_string()], "точное — первым");
        assert_eq!(hits("агафья перова"), vec!["Агафья Ильинична Перова".to_string()]);
        assert!(hits("флориан").is_empty() && hits("викторий").is_empty(), "Флориан — не Флорентий, Викторий — не Викторин");
        assert!(!hits("юзе").contains(&"Иосиф Ильич Белов".to_string()), "обрывок синонимом не ищется");
        save_entry(&conn, &entry(1, 1913, 1, 2, "1", vec![child("Анна"),
            person("mother", 30, ("Мария", "Егоровна", "Белова"), ("Мария", "Егоровна"), "Лубяны", "", "Ж")])).unwrap();
        assert!(!hits("георгиева").iter().any(|h| h.starts_with("Мария")), "старая форма отчества — и фамилия: синонимом не ищется");
        assert!(hits("георгиевна белова").iter().any(|h| h.starts_with("Мария")), "нынешняя форма — синонимом ищется");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Подсказка персон: книжные написания одного отчества — один человек
    /// (Роман 20.10.2026, «Ксения Александрова» и «Ксения Александровна»).
    #[test]
    fn person_key_folds_patronymic_spellings() {
        let Some((path, conn)) = fresh("pkey") else { return };
        let key = |s: &str| crate::records::person_key(&conn, s, false).unwrap();
        assert_eq!(key("Ксения Александрова"), key("Ксения Александровна"));
        assert_eq!(key("Иванъ Петров Кулаев"), key("Иван Петрович Кулаев"));
        assert_ne!(key("Ксения Александровна"), key("Ксения Алексеевна"));
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Отчество не из словаря: запись до п. 241 («Стафеев» и в современном) и
    /// новая («Стафеевич») — один человек (ревьюер 28.12.2026).
    #[test]
    fn old_and_new_unknown_patronymic_are_one() {
        let Some((path, conn)) = fresh("patr241") else { return };
        for (year, modern) in [(1904, "Стафеев"), (1905, "Стафеевич")] {
            let p = person("father", 1, ("Митрофан", "Стафеев", "Кулаев"), ("Митрофан", modern), "Ушаково", "", "М");
            save_entry(&conn, &entry(1, year, 1, 1, "1", vec![p])).unwrap();
        }
        let index = Index::load(&conn).unwrap();
        let mine: Vec<&Row> = index.rows.iter().filter(|r| r.first == "Митрофан").collect();
        assert_eq!(mine.len(), 2);
        assert_eq!(mine[0].key, mine[1].key);
        assert_eq!(mine[0].person, mine[1].person, "одно досье");
        assert_eq!((mine[0].patr_modern.as_str(), mine[1].patr_modern.as_str()), ("Стафеев", "Стафеевич"), "на экране — записанное");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Обрывок со звёздочками не идёт в частоты фамилий, отчеств и имён
    /// (Роман 20.10.2026: «Яготи***» запомнилась новой фамилией).
    #[test]
    fn masked_words_stay_out_of_memory() {
        let Some((path, conn)) = fresh("masked") else { return };
        let p = person("deceased_relative", 20, ("Даниил", "Фил***ов", "Яготи***"), ("Даниил", ""), "Ушаково", "", "М");
        save_entry(&conn, &entry(3, 1915, 1, 1, "1", vec![p])).unwrap();
        let n: i64 = conn.query_row("SELECT count(*) FROM usage_stat WHERE value LIKE '%*%'", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0, "обрывков со звёздочками в частотах нет");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// НП родственникам жениха и невесты — при сохранении (п. 2.4): только
    /// пустой НП и только у человека с именем или родством (долг п. 73: «отец»
    /// без имени — тоже).
    #[test]
    fn relatives_get_place_of_groom_and_bride() {
        let Some((path, conn)) = fresh("relplace") else { return };
        let rel = |role: &str, order: i64, name: &str, place: &str| {
            let mut p = person(role, order, (name, "", ""), (name, ""), place, "", "М");
            p.kinship = Some("отец".into());
            p
        };
        let saved = save_entry(&conn, &entry(2, 1890, 1, 2, "5", vec![
            person("groom", 10, ("Фёдор", "Иванов", ""), ("Фёдор", "Иванович"), "Малово", "", "М"),
            rel("groom_relative", 15, "Иван", ""),
            person("bride", 20, ("Дарья", "Петрова", ""), ("Дарья", "Петровна"), "Воспица", "", "Ж"),
            rel("bride_relative", 25, "Пётр", "Фетинино"),
            rel("bride_parent", 26, "Анна", ""),
            rel("groom_relative", 16, "", ""),
            PersonInput { kinship: None, ..rel("groom_relative", 17, "", "") },
        ])).unwrap();
        let places: Vec<(String, Option<String>)> = conn.prepare(
            "SELECT m.role_code, p.name FROM person_mention m LEFT JOIN place p ON p.id = m.place_id WHERE m.entry_id = ?1 ORDER BY m.sort_order")
            .unwrap().query_map([saved.id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|r| r.unwrap()).collect();
        let want = |v: &str| Some(v.to_string());
        assert_eq!(places, vec![("groom".into(), want("Малово")), ("groom_relative".into(), want("Малово")),
                                ("groom_relative".into(), want("Малово")), ("groom_relative".into(), None),
                                ("bride".into(), want("Воспица")), ("bride_relative".into(), want("Фетинино")), ("bride_parent".into(), want("Воспица"))],
                   "пустой НП — от жениха и невесты, набранный — как есть, безымянный с родством — тоже, совсем пустой — пусто");
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    /// Поиск и досье на настоящей базе — только у разработчика:
    /// GENMETRIC_SEARCH_DB=/путь/база.sqlite GENMETRIC_SEARCH_QUERY="иван кап" \
    ///   cargo test -p genmetric-core --release search_real -- --ignored --nocapture
    #[test]
    #[ignore]
    fn search_real() {
        let Ok(path) = std::env::var("GENMETRIC_SEARCH_DB") else { return };
        let query = std::env::var("GENMETRIC_SEARCH_QUERY").unwrap_or_else(|_| "иван".into());
        let conn = Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let f = Filter { query, place: std::env::var("GENMETRIC_SEARCH_PLACE").ok(), ..all() };
        let started = std::time::Instant::now();
        let found = find(&conn, &f).unwrap();
        let took = started.elapsed();
        println!("найдено персон: {} (поиск {took:?})", found.total);
        for p in found.persons.iter().take(12) {
            println!("  {} | {} | упоминаний {} | {:?}–{:?}", p.iof, p.place, p.mentions, p.year_from, p.year_to);
        }
        let Some(first) = found.persons.first() else { return };
        let started = std::time::Instant::now();
        let d = dossier(&conn, &first.key, &first.place, &f).unwrap();
        println!("досье «{}», {} — событий {} (сбор {:?}); звания: {:?}", d.iof, d.place, d.events.len(), started.elapsed(), d.ranks);
        for e in &d.events {
            let near: Vec<String> = e.others.iter().map(|m| format!("{}: {}", m.role_code, m.iof)).collect();
            println!("  {:?}.{:?}.{:?} стр. {:?} — {} [{}] {:?} {:?} | {}", e.day, e.month, e.year, e.page, e.me.role_code,
                     e.me.iof, e.me.age, e.me.death_cause, near.join("; "));
        }
    }

    /// «†» при старом восприемнике (п. 238) на настоящей базе — кому добавилась:
    ///   GENMETRIC_SEARCH_DB=… cargo test -p genmetric-core --release old_part_real -- --ignored --nocapture
    #[test]
    #[ignore]
    fn old_part_real() {
        let Ok(path) = std::env::var("GENMETRIC_SEARCH_DB") else { return };
        let conn = Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let mut index = Index::load(&conn).unwrap();
        let now = index.deaths().0;
        for p in index.persons.iter_mut() {
            p.old_part = None;
        }
        let before = index.deaths().0;
        assert!(before.iter().all(|(k, y)| now.get(k) == Some(y)), "прежние отметки на месте");
        let mut added: Vec<_> = now.iter().filter(|(k, _)| !before.contains_key(*k)).collect();
        added.sort();
        println!("«†» было {}, стало {}", before.len(), now.len());
        for ((iof, place), year) in added {
            println!("  {iof} | {place} | † {year}");
        }
    }

    /// Дети «возможно» (п. 105) на настоящей базе:
    ///   GENMETRIC_SEARCH_DB=… cargo test -p genmetric-core --release maybe_real -- --ignored --nocapture
    #[test]
    #[ignore]
    fn maybe_real() {
        // Дети «возможно» (п. 105) на настоящей базе: сколько и как быстро.
        let Ok(path) = std::env::var("GENMETRIC_SEARCH_DB") else { return };
        let conn = Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let index = Index::load(&conn).unwrap();
        let started = std::time::Instant::now();
        let (mut wife, mut namesake, mut own, mut slowest) = (0, 0, 0, std::time::Duration::ZERO);
        for n in (0..index.persons.len()).filter(|&n| index.persons[n].merged_into.is_none()) {
            let one = std::time::Instant::now();
            let (kids, mine) = index.maybe_children(n);
            slowest = slowest.max(one.elapsed());
            wife += kids.iter().filter(|c| c.why == "wife").count();
            namesake += kids.iter().filter(|c| c.why == "namesake").count();
            own += mine.len();
        }
        println!("персон {}, жёнам детей «возможно» {wife}, тёзкам {namesake}, своих «возможно» {own}; всё {:?}, самое долгое досье {slowest:?}",
                 index.persons.len(), started.elapsed());
    }

    /// Доводы к «Возможно» на копии настоящей базы: сколько каких, сколько стоят.
    ///   GENMETRIC_SEARCH_DB=… cargo test -p genmetric-core reasons_real -- --ignored --nocapture
    #[test]
    #[ignore]
    fn reasons_real() {
        let Ok(path) = std::env::var("GENMETRIC_SEARCH_DB") else { return };
        let conn = Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let index = Index::load(&conn).unwrap();
        let (mut count, mut slowest, mut pairs, mut clean) = (std::collections::BTreeMap::new(), std::time::Duration::ZERO, 0, 0);
        for n in (0..index.persons.len()).filter(|&n| index.persons[n].merged_into.is_none()) {
            let one = std::time::Instant::now();
            for &m in &index.persons[n].possible {
                let (r, back) = (reasons::reasons(&index, &reasons::neighbours(&index, n), n, m), reasons::reasons(&index, &reasons::neighbours(&index, m), m, n));
                let codes = |l: &[reasons::Fact]| l.iter().map(|f| f.code).collect::<std::collections::BTreeSet<_>>();
                assert_eq!((codes(&r.fits), codes(&r.lacks), codes(&r.doubts)), (codes(&back.fits), codes(&back.lacks), codes(&back.doubts)), "с обеих сторон — одно и то же");
                assert!(!r.fits.is_empty());
                pairs += 1;
                clean += usize::from(r.doubts.is_empty());
                for (group, list) in [("+", &r.fits), ("-", &r.lacks), ("!", &r.doubts)] {
                    for code in codes(list) { *count.entry(format!("{group}{code}")).or_insert(0) += 1; }
                }
            }
            slowest = slowest.max(one.elapsed());
        }
        println!("пар (с обеих сторон) {pairs}, без сомнений {clean}, самое долгое досье (вдвое) {slowest:?}\n{count:?}");
    }

    /// Связи «семьи целиком» на настоящей базе — только у разработчика:
    /// GENMETRIC_SEARCH_DB=/путь/база.sqlite \
    ///   cargo test -p genmetric-core --release family_real -- --ignored --nocapture
    #[test]
    #[ignore]
    fn family_real() {
        let Ok(path) = std::env::var("GENMETRIC_SEARCH_DB") else { return };
        let conn = Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let started = std::time::Instant::now();
        let plain = load(&conn).unwrap().len();
        println!("только чтение упоминаний ({plain}): {:?}", started.elapsed());
        let started = std::time::Instant::now();
        let index = Index::load(&conn).unwrap();
        println!("память поиска: {} упоминаний, {} персон, {:?}", index.rows.len(), index.persons.len(), started.elapsed());
        let with_parent = index.rows.iter().filter(|r| r.role == "deceased" && r.full.is_some()).count();
        let infant_linked = index.persons.iter().filter(|p| p.birth.is_some() && p.rows.iter().any(|&i| index.rows[i].role == "deceased" && index.rows[i].full.is_some())).count();
        let infant_maybe = index.persons.iter().filter(|p| p.birth.is_none() && p.rows.len() == 1 && index.rows[p.rows[0]].full.is_some() && !p.possible.is_empty()).count();
        let adults_born = index.persons.iter().filter(|p| p.birth.is_some() && p.rows.iter().any(|&i| index.rows[i].role != "child" && index.rows[i].full.is_none())).count();
        let adults_maybe = index.persons.iter().filter(|p| p.birth.is_none() && p.merged_into.is_none() && !p.possible.is_empty()
            && p.rows.iter().all(|&i| index.rows[i].role != "child" && index.rows[i].full.is_none())).count();
        let dead = index.persons.iter().filter(|p| p.merged_into.is_none() && p.died.is_some()).count();
        println!("смертей с родителем: {with_parent}; прикреплено к рождению: {infant_linked}; «возможно»: {infant_maybe}");
        println!("взрослых со своим рождением: {adults_born}; взрослых с «возможно»: {adults_maybe}; умерших персон: {dead}");
        let split = index.persons.iter().filter(|p| p.key.contains('~')).count();
        let absorbed = index.persons.iter().filter(|p| p.merged_into.is_some() && p.birth.is_none()).count();
        let women = index.persons.iter().filter(|p| p.merged_into.is_none() && p.rows.iter().any(|&i| index.rows[i].role == "bride")
            && p.rows.iter().any(|&i| index.rows[i].role == "mother")).count();
        println!("частей после разделения по супругам: {split}; влито (фамилия, жена): {absorbed}; женщин «невеста + мать»: {women}");
        // Задача 8: сколько персон без своего рождения получают примерный год.
        let (mut about_ok, mut about_period, mut about_none) = (0, 0, 0);
        for (n, p) in index.persons.iter().enumerate() {
            if p.merged_into.is_some() || p.birth.is_some() || p.rows.iter().all(|&i| crate::records::is_clergy(&index.rows[i].role)) {
                continue;
            }
            match index.born_about(n) {
                Some((a, b)) if b - a > 7 => about_period += 1,
                Some(_) => about_ok += 1,
                None => about_none += 1,
            }
        }
        println!("без своего рождения: «ок.» {about_ok}, период {about_period}, без года {about_none}");
        for p in index.persons.iter().filter(|p| p.merged_into.is_none() && p.rows.iter().any(|&i| index.rows[i].role == "bride")
            && p.rows.iter().any(|&i| index.rows[i].role == "mother")).take(4) {
            let line: Vec<String> = p.rows.iter().map(|&i| format!("{}:{}:{}:{:?}", index.rows[i].role, index.rows[i].iof(), index.rows[i].place, index.rows[i].year)).collect();
            println!("  ж {} | {}", p.key, line.join("; "));
        }
        for p in index.persons.iter().filter(|p| p.merged_into.is_none() && !p.possible.is_empty() && p.birth.is_none()
            && p.rows.iter().all(|&i| index.rows[i].full.is_none())).skip(40).take(6) {
            let other: Vec<String> = p.possible.iter().map(|&q| index.persons[q].key.clone()).collect();
            println!("  возм {} | {} | {} упом. | {:?}", p.key, p.place, p.rows.len(), other);
        }
        for p in index.persons.iter().filter(|p| p.key.contains('~')) {
            let line: Vec<String> = p.rows.iter().map(|&i| {
                let r = &index.rows[i];
                let wife = index.rows.iter().find(|w| w.entry_id == r.entry_id && matches!((r.role.as_str(), w.role.as_str()), ("father", "mother") | ("mother", "father") | ("groom", "bride") | ("bride", "groom")));
                format!("{}:{:?}+{}", r.role, r.year, wife.map(|w| w.iof()).unwrap_or_default())
            }).collect();
            println!("  раздел {} | {} | {}", p.key, p.place, line.join("; "));
        }
        for p in index.persons.iter().filter(|p| p.birth.is_some() && p.rows.len() > 2).take(8) {
            let line: Vec<String> = p.rows.iter().map(|&i| format!("{}:{}:{:?}", index.rows[i].role, index.rows[i].iof(), index.rows[i].year)).collect();
            println!("  {} | {} | {}", p.key, p.place, line.join("; "));
        }
        let started = std::time::Instant::now();
        let mut n = 0;
        for row in index.rows.iter().take(2000) {
            if index.died_of(&row.iof(), Some(&row.place)).is_some() { n += 1; }
        }
        println!("died_of ×2000: {:?}, умерших среди них {n}", started.elapsed());
        // Задача 13: персоны, склеенные синонимами — записанные имена или
        // отчества в упоминаниях разные. Список — на просмотр глазами.
        let raw = |i: usize| {
            let [f, p, _] = index.rows[i].modern().map(normalize_name);
            (f, p)
        };
        // Только то, что свели синонимы: два упоминания с разным записанным
        // именем (отчеством), но одним сведённым.
        let joined: Vec<&Person> = index.persons.iter().filter(|p| p.merged_into.is_none() && {
            p.rows.iter().any(|&i| p.rows.iter().any(|&j| {
                let ((fi, pi), (fj, pj)) = (raw(i), raw(j));
                (fi != fj && index.rows[i].first_n == index.rows[j].first_n)
                    || (!pi.is_empty() && !pj.is_empty() && pi != pj && index.rows[i].patr_n == index.rows[j].patr_n)
            }))
        }).collect();
        println!("склеено синонимами: {} персон", joined.len());
        for p in joined.iter().take(60) {
            let line: Vec<String> = p.rows.iter().map(|&i| format!("{}:{}:{:?}", index.rows[i].role, index.rows[i].iof(), index.rows[i].year)).collect();
            println!("  син {} | {}", p.place, line.join("; "));
        }
    }

    /// Поиск идёт при наборе: приход в сто тысяч упоминаний не должен
    /// заставлять ждать. Без оптимизации (так тест идёт в конвейере) порог
    /// щедрый — он ловит только грубую ошибку вроде запроса на каждую строку.
    #[test]
    fn search_is_fast_on_big_parish() {
        let Some((path, conn)) = fresh("speed") else { return };
        story(&conn);
        conn.execute_batch("BEGIN").unwrap();
        {
            let mut entry_stmt = conn.prepare("INSERT INTO entry (case_id, section, page, event_day, event_month, event_year, rite_year) VALUES (1, 1, '1', 1, 1, ?1, ?1)").unwrap();
            let mut m = conn.prepare("INSERT INTO person_mention (entry_id, role_code, sort_order, first_name, patronymic, surname, first_name_modern, patronymic_modern, gender, rank) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?4, ?5, 'М', 'крестьянин')").unwrap();
            for i in 0..20_000i64 {
                entry_stmt.execute([1850 + i % 60]).unwrap();
                let id = conn.last_insert_rowid();
                for (k, role) in ["father", "mother", "godparent1", "godparent2", "clergy1"].iter().enumerate() {
                    m.execute(rusqlite::params![id, role, k as i64 * 10, format!("Имя{}", i % 700), format!("Отчествов{}", (i + k as i64) % 300), format!("Фамилин{}", i % 1500)]).unwrap();
                }
            }
        }
        conn.execute_batch("COMMIT").unwrap();
        let n: i64 = conn.query_row("SELECT count(*) FROM person_mention", [], |r| r.get(0)).unwrap();
        assert!(n >= 100_000, "{n}");
        // Лучший из трёх замеров: на загруженном Mac одиночный прогон давал
        // 2 с при обычных 0,6 с (проверяющий 21.10.2026, долг п. 85) — тест
        // ловит поломку на порядок (квадрат), а не шум машины.
        let mut took = std::time::Duration::MAX;
        let mut last = None;
        for _ in 0..3 {
            let started = std::time::Instant::now();
            let found = find(&conn, &Filter { query: "иван кап".into(), ..all() }).unwrap();
            let d = dossier(&conn, &found.persons[0].key, "Фетинино", &all()).unwrap();
            took = took.min(started.elapsed());
            last = Some((found.total, d.mentions));
        }
        assert_eq!(last, Some((2, 5)));
        eprintln!("поиск и досье на {n} упоминаниях, лучший из трёх: {took:?}");
        // Замер 09.10.2026 на Mac: 0,6 с в собранной программе (поиск и досье
        // вместе, по 0,3 с), около 3 с без оптимизации.
        // 3 с: на загруженном Mac лучший из трёх — до 2,05 с (проверяющий
        // 27.10.2026); ложная тревога хуже отсутствия проверки, а квадрат даёт
        // десятки секунд.
        let limit = if cfg!(debug_assertions) { 60.0 } else { 3.0 };
        assert!(took.as_secs_f64() < limit, "поиск и досье на {n} упоминаниях заняли {took:?}");
        let many = find(&conn, &Filter { query: "имя".into(), ..all() }).unwrap();
        assert!(many.total > PERSON_LIMIT && many.persons.len() == PERSON_LIMIT, "{} / {}", many.total, many.persons.len());
        drop(conn);
        let _ = std::fs::remove_file(path);
    }
}
