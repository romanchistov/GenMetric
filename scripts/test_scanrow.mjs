// Рамка строки на скане (src/scanrow.ts, src/keys.ts). Запуск:
//     node --experimental-strip-types scripts/test_scanrow.mjs
import { LEARN_0, MIN_PX, defaultFrame, dragFrame, framePx, nextRow, readRow } from "../src/scanrow.ts";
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
check("у верхнего края — в блоке целиком", r3(framePx({ ...f, y: 0 }, box)), { left: 0, right: 0, h: 60 });
check("наклонённая у нижнего края — в блоке целиком", r3(framePx({ ...f, y: 1, tilt: 0.04 }, box)), { left: 700, right: 740, h: 60 });
check("очень мелкий лист — не тоньше, чем можно ухватить", framePx(f, { ...box, sheet: 100 }).h, MIN_PX);
check("метрики выше списков", defaultFrame(false).h > 4 * defaultFrame(true).h, true);

console.log("\nПодгонка мышью");
const px = (g) => r3(framePx(g, box));
check("верх — вся рамка", px(dragFrame(f, box, "top", 50)), { left: 420, right: 420, h: 60 });
check("верх — не дальше края", px(dragFrame(f, box, "top", -900)), { left: 0, right: 0, h: 60 });
check("низ — только высота", px(dragFrame(f, box, "bottom", -20)), { left: 370, right: 370, h: 40 });
check("низ — не тоньше предела", px(dragFrame(f, box, "bottom", -500)).h, MIN_PX);
check("левый конец — правый на месте", px(dragFrame(f, box, "left", 30)), { left: 400, right: 370, h: 60 });
check("правый конец — левый на месте", px(dragFrame(f, box, "right", 30)), { left: 370, right: 400, h: 60 });
const st = { ...f, step: 0.042 };
check("высоту изменили — подобранный шаг сброшен", dragFrame(st, box, "bottom", 10).step, null);
check("подвинули и наклонили — шаг остался", [dragFrame(st, box, "top", 10).step, dragFrame(st, box, "left", 10).step], [0.042, 0.042]);
check("тонкая рамка: сдвиг высоту не меняет", dragFrame({ ...f, h: 0.005 }, box, "top", 10).h, 0.005);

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
check("записали — прочитали", readRow(JSON.stringify({ frame: st, place })), { frame: st, place });
check("пусто и битое — рамка по умолчанию", [readRow(null), readRow("{"), readRow('{"frame":{"h":5,"y":0,"tilt":0},"place":{"file":1}}')],
      Array(3).fill({ frame: null, place: null }));
const k = (key, m = {}) => ({ key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...m });
check("Windows: Ctrl+↓ и Ctrl+↑", [rowStep(k("ArrowDown", { ctrlKey: true }), false), rowStep(k("ArrowUp", { ctrlKey: true }), false)], [1, -1]);
check("Mac: ⌘+↓, а Ctrl+↓ — системе", [rowStep(k("ArrowDown", { metaKey: true }), true), rowStep(k("ArrowDown", { ctrlKey: true }), true)], [1, 0]);
check("просто стрелка, Alt и Shift — не рамка",
      [k("ArrowDown"), k("ArrowDown", { ctrlKey: true, altKey: true }), k("ArrowDown", { ctrlKey: true, shiftKey: true })].map((e) => rowStep(e, false)), [0, 0, 0]);

console.log(`\nИтог: успешно ${ok}, ошибок ${fail}`);
process.exit(fail ? 1 : 0);
