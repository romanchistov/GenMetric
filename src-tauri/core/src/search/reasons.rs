//! Доводы к «Возможно, тот же человек» (спека 2026-12-28-odin-chelovek-dovody,
//! часть 1). Роман 25.12.2026: «Нужно чтобы были доводы, почему сейчас он
//! "возможный", что не хватает до точного или что противоречит… чтобы человек
//! принимал решения уже по фактам».
//!
//! Только факты из записей, без оценок; правила склейки (`family.rs`) от них
//! не зависят и не меняются. Считаются при открытии досье. Слова к фактам —
//! `src/dossier.ts` (`factLine`, `whyShort`).

use std::collections::BTreeSet;

use serde::Serialize;

use super::family::{dead_mark, female, loose_range, meet, same_spouse, surely_after, surname_variant};
use super::{role_class, Index, Row};
use crate::text::normalize;

/// Запись, которую стоит проверить: «Открыть» у спорного факта.
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct Proof {
    pub entry_id: i64,
    pub section: i64,
    pub arch: Option<i64>,
    pub year: Option<i64>,
}

/// Один факт. `here` — открытое досье, `there` — строка «Возможно».
#[derive(Serialize, Debug, Clone, Default)]
pub struct Fact {
    /// Что за факт: по нему окно выбирает слова.
    pub code: &'static str,
    pub here: String,
    pub there: String,
    /// Число к факту: возраст, сколько ещё тёзок.
    pub n: Option<i64>,
    /// Роль в записи, о которой речь.
    pub role: String,
    pub female: bool,
    pub proofs: Vec<Proof>,
}

#[derive(Serialize, Debug, Clone, Default)]
pub struct Reasons {
    /// Сходится.
    pub fits: Vec<Fact>,
    /// Не хватает.
    pub lacks: Vec<Fact>,
    /// Сомнительно.
    pub doubts: Vec<Fact>,
}

fn proof(r: &Row) -> Proof {
    Proof { entry_id: r.entry_id.abs(), section: r.section, arch: r.book_arch, year: r.year }
}

fn span((lo, hi): (i64, i64)) -> String {
    if lo == hi { lo.to_string() } else { format!("{lo}–{hi}") }
}

/// Год рождения по записи: своё рождение или записанный возраст.
fn birth_year(r: &Row) -> Option<i64> {
    let y = r.year?;
    match r.role.as_str() {
        "child" => Some(y),
        "groom" | "bride" | "deceased" | "list" => match r.age_years {
            Some(a) if a > 0 => Some(y - a),
            _ if r.age_small => Some(y),
            _ => None,
        },
        _ => None,
    }
}

/// Церковное звание самого человека, а не его родных («священника сын»).
fn church_rank(rank: &str) -> bool {
    let t = normalize(rank);
    let kin = ["сын", "доч", "жен", "вдов", "брат", "сестр", "внук", "внуч", "зят", "племян", "тещ", "тест", "сват", "шурин", "снох"];
    let own = ["священник", "дьякон", "диакон", "дьячек", "дьячок", "пономар", "псаломщик", "церковник", "причетник"];
    own.iter().any(|w| t.starts_with(w)) && !kin.iter().any(|w| t.contains(w))
}

/// Роль, в которой человек назван в записи один раз: двое таких в одной
/// записи — разные люди. Родственник и причт бывают названы дважды.
fn single(role: &str) -> bool {
    matches!(role_class(role), "child" | "father" | "mother" | "godparent" | "groom" | "bride" | "witness" | "deceased" | "death_witness")
}

/// Возраст, редкий для роли: только для показа, склейку не меняет.
fn odd_age(r: &Row, age: i64) -> bool {
    match role_class(&r.role) {
        "godparent" => age < 12,
        "father" => !(18..=65).contains(&age),
        "mother" => !(17..=48).contains(&age),
        "witness" | "death_witness" => age < 15,
        "clergy" => age < 15,
        _ => false,
    }
}

/// Женщина ли человек записи: пол или роль.
fn she(r: &Row) -> bool {
    r.gender.as_deref() == Some("Ж") || matches!(r.role.as_str(), "mother" | "bride")
}

/// Досье того же пункта, что у `a`: тёзки ищутся среди них. Считается один раз
/// на открытое досье, а не на каждую строку «Возможно» (п. 257): `normalize`
/// дорогой.
pub(super) fn neighbours(index: &Index, a: usize) -> Vec<usize> {
    let home = normalize(&index.persons[a].place);
    if home.is_empty() { return Vec::new() }
    index.persons.iter().enumerate().filter(|(_, p)| p.merged_into.is_none() && normalize(&p.place) == home).map(|(n, _)| n).collect()
}

