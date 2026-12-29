#!/usr/bin/env node --experimental-strip-types
/**
 * Проверка слов досье — src/dossier.ts (Роман 09.10.2026: «хронологическое
 * „досье“ человека»). Запуск: node --experimental-strip-types scripts/test_dossier.mjs
 */
import { ageWords, bornMark, bornParen, childYear, computedBirth, dateOf, describe, diedMark, entriesWord, eventKind, factLine, family, familyTimeline, marriageLine, mentionedLine, nameless, personTail, roleKind, whyShort } from "../src/dossier.ts";
import { readFileSync } from "node:fs";

let ok = 0, bad = 0;
const check = (title, cond, detail = "") => {
  if (cond) { ok++; console.log(`  [ок]     ${title}${detail ? " — " + detail : ""}`); }
  else { bad++; console.log(`  [ОШИБКА] ${title}${detail ? " — " + detail : ""}`); }
};
const m = (role_code, iof, extra = {}) => ({ key: iof.toLowerCase(), role_code, iof, iof_modern: iof, place: "", rank: null, gender: null, age: null,
  death_cause: null, marriage_order: null, kinship: null, note: null, ...extra });
const ev = (section, me, others, extra = {}) => ({ entry_id: 1, section, year: 1889, day: 12, month: 3, page: "14", note: null, me, others, ...extra });
/** Строка события одной строкой текста: люди — в «ёлочках». */
const text = (e) => { const d = describe(e); return d.what + (d.who.length ? ". " : "") + d.who.map((p) => (typeof p === "string" ? p : `«${p.person.iof}»`)).join(""); };

console.log("\nДата и возраст\n");
check("день и месяц", dateOf({ day: 12, month: 3 }) === "12 марта");
check("только месяц — в именительном", dateOf({ day: null, month: 3 }) === "март" && dateOf({ day: null, month: 5 }) === "май" && dateOf({ day: null, month: 1 }) === "январь",
      `${dateOf({ day: null, month: 3 })}, ${dateOf({ day: null, month: 5 })}, ${dateOf({ day: null, month: 1 })}`);
check("ничего не известно — пусто", dateOf({ day: null, month: null }) === "");
check("возраст: число — годы со словом", ageWords("60") === "60 лет" && ageWords("21") === "21 год" && ageWords("22") === "22 года" && ageWords("11") === "11 лет" && ageWords("1") === "1 год");
check("возраст как в книге остаётся как есть", ageWords("3 мес") === "3 мес" && ageWords("") === "" && ageWords(null) === "");

console.log("\nСтроки событий\n");
const father = m("father", "Иван Капитонов", { gender: "М", place: "Фетинино" });
const mother = m("mother", "Анна Петрова", { gender: "Ж", place: "Фетинино" });
const girl = m("child", "Мария", { gender: "Ж" });
{
  // П. 113 (23.12.2026): исповедовавший в «Смертях» — причт.
  const conf = m("confessor", "Павел Лесков", { gender: "М" });
  const line = text(ev(3, conf, [m("deceased", "Анна Петрова", { gender: "Ж" })]));
  check("исповедовавший: слова и группа причта", line.startsWith("исповедовал и приобщал") && line.includes("умершая") && line.includes("«Анна Петрова»")
        && eventKind(conf) === "clergy", line);
}
const god = m("godparent1", "Пётр Сидоров Орлов", { gender: "М", place: "Малово" });
check("отец: рождение дочери, мать и восприемники",
  text(ev(1, father, [girl, mother, god])) === "рождение дочери. «Мария»; мать — «Анна Петрова»; восприемники: «Пётр Сидоров Орлов»", text(ev(1, father, [girl, mother, god])));
check("мать: рождение сына, отец",
  text(ev(1, mother, [m("child", "Пётр", { gender: "М" }), father])) === "рождение сына. «Пётр»; отец — «Иван Капитонов»");
