/**
 * «Фокусирование» — рамка строки на скане (Олег; спеки
 * 2026-12-23-ramka-stroki-na-skane и 2026-12-25-fokusirovanie): рамка держится
 * за место на листе, а после сохранения переходит на следующую строку. Здесь —
 * только счёт, без окна: проверяется `scripts/test_scanrow.mjs`.
 *
 * Высота и шаг — в долях высоты листа (как он показан, с поворотом): от
 * масштаба и размера картинки не зависят. `y` — где середина рамки на экране
 * сейчас: её считает слой по месту на листе.
 */
export type RowFrame = {
  /** Высота рамки, доля листа. */
  h: number;
  /** Середина рамки по высоте блока, доля; бывает и за краем. */
  y: number;
  /** Наклон: на сколько правый конец ниже левого, доля ширины блока. */
  tilt: number;
  /** Шаг после сохранения, доля листа; null — на высоту рамки. */
  step: number | null;
};

/** Блок скана на экране: ширина, высота и высота листа в нём, px. */
export type RowBox = { w: number; hgt: number; sheet: number };

/** Записей метрик на развороте около четырёх, строк списка — больше тридцати. */
export function defaultFrame(list: boolean): RowFrame {
  return { h: list ? 0.03 : 0.17, y: 0.35, tilt: 0, step: null };
}

/** Тоньше рамка не бывает: её края не ухватить. */
export const MIN_PX = 14;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

export type RowPx = { left: number; right: number; h: number };

/** Верх рамки у левого и правого края блока и высота, px. */
export function framePx(f: RowFrame, b: RowBox): RowPx {
  const h = Math.max(MIN_PX, f.h * b.sheet);
  const d = clamp(f.tilt * b.w, -b.hgt / 2, b.hgt / 2);
  const mid = f.y * b.hgt;
  return { left: mid - d / 2 - h / 2, right: mid + d / 2 - h / 2, h };
}

/** Поля у края блока, чтобы границу было за что взять, px. */
const PAD = 10;
/** Рамку увели за край — где ей стоять, чтобы была видна целиком (доля
 *  блока). Не помещается — стоит, пока закрывает середину блока: иначе лист
 *  прыгал бы от малой поправки. */
export function inView(f: RowFrame, b: RowBox): number {
  const p = framePx(f, b), half = (p.h + Math.abs(p.right - p.left)) / 2 + PAD;
  return (half * 2 >= b.hgt ? clamp(f.y * b.hgt, b.hgt / 2 - half, b.hgt / 2 + half) : clamp(f.y * b.hgt, half, b.hgt - half)) / b.hgt;
}

/** Мышь внутри рамки. Рамка выше четырёх пятых блока — «внутри» нет: снаружи
 *  скан взять было бы не за что. */
export function inside(f: RowFrame, b: RowBox, x: number, y: number): boolean {
  const p = framePx(f, b);
  if (p.h > b.hgt * 0.8) return false;
  const top = p.left + (p.right - p.left) * (x / b.w);
  return y >= top && y <= top + p.h;
}

/** Из точек экрана — обратно в доли. */
export function fromPx(p: RowPx, b: RowBox, was: RowFrame): RowFrame {
  const h = b.sheet > 0 ? p.h / b.sheet : was.h;
  return { h, y: ((p.left + p.right) / 2 + p.h / 2) / b.hgt, tilt: (p.right - p.left) / b.w,
           // Высоту изменили — прежний подобранный шаг уже не про неё.
           step: Math.abs(h - was.h) > 1e-6 ? null : was.step };
}

export type RowPart = "top" | "bottom" | "left" | "right" | "all";

/** Потянули на `dy` px: верх и низ — высота, противоположная граница на
 *  месте; левый и правый конец — наклон, каждый сам; `all` — вся рамка. */
