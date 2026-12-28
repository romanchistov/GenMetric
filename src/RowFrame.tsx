import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { ScanRow } from "./scanlink";
import { LEARN_0, dragFrame, framePx, inView, inside, nextRow, type RowBox, type RowFrame, type RowPart, type RowPlace, type RowSpot } from "./scanrow";

/**
 * «Фокусирование» — рамка строки на скане (Олег 16.12.2026, Роман 25.12.2026;
 * спека 2026-12-25-fokusirovanie). Рамка держится за место на листе: масштаб и
 * сдвиг скана её не сбивают. После сохранения она переходит на следующую
 * строку, а лист сдвигается на столько же — на экране рамка стоит.
 *
 * Слой лежит поверх просмотрщика и пропускает мышь, кроме краёв. Мышь внутри
 * рамки перехватывается у самого просмотрщика (`canvas-drag`): колесо и щипок
 * остаются ему.
 */

/** Ручки наклона — не у самого края: на Mac полоса прокрутки окна ложится
 *  поверх скана и закрывала правую (Нинель 28.12.2026, п. 247). */
const GRIP_IN = 18;

type Viewer = import("openseadragon").Viewer;
type Osd = typeof import("openseadragon");
type DragEvent = { position: { x: number; y: number }; preventDefaultAction?: boolean };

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

