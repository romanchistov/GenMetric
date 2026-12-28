// Рамка строки на скане (src/scanrow.ts, src/keys.ts). Запуск:
//     node --experimental-strip-types scripts/test_scanrow.mjs
import { LEARN_0, MIN_PX, SHEETS_MAX, closeSheets, defaultFrame, dragFrame, framePx, inView, inside, keepSheet, nextRow, placeFor, readRow } from "../src/scanrow.ts";
import { rowStep } from "../src/keys.ts";

let ok = 0, fail = 0;
function check(title, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) { ok++; console.log(`  [ок]     ${title}`); }
  else { fail++; console.log(`  [ОШИБКА] ${title} — получено «${JSON.stringify(got)}», ожидалось «${JSON.stringify(want)}»`); }
}
const r3 = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? Math.round(v * 1000) / 1000 : v]));
const box = { w: 1000, hgt: 800, sheet: 1500 };
const f = { h: 0.04, y: 0.5, tilt: 0, step: null };

console.log("\nМесто рамки на экране");
check("прямая: середина блока, высота — доля листа", r3(framePx(f, box)), { left: 370, right: 370, h: 60 });
check("наклон: правый конец выше", r3(framePx({ ...f, tilt: -0.04 }, box)), { left: 390, right: 350, h: 60 });
check("крупнее вдвое — рамка вдвое выше, середина та же", r3(framePx(f, { ...box, sheet: 3000 })), { left: 340, right: 340, h: 120 });
check("увели за край — там и есть, к краю не липнет", r3(framePx({ ...f, y: 1.5 }, box)), { left: 1170, right: 1170, h: 60 });
check("вернуть на вид: сверху и снизу — целиком, с полем", [-3, 1.5].map((y) => r3(framePx({ ...f, y: inView({ ...f, y }, box) }, box))),
      [{ left: 10, right: 10, h: 60 }, { left: 730, right: 730, h: 60 }]);
check("наклонённая — на вид целиком", r3(framePx({ ...f, tilt: 0.04, y: inView({ ...f, y: 1, tilt: 0.04 }, box) }, box)), { left: 690, right: 730, h: 60 });
check("видна целиком — стоит где стояла", inView(f, box), 0.5);
check("выше блока — стоит, пока закрывает его середину", [0.1, 0.5, -3].map((y) => inView({ ...f, h: 0.8, y }, box) === y), [true, true, false]);
check("мышь внутри и снаружи", [[500, 400], [500, 365], [500, 435]].map(([x, y]) => inside(f, box, x, y)), [true, false, false]);
check("наклонённая: «внутри» — вдоль строки", [[0, 425], [1000, 425], [1000, 375]].map(([x, y]) => inside({ ...f, tilt: -0.04 }, box, x, y)), [true, false, true]);
check("рамка почти во весь блок — внутри двигается скан", [inside({ ...f, h: 0.5 }, box, 500, 400), inside({ ...f, h: 0.4 }, box, 500, 400)], [false, true]);
check("очень мелкий лист — не тоньше, чем можно ухватить", framePx(f, { ...box, sheet: 100 }).h, MIN_PX);
check("метрики выше списков", defaultFrame(false).h > 4 * defaultFrame(true).h, true);

console.log("\nПодгонка мышью");
const px = (g) => r3(framePx(g, box));
check("внутри — вся рамка", px(dragFrame(f, box, "all", 50)), { left: 420, right: 420, h: 60 });
check("внутри — не дальше края", [-900, 900].map((d) => px(dragFrame(f, box, "all", d)).left), [0, 740]);
check("верх — высота, низ на месте", px(dragFrame(f, box, "top", 20)), { left: 390, right: 390, h: 40 });
check("верх — не дальше края и не тоньше предела", [px(dragFrame(f, box, "top", -900)), px(dragFrame(f, box, "top", 900)).h], [{ left: 0, right: 0, h: 430 }, MIN_PX]);
check("верх уже за краем — тянется, а не прыгает", px(dragFrame({ ...f, y: 0 }, box, "top", 5)), { left: -25, right: -25, h: 55 });
check("низ — только высота", px(dragFrame(f, box, "bottom", -20)), { left: 370, right: 370, h: 40 });
check("низ — не тоньше предела", px(dragFrame(f, box, "bottom", -500)).h, MIN_PX);
check("левый конец — правый на месте", px(dragFrame(f, box, "left", 30)), { left: 400, right: 370, h: 60 });
check("правый конец — левый на месте", px(dragFrame(f, box, "right", 30)), { left: 370, right: 400, h: 60 });
const st = { ...f, step: 0.042 };
check("высоту изменили — подобранный шаг сброшен", dragFrame(st, box, "bottom", 10).step, null);
check("подвинули и наклонили — шаг остался", [dragFrame(st, box, "all", 10).step, dragFrame(st, box, "left", 10).step], [0.042, 0.042]);
check("тонкая рамка: сдвиг высоту не меняет", dragFrame({ ...f, h: 0.005 }, box, "all", 10).h, 0.005);