check("пол ребёнка неизвестен — «ребёнка»; без матери и восприемников строка короче",
  text(ev(1, father, [m("child", "Нрзб")])) === "рождение ребёнка. «Нрзб»");
check("восприемник: чей ребёнок", text(ev(1, god, [girl, father, mother])) === "восприемник. ребёнок — «Мария»; отец — «Иван Капитонов»; мать — «Анна Петрова»");
check("восприемница — по полу", describe(ev(1, m("godparent2", "Дарья Иванова", { gender: "Ж" }), [girl, mother])).what === "восприемница");
const groom = m("groom", "Фёдор Иванов", { gender: "М", age: "22", marriage_order: "Первым браком" });
const bride = m("bride", "Дарья Петрова", { gender: "Ж", age: "19", place: "Воспица" });
const w1 = m("witness1", "Иван Капитонов", { note: "по жениху" }), w2 = m("witness2", "Семён Иванов", { note: "по невесте" });
const grel = m("groom_relative", "Иван Фёдоров", { kinship: "отец" });
check("жених: возраст, каким браком, невеста, родственник, поручители по сторонам",
  text(ev(2, groom, [bride, grel, w1, w2])) === "брак (22 года, первым браком). невеста — «Дарья Петрова»; отец жениха — «Иван Фёдоров»; поручители по жениху: «Иван Капитонов»; поручители по невесте: «Семён Иванов»", text(ev(2, groom, [bride, grel, w1, w2])));
check("невеста: жених", text(ev(2, bride, [groom])) === "брак (19 лет). жених — «Фёдор Иванов»");
check("поручитель: сторона и кто венчается", text(ev(2, w1, [groom, bride])) === "поручитель по жениху. жених — «Фёдор Иванов»; невеста — «Дарья Петрова»");
check("родственник жениха: родство и кто венчается", text(ev(2, grel, [groom, bride])) === "отец жениха. жених — «Фёдор Иванов»; невеста — «Дарья Петрова»");
const dead = m("deceased", "Иван Капитонов", { gender: "М", age: "60", death_cause: "чахотка" });
const drel = m("deceased_relative", "Анна Петрова", { kinship: "жена", gender: "Ж" });
check("умерший: возраст, причина, родственник", text(ev(3, dead, [drel])) === "смерть (60 лет, причина: чахотка). жена — «Анна Петрова»", text(ev(3, dead, [drel])));
check("строка списка — список и значения колонок (этап 2а)",
      text(ev(4, m("list", "Петр Губарев", { list: "«Список избирателей» 1917", note: "52, хлебопашество" }), [])) === "в списке «Список избирателей» 1917. 52, хлебопашество",
      text(ev(4, m("list", "Петр Губарев", { list: "«Список избирателей» 1917", note: "52, хлебопашество" }), [])));
check("умерший без возраста и причины", describe(ev(3, m("deceased", "Иван"), [])).what === "смерть");
check("родственник умершего: кто умер", text(ev(3, drel, [dead])) === "жена умершего. умерший — «Иван Капитонов»");
check("родственник умершей — по полу умершей", describe(ev(3, m("deceased_relative", "Иван", { kinship: "отец" }), [m("deceased", "Мария", { gender: "Ж" })])).what === "отец умершей");
check("причт: звание, раздел, о ком запись", text(ev(1, m("clergy1", "Александр Рождественский", { rank: "священник" }), [girl, father])) === "священник: рождение. ребёнок — «Мария»; отец — «Иван Капитонов»");

check("родство не записано — слово по роли: родитель, супруг", text(ev(3, dead, [m("deceased_parent", "Капитон Иванов"), m("deceased_spouse", "Анна Петрова")])) === "смерть (60 лет, причина: чахотка). родитель — «Капитон Иванов», супруг — «Анна Петрова»",
  text(ev(3, dead, [m("deceased_parent", "Капитон Иванов"), m("deceased_spouse", "Анна Петрова")])));
