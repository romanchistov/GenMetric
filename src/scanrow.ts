/**
 * Рамка строки на скане (спека 2026-12-23-ramka-stroki-na-skane, Олег):
 * рамка стоит на экране, лист едет под ней. Здесь — только счёт, без окна:
 * проверяется `scripts/test_scanrow.mjs`.
 *
 * Высота и шаг — в долях высоты листа (как он показан, с поворотом): от
 * масштаба и размера картинки не зависят. Место рамки — в долях высоты блока
 * скана: она стоит на экране, а не на листе.
 */
export type RowFrame = {
  /** Высота рамки, доля листа. */
  h: number;
  /** Середина рамки по высоте блока, доля. */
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

/** Верх рамки у левого и правого края блока и высота, px. Рамка держится в
 *  блоке целиком; не помещается (сильно увеличили) — видна её середина. */
export function framePx(f: RowFrame, b: RowBox): RowPx {
  const h = Math.max(MIN_PX, f.h * b.sheet);
  const d = clamp(f.tilt * b.w, -b.hgt / 2, b.hgt / 2);
  const half = (h + Math.abs(d)) / 2;
  const mid = half * 2 >= b.hgt ? b.hgt / 2 : clamp(f.y * b.hgt, half, b.hgt - half);
  return { left: mid - d / 2 - h / 2, right: mid + d / 2 - h / 2, h };
}

/** Из точек экрана — обратно в доли. */
export function fromPx(p: RowPx, b: RowBox, was: RowFrame): RowFrame {
  const h = b.sheet > 0 ? p.h / b.sheet : was.h;
  return { h, y: ((p.left + p.right) / 2 + p.h / 2) / b.hgt, tilt: (p.right - p.left) / b.w,
           // Высоту изменили — прежний подобранный шаг уже не про неё.
           step: Math.abs(h - was.h) > 1e-6 ? null : was.step };
}

export type RowPart = "top" | "bottom" | "left" | "right";

/** Потянули за край рамки на `dy` px: верх — вся рамка, низ — высота,
 *  левый и правый конец — каждый сам. */
export function dragFrame(f: RowFrame, b: RowBox, part: RowPart, dy: number): RowFrame {
  const p = framePx(f, b);
  const next = { ...p };
  if (part === "top") {
    const lo = -Math.min(p.left, p.right), hi = b.hgt - p.h - Math.max(p.left, p.right);
    const d = clamp(dy, lo, hi);
    next.left += d; next.right += d;
  } else if (part === "bottom") {
    next.h = clamp(p.h + dy, MIN_PX, b.hgt - Math.max(p.left, p.right));
  } else {
    next[part] = clamp(p[part] + dy, 0, b.hgt - p.h);
  }
  const out = fromPx(next, b, f);
  // Высоту меняет только нижний край: у края на пределе (MIN_PX) обратный
  // пересчёт не должен её подменить.
  return part === "bottom" ? out : { ...out, h: f.h, step: f.step };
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

/** Место строки на листе — вернуть её в рамку после правки и перезапуска. */
export type RowPlace = { file: string; x: number; y: number; zoom: number; rot: number };

/** Настройка дела — из строки; чужое и битое не берётся. */
export function readRow(text: string | null | undefined): { frame: RowFrame | null; place: RowPlace | null } {
  try {
    const v = JSON.parse(text || "{}") as { frame?: RowFrame; place?: RowPlace };
    const num = (...n: unknown[]) => n.every((x) => typeof x === "number" && Number.isFinite(x));
    const f = v.frame, p = v.place;
    return {
      frame: f && num(f.h, f.y, f.tilt) && f.h > 0 && f.h <= 1
        ? { h: f.h, y: clamp(f.y, 0, 1), tilt: clamp(f.tilt, -1, 1), step: num(f.step) && f.step! > 0 && f.step! <= 1 ? f.step : null } : null,
      place: p && typeof p.file === "string" && num(p.x, p.y, p.zoom, p.rot) && p.zoom > 0 ? p : null,
    };
  } catch { return { frame: null, place: null }; }
}