console.log("\nСдвиг после сохранения и подстройка шага");
let r = nextRow(f, 0.1, LEARN_0);
check("первый — на высоту рамки", [r.by, r.frame === f], [0.04, true]);
let at = 0.1 + r.by;
for (let i = 0; i < 4; i++) { r = nextRow(r.frame, at, r.learn); at += r.by; }
check("лист не трогали — шаг прежний", [r.frame.step, r.learn.n], [null, 5]);
r = nextRow(r.frame, at + 0.01, r.learn);
check("подправили на 0,01 за пять строк — шаг длиннее на 0,002", Math.round(r.by * 10000) / 10000, 0.042);
check("поправка на второй строке шаг не меняет", nextRow(f, 0.15, { n: 1, expect: 0.14 }).by, 0.04);
check("ушли на другую страницу — не поправка", nextRow(f, 0.1, { n: 20, expect: 0.8 }), { by: 0.04, frame: f, learn: { n: 1, expect: 0.14 } });
check("шаг не уходит далеко от высоты", nextRow({ ...f, step: 0.053 }, 0.33, { n: 3, expect: 0.3 }).by <= 0.04 * 1.35, true);

// Олег 24.12.2026 (п. 228): поправил, набрал ещё три строки, снова поправил в
// ту же сторону — меняется и высота. `offs` — поправка после каждой записи.
function typed(offs, g = f) {
  let l = LEARN_0, where = 0.1;
  for (const o of [...offs, 0]) { const n = nextRow(g, where, l); g = n.frame; l = n.learn; where += n.by + o; }
  return g;
}
const d = 0.005, h3 = (g) => Math.round(g.h * 1000) / 1000;
check("одна поправка высоту не меняет", h3(typed([0, 0, d, 0, 0, 0])), 0.04);
check("три строки, поправка вниз, три строки, снова вниз — рамка выше, шаг равен ей",
      ((g) => [g.h > 0.041 && g.h < 0.045, g.step === g.h])(typed([0, 0, d, 0, 0, d])), [true, true]);
check("то же вверх — рамка ниже", ((g) => g.h < 0.039 && g.h > 0.035)(typed([0, 0, -d, 0, 0, -d])), true);
check("вниз, потом вверх — высота прежняя", h3(typed([0, 0, d, 0, 0, -d])), 0.04);
check("поправки на каждой строке тоже считаются", h3(typed([d, d])), 0.045);
check("между поправками больше десяти строк — не сигнал", h3(typed([0, 0, d, ...Array(10).fill(0), d])), 0.04);
check("рамку поставили неточно, потом чуть подправили — берётся меньшая оценка", h3(typed([0.02, d])), 0.045);
check("за раз — не больше чем на треть", h3(typed([0.02, 0.02])) <= 0.054, true);
check("высота больше листа не бывает", typed([0.3, 0.3], { ...f, h: 0.9 }).h <= 1, true);
function every(real, times = 30) {
  let g = f, l = LEARN_0, where = 0, fixes = 0;
  for (let i = 1; i <= times; i++) {
    const n = nextRow(g, where, l); g = n.frame; l = n.learn; where += n.by;
    let e = i * real * f.h - where;
    if (Math.abs(e) > f.h * 0.15) fixes++;
    while (Math.abs(e) > f.h * 0.15) { const s = Math.sign(e) * g.h / 8; where += s; e -= s; }
  }
  return [fixes, g.h / f.h];
}
check("строки выше и ниже рамки на 20 % — вместо каждой строки не больше семи поправок, высота по строке",
      [1.2, 0.8].map((x) => { const [n, k] = every(x); return n <= 7 && Math.abs(k - x) < 0.06; }), [true, true]);
check("строки ровно по рамке — ничего не меняется", every(1), [0, 1]);

// Метрики: записи разной высоты, в среднем по рамке. Высоты — постоянный ряд.
{
  const m = { ...f, h: 0.17 };
  let g = m, l = LEARN_0, where = 0, row = 0, lo = 1, hi = 1;
  for (let i = 1; i <= 120; i++) {
    const n = nextRow(g, where, l); g = n.frame; l = n.learn; where += n.by;
    row += (1 + 0.4 * Math.sin(i * 2.4) * Math.cos(i * 1.1)) * m.h;
    let e = row - where;
    while (Math.abs(e) > m.h * 0.15) { const s = Math.sign(e) * g.h / 8; where += s; e -= s; }
    lo = Math.min(lo, g.h / m.h); hi = Math.max(hi, g.h / m.h);
  }
  check("записи разной высоты — рамка не скачет больше чем на четверть", [lo > 0.75, hi < 1.25], [true, true]);
}

// Середины строк настоящей страницы списка (правая, 34 строки, доли высоты
// листа × 1500): к низу строки идут реже. Поправка — когда строка ушла больше
// чем на треть. Без подстройки шага поправлять пришлось бы 11 раз.
const rows = [111, 144, 180, 218, 253.5, 285.5, 322, 360.5, 398, 433.5, 470.5, 508.5, 545, 582.5, 622, 655.5, 694.5, 733, 773,
              809.5, 849.5, 884.5, 924, 967.5, 1005, 1044, 1081.5, 1116.5, 1161.5, 1206.5, 1249, 1285.5, 1327.5, 1371];