check("возраст по частям от программы остаётся как есть", ageWords("1 г. 2 мес") === "1 г. 2 мес");
check("имени в книге нет — «***» и пустое узнаются", nameless(m("deceased", "***")) && nameless(m("deceased", "*** Иванова")) && nameless(m("deceased", " ")) && !nameless(m("deceased", "Иван")));

console.log("\nХвост человека и группы ролей\n");
check("чужой НП показывается, свой — нет", personTail(god, "Фетинино") === " (Малово)" && personTail(mother, "Фетинино") === "");
check("у жениха, невесты и умершего — возраст; у умершего — причина", personTail(bride, "Фетинино") === " (Воспица, 19 лет)" && personTail(dead, "") === " (60 лет, чахотка)");
check("у восприемника возраст не выдумывается", personTail(m("godparent1", "А", { age: "30" }), "") === "");
check("группы ролей — как у переключателей", roleKind("father") === "own" && roleKind("deceased") === "own" && roleKind("witness3") === "part"
  && roleKind("deceased_relative") === "part" && roleKind("clergy2") === "clergy" && roleKind("child") === "child");

console.log("\nБлок «Семья»\n");
{
  // П. 149 (Роман 12.11.2026): дети, известные только по смерти, — в «Семье».
  const sil = m("father", "Сильвестр Белянкин", { gender: "М" });
  const tat = m("mother", "Татьяна Степанова", { gender: "Ж" });
  const born = ev(1, sil, [m("child", "Ольга", { gender: "Ж" }), tat], { year: 1901, entry_id: 1 });
  const olgaDied = ev(3, m("deceased_relative", "Сильвестр Белянкин", { kinship: "отец" }),
                      [m("deceased", "Ольга", { gender: "Ж", age: "2 мес" })], { year: 1901, entry_id: 2 });
  const liza = ev(3, m("deceased_relative", "Сильвестр Белянкин", { kinship: "отец" }),
                  [m("deceased", "Елизавета", { gender: "Ж", age: "6 лет" })], { year: 1904, entry_id: 3 });
  const f = family([born, olgaDied, liza]);
  const kids = f.spouses.flatMap((g) => g.children);
  check("ребёнок только по смерти — в «Семье», у той же матери", f.spouses.length === 1 && kids.some((c) => c.child?.iof === "Елизавета" && c.byDeath),
        JSON.stringify(kids.map((c) => c.child?.iof)));
  check("смерть ребёнка с рождением — не второй строкой", kids.filter((c) => c.child?.iof === "Ольга").length === 1);
  const lz = kids.find((c) => c.child?.iof === "Елизавета");
  check("год ребёнка по смерти — год смерти минус возраст; «†» — год смерти", !!lz && childYear(lz) === 1898 && lz.child?.died === 1904);
  check("порядок детей — по году рождения", kids[0].child?.iof === "Елизавета", JSON.stringify(kids.map((c) => c.child?.iof)));
  check("брат умершего — не родитель, в «Семью» не идёт",
        family([ev(3, m("deceased_relative", "Пётр", { kinship: "брат" }), [m("deceased", "Иван")])]).spouses.length === 0);
}
{
  // П. 139 (Ruslan, чат 15.12.2026): дочь, известная только по смерти 1894 в
  // 12 лет (род. ок. 1882), стояла у жены, на которой отец женился в 1888.
  const al = (role, extra = {}) => m(role, "Александр Петров", { gender: "М", ...extra });
  const olga = m("bride", "Ольга Иванова", { gender: "Ж" });
  const favsta = m("bride", "Фавста Сидорова", { gender: "Ж" });
  const wed1 = ev(2, al("groom"), [olga], { year: 1878, entry_id: 11 });
  const wed3 = ev(2, al("groom"), [favsta], { year: 1888, entry_id: 12 });
  const kidF = ev(1, al("father"), [m("child", "Александр", { gender: "М" }), m("mother", "Фавста Сидорова", { gender: "Ж" })], { year: 1890, entry_id: 13 });
  const kidO = ev(1, al("father"), [m("child", "Петр", { gender: "М" }), m("mother", "Ольга Иванова", { gender: "Ж" })], { year: 1880, entry_id: 14 });
  const nastya = ev(3, al("deceased_relative", { kinship: "отец" }), [m("deceased", "Анастасия", { gender: "Ж", age: "12 лет" })], { year: 1894, entry_id: 15 });
  const groupOf = (f, name) => f.spouses.find((g) => g.children.some((c) => c.child?.iof === name));
  const f1 = family([wed1, wed3, kidO, kidF, nastya]);
  check("ребёнок по смерти, родившийся до венчания отца, — не у новой жены, а у прежней",
        groupOf(f1, "Анастасия")?.spouse?.iof === "Ольга Иванова", groupOf(f1, "Анастасия")?.spouse?.iof ?? "без супруга");
  const f2 = family([wed3, kidF, nastya]);
  check("прежней семьи в базе нет — отдельно, без матери, не у новой жены",
        groupOf(f2, "Анастасия") !== undefined && groupOf(f2, "Анастасия")?.spouse === undefined, groupOf(f2, "Анастасия")?.spouse?.iof ?? "без супруга");
  const named = ev(3, al("deceased_relative", { kinship: "отец" }), [m("deceased", "Анастасия", { gender: "Ж", age: "12 лет" }),
                   m("deceased_relative", "Фавста Сидорова", { gender: "Ж", kinship: "мать" })], { year: 1894, entry_id: 16 });
  const f3 = family([wed1, wed3, kidO, kidF, named]);
  check("мать, названная в самой записи, остаётся матерью — запись главнее",
        groupOf(f3, "Анастасия")?.spouse?.iof === "Фавста Сидорова", groupOf(f3, "Анастасия")?.spouse?.iof ?? "без супруга");
  // Ревьюер 15.12.2026: вдовец — младенец умер, отец женился снова в тот же
  // или следующий год; младенец — у прежней жены, как было.
  for (const [age, y] of [["3 мес", 1895], ["10 дней", 1894], ["", 1895]]) {
    const wedNew = ev(2, al("groom"), [m("bride", "Анна Котова", { gender: "Ж" })], { year: y, entry_id: 21 });
    const kidNew = ev(1, al("father"), [m("child", "Семен", { gender: "М" }), m("mother", "Анна Котова", { gender: "Ж" })], { year: 1896, entry_id: 22 });
    const baby = ev(3, al("deceased_relative", { kinship: "отец" }), [m("deceased", "Павел", { gender: "М", age })], { year: 1894, entry_id: 23 });
    const f5 = family([wed1, kidO, wedNew, kidNew, baby]);
    check(`младенец вдовца («${age || "без возраста"}», новый брак ${y}) — у прежней жены`, groupOf(f5, "Павел")?.spouse?.iof === "Ольга Иванова",
          groupOf(f5, "Павел")?.spouse?.iof ?? "без супруга");
  }
  const wed83 = ev(2, al("groom"), [m("bride", "Фавста Сидорова", { gender: "Ж" })], { year: 1883, entry_id: 24 });
  const kidF83 = ev(1, al("father"), [m("child", "Александр", { gender: "М" }), m("mother", "Фавста Сидорова", { gender: "Ж" })], { year: 1884, entry_id: 25 });
  const f6 = family([wed1, wed83, kidO, kidF83, nastya]);
  check("«12 лет» в 1894 — род. не позже 1882: жена, венчанная в 1883, не получает", groupOf(f6, "Анастасия")?.spouse?.iof === "Ольга Иванова",
        groupOf(f6, "Анастасия")?.spouse?.iof ?? "без супруга");
  const ivan = ev(3, al("deceased_relative", { kinship: "отец" }), [m("deceased", "Иван", { gender: "М", age: "2 года" })], { year: 1894, entry_id: 17 });
  const f4 = family([wed1, wed3, kidO, kidF, ivan]);
  check("ребёнок, родившийся после венчания, — у новой жены, как раньше", groupOf(f4, "Иван")?.spouse?.iof === "Фавста Сидорова",
        groupOf(f4, "Иван")?.spouse?.iof ?? "без супруга");
}
const anna2 = m("mother", "Анна Петрова Капитонова", { iof_modern: "анна Петровна", gender: "Ж" });
const fam = family([
  ev(2, m("groom", "Иван Капитонов"), [m("bride", "Анна Петрова", { iof_modern: "Анна Петровна" })], { entry_id: 1, year: 1888 }),
  ev(1, father, [girl, m("mother", "Анна Петрова", { iof_modern: "Анна Петровна" }), god], { entry_id: 2, year: 1889 }),
  ev(1, father, [m("child", "Пётр", { gender: "М" }), anna2], { entry_id: 3, year: 1891 }),
  ev(1, father, [m("child", "Олимпиада", { gender: "Ж" }), m("mother", "Дарья Иванова", { iof_modern: "Дарья Ивановна" })], { entry_id: 4, year: 1895 }),
  ev(1, m("godparent1", "Иван Капитонов"), [girl, mother], { entry_id: 5, year: 1890 }),
  ev(1, father, [m("child", "Без матери")], { entry_id: 6, year: 1896 }),
]);
check("брак один, с невестой", fam.marriages.length === 1 && fam.marriages[0].spouse?.iof === "Анна Петрова");
check("дети — по жёнам: одна жена в двух записях — одна группа; вторая жена — своя; без матери — своя",
  fam.spouses.map((g) => `${g.spouse?.iof ?? "—"}:${g.children.map((c) => c.child?.iof).join(",")}`).join(" | ")
    === "Анна Петрова:Мария,Пётр | Дарья Иванова:Олимпиада | —:Без матери",
  fam.spouses.map((g) => `${g.spouse?.iof ?? "—"}:${g.children.map((c) => c.child?.iof).join(",")}`).join(" | "));