export function RowOverlay({ viewer, osd, row, loaded, onFrame, onPlace }: {
  viewer: MutableRefObject<Viewer | null>; osd: () => Osd | null; row: ScanRow; loaded: string | null;
  onFrame: (f: RowFrame) => void; onPlace: (slot: string, p: RowPlace, n: number, touched: boolean, before?: RowPlace) => void;
}) {
  /** Блок, лист и середина рамки в нём — как на экране сейчас. `of` — чьи:
   *  на новом листе рамка бывает ровно там же, а показать её надо заново. */
  const [box, setBox] = useState<(RowBox & { mid: number; of: string }) | null>(null);
  const of = `${row.slot}|${loaded}`;
  const [draft, setDraft] = useState<RowFrame | null>(null);
  const frame = draft ?? row.frame;
  const shown = row.on && !row.hidden && loaded !== null;
  const now = useRef({ frame, shown, loaded, row, onPlace, onFrame });
  now.current = { frame, shown, loaded, row, onPlace, onFrame };
  const learn = useRef(LEARN_0);
  /** За какую точку листа держится рамка: её середина проходит через неё. */
  const anchor = useRef<{ slot: string; file: string; x: number; y: number } | null>(null);
  /** Рамку на этом листе ставили: человек или сохранение. */
  const touched = useRef(false);
  /** Где рамка стояла на экране — для листа, о котором ничего не известно. */
  const lastY = useRef<number | null>(null);
  /** Какая страница просмотрщика — `loaded`: новая открывается раньше, чем
   *  об этом узнаёт блок. */
  const page = useRef(-1);
  /** Последнее известное место: блок сменил размер — вернуть его. */
  const held = useRef<RowPlace | null>(null);
  /** Где только что сохранённая запись; рамку переставили — null (п. 244).
   *  Высота и наклон — не перестановка (проверяющий 28.12.2026). */
  const lastRow = useRef<RowSpot | null>(null);
  /** В рамке уже набранная запись: сначала шаг к той, что сохранили сейчас. */
  const ended = useRef(false);
  const moved = () => { lastRow.current = null; ended.current = false; };
  /** Какая просьба «вернуть строку» выполнена. */
  const applied = useRef(-1);
  /** Сохранили или нажали Ctrl+стрелку, пока лист ещё открывается, — сдвиги
   *  ждут его (п. 222); ушли на другой лист — ни к чему. */
  const late = useRef({ slot: "", page: -1, saved: 0, by: 0 });

  /** Лист, на который рамка встала последним; выключили — забыт. */
  const stood = useRef<string | null>(null);
  /** Просмотрщик открыл лист. Перелистнули вперёд и сразу назад — `loaded`
   *  прежний, а листа в просмотрщике какое-то время нет. */
  const [opened, setOpened] = useState(0);

  /** Рамка стоит на открытом листе своего дела. */
  const placed = (): boolean => {
    const v = viewer.current, a = anchor.current, { row, loaded, shown } = now.current;
    return shown && !!v && !!a && a.file === loaded && a.slot === row.slot && v.currentPage() === page.current
      && !!v.world.getItemAt(0);
  };
  /** Рамка ещё не встала на лист — отложить; false — стоит (или её нет). */
  const postpone = (saved: number, by: number): boolean => {
    const v = viewer.current, { row } = now.current;
    if (!v || !row.on || row.hidden || placed()) return false;
    const at = v.currentPage();
    if (late.current.page !== at || late.current.slot !== row.slot) late.current = { slot: row.slot, page: at, saved: 0, by: 0 };
    late.current.saved += saved;
    late.current.by += by;
    return true;
  };

  // Отпустили край — новая рамка пришла из окна программы: черновик не нужен.
  useEffect(() => { setDraft(null); }, [row.frame]);

  /** Середина рамки в блоке, px: она идёт вдоль наклонной строки, поэтому
   *  сдвиг листа вбок середину поднимает или опускает. */
  const midY = (v: Viewer, o: Osd, current: boolean): number => {
    const s = v.viewport.getContainerSize(), a = anchor.current!;
    const p = v.viewport.pixelFromPoint(new o.Point(a.x, a.y), current);
    return p.y + now.current.frame.tilt * (s.x / 2 - p.x);
  };
  const boxNow = (v: Viewer, o: Osd, current: boolean): RowBox | null => {
    const span = sheetSpan(v, o, current), s = v.viewport.getContainerSize();
    return span && s.x > 0 && s.y > 0 ? { w: s.x, hgt: s.y, sheet: span.height } : null;
  };
  /** Рамка, как она на экране: `y` — по месту на листе. */
  const frameAt = (b: RowBox, mid: number): RowFrame => ({ ...now.current.frame, y: mid / b.hgt });
  /** Поставить середину рамки на высоту `y` блока; лист стоит. */
  const holdAt = (v: Viewer, o: Osd, y: number, current: boolean) => {
    const s = v.viewport.getContainerSize(), p = v.viewport.pointFromPixel(new o.Point(s.x / 2, y), current);
    anchor.current = { slot: now.current.row.slot, file: now.current.loaded!, x: p.x, y: p.y };
  };
  const measure = () => {
    const v = viewer.current, o = osd();
    if (!v || !o || !placed()) return;
    const b = boxNow(v, o, true);
    if (!b) return;
    const mid = midY(v, o, true), of = `${now.current.row.slot}|${now.current.loaded}`;
    setBox((was) => (was && was.of === of && Math.abs(was.sheet - b.sheet) < 0.05 && Math.abs(was.mid - mid) < 0.05 && was.w === b.w && was.hgt === b.hgt ? was : { ...b, mid, of }));
  };
  const placeNow = (): RowPlace | null => {
    const v = viewer.current, o = osd();
    if (!v || !o || !placed()) return null;
    const s = v.viewport.getContainerSize(), mid = midY(v, o, false);
    const at = v.viewport.pointFromPixel(new o.Point(s.x / 2, mid), false);
    return { file: now.current.loaded!, x: at.x, y: at.y, zoom: v.viewport.getZoom(false), rot: v.viewport.getRotation(), sy: mid / s.y };
  };
  const report = (before?: RowPlace) => {
    const at = placeNow();
    if (!at) return;
    const p: RowPlace = { ...at, ...(lastRow.current && { last: lastRow.current }), ...(ended.current && { ended: true }) };
    held.current = at;
    lastY.current = at.sy!;
    now.current.onPlace(now.current.row.slot, p, applied.current, touched.current, before);
  };
  /** Сдвинуть лист на `dx`, `dy` px от места, куда он едет. Не `panBy`:
   *  мгновенный тот считает от места на экране и съел бы недоеханное. */
  const shift = (v: Viewer, o: Osd, dx: number, dy: number, instant: boolean) =>
    v.viewport.panTo(v.viewport.getCenter(false).plus(v.viewport.deltaPointsFromPixels(new o.Point(dx, dy), false)), instant);
  /** `exact` — на экране там же, даже если рамку увели за край. */
  const putPlace = (p: RowPlace, exact = false) => {
    const v = viewer.current, o = osd();
    if (!v || !o) return;
    v.viewport.setRotation(p.rot, true);
    v.viewport.zoomTo(p.zoom, undefined, true);
    const b = boxNow(v, o, false);
    if (!b) return;
    const f = frameAt(b, (p.sy ?? now.current.frame.y) * b.hgt), y = (exact ? f.y : inView(f, b)) * b.hgt;
    const at = v.viewport.pixelFromPoint(new o.Point(p.x, p.y), false);
    shift(v, o, at.x - b.w / 2, at.y - y, true);
    anchor.current = { slot: now.current.row.slot, file: now.current.loaded!, x: p.x, y: p.y };
  };
  /** Рамку — ниже на `by` высоты листа, лист — вверх на столько же; увели её
   *  за край — лист подъезжает так, чтобы она была видна. */
  const moveRow = (by: number, instant: boolean) => {
    const v = viewer.current, o = osd();
    if (!v || !o || !placed()) return;
    const span = sheetSpan(v, o, false), b = boxNow(v, o, false);
    if (!span || !b || span.height <= 0) return;
    const mid = midY(v, o, false);
    // Ниже последней и выше первой строки листа рамка не уходит.
    const to = span.top + Math.min(Math.max((mid - span.top) / span.height + by, 0), 1) * span.height;
    holdAt(v, o, to, false);
    shift(v, o, 0, to - inView(frameAt(b, mid), b) * b.hgt, instant);
    touched.current = true;
    measure();
  };
  const saved = () => {
    if (postpone(1, 0)) return;
    if (ended.current) moveRow(now.current.frame.step ?? now.current.frame.h, true);
    ended.current = false;
    const v = viewer.current, o = osd(), was = placeNow();
    if (!v || !o || !was) return;
    const at = () => { const s = sheetSpan(v, o, false)!; return (midY(v, o, false) - s.top) / s.height; };
    const r = nextRow(now.current.frame, at(), learn.current);
    if (r.frame !== now.current.frame) { now.current.frame = r.frame; setDraft(r.frame); now.current.onFrame(r.frame); }
    moveRow(r.by, false);
    // Лист мог кончиться — это не поправка шага.
    learn.current = { ...r.learn, expect: at() };
    const { file: _, ...spot } = was;
    lastRow.current = spot;
    report(was);
  };

  // Клавиши и сохранение приходят из окна программы.
  useEffect(() => {
    if (!row.on) return;
    liveRow.saved = saved;
    liveRow.ready = () => now.current.shown;
    liveRow.nudge = (by, instant) => {
      if (postpone(0, by)) return;
      moveRow(by * now.current.frame.h, instant);
      moved();
      report();
    };
    liveRow.zoom = (factor, instant) => {
      const v = viewer.current, o = osd();
      if (!v || !o || !placed()) return false;
      const s = v.viewport.getContainerSize(), y = midY(v, o, false);
      // Рамку увели за край — крупнее вокруг середины блока, как без неё.
      if (y < 0 || y > s.y) return false;
      v.viewport.zoomBy(factor, v.viewport.pointFromPixel(new o.Point(s.x / 2, y), false), instant);
      return true;
    };
    return () => { liveRow.saved = null; liveRow.nudge = null; liveRow.ready = null; liveRow.zoom = null; };
  });

  // Рамка — за листом: сдвиг, масштаб, поворот, размер блока; мышь внутри неё.
  useEffect(() => {
    const v = viewer.current;
    if (!row.on || !v || !loaded) return;
    page.current = v.currentPage();
    // Первая и последняя строка листа доходят до рамки: лист уходит из блока
    // дальше обычного.
    const port = v.viewport as unknown as { visibilityRatio: number };
    port.visibilityRatio = 0.1;
    // Блок сменил размер (кнопка «вернуться к набору», граница формы):
    // просмотрщик сам увеличивает лист по диагонали блока, и каждый просмотр
    // по ссылке «скан» прибавлял 1,4 % (ревьюер 23.12.2026). Он делает это
    // сразу после события — возвращаем строку и масштаб следом.
    const resized = () => queueMicrotask(() => {
      const p = held.current;
      if (!viewer.current || !p || !placed() || p.file !== now.current.loaded) return;
      putPlace(p, true);
      measure();
    });
    v.addHandler("resize", resized);
    const events = ["animation", "animation-finish", "rotate", "open"] as const;
    events.forEach((e) => v.addHandler(e as "animation", measure));
    const arrived = () => setOpened((n) => n + 1);
    v.addHandler("open", arrived);
    const settled = () => report();
    v.addHandler("animation-finish", settled);

    const el = v.element as HTMLElement;
    /** Нажали внутри рамки: откуда и куда повели — вниз (рамку) или вбок (лист). */
    let grab: { x: number; y: number; way: "" | "row" | "sheet"; from: RowFrame; box: RowBox; last: number } | null = null;
    const hit = (x: number, y: number): { from: RowFrame; box: RowBox } | null => {
      const o = osd();
      if (!o || !placed()) return null;
      const b = boxNow(v, o, true);
      if (!b) return null;
      const f = frameAt(b, midY(v, o, true));
      return inside(f, b, x, y) ? { from: f, box: b } : null;
    };
    const press = (e: DragEvent) => {
      const h = hit(e.position.x, e.position.y);
      grab = h && { x: e.position.x, y: e.position.y, way: "", last: e.position.x, ...h };
      if (!grab) el.dataset.rowAt = "hold";
    };
    const drag = (e: DragEvent) => {
      if (!grab) return;
      e.preventDefaultAction = true;
      const o = osd(), dx = e.position.x - grab.x, dy = e.position.y - grab.y;
      if (!o || !placed()) return;
      if (!grab.way) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 4) return;
        grab.way = Math.abs(dx) > Math.abs(dy) ? "sheet" : "row";
      }
      if (grab.way === "row") {
        // Середина рамки не сходит с листа — как и у клавиш.
        const span = sheetSpan(v, o, true), y = dragFrame(grab.from, grab.box, "all", dy).y * grab.box.hgt;
        holdAt(v, o, span ? Math.min(Math.max(y, span.top), span.top + span.height) : y, true);
        touched.current = true;
        moved();
        measure();
      } else {
        shift(v, o, grab.last - e.position.x, 0, true);
        grab.last = e.position.x;
      }
    };
    const dropped = (e: DragEvent) => {
      if (!grab) return;
      e.preventDefaultAction = true;
      if (grab.way === "sheet") v.viewport.applyConstraints(false);
      if (grab.way) report();
      grab = null;
    };
    // Отпускание просмотрщик сообщает раньше конца протяжки — `grab` ещё нужен.
    const released = () => { delete el.dataset.rowAt; };
    v.addHandler("canvas-press", press as never);
    v.addHandler("canvas-drag", drag as never);
    v.addHandler("canvas-drag-end", dropped as never);
    v.addHandler("canvas-release", released);
    /** Указатель: внутри — рамка, снаружи — скан. */
    const over = (e: PointerEvent) => {
      if (e.buttons !== 0) return;
      const r = el.getBoundingClientRect();
      if (placed()) el.dataset.rowAt = hit(e.clientX - r.left, e.clientY - r.top) ? "in" : "out";
      else delete el.dataset.rowAt;
    };
    el.addEventListener("pointermove", over);
    return () => {
      v.removeHandler("resize", resized);
      events.forEach((e) => v.removeHandler(e as "animation", measure));
      v.removeHandler("open", arrived);
      v.removeHandler("animation-finish", settled);
      v.removeHandler("canvas-press", press as never);
      v.removeHandler("canvas-drag", drag as never);
      v.removeHandler("canvas-drag-end", dropped as never);
      v.removeHandler("canvas-release", released);
      el.removeEventListener("pointermove", over);
      delete el.dataset.rowAt;
      port.visibilityRatio = 0.3;
    };
  }, [row.on, loaded]);

  // Встать на строку: запуск, другой лист или вкладка, конец правки записи.
  useEffect(() => {
    if (!row.on) stood.current = null;
    if (!shown || !loaded) return;
    const { n, file, place, owed } = row.restore, v = viewer.current, o = osd();
    // Просьба — о листе, который ещё открывается.
    if (!v || !o || file !== loaded || v.currentPage() !== page.current || !v.world.getItemAt(0)) return;
    if (applied.current === n) {
      // Тот же лист открылся заново — вид вернуть.
      if (held.current?.file === loaded && placed()) { putPlace(held.current, true); measure(); }
    } else {
      applied.current = n;
      learn.current = LEARN_0;
      touched.current = false;
      lastRow.current = place?.last ?? null;
      ended.current = !!place?.ended;
      const b = boxNow(v, o, false), span = sheetSpan(v, o, false);
      if (place) putPlace(place);
      else if (b && span) {
        // Новый лист ниже блока: с верха его не открыть, но увести за край,
        // куда увели прежний, нельзя.
        if (stood.current !== null && stood.current !== loaded && span.height <= b.hgt) {
          shift(v, o, 0, span.top - Math.min(Math.max(span.top, 0), b.hgt - span.height), true);
        }
        holdAt(v, o, inView({ ...now.current.frame, y: lastY.current ?? now.current.frame.y }, b) * b.hgt, false);
      }
      stood.current = loaded;
      for (let i = 0; i < owed; i++) saved();
      report();
      measure();
    }
    // Отложенное, пока лист открывался, — после возврата строки.
    const l = late.current;
    late.current = { slot: "", page: -1, saved: 0, by: 0 };
    if (l.page !== page.current || l.slot !== row.slot) return;
    for (let i = 0; i < l.saved; i++) saved();
    if (l.by) liveRow.nudge?.(l.by, false);
  }, [row.on, shown, loaded, opened, row.slot, row.restore.n]);

  if (!shown || !box || box.of !== of) return null;
  const p = framePx({ ...frame, y: box.mid / box.hgt }, box), w = box.w;
  const line = (dy: number) => ({ x1: 0, y1: p.left + dy, x2: w, y2: p.right + dy });
  function grab(part: RowPart) {
    return (e: React.PointerEvent<SVGElement>) => {
      const v = viewer.current, o = osd();
      e.preventDefault();
      e.stopPropagation();
      if (!v || !o || !placed()) return;
      const el = e.currentTarget, from = e.clientY, b = box!, was = frameAt(b, b.mid), kept = now.current.frame.y;
      el.setPointerCapture(e.pointerId);
      const put = (ev: PointerEvent): RowFrame => {
        const { y, ...rest } = dragFrame(was, b, part, ev.clientY - from), next = { ...rest, y: kept };
        now.current.frame = next;
        if (placed()) holdAt(v, o, y * b.hgt, true);
        setDraft(next);
        measure();
        return next;
      };
      const move = (ev: PointerEvent) => { put(ev); };
      const up = (ev: PointerEvent) => {
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
        el.removeEventListener("pointercancel", up);
        const next = put(ev);
        // Рамку переставили — ждать от неё прежнего места нельзя.
        learn.current = LEARN_0;
        touched.current = true;
        now.current.onFrame(next);
        report();
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
      el.addEventListener("pointercancel", up);
    };
  }
  const grip = (x: number, top: number) => ({ x, y: top + p.h / 2 - 11, width: 9, height: 22, rx: 3 });
  /** Граница с ручкой посередине; полоса для мыши — снаружи рамки, чтобы в
   *  тонкой строке списка оставалось место. */
  const edge = (part: "top" | "bottom", dy: number, out: number) => (
    <g className="rowborder" data-row-part={part} onPointerDown={grab(part)}>
      <title>{part === "top" ? "Потяните: выше или ниже верх рамки" : "Потяните: выше или ниже низ рамки"}</title>
      <line className="rowgrab" {...line(dy + out)} />
      <line className="rowedge" {...line(dy)} />
      <rect className="rowpill" x={w / 2 - 20} y={(p.left + p.right) / 2 + dy - 3 + out / 2} width={40} height={6} rx={3} />
    </g>
  );
  return (
    <svg className="rowframe" data-row-frame={`${frame.h.toFixed(4)} ${(box.mid / box.hgt).toFixed(4)} ${frame.tilt.toFixed(4)}`} width={w} height={box.hgt} aria-hidden>
      <path className="rowdim" fillRule="evenodd"
            d={`M0 0H${w}V${box.hgt}H0Z M0 ${p.left}L${w} ${p.right}V${p.right + p.h}L0 ${p.left + p.h}Z`} />
      {edge("top", 0, -3)}
      {edge("bottom", p.h, 3)}
      <rect className="rowgrip" data-row-part="left" {...grip(GRIP_IN, p.left)} onPointerDown={grab("left")}><title>Наклон: левый конец</title></rect>
      <rect className="rowgrip" data-row-part="right" {...grip(w - 9 - GRIP_IN, p.right)} onPointerDown={grab("right")}><title>Наклон: правый конец</title></rect>
    </svg>
  );
}