function page(learns) {
  let g = { h: 33 / 1500, y: 0.4, tilt: 0, step: null }, l = LEARN_0, where = rows[0] / 1500, fixes = 0;
  for (let i = 1; i < rows.length; i++) {
    const n = nextRow(g, where, l);
    where += n.by;
    if (learns) { g = n.frame; l = n.learn; }
    const pitch = rows[i] - rows[i - 1];
    if (Math.abs(rows[i] - where * 1500) > pitch * 0.35) { where = rows[i] / 1500; fixes++; }
  }
  return fixes;
}
check("страница в 34 строки — поправок не больше пяти", [page(true) <= 5, page(true) < page(false)], [true, true]);

console.log("\nПамять и клавиши");
const place = { file: "лист 1.jpg", x: 0.5, y: 0.3, zoom: 1.2, rot: 0 };
check("записали — прочитали", readRow(JSON.stringify({ frame: st, place, first: place, sheets: [place] })), { frame: st, place, first: place, sheets: [place] });
check("настройка сборки 24.12 — рамка и строка на месте", readRow(JSON.stringify({ frame: st, place })), { frame: st, place, first: null, sheets: [] });
check("битый лист в перечне не берётся", readRow(JSON.stringify({ sheets: [place, { file: 1 }, null, { ...place, sy: "x" }] })).sheets, [place]);
{
  const m = new Map(), at = (file, y, more = {}) => ({ ...place, file, y, ...more });
  keepSheet(m, at("а", 0.1, { done: true })); keepSheet(m, at("б", 0.2)); keepSheet(m, at("а", 0.4));
  check("лист помнится последним местом и тем, что на нём набирали", [m.get("а"), [...m.keys()]], [at("а", 0.4, { done: true }), ["б", "а"]]);
  check("вернулись на лист — его строка (п. 233)", placeFor("б", at("а", 0.4), m, at("а", 0.1)), at("б", 0.2));
  const next = placeFor("в", null, m, at("а", 0.1, { done: true, sy: 0.3 }), { zoom: 2, rot: 90 });
  check("новый лист — место первой записи, масштаб — нынешний", [next.file, next.y, next.sy, next.zoom, next.rot, next.done], ["в", 0.1, 0.3, 2, 90, undefined]);
  check("ничего не известно — рамка остаётся, где на экране", placeFor("в", null, m, null), null);
  for (let i = 0; i < SHEETS_MAX + 5; i++) keepSheet(m, at(`л${i}`, 0));
  check("помнится не больше 300 листов, забыты давние", [m.size, m.has("а"), m.has(`л${SHEETS_MAX + 4}`)], [SHEETS_MAX, false, true]);
}
{
  const { file: _, ...spot } = { ...place, y: 0.2, sy: 0.4 };
  const ended = { ...place, y: 0.3, done: true, last: spot };
  check("последняя запись листа переживает перезапуск", readRow(JSON.stringify({ sheets: [ended] })).sheets, [ended]);
  check("битая последняя запись — лист не берётся", readRow(JSON.stringify({ sheets: [{ ...place, last: { x: 1 } }, { ...place, last: null }] })).sheets, []);
  const m = new Map([["а", { ...ended, file: "а" }], ["б", { ...ended, file: "б" }], ["в", { ...place, file: "в" }]]);
  closeSheets(m, "б");
  check("сохранили на другом листе — на прежнем последняя запись, свой и нетронутый как были (п. 244)", [m.get("а"), m.get("б"), m.get("в")],
        [{ ...place, file: "а", y: 0.2, done: true, sy: 0.4, ended: true }, { ...ended, file: "б" }, { ...place, file: "в" }]);
  check("новый лист последнюю запись прошлого не получает", placeFor("г", null, m, ended).last, undefined);
}
check("пусто и битое — рамка по умолчанию", [readRow(null), readRow("{"), readRow('{"frame":{"h":5,"y":0,"tilt":0},"place":{"file":1}}')],
      Array(3).fill({ frame: null, place: null, first: null, sheets: [] }));
const k = (key, m = {}) => ({ key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...m });
check("Windows: Ctrl+↓ и Ctrl+↑", [rowStep(k("ArrowDown", { ctrlKey: true }), false), rowStep(k("ArrowUp", { ctrlKey: true }), false)], [1, -1]);
check("Mac: ⌘+↓, а Ctrl+↓ — системе", [rowStep(k("ArrowDown", { metaKey: true }), true), rowStep(k("ArrowDown", { ctrlKey: true }), true)], [1, 0]);
check("просто стрелка, Alt и Shift — не рамка",
      [k("ArrowDown"), k("ArrowDown", { ctrlKey: true, altKey: true }), k("ArrowDown", { ctrlKey: true, shiftKey: true })].map((e) => rowStep(e, false)), [0, 0, 0]);

console.log(`\nИтог: успешно ${ok}, ошибок ${fail}`);
process.exit(fail ? 1 : 0);