export function dragFrame(f: RowFrame, b: RowBox, part: RowPart, dy: number): RowFrame {
  const p = framePx(f, b), next = { ...p };
  const top = Math.min(p.left, p.right), low = Math.max(p.left, p.right) + p.h;
  // За край блока не тянут; что уже за краем — туда же не дальше.
  const up = Math.min(0, -top), down = Math.max(0, b.hgt - low);
  if (part === "all") {
    const d = clamp(dy, up, down);
    next.left += d; next.right += d;
  } else if (part === "top") {
    const d = Math.min(Math.max(dy, up), p.h - MIN_PX);
    next.left += d; next.right += d; next.h -= d;
  } else if (part === "bottom") {
    next.h = clamp(p.h + dy, MIN_PX, p.h + down);
  } else {
    next[part] = clamp(p[part] + dy, Math.min(0, p[part]), Math.max(b.hgt - p.h, p[part]));
  }
  const out = fromPx(next, b, f);
  // Высоту меняют только границы: у края на пределе (MIN_PX) обратный
  // пересчёт не должен её подменить.
  return part === "top" || part === "bottom" ? out : { ...out, h: f.h, step: f.step };
}

/** Подгонка шага: сколько строк прошло с прошлой поправки и где ждали лист.
 *  `last` — прошлая поправка: на сколько, за сколько строк, вошла ли в шаг. */
export type RowLearn = { n: number; expect: number | null; last?: { off: number; n: number; used: boolean } };
/** Поправки дальше друг от друга — не сигнал менять высоту. */
const NEAR_ROWS = 10;
/** Выше — запись метрики, ниже — строка списка (`defaultFrame`: 0,17 и 0,03). */
const TALL = 0.08;
export const LEARN_0: RowLearn = { n: 0, expect: null };

/**
 * Сохранили запись — на сколько поднять лист (доля его высоты). `at` — где
 * сейчас рамка на листе. Строки к низу страницы идут реже или чаще, чем
 * вверху: человек подправил лист — разница делится на пройденные строки и
 * входит в шаг. На сканах списков Романа это 3–4 поправки на страницу вместо
 * 4–11 (замер в спеке). Большой сдвиг — другая страница или строка, не поправка.
 *
 * Вторая поправка подряд в ту же сторону, даже через одну строку, меняет и
 * высоту рамки: она становится равной шагу (Олег 24.12.2026, п. 228).
 */
export function nextRow(f: RowFrame, at: number, was: RowLearn): { by: number; frame: RowFrame; learn: RowLearn } {
  const step = f.step ?? f.h;
  if (was.expect === null) return { by: step, frame: f, learn: { n: 1, expect: at + step } };
  const off = at - was.expect;
  if (Math.abs(off) > step * 0.7) return { by: step, frame: f, learn: { n: 1, expect: at + step } };
  // Не трогали лист (или чуть-чуть) — шаг прежний, счёт строк идёт.
  if (Math.abs(off) < step * 0.03) return { by: step, frame: f, learn: { ...was, n: was.n + 1, expect: at + step } };
  const near = (d: number) => Math.min(clamp(step + d, f.h * 0.75, f.h * 1.35), 1);
  const last = was.last;
  if (last && last.off * off > 0 && was.n <= NEAR_ROWS) {
    // Первая могла поправить не шаг, а то, как поставили, — из двух оценок
    // берётся меньшая. В метриках записи разной высоты — берётся половина,
    // иначе рамка скачет за каждой (ревьюер 24.12.2026); в списках строки
    // ровные, и половина прибавляла бы поправок (замер на странице списка).
    const one = off / was.n, both = last.used ? one : (last.off + off) / (last.n + was.n);
    const next = near((Math.abs(one) < Math.abs(both) ? one : both) / (f.h > TALL ? 2 : 1));
    return { by: next, frame: { ...f, h: next, step: next }, learn: { n: 1, expect: at + next, last: { off, n: was.n, used: true } } };
  }
  // Поправка на первых строках говорит о том, как поставили, а не о шаге.
  if (was.n < 3) return { by: step, frame: f, learn: { n: 1, expect: at + step, last: { off, n: was.n, used: false } } };
  const next = near(off / was.n);
  return { by: next, frame: { ...f, step: next }, learn: { n: 1, expect: at + next, last: { off, n: was.n, used: true } } };
}

