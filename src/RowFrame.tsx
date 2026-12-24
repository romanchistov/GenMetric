import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { ScanRow } from "./scanlink";
import { LEARN_0, dragFrame, framePx, nextRow, type RowBox, type RowFrame, type RowPart, type RowPlace } from "./scanrow";

/**
 * Рамка строки на скане (спека 2026-12-23-ramka-stroki-na-skane; Олег
 * 16.12.2026): стоит на экране, лист едет под ней. Слой лежит поверх
 * просмотрщика и пропускает мышь, кроме краёв рамки.
 */

type Viewer = import("openseadragon").Viewer;
type Osd = typeof import("openseadragon");

/** Рамка открытого блока — для клавиш и сохранения записи (слушает всё окно). */
export const liveRow: { nudge: ((by: number, now: boolean) => void) | null; saved: (() => void) | null;
                        /** Рамка на экране: лист открыт. */
                        ready: (() => boolean) | null;
                        /** Масштаб с клавиатуры — вокруг строки в рамке; false — рамки нет. */
                        zoom: ((factor: number, now: boolean) => boolean) | null } = { nudge: null, saved: null, ready: null, zoom: null };

/** Верх листа и его высота в блоке, px — с поворотом. `current` — как на
 *  экране сейчас, иначе — куда лист едет. */
function sheetSpan(v: Viewer, osd: Osd, current: boolean): { top: number; height: number } | null {
  const item = v.world.getItemAt(0);
  if (!item) return null;
  const b = item.getBounds(true);
  const ys = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]
    .map(([x, y]) => v.viewport.pixelFromPoint(new osd.Point(x, y), current).y);
  const top = Math.min(...ys);
  return { top, height: Math.max(...ys) - top };
}