check("у ребёнка — его восприемники", fam.spouses[0].children[0].godparents.map((g) => g.iof).join() === "Пётр Сидоров Орлов");
check("чужое рождение, где он восприемник, в семью не идёт", fam.spouses.flatMap((g) => g.children).length === 4);
// Роман 26.10.2026 (Петр Михайлов): ребёнок первой жены 1886 года — выше
// третьего брака 1888 года; брак того же года, что первые дети, — перед ними.
{
  const tl = familyTimeline(family([
    ev(2, m("groom", "Петр Михайлов"), [m("bride", "Фавста Яковлева", { iof_modern: "Фавста Яковлевна" })], { entry_id: 10, year: 1888 }),
    ev(1, m("father", "Петр Михайлов"), [m("child", "Александр", { gender: "М" }), m("mother", "Ольга Тихонова", { iof_modern: "Ольга Тихоновна" })], { entry_id: 11, year: 1886 }),
    ev(1, m("father", "Петр Михайлов"), [m("child", "Мария", { gender: "Ж" }), m("mother", "Фавста Яковлева", { iof_modern: "Фавста Яковлевна" })], { entry_id: 12, year: 1891 }),
    ev(2, m("groom", "Петр Михайлов"), [m("bride", "Ольга Тихонова", { iof_modern: "Ольга Тихоновна" })], { entry_id: 13, year: 1886 }),
  ]));
  const order = tl.map((x) => x.kind === "marriage" ? `брак ${x.year} ${x.marriage.spouse?.iof}` : `дети ${x.year} ${x.group.spouse?.iof}`).join(" | ");
  check("«Семья» по годам: брак 1886, дети 1886, брак 1888, дети 1891", order
    === "брак 1886 Ольга Тихонова | дети 1886 Ольга Тихонова | брак 1888 Фавста Яковлева | дети 1891 Фавста Яковлева", order);
}
check("у того, кто не был ни супругом, ни родителем, семьи нет", family([ev(1, god, [girl, father])]).marriages.length === 0 && family([ev(1, god, [girl, father])]).spouses.length === 0);

