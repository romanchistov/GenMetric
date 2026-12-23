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
                        /** Масштаб с клавиатуры — вокруг строки в рамке; false — рамки нет. */
                        zoom: ((factor: number, now: boolean) => boolean) | null } = { nudge: null, saved: null, zoom: null };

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
  /** Место первой записи листа. */
  const first = useRef<RowPlace | null>(null);
  /** Какая просьба «вернуть строку» выполнена; сохранённые, пока рамки нет. */
  const applied = useRef(-1);
  const owed = useRef(0);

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
    if (!v || !o || !file) return null;
    const at = v.viewport.pointFromPixel(mid(v, o), false);
    return { file, x: at.x, y: at.y, zoom: v.viewport.getZoom(false), rot: v.viewport.getRotation() };
  };
  const report = () => {
    if (!now.current.shown || applied.current !== now.current.row.restore.n) return;
    const p = placeNow();
    if (p) now.current.onPlace(p, applied.current);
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
  };
  const saved = () => {
    const v = viewer.current, o = osd();
    if (!now.current.row.on) return;
    if (!now.current.shown) { owed.current++; return; }
    const span = v && o ? sheetSpan(v, o, false) : null;
    if (!v || !o || !span || span.height <= 0) return;
    if (first.current?.file !== now.current.loaded) { first.current = placeNow(); learn.current = LEARN_0; }
    const r = nextRow(now.current.frame, (mid(v, o).y - span.top) / span.height, learn.current);
    learn.current = r.learn;
    lift(r.by, false);
    if (r.frame !== now.current.frame) now.current.onFrame(r.frame);
    report();
  };

  // Клавиши и сохранение приходят из окна программы.
  useEffect(() => {
    if (!row.on) return;
    liveRow.saved = saved;
    liveRow.nudge = (by, instant) => {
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
    return () => { liveRow.saved = null; liveRow.nudge = null; liveRow.zoom = null; };
  });

  // Размеры — за листом: масштаб, поворот, размер блока.
  useEffect(() => {
    const v = viewer.current;
    if (!row.on || !v || !loaded) return;
    // Первая и последняя строка листа доходят до рамки: лист уходит из блока
    // дальше обычного.
    const port = v.viewport as unknown as { visibilityRatio: number };
    port.visibilityRatio = 0.1;
    const measure = () => {
      const o = osd(), span = o ? sheetSpan(v, o, true) : null, s = v.viewport.getContainerSize();
      if (!span) return;
      setBox((b) => (b && Math.abs(b.sheet - span.height) < 0.5 && b.w === s.x && b.hgt === s.y ? b : { w: s.x, hgt: s.y, sheet: span.height }));
    };
    const dragged = () => { applied.current = now.current.row.restore.n; };
    measure();
    const events = ["animation", "animation-finish", "resize", "rotate", "open"] as const;
    events.forEach((e) => v.addHandler(e as "animation", measure));
    v.addHandler("animation-finish", report);
    v.addHandler("canvas-drag", dragged);
    return () => {
      events.forEach((e) => v.removeHandler(e as "animation", measure));
      v.removeHandler("animation-finish", report);
      v.removeHandler("canvas-drag", dragged);
      port.visibilityRatio = 0.3;
    };
  }, [row.on, loaded]);

  // Вернуть строку в рамку: запуск, другая вкладка, конец правки записи.
  useEffect(() => {
    if (!shown || !loaded) return;
    const { n, place } = row.restore;
    if (applied.current !== n) {
      // Лист места ещё не открылся — ждём его.
      if (place && place.file !== loaded) return;
      applied.current = n;
      if (place) putPlace(place);
      for (; owed.current > 0; owed.current--) saved();
      report();
    } else if (keepPlace && first.current && first.current.file !== loaded) {
      putPlace(first.current);
      report();
    }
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