/** Место строки на листе — вернуть её в рамку после правки и перезапуска.
 *  `sy` — где она стояла на экране (доля блока; у сборки 24.12 её нет),
 *  `done` — на листе уже сохраняли. */
export type RowPlace = { file: string; x: number; y: number; zoom: number; rot: number; sy?: number; done?: boolean;
  /** Сохранили запись, и рамка ушла на следующую строку, — где была эта
   *  запись. Рамку переставили — снимается: человек уже на новой строке. */
  last?: RowSpot;
  /** В рамке уже набранная запись (вернулись на законченный лист): следующее
   *  сохранение — о строке под ней. */
  ended?: boolean };
export type RowSpot = { x: number; y: number; zoom: number; rot: number; sy?: number };

/** Что помнится у дела и раздела: рамка, строка в ней, первая запись
 *  последнего начатого листа (туда рамка встаёт на новом) и строки листов. */
export type RowMemory = { frame: RowFrame | null; place: RowPlace | null; first: RowPlace | null; sheets: RowPlace[] };
/** Больше листов не помнится — забываются давние. */
export const SHEETS_MAX = 300;

/** Запомнить строку листа: последний — в конец, лишние давние — вон. */
export function keepSheet(sheets: Map<string, RowPlace>, p: RowPlace): void {
  const done = p.done || sheets.get(p.file)?.done;
  sheets.delete(p.file);
  sheets.set(p.file, done ? { ...p, done: true } : p);
  while (sheets.size > SHEETS_MAX) sheets.delete(sheets.keys().next().value!);
}

/** Сохранили запись на листе `file` — прежние листы закончены: вернутся на них
 *  — в рамке последняя набранная запись, а не пустое место под ней (Нинель
 *  28.12.2026, п. 244). Пока на новом не сохранили, прежний ждёт следующую. */
export function closeSheets(sheets: Map<string, RowPlace>, file: string): void {
  for (const [k, { last, ...p }] of sheets) if (last && k !== file) sheets.set(k, { ...p, ...last, ended: true });
}

/** Какую строку показать на листе: свою, а на новом — где была первая запись
 *  прошлого, в масштабе, с которого ушли (`view`). Ничего не известно — null:
 *  рамка остаётся на экране, где была. */
export function placeFor(file: string, place: RowPlace | null, sheets: Map<string, RowPlace>, first: RowPlace | null,
                         view: { zoom: number; rot: number } | null = null): RowPlace | null {
  if (place?.file === file) return place;
  return sheets.get(file) ?? (first ? { ...first, zoom: view?.zoom ?? first.zoom, rot: view?.rot ?? first.rot, file, done: undefined, last: undefined, ended: undefined } : null);
}

/** Настройка дела — из строки; чужое и битое не берётся. */
export function readRow(text: string | null | undefined): RowMemory {
  try {
    const v = JSON.parse(text || "{}") as { frame?: RowFrame; place?: RowPlace; first?: RowPlace; sheets?: RowPlace[] };
    const num = (...n: unknown[]) => n.every((x) => typeof x === "number" && Number.isFinite(x));
    const f = v.frame;
    const spot = (p: RowSpot) => num(p.x, p.y, p.zoom, p.rot) && p.zoom > 0 && (p.sy === undefined || num(p.sy));
    const good = (p?: RowPlace | null): p is RowPlace =>
      !!p && typeof p.file === "string" && spot(p) && (p.last === undefined || (!!p.last && spot(p.last)));
    return {
      frame: f && num(f.h, f.y, f.tilt) && f.h > 0 && f.h <= 1
        ? { h: f.h, y: clamp(f.y, 0, 1), tilt: clamp(f.tilt, -1, 1), step: num(f.step) && f.step! > 0 && f.step! <= 1 ? f.step : null } : null,
      place: good(v.place) ? v.place : null,
      first: good(v.first) ? v.first : null,
      sheets: Array.isArray(v.sheets) ? v.sheets.filter(good) : [],
    };
  } catch { return { frame: null, place: null, first: null, sheets: [] }; }
}