console.log("\nБрак в блоке «Семья»\n");
{
  const people = (list) => list.map((p) => (typeof p === "string" ? p : `«${p.person.iof}»`)).join("");
  const he = m("groom", "Фёдор Иванов", { gender: "М", age: "22", marriage_order: "Первым браком", rank: "крестьянский сын" });
  const she = m("bride", "Дарья Петрова", { gender: "Ж", age: "19", marriage_order: "Первым браком", rank: "крестьянская дочь-девица", place: "Воспица" });
  const dad = m("groom_relative", "Иван Семёнов", { kinship: "отец" });
  const mum = m("bride_parent", "Анна Петрова");
  const wed = marriageLine(ev(2, he, [she, dad, mum, m("witness1", "Пётр Орлов", { note: "по жениху" })]));
  check("у жениха — возраст, «каким браком» и звание на день свадьбы", wed.mine === "22 года, первым браком, крестьянский сын", wed.mine);
  check("у невесты — «каким браком» и звание (пункт и возраст дописывает строка человека)", wed.spouseNote === "первым браком, крестьянская дочь-девица", wed.spouseNote);
  check("родственники жениха и невесты с родством; поручителей здесь нет",
    people(wed.relatives) === "отец жениха — «Иван Семёнов»; родитель невесты — «Анна Петрова»", people(wed.relatives));
  const hers = marriageLine(ev(2, she, [he]));
  check("досье невесты: своё — у неё, у жениха — его", hers.mine === "19 лет, первым браком, крестьянская дочь-девица" && hers.spouseNote === "первым браком, крестьянский сын" && hers.relatives.length === 0);
  const bare = marriageLine(ev(2, m("groom", "Иван Капитонов"), []));
  check("ничего не записано — пусто, и сказано, кого нет", bare.mine === "" && bare.spouseNote === "" && bare.missing === "невеста не записана"
    && marriageLine(ev(2, m("bride", "Анна"), [])).missing === "жених не записан");
}