export function RowOverlay({ viewer, osd, row, loaded, keepPlace, onFrame, onPlace }: {
  viewer: MutableRefObject<Viewer | null>; osd: () => Osd | null; row: ScanRow; loaded: string | null;
  /** «То же место»: следующий лист — на месте первой записи прошлого. */
  keepPlace: boolean;
  onFrame: (f: RowFrame) => void; onPlace: (p: RowPlace, n: number) => void;
}) {
  const [box, setBox] = useState<RowBox | null>(null);
  const [draft, setDraft] = useState<RowFrame | null>(null);
  const frame = draft ?? row.frame;
  const shown = row.on && !row.hidden && loaded !== null;
  const now = useRef({ frame, shown, loaded, row, onPlace, onFrame });
  now.current = { frame, shown, loaded, row, onPlace, onFrame };
  const learn = useRef(LEARN_0);
  /** Место первой записи листа — для следующего («то же место»). */
  const first = useRef<{ slot: string; place: RowPlace } | null>(null);
  /** Листы, где в этом сеансе набирали, и строка, на которой с них ушли:
   *  заглянули на следующий и вернулись — строка та же. */
  const worked = useRef(new Map<string, RowPlace>());
  /** Какая страница просмотрщика — `loaded`: новая открывается раньше, чем
   *  об этом узнаёт блок. */
  const page = useRef(-1);
  /** Последнее известное место: блок сменил размер — вернуть его. */
  const held = useRef<RowPlace | null>(null);
  /** Какая просьба «вернуть строку» выполнена. */
  const applied = useRef(-1);
  /** Сохранили или нажали Ctrl+стрелку, пока лист ещё открывается, — сдвиги
   *  ждут его (п. 222); ушли на другой лист — ни к чему. */
  const late = useRef({ page: -1, saved: 0, by: 0 });
  /** Лист ещё открывается — отложить; false — уже открыт. */
  const postpone = (saved: number, by: number): boolean => {
    const v = viewer.current, { row, loaded } = now.current;
    if (!v || !row.on || row.hidden || (loaded !== null && v.currentPage() === page.current)) return false;
    if (late.current.page !== v.currentPage()) late.current = { page: v.currentPage(), saved: 0, by: 0 };
    late.current.saved += saved;
    late.current.by += by;
    return true;
  };

  // Отпустили край — новая рамка пришла из окна программы: черновик не нужен.
  useEffect(() => { setDraft(null); }, [row.frame]);

  /** Точка блока в середине рамки. */
  const mid = (v: Viewer, o: Osd) => {
    const s = v.viewport.getContainerSize(), span = sheetSpan(v, o, false);
    const p = framePx(now.current.frame, { w: s.x, hgt: s.y, sheet: span?.height ?? s.y });
    return new o.Point(s.x / 2, (p.left + p.right) / 2 + p.h / 2);
  };
  const placeNow = (): RowPlace | null => {
    const v = viewer.current, o = osd(), file = now.current.loaded;
    if (!v || !o || !file || v.currentPage() !== page.current) return null;
    const at = v.viewport.pointFromPixel(mid(v, o), false);
    return { file, x: at.x, y: at.y, zoom: v.viewport.getZoom(false), rot: v.viewport.getRotation() };
  };
  const report = () => {
    if (!now.current.shown || applied.current !== now.current.row.restore.n) return;
    const p = placeNow();
    if (!p) return;
    held.current = p;
    const key = `${now.current.row.slot}|${p.file}`;
    if (worked.current.has(key)) worked.current.set(key, p);
    now.current.onPlace(p, applied.current);
  };
  const putPlace = (p: RowPlace) => {
    const v = viewer.current, o = osd();
    if (!v || !o) return;
    v.viewport.setRotation(p.rot, true);
    v.viewport.zoomTo(p.zoom, undefined, true);
    const at = v.viewport.pixelFromPoint(new o.Point(p.x, p.y), true), to = mid(v, o);
    v.viewport.panBy(v.viewport.deltaPointsFromPixels(new o.Point(at.x - to.x, at.y - to.y)), true);
    learn.current = LEARN_0;
  };
  /** Поднять лист на `by` его высоты. */
  const lift = (by: number, instant: boolean) => {
    const v = viewer.current, o = osd(), span = v && o ? sheetSpan(v, o, false) : null;
    if (!v || !o || !span) return;
    v.viewport.panBy(v.viewport.deltaPointsFromPixels(new o.Point(0, by * span.height)), instant);
    // Лист не уезжает из блока целиком: удержание клавиши, лишние записи.
    v.viewport.applyConstraints(instant);
  };
  const saved = () => {
    if (postpone(1, 0)) return;
    const v = viewer.current, o = osd();
    if (!now.current.shown) return;
    const span = v && o ? sheetSpan(v, o, false) : null;
    if (!v || !o || !span || span.height <= 0) return;
    const slot = now.current.row.slot, was = placeNow();
    if (!was) return;
    // Листа из памяти может не быть (папку выбрали заново) — место теперь здесь.
    applied.current = now.current.row.restore.n;
    if (first.current?.slot !== slot || first.current.place.file !== was.file) { first.current = { slot, place: was }; learn.current = LEARN_0; }
    worked.current.set(`${slot}|${was.file}`, was);
    const from = mid(v, o).y, r = nextRow(now.current.frame, (from - span.top) / span.height, learn.current);
    if (r.frame !== now.current.frame) { now.current.frame = r.frame; now.current.onFrame(r.frame); }
    // Рамка у края блока, меняя высоту, сдвигает и свою середину.
    lift(r.by - (mid(v, o).y - from) / span.height, false);
    // Лист мог упереться в предел — это не поправка шага.
    const end = sheetSpan(v, o, false) ?? span;
    learn.current = { ...r.learn, expect: (mid(v, o).y - end.top) / end.height };
    report();
  };

  // Клавиши и сохранение приходят из окна программы.
  useEffect(() => {
    if (!row.on) return;
    liveRow.saved = saved;
    liveRow.ready = () => now.current.shown;
    liveRow.nudge = (by, instant) => {
      if (postpone(0, by)) return;
      if (!now.current.shown) return;
      applied.current = now.current.row.restore.n;
      lift(by * now.current.frame.h, instant);
      report();
    };
    liveRow.zoom = (factor, instant) => {
      const v = viewer.current, o = osd();
      if (!now.current.shown || !v || !o) return false;
      v.viewport.zoomBy(factor, v.viewport.pointFromPixel(mid(v, o), false), instant);
      return true;
    };
    return () => { liveRow.saved = null; liveRow.nudge = null; liveRow.ready = null; liveRow.zoom = null; };
  });

  // Размеры — за листом: масштаб, поворот, размер блока.
  useEffect(() => {
    const v = viewer.current;
    if (!row.on || !v || !loaded) return;
    page.current = v.currentPage();
    // Первая и последняя строка листа доходят до рамки: лист уходит из блока
    // дальше обычного.
    const port = v.viewport as unknown as { visibilityRatio: number };
    port.visibilityRatio = 0.1;
    const measure = () => {
      const o = osd(), span = o ? sheetSpan(v, o, true) : null, s = v.viewport.getContainerSize();
      if (!span) return;
      setBox((b) => (b && Math.abs(b.sheet - span.height) < 0.5 && b.w === s.x && b.hgt === s.y ? b : { w: s.x, hgt: s.y, sheet: span.height }));
    };
    // Блок сменил размер (кнопка «вернуться к набору», граница формы):
    // просмотрщик сам увеличивает лист по диагонали блока, и каждый просмотр
    // по ссылке «скан» прибавлял 1,4 % (ревьюер 23.12.2026). Он делает это
    // сразу после события — возвращаем строку и масштаб следом.
    const resized = () => queueMicrotask(() => {
      const p = held.current, l = learn.current;
      if (!viewer.current || !now.current.shown || applied.current !== now.current.row.restore.n) return;
      if (!p || p.file !== now.current.loaded || v.currentPage() !== page.current) return;
      putPlace(p);
      learn.current = l;
      measure();
    });
    v.addHandler("resize", resized);
    const dragged = () => { applied.current = now.current.row.restore.n; };
    measure();
    const events = ["animation", "animation-finish", "resize", "rotate", "open"] as const;
    events.forEach((e) => v.addHandler(e as "animation", measure));
    v.addHandler("animation-finish", report);
    // Колесо и двойной щелчок уводят строку из рамки — это не поправка шага.
    const zoomed = () => { learn.current = LEARN_0; };
    v.addHandler("canvas-drag", dragged);
    v.addHandler("canvas-scroll", zoomed);
    v.addHandler("canvas-double-click", zoomed);
    return () => {
      events.forEach((e) => v.removeHandler(e as "animation", measure));
      v.removeHandler("animation-finish", report);
      v.removeHandler("resize", resized);
      v.removeHandler("canvas-drag", dragged);
      v.removeHandler("canvas-scroll", zoomed);
      v.removeHandler("canvas-double-click", zoomed);
      port.visibilityRatio = 0.3;
    };
  }, [row.on, loaded]);

  // Вернуть строку в рамку: запуск, другая вкладка, конец правки записи.
  useEffect(() => {
    if (!shown || !loaded) return;
    /** Отложенное, пока лист открывался, — после возврата строки. */
    const catchUp = () => {
      const l = late.current, v = viewer.current;
      if (!v || v.currentPage() !== page.current) return;
      late.current = { page: -1, saved: 0, by: 0 };
      if (l.page !== page.current) return;
      for (let i = 0; i < l.saved; i++) saved();
      // Не мгновенно: мгновенный сдвиг считается от места, где лист сейчас, и
      // съел бы предыдущий, ещё едущий.
      if (l.by) liveRow.nudge?.(l.by, false);
    };
    const { n, place, owed } = row.restore;
    if (applied.current !== n) {
      // Лист места ещё не открылся — ждём его.
      if (place && place.file !== loaded) { catchUp(); return; }
      applied.current = n;
      if (place) putPlace(place);
      for (let i = 0; i < owed; i++) saved();
      report();
      catchUp();
      return;
    }
    const back = worked.current.get(`${row.slot}|${loaded}`);
    const next = keepPlace && first.current?.slot === row.slot && first.current.place.file !== loaded ? first.current.place : null;
    if (back ?? next) { putPlace((back ?? next)!); report(); }
    catchUp();
  }, [shown, loaded, row.restore.n]);

  if (!shown || !box || box.hgt <= 0) return null;
  const p = framePx(frame, box), w = box.w;
  const line = (dy: number) => ({ x1: 0, y1: p.left + dy, x2: w, y2: p.right + dy });
  function grab(part: RowPart) {
    return (e: React.PointerEvent<SVGElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const el = e.currentTarget, from = e.clientY, was = now.current.frame, b = box!;
      el.setPointerCapture(e.pointerId);
      const at = (ev: PointerEvent) => dragFrame(was, b, part, ev.clientY - from);
      const move = (ev: PointerEvent) => setDraft(at(ev));
      const up = (ev: PointerEvent) => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
        const next = at(ev);
        setDraft(next);
        now.current.frame = next;
        // Рамку переставили — ждать от листа прежнего места нельзя.
        learn.current = LEARN_0;
        now.current.onFrame(next);
        report();
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    };
  }
  const grip = (x: number, top: number) => ({ x, y: top + p.h / 2 - 11, width: 9, height: 22, rx: 3 });
  return (
    <svg className="rowframe" data-row-frame={`${frame.h.toFixed(4)} ${frame.y.toFixed(4)} ${frame.tilt.toFixed(4)}`} width={w} height={box.hgt} aria-hidden>
      <path className="rowdim" fillRule="evenodd"
            d={`M0 0H${w}V${box.hgt}H0Z M0 ${p.left}L${w} ${p.right}V${p.right + p.h}L0 ${p.left + p.h}Z`} />
      <line className="rowedge" {...line(0)} /><line className="rowedge" {...line(p.h)} />
      <line className="rowgrab" data-row-part="top" {...line(-3)} onPointerDown={grab("top")}><title>Подвинуть рамку</title></line>
      <line className="rowgrab" data-row-part="bottom" {...line(p.h + 3)} onPointerDown={grab("bottom")}><title>Высота рамки</title></line>
      <rect className="rowgrip" data-row-part="left" {...grip(1, p.left)} onPointerDown={grab("left")}><title>Наклон: левый конец</title></rect>
      <rect className="rowgrip" data-row-part="right" {...grip(w - 10, p.right)} onPointerDown={grab("right")}><title>Наклон: правый конец</title></rect>
    </svg>
  );
}
