#!/usr/bin/env node --experimental-strip-types
/**
 * Проверка раскладки счёта по полу ребёнка — src/count.ts.
 *
 * Запускается на Node 22 без сборки: node --experimental-strip-types
 * scripts/test_count.mjs. Проверяет ту же функцию, которую вызывает форма,
 * а не её пересказ.
 *
 * Инцидент 13.09.2026: счёт всегда ложился в мужскую колонку. Половина
 * записей с неверным номером, на экране не видно.
 */
import { eventYearOf, nextEventMonth, ownYearOf, ownYearWrong, prevYearOf, riteBeforeEvent, splitCount, nextCount, isThrough, rowSex, rowSexClass, countOnSexChange, columnSex } from "../src/count.ts";

let ok = 0, bad = 0;
const check = (title, cond, detail = "") => {
  if (cond) { ok++; console.log(`  [ок]     ${title}${detail ? " — " + detail : ""}`); }
  else { bad++; console.log(`  [ОШИБКА] ${title}${detail ? " — " + detail : ""}`); }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

console.log("\nСчёт родившихся по полу ребёнка\n");

check("девочка → женская колонка, мужская пуста",
  same(splitCount(3, "Ж"), { no_male: null, no_female: 3 }));
check("мальчик → мужская колонка, женская пуста",
  same(splitCount(5, "М"), { no_male: 5, no_female: null }));
check("пол неизвестен, счёт есть → сохранять нельзя",
  splitCount(2, null) === null);
check("счёта нет → обе колонки пусты, пол не важен",
  same(splitCount(null, null), { no_male: null, no_female: null }));
check("счёта нет, пол известен → обе колонки пусты",
  same(splitCount(null, "Ж"), { no_male: null, no_female: null }));
check("ноль — тоже счёт, а не «нет счёта»",
  same(splitCount(0, "М"), { no_male: 0, no_female: null }));

// Ровно то, что было поломкой: девочка не должна попасть в мужскую колонку
// ни при каком поле.
for (const sex of ["Ж"]) {
  const r = splitCount(1, sex);
  check("девочка никогда не в мужской колонке", r && r.no_male === null);
}

console.log("\nСобытие в предыдущем году — только по отметке человека\n");
check("декабрь → январь — спросить", riteBeforeEvent(12, 1) === true);
check("тот же месяц или позже — не спрашивать", !riteBeforeEvent(5, 5) && !riteBeforeEvent(5, 6));
check("месяц неизвестен — не спрашивать", !riteBeforeEvent(null, 1) && !riteBeforeEvent(12, null));
check("не отмечено — год события = год книги", eventYearOf(1887, 12, 1, false) === 1887);
check("отмечено — событие в предыдущем году", eventYearOf(1887, 12, 1, true) === 1886);
check("отмечено, но месяцы уже не наоборот — год книги", eventYearOf(1887, 5, 6, true) === 1887);

console.log("\nСвой год события — присоединение взрослого (Алексей 28.12.2026, п. 262)\n");
const rec = (event_year, event_month, rite_year, rite_month) => ({ event_year, event_month, rite_year, rite_month });
check("набран свой год — он и пишется", eventYearOf(1913, 8, 4, false, 1895) === 1895 && eventYearOf(1913, 8, 4, true, 1895) === 1895);
check("не открыт или пуст — прежнее правило", eventYearOf(1913, 12, 1, true, undefined) === 1912 && eventYearOf(1913, 5, 5, false, null) === 1913);
check("открыта запись 1895/1913 — свой год, а не «в предыдущем»", ownYearOf(rec(1895, 8, 1913, 4)) === 1895 && !prevYearOf(rec(1895, 8, 1913, 4)));
check("декабрь 1912 → январь 1913 — «в предыдущем», своего года нет", ownYearOf(rec(1912, 12, 1913, 1)) === undefined && prevYearOf(rec(1912, 12, 1913, 1)));
check("год раньше, а месяцы не наоборот или неизвестны — свой год", ownYearOf(rec(1912, 3, 1913, 4)) === 1912 && ownYearOf(rec(1912, null, 1913, 4)) === 1912);
check("тот же год или года нет — своего нет", ownYearOf(rec(1913, 4, 1913, 4)) === undefined && ownYearOf(rec(null, 4, 1913, 4)) === undefined && ownYearOf(rec(1913, 4, null, null)) === undefined);
check("месяц следующей записи — от обряда, а не от рождения взрослого", nextEventMonth(rec(1895, 8, 1913, 4)) === 4 && nextEventMonth(rec(1913, 3, 1913, 4)) === 3);
check("недописанный, пустой и поздний год не сохраняются", !!ownYearWrong(18, 1913) && !!ownYearWrong(null, 1913) && !!ownYearWrong(1914, 1913)
      && ownYearWrong(1895, 1913) === null && ownYearWrong(undefined, 1913) === null);

console.log("\nСледующий номер — по полу (Роман 08.10.2026)\n");
// Список «Набрано» идёт от последней записи к первой. Раздельный счёт:
// номера мальчиков и девочек повторяются (12 у обоих).
const list = [{ no_male: 15, no_female: null }, { no_male: null, no_female: 12 }, { no_male: 14, no_female: null },
              { no_male: 12, no_female: null }];
check("тот же пол, что у последней записи: мальчик 15 → 16", nextCount(list, "М") === 16);
check("другой пол: последняя девочка 12 → 13", nextCount(list, "Ж") === 13);
check("пол ещё не известен — как у последней записи", nextCount(list, null) === 16);
check("девочек в году ещё нет → 1", nextCount([{ no_male: 3, no_female: null }], "Ж") === 1);
check("год пуст, пол известен → 1", nextCount([], "М") === 1);
check("год пуст, пол неизвестен → 1 (Роман 16.10.2026)", nextCount([], null) === 1);
check("записи без номера пропускаются",
  nextCount([{ no_male: null, no_female: null }, { no_male: null, no_female: 7 }], null) === 8);
check("добрали пропущенный № 2 после № 40 — следующему 41, а не 3",
  nextCount([{ no_male: 2, no_female: null }, { no_male: 40, no_female: null }], "М") === 41);
check("то же, пока пол не известен: по полу последней записи, наибольший номер",
  nextCount([{ no_male: 2, no_female: null }, { no_male: null, no_female: 2 }, { no_male: 40, no_female: null }], null) === 41);

console.log("\nСквозной счёт (спека 2026-12-04-skvoznoj-schyot, Роман 04.12.2026)\n");
const M = (n) => ({ no_male: n, no_female: null }), F = (n) => ({ no_male: null, no_female: n });
const through = [M(5), F(4), F(3), M(2), M(1)];
check("по два номера каждого пола, совпадений нет — сквозной", isThrough(through));
check("сквозной: мальчику — наибольший + 1", nextCount(through, "М") === 6);
check("сквозной: девочке — наибольший + 1, а не 5", nextCount(through, "Ж") === 6);
check("сквозной: пол не известен — наибольший + 1", nextCount(through, null) === 6);
check("номер повторяется (мальчик 1, девочка 1) — раздельный", !isThrough([M(2), F(1), M(1)]));
check("раздельный: девочке 2, мальчику 3", nextCount([M(2), F(1), M(1)], "Ж") === 2 && nextCount([M(2), F(1), M(1)], "М") === 3);
check("один пол в году — не сквозной, первая девочка — 1 (начало года как прежде)",
  !isThrough([M(3), M(2), M(1)]) && nextCount([M(3), M(2), M(1)], "Ж") === 1);
check("мальчик 1, девочка 2 (девочка 1 — в прошлом году) — раздельный: мальчику 2 (ревьюер 04.12)",
  !isThrough([F(2), M(1)]) && nextCount([F(2), M(1)], "М") === 2);
check("одна девочка руками 4 после мальчиков 1–3 — ещё раздельный: мальчику 4",
  nextCount([F(4), M(3), M(2), M(1)], "М") === 4);
check("вторая девочка руками 6 (и мальчик 5) — сквозной: дальше 7",
  nextCount([F(6), M(5), F(4), M(3), M(2), M(1)], "М") === 7 && nextCount([F(6), M(5), F(4), M(3), M(2), M(1)], "Ж") === 7);
check("исправили девочку на 1 — снова раздельный: мальчику 6, девочке 5",
  nextCount([F(1), M(5), F(4), M(3), M(2), M(1)], "М") === 6 && nextCount([F(1), M(5), F(4), M(3), M(2), M(1)], "Ж") === 5);
// Раздельная книга, начатая с середины года (п. 267, 29.12.2026). Список — от последней записи.
const typed = (t) => t.split(" ").map((x) => (x[0] === "м" ? M : F)(Number(x.slice(1)))).reverse();
const mid = typed("м40 ж31 м41 м42 ж32 ж33 м43");
check("начали с середины раздельной книги — не сквозной", !isThrough(mid));
check("… девочке — свой номер, мальчику — свой", nextCount(mid, "Ж") === 34 && nextCount(mid, "М") === 44);
check("… и когда девочки дошли вплотную к мальчикам", nextCount(typed("м40 ж38 м41 ж39 м42"), "Ж") === 40);
check("… и группами: девочки, потом мальчики, и наоборот",
  !isThrough(typed("ж31 ж32 м40 м41")) && !isThrough(typed("м40 м41 ж31 ж32")));
check("сквозная с середины — сквозная", nextCount(typed("м40 ж41 ж42 м43"), "Ж") === 44);
check("сквозная группами — сквозная", isThrough(typed("м1 м2 м3 ж4 ж5")));
check("сквозная, пропущенную запись добрали позже", isThrough(typed("м1 ж2 м4 ж5 м6 ж7 м3")));
check("сквозная, набранная выборочно", isThrough(typed("м5 ж9 м20 ж31")) && !isThrough(typed("м25 ж9 м30 ж14")));
check("записи без номера не мешают", isThrough([{ no_male: null, no_female: null }, M(1), F(2), M(3), F(4)]));

console.log("\nПравка пола меняет номер (Роман 07.12.2026, п. 92)\n");
// Список «Набрано» — от последней к первой; у записей id и место в книге.
const R = (id, book, row) => ({ id, book, ...row });
const year = [R(6, 6, F(4)), R(5, 5, M(3)), R(4, 4, F(3)), R(3, 3, F(2)), R(2, 2, M(2)), R(1, 1, F(1)), R(0, 0, M(1))];
check("девочка 4 стала мальчиком — мальчик перед ней 3 → 4", countOnSexChange(year, 6, "М", 4) === 4);
check("девочка 3 стала мальчиком — мальчик перед ней 2 → 3 (дальше — не смотрим)", countOnSexChange(year, 4, "М", 3) === 3);
check("мальчик 3 стал девочкой — девочка перед ним 3 → 4", countOnSexChange(year, 5, "Ж", 3) === 4);
check("первая запись года сменила пол — 1", countOnSexChange(year, 0, "Ж", 1) === 1);
check("без места в книге — по порядку ввода",
  countOnSexChange([{ id: 3, ...F(40) }, { id: 2, ...F(39) }, { id: 1, ...M(35) }], 3, "М", 40) === 36);
const thr = [R(5, 5, F(5)), R(4, 4, M(4)), R(3, 3, F(3)), R(2, 2, M(2)), R(1, 1, M(1))];
check("сквозной год — номер не меняется", countOnSexChange(thr, 5, "М", 5) === 5);
check("запись не в списке — номер не меняется", countOnSexChange(year, 99, "М", 7) === 7);
check("пол записи по колонке номера", columnSex(M(2)) === "М" && columnSex(F(2)) === "Ж" && columnSex({ no_male: null, no_female: null }) === null);

console.log("\nЦвет строки «Набрано» по полу (задача 4, 19.11.2026)\n");
check("рождение № м. → мальчик", rowSex({ no_male: 4, no_female: null }) === "М");
check("рождение № ж. → девочка", rowSex({ no_male: null, no_female: 4 }) === "Ж");
check("без номера и без пола → без цвета", rowSex({ no_male: null, no_female: null }) === null
  && rowSexClass({ no_male: null, no_female: null }) === "");
check("умершая «Ж» без номера → розовая", rowSexClass({ no_male: null, no_female: null }, "Ж") === "sex-f");
check("пол умершего важнее колонки номера", rowSex({ no_male: 3, no_female: null }, "Ж") === "Ж");
check("пол умершего не указан → по колонке номера", rowSexClass({ no_male: 3, no_female: null }, null) === "sex-m");
check("непонятный пол → по колонке номера", rowSex({ no_male: null, no_female: 2 }, "?") === "Ж");

console.log("\nПроверка счёта: пропуски и повторы (Данила 28.12.2026, п. 258)\n");
const { countGaps } = await import("../src/count.ts");
// Записи по порядку книги: «м3» — мальчик № 3, «ж2» — девочка № 2.
const year258 = (text) => text.split(" ").map((w, i) => ({ id: i + 1, book: i, no_male: w[0] === "м" ? +w.slice(1) : null, no_female: w[0] === "ж" ? +w.slice(1) : null }));
const run258 = (from, to, sex) => Array.from({ length: to - from + 1 }, (_, i) => `${sex}${from + i}`).join(" ");
const say = (rows, one) => countGaps(rows, one).map((r) => `${r.who ?? "—"}: ${r.gaps.map((g) => g.text).join(", ")}${r.more ? ` +${r.more}` : ""}`).join("; ");
check("всё сходится — молчит", say(year258(`${run258(1, 9, "м")} ${run258(1, 7, "ж")}`)) === "");
check("пропуск и повтор — у своего пола", say(year258(`${run258(1, 5, "м")} м7 м8 м8 ${run258(1, 7, "ж")}`)) === "М: нет № 6, дважды № 8", say(year258(`${run258(1, 5, "м")} м7 м8 м8 ${run258(1, 7, "ж")}`)));
check("набор с середины книги — не пропуск", say(year258(`${run258(40, 48, "м")} ${run258(31, 36, "ж")}`)) === "");
check("подряд — промежутком", say(year258(`${run258(1, 4, "м")} ${run258(41, 44, "м")}`)) === "М: нет № 5–40");
check("щелчок: пропуск — запись перед ним, повтор — все с номером",
  JSON.stringify(countGaps(year258("м1 м2 м4 м5 м5 м6"))[0].gaps.map((g) => g.open)) === "[[2],[4,5]]", JSON.stringify(countGaps(year258("м1 м2 м4 м5 м5 м6"))));
check("браки — один ряд", say(year258("м1 м2 м4"), true) === "—: нет № 3");
check("сквозной год — один ряд", say(year258("м1 ж2 м3 ж4 м6 ж7")) === "—: нет № 5");
check("сквозной год с задвоением — не сплошные дыры", say(year258("м1 ж2 м3 ж4 м5 ж5 м6 ж7 м8")) === "—: дважды № 5", say(year258("м1 ж2 м3 ж4 м5 ж5 м6 ж7 м8")));
check("начало сквозного года — не пропуск (проверяющий 29.12.2026)", say(year258("м1 ж2 м3")) === "" && say(year258("м1 м2 ж3 м4")) === "");
check("раздельный год сквозным не считается", say(year258("м1 ж1 м2 ж2 м3 ж3 м5 ж4")) === "М: нет № 4");
check("выборочный набор — пропуски не называются, повтор назван", say(year258("м3 м9 м14 м14 м20 м31")) === "М: дважды № 14", say(year258("м3 м9 м14 м14 м20 м31")));
check("больше пяти мест — «и ещё»", say(year258(`${run258(1, 40, "м")} ${[42, 44, 46, 48, 50, 52, 54].map((n) => "м" + n).join(" ")}`)) === "М: нет № 41, нет № 43, нет № 45, нет № 47, нет № 49 +2");
check("записи без номера не мешают", say([...year258("м1 м2 м3"), { id: 9, no_male: null, no_female: null }]) === "");

// «Дела прихода» по архивным делам (Олег 30.11.2026, Бэклог р. 3 п. 53).
const { groupCases, yearsText } = await import("../src/casegroups.ts");
const row = (year, delo, entries, extra = {}) => ({ case: { year, fond: "1049", opis: "5", delo, church: "Троицкая", ...extra }, entries });
const groups = groupCases([row(1800, "2369", 52), row(1799, "2369", 40), row(1800, "1", 12), row(1801, "1", 3), row(1805, "2369", 7)]);
check("одно архивное дело — одна группа", groups.length === 2, JSON.stringify(groups.map((g) => g.key)));
check("годы группы — промежутком и списком", groups[0].years === "1799–1800, 1805" && groups[1].years === "1800–1801", groups.map((g) => g.years).join(" / "));
check("записи группы — сумма", groups[0].entries === 99 && groups[1].entries === 15);
check("внутри группы — по годам", groups[0].rows.map((r) => r.case.year).join(",") === "1799,1800,1805");
check("пробелы в реквизитах не разводят группу", groupCases([row(1800, "2369", 1), row(1801, " 2369 ", 1)]).length === 1);
check("другое село — другая группа", groupCases([row(1800, "2369", 1), row(1801, "2369", 1, { village: "Тестово" })]).length === 2);
check("без года — «без года»", yearsText([null, 1800]) === "1800, без года" && yearsText([]) === "");

console.log(`\nИтог: успешно ${ok}, ошибок ${bad}`);
process.exit(bad ? 1 : 0);