console.log("\nСвоё рождение (спека 2026-10-15-semya-celikom)\n");
{
  const me = m("child", "Мария", { gender: "Ж", iof_modern: "Мария Ивановна", died: 1890 });
  const own = ev(1, me, [father, mother, god], { year: 1886 });
  check("своё рождение: отец, мать, восприемники", text(own) === "рождение. отец — «Иван Капитонов»; мать — «Анна Петрова»; восприемники: «Пётр Сидоров Орлов»", text(own));
  check("ребёнок — своя группа ролей", roleKind("child") === "child");
  const f = family([own, ev(3, m("deceased", "Мария", { gender: "Ж" }), [m("deceased_relative", "Иван Капитонов", { kinship: "отец" })], { year: 1890 })]);
  check("«Семья»: родители из собственного рождения", !!f.parents && f.parents.father?.iof === "Иван Капитонов" && f.parents.mother?.iof === "Анна Петрова");
  check("без своего рождения родителей нет", family([ev(1, father, [girl, mother])]).parents === null);
  // Задача 8: разброс больше 7 лет — период, иначе «ок.» по середине.
  check("год рождения: своё, период, «ок.», пусто",
    bornMark(1886, [1800, 1900]) === "р. 1886" && bornMark(null, [1855, 1873]) === "р. 1855–1873"
    && bornMark(null, [1888, 1893]) === "р. ок. 1890" && bornMark(null, [1875, 1882]) === "р. ок. 1878"
    && bornMark(null, [1875, 1883]) === "р. 1875–1883" && bornMark(null, null) === "" && bornMark(undefined, undefined) === "");
  // Бэклог р. 3 п. 57 (Роман 30.11.2026): рассчитанное рождение — первой строкой событий.
  check("рассчитанное рождение: «ок.», период; своё или года нет — строки нет",
    computedBirth(null, [1888, 1893]) === "ок. 1890" && computedBirth(null, [1855, 1873]) === "1855–1873"
    && computedBirth(1886, [1880, 1890]) === null && computedBirth(null, null) === null);
  check("«†» — у умершего, у живого пусто", diedMark(1890) === "† 1890" && diedMark(null) === "" && diedMark(undefined) === "");
  // Роман 26.11.2026 (Бэклог р. 3 п. 33): «1819 1872 1889» слипались.
  check("год рождения — в скобках, без года — пусто",
    bornParen(null, [1819, 1872]) === "(р. 1819–1872)" && bornParen(1886, null) === "(р. 1886)" && bornParen(null, null) === "");
  check("«запись» склоняется по числу",
    ["1 запись", "2 записи", "4 записи", "5 записей", "11 записей", "12 записей", "14 записей", "21 запись", "22 записи", "111 записей", "0 записей"].join()
    === [1, 2, 4, 5, 11, 12, 14, 21, 22, 111, 0].map(entriesWord).join());
  check("годы упоминаний — фразой",
    mentionedLine(1889, 1889, 1) === "упоминается в 1889 г., 1 запись"
    && mentionedLine(1885, 1903, 12) === "упоминается в 1885–1903 гг., 12 записей"
    && mentionedLine(1889, null, 3) === "упоминается в 1889 г., 3 записи"
    && mentionedLine(null, null, 2) === "2 записи");
  // Смерть своего ребёнка — «свои события» (Роман 19.10.2026).
  check("смерть ребёнка у отца — «свои события», у брата — «участие»",
        eventKind(m("deceased_relative", "Иван Капитонов", { kinship: "отец" })) === "own"
        && eventKind(m("deceased_relative", "Пётр Иванов", { kinship: "брат" })) === "part"
        && eventKind(m("father", "Иван Капитонов")) === "own");
}