/// Доводы о паре досье `a` (открытое) и `b` (строка «Возможно»); `near` —
/// `neighbours` открытого.
pub(super) fn reasons(index: &Index, near: &[usize], a: usize, b: usize) -> Reasons {
    let (rows, pa, pb) = (&index.rows, &index.persons[a], &index.persons[b]);
    let mut out = Reasons::default();
    if pa.rows.is_empty() || pb.rows.is_empty() {
        return out;
    }
    let woman = female(pa, rows) || female(pb, rows);
    let side = |p: &[usize]| p.iter().map(|&i| &rows[i]).collect::<Vec<&Row>>();
    let (ra, rb) = (side(&pa.rows), side(&pb.rows));
    let fact = |code: &'static str| Fact { code, female: woman, ..Fact::default() };
    let pair = |code: &'static str, here: String, there: String| Fact { here, there, ..fact(code) };

    // Имя, отчество, пункт. Записаны по-разному («Егор», «Георгий») — оба вида.
    let io = |list: &[&Row]| list.iter().map(|r| {
        let [first, patr, _] = r.modern();
        let patr = if patr.is_empty() { r.full.as_deref().and_then(|f| f.split_whitespace().nth(1)).filter(|_| !r.patr_n.is_empty()).unwrap_or("") } else { patr };
        [first, patr].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ")
    }).max_by_key(|s| s.split_whitespace().count()).unwrap_or_default();
    let (ia, ib) = (io(&ra), io(&rb));
    let patr = |list: &[&Row]| list.iter().any(|r| !r.patr_n.is_empty());
    let same_place = normalize(&pa.place) == normalize(&pb.place);
    // Пункт не записан у обоих — это «не хватает», а не «сходится».
    let placed = same_place && !normalize(&pa.place).is_empty();
    let written = |code| if normalize(&ia) == normalize(&ib) { fact(code) } else { pair(code, ia.clone(), ib.clone()) };
    out.fits.push(written(match (patr(&ra) && patr(&rb), placed) {
        (true, true) => "name_place",
        (true, false) => "name",
        (false, true) => "first_place",
        (false, false) => "first",
    }));
    if !patr(&ra) || !patr(&rb) {
        out.lacks.push(pair("no_patronymic", if patr(&ra) { ia } else { String::new() }, if patr(&rb) { ib } else { String::new() }));
    }
    if !placed {
        out.lacks.push(pair("place", pa.place.clone(), pb.place.clone()));
    }

    // Фамилия: та же, описка, нет у кого-то, разные.
    let surnames = |list: &[&Row]| {
        let mut seen: Vec<(String, String)> = Vec::new();
        for r in list {
            // У ребёнка фамилия — по отцу, в записи её нет.
            let shown = if r.surname.is_empty() && !r.sur_base.is_empty() {
                r.full.as_deref().and_then(|f| f.split_whitespace().last()).unwrap_or("").to_string()
            } else { r.surname.trim().to_string() };
            if !r.sur_base.is_empty() && !seen.iter().any(|s| s.0 == r.sur_base) {
                seen.push((r.sur_base.clone(), shown));
            }
            if !r.maiden.is_empty() {
                let base = crate::records::surname_pair(&r.maiden).0;
                if !seen.iter().any(|s| s.0 == base) {
                    seen.push((base, r.maiden.clone()));
                }
            }
        }
        seen
    };
    let (sa, sb) = (surnames(&ra), surnames(&rb));
    let shown = |s: &[(String, String)]| s.iter().map(|x| x.1.as_str()).collect::<Vec<_>>().join(", ");
    if let Some(s) = sa.iter().find(|x| sb.iter().any(|y| y.0 == x.0)) {
        out.fits.push(pair("surname", s.1.clone(), String::new()));
    } else if sa.is_empty() || sb.is_empty() {
        out.lacks.push(pair("no_surname", shown(&sa), shown(&sb)));
    } else if let Some((x, y)) = sa.iter().flat_map(|x| sb.iter().map(move |y| (x, y))).find(|(x, y)| surname_variant(&x.0, &y.0)) {
        out.fits.push(pair("surname_variant", x.1.clone(), y.1.clone()));
    } else if woman {
        out.lacks.push(pair("surname_woman", shown(&sa), shown(&sb)));
    } else {
        let named = |list: &[&Row]| list.iter().find(|r| !r.sur_base.is_empty() || !r.maiden.is_empty()).map(|r| proof(r));
        out.doubts.push(Fact { proofs: named(&ra).into_iter().chain(named(&rb)).collect(), ..pair("surnames", shown(&sa), shown(&sb)) });
    }

    // Супруг: тот же, не назван, разные. У ребёнка его и быть не может.
    let wed = |p: &[usize]| p.iter().filter_map(|&i| index.spouse.get(i).copied().flatten()).collect::<Vec<usize>>();
    let (wa, wb) = (wed(&pa.rows), wed(&pb.rows));
    let grown = |list: &[&Row]| list.iter().any(|r| r.role != "child" && !(r.role == "deceased" && (r.age_small || r.age_years.is_some_and(|y| y <= 10))));
    let spouses = |w: &[usize]| {
        // Имя и годы, в которые супруг назван.
        let mut seen: Vec<(String, Vec<i64>)> = Vec::new();
        for &i in w {
            let name = rows[i].iof_modern();
            if let Some(s) = seen.iter_mut().find(|s| s.0 == name) {
                s.1.extend(rows[i].year);
            } else if !name.is_empty() && seen.len() < 3 {
                seen.push((name, rows[i].year.into_iter().collect()));
            }
        }
        seen.into_iter().map(|(name, years)| match (years.iter().min(), years.iter().max()) {
            (Some(&lo), Some(&hi)) => format!("{name} ({})", span((lo, hi))),
            _ => name,
        }).collect::<Vec<_>>().join(", ")
    };
    // Та же жена бывает записана по-разному — тогда видны оба написания.
    let mates: Vec<(String, String)> = wa.iter().flat_map(|&x| wb.iter().map(move |&y| (x, y)))
        .filter(|&(x, y)| same_spouse(&rows[x], &rows[y])).map(|(x, y)| (rows[x].iof_modern(), rows[y].iof_modern())).collect();
    if let Some((x, y)) = mates.iter().find(|(x, y)| x == y).or(mates.first()) {
        out.fits.push(pair("spouse", x.clone(), if x == y { String::new() } else { y.clone() }));
    } else if !wa.is_empty() && !wb.is_empty() {
        out.doubts.push(Fact { proofs: vec![proof(&rows[wa[0]]), proof(&rows[wb[0]])], ..pair("spouses", spouses(&wa), spouses(&wb)) });
    } else if grown(&ra) && grown(&rb) {
        out.lacks.push(pair("no_spouse", spouses(&wa), spouses(&wb)));
    }

    // Звание. «Законная жена его» и «сын младенец» — не примета человека.
    let ranks = |list: &[&Row]| list.iter().filter_map(|r| r.rank.as_deref()).map(str::trim)
        .filter(|t| !t.is_empty() && !["законн", "младен"].iter().any(|w| normalize(t).contains(w)))
        .map(|t| (normalize(t), t.to_string())).collect::<std::collections::BTreeMap<_, _>>();
    let (ka, kb) = (ranks(&ra), ranks(&rb));
    let common: Vec<&str> = ka.iter().filter(|(k, _)| kb.contains_key(*k)).map(|(_, v)| v.as_str()).take(3).collect();
    if !common.is_empty() {
        out.fits.push(pair("rank", common.join(", "), String::new()));
    }

    // Тёзки в пункте досье, кроме этих двоих. Имя у двоих бывает в разных
    // написаниях — считаются тёзки обоих, с какой стороны ни открой.
    if patr(&ra) && patr(&rb) && placed {
        let names: BTreeSet<(&str, &str)> = ra.iter().chain(&rb).filter(|r| !r.patr_n.is_empty()).map(|r| (r.first_n.as_str(), r.patr_n.as_str())).collect();
        let others = near.iter().filter(|&&n| n != a && n != b
            && index.persons[n].rows.iter().any(|&i| names.contains(&(rows[i].first_n.as_str(), rows[i].patr_n.as_str())))).count();
        if others == 0 { out.fits.push(fact("only")) } else { out.lacks.push(Fact { n: Some(others as i64), ..fact("namesakes") }) }
    }

    // Возраст, редкий для роли: год рождения — из записи одного досье, роль —
    // из другого (внутри одного досье это не довод о связи).
    let mut odd: Vec<Fact> = Vec::new();
    for (from, to) in [(&ra, &rb), (&rb, &ra)] {
        for s in from.iter() {
            let Some(born) = birth_year(s) else { continue };
            // По одному, самому резкому, на роль и на церковное звание.
            let mut seen: BTreeSet<&str> = BTreeSet::new();
            let mut list: Vec<(i64, &Row)> = to.iter().filter_map(|r| r.year.map(|y| (y - born, *r))).collect();
            list.sort_by_key(|(age, r)| (*age, r.entry_id));
            let old: Vec<(i64, &Row)> = list.iter().rev().copied().filter(|(age, _)| *age > 40).collect();
            for (age, r) in list.into_iter().chain(old) {
                let code = if age < 0 && r.role != "child" { "before_birth" }
                    else if odd_age(r, age) { "role_age" }
                    else if age < 15 && r.role != "child" && r.rank.as_deref().is_some_and(church_rank) { "rank_age" }
                    else { continue };
                if seen.insert(match code { "role_age" => role_class(&r.role), other => other }) {
                    odd.push(Fact {
                        n: Some(age), role: r.role.clone(), female: she(r),
                        here: if s.role == "child" { born.to_string() } else { format!("ок. {born}") },
                        there: if code == "rank_age" { r.rank.clone().unwrap_or_default() } else { String::new() },
                        proofs: vec![proof(s), proof(r)], ..fact(code)
                    });
                }
            }
        }
    }

    // Годы рождения: свои диапазоны досье, как у склейки.
    let years = |p: &[usize]| loose_range(rows, p);
    let known = |list: &[&Row]| list.iter().any(|r| birth_year(r).is_some());
    // Возраст записан и там, где у записи нет года; у младенца — в месяцах,
    // неделях или днях (п. 257).
    let aged = |list: &[&Row]| known(list) || list.iter().any(|r| r.age_small || r.age_years.is_some_and(|a| a > 0));
    match (years(&pa.rows), years(&pb.rows)) {
        (Some(x), Some(y)) if meet(Some(x), Some(y)).is_ok() => {
            // Только по ролям годы широкие — это не довод «сходится».
            if known(&ra) && known(&rb) && odd.is_empty() {
                out.fits.push(pair("years", span(x), span(y)));
            }
        }
        (Some(x), Some(y)) if odd.is_empty() => {
            // Запись с возрастом — первой из каждого досье, если она есть.
            let show = |list: &[&Row]| list.iter().find(|r| birth_year(r).is_some()).or(list.first()).map(|r| proof(r));
            out.doubts.push(Fact { proofs: show(&ra).into_iter().chain(show(&rb)).collect(), ..pair("years_apart", span(x), span(y)) });
        }
        _ => {}
    }
    if !aged(&ra) || !aged(&rb) {
        out.lacks.push(pair("no_age", if aged(&ra) { "есть".into() } else { String::new() }, if aged(&rb) { "есть".into() } else { String::new() }));
    }
    out.doubts.extend(odd);

    // Оба названы в одной записи — самое сильное против.
    if let Some((x, y)) = ra.iter().flat_map(|x| rb.iter().map(move |y| (x, y)))
        .find(|(x, y)| x.entry_id == y.entry_id && single(&x.role) && single(&y.role)) {
        out.doubts.insert(0, Fact { proofs: vec![proof(x)], ..pair("same_entry", x.role.clone(), y.role.clone()) });
    }

    // Смерть и события после неё; две смерти, два рождения.
    let dead = |list: &[&'_ Row]| list.iter().position(|r| r.role == "deceased");
    for (x, y) in [(&ra, &rb), (&rb, &ra)] {
        if let Some(d) = dead(x).map(|i| x[i]) {
            // Родственник назван по родству — он может быть и умершим.
            if let Some(later) = y.iter().find(|r| super::family::alive_role(&r.role) && surely_after(d, r)
                // Ребёнок мог родиться и после смерти отца — в пределах года.
                && !(r.role == "father" && d.year.zip(r.year).is_some_and(|(dy, ry)| ry <= dy + 1))) {
                out.doubts.push(Fact { role: later.role.clone(), female: she(later),
                                       proofs: vec![proof(d), proof(later)], ..fact("after_death") });
            }
        }
        if let Some(m) = x.iter().find(|r| dead_mark(r)) {
            if let Some(later) = y.iter().find(|r| !dead_mark(r) && super::family::alive_role(&r.role) && surely_after(m, r)) {
                out.doubts.push(Fact { here: m.rank.clone().unwrap_or_default(), role: later.role.clone(), female: she(later),
                                       proofs: vec![proof(m), proof(later)], ..fact("after_mark") });
            }
        }
    }
    for (code, role) in [("two_deaths", "deceased"), ("two_births", "child")] {
        let one = |list: &[&Row]| list.iter().find(|r| r.role == role).map(|r| proof(r));
        if let (Some(x), Some(y)) = (one(&ra), one(&rb)) {
            out.doubts.push(Fact { proofs: vec![x, y], ..fact(code) });
        }
    }
    out
}