{
  // П. 188: муж под описками фамилии — одна персона (ключ), у жены — один отец детей.
  const anna = m("mother", "Анна Иванова", { iof_modern: "Анна Ивановна", gender: "Ж" });
  const f1 = m("father", "Петр Ильин Ипполитов", { key: "петр ильич политов", iof_modern: "Петр Ильич Ипполитов" });
  const f2 = m("father", "Петр Ильин Политов", { key: "петр ильич политов", iof_modern: "Петр Ильич Политов" });
  const fm = family([ev(1, anna, [m("child", "Илья"), f1], { entry_id: 1, year: 1890 }), ev(1, anna, [m("child", "Иван"), f2], { entry_id: 2, year: 1894 })]);
  check("муж под описками фамилии — один «отец детей» (п. 188)", fm.spouses.length === 1 && fm.spouses[0].children.length === 2,
        fm.spouses.map((g) => g.spouse?.iof).join(" | "));
}

{
  // Доводы к «Возможно» (спека 2026-12-28-odin-chelovek-dovody): слова — людям, у каждого факта свои.
  const f = (code, extra = {}) => ({ code, here: "", there: "", n: null, role: "", female: false, proofs: [], ...extra });
  const at = (...ys) => ys.map((year, i) => ({ entry_id: i + 1, section: 1, arch: null, year }));
  const is = (title, fact, want) => check(title, factLine(fact) === want, factLine(fact));
  is("довод: фамилии нет у одного", f("no_surname", { there: "Пробов" }), "фамилии: здесь не записана, там «Пробов»");
  is("довод: супруга нет у обоих", f("no_spouse"), "жены: не названа ни здесь, ни там");
  is("довод: женщине — про мужа", f("no_spouse", { female: true, here: "Петр Ильич" }), "мужа: здесь Петр Ильич, там не назван");
  is("довод: восприемник в 7 лет", f("role_age", { here: "ок. 1785", n: 7, role: "godparent1", proofs: at(1815, 1792) }), "родился ок. 1785, тогда в 1792 восприемник — 7 лет");
  is("довод: запись до рождения", f("before_birth", { here: "1885", role: "witness1", female: true, proofs: at(1885, 1880) }), "родилась в 1885, а в 1880 уже поручительница");
  is("довод: запись после смерти", f("after_death", { role: "father", proofs: at(1890, 1895) }), "смерть — 1890, а в 1895 отец");
  is("довод: имя записано по-разному", f("name_place", { here: "Егор Ильич", there: "Георгий Ильич" }), "имя, отчество и пункт: здесь «Егор Ильич», там «Георгий Ильич»");
  is("довод: двое в одной записи", f("same_entry", { here: "father", there: "godparent1", proofs: at(1890) }), "оба названы в одной записи: отец и восприемник");
  is("довод: две женщины в одной записи", f("same_entry", { here: "mother", there: "godparent2", female: true, proofs: at(1890) }), "обе названы в одной записи: мать и восприемница");
  check("причина: «оба» и «обе»", ["оба", "обе"].every((w, i) => whyShort({ fits: [], lacks: [], doubts: [f("same_entry", { female: i === 1 })] }) === `${w} в одной записи`));
  is("довод: жена записана по-разному", f("spouse", { here: "Анна", there: "Анна Ивановна" }), "жена: здесь «Анна», там «Анна Ивановна»");
  const place = (here, there) => whyShort({ fits: [], lacks: [f("place", { here, there })], doubts: [] });
  check("пункт не записан — это не «пункты разные»", place("Малово", "") === "не записан пункт" && place("", "") === "не записан пункт" && place("Малово", "Тестово") === "пункты разные");
  const codes = ["same_entry", "name_place", "name", "first_place", "first", "surname", "surname_variant", "spouse", "rank", "only", "years", "no_patronymic", "place", "no_surname",
    "surname_woman", "no_spouse", "no_age", "namesakes", "surnames", "spouses", "years_apart", "role_age", "rank_age", "before_birth", "after_death", "after_mark", "two_deaths", "two_births"];
  const rust = [...readFileSync(new URL("../src-tauri/core/src/search/reasons.rs", import.meta.url), "utf8").matchAll(/"([a-z]+(?:_[a-z]+)*)"/g)].map((m) => m[1]);
  check("слова есть у каждого довода крейта", codes.every((c) => rust.includes(c) && factLine(f(c)) !== c), codes.filter((c) => !rust.includes(c) || factLine(f(c)) === c).join());
  const short = (fits, lacks, doubts) => whyShort({ fits: fits.map((c) => f(c)), lacks: lacks.map((c) => f(c)), doubts: doubts.map((c) => f(c)) });
  check("причина коротко: главное первым", short([], ["no_age", "no_spouse", "no_surname"], []) === "не записана фамилия"
    && short([], ["no_surname"], ["role_age", "after_death"]) === "есть записи после смерти" && short(["only"], [], []) === "противоречий нет");
  check("причина коротко есть у каждого «сомнительно» и «не хватает»",
    ["same_entry", "surnames", "spouses", "years_apart", "role_age", "rank_age", "before_birth", "after_death", "after_mark", "two_deaths", "two_births"].every((c) => (short([], [], [c]) ?? "противоречий нет") !== "противоречий нет")
    && ["no_patronymic", "place", "no_surname", "surname_woman", "no_spouse", "no_age", "namesakes"].every((c) => (short([], [c], []) ?? "противоречий нет") !== "противоречий нет"));
}

console.log(`\nИтог: успешно ${ok}, ошибок ${bad}`);
process.exit(bad ? 1 : 0);
