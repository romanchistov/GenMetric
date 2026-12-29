/**
 * Досье персоны: из событий (записей, где стоит её ИОФ) — строки
 * человеческими словами и блок «Семья».
 *
 * Роман 09.10.2026: «я бы хотел видеть результаты не просто как сухую таблицу
 * строк, а как некое хронологическое „досье“ человека, где видно развитие его
 * жизни (родился, женился, родил детей, был свидетелем)»; в строке «обязательно
 * должны быть видны „запись о ком“ (имена родителей, супругов, детей), возраст
 * (жениха/невесты/умершего), а также, желательно, причина смерти».
 *
 * Имена в строках стоят в именительном падеже, после тире: склонять «Иоаннъ
 * Капитоновъ» программа не умеет, а «восприемник у Петра» с ошибкой в падеже
 * хуже, чем «ребёнок — Пётр».
 *
 * С 17.10.2026 в досье есть и собственное рождение человека (роль «child»)
 * и смерть младенцем, когда search.rs (family.rs) связал их однозначно.
 *
 * Функции без зависимостей — их проверяет scripts/test_dossier.mjs. Данные
 * собирает search.rs; здесь только слова.
 */

/** Человек в записи — сама персона или тот, кто рядом (search.rs, Mention). */
export type Mention = {
  /** Ключ персоны — с ним и с НП открывают досье именно этого человека. */
  key: string;
  role_code: string;
  iof: string;
  iof_modern: string;
  place: string;
  rank: string | null;
  gender: string | null;
  age: string | null;
  death_cause: string | null;
  marriage_order: string | null;
  kinship: string | null;
  /** Чей родственник: «восприемника №2» (задача 7, search.rs). */
  kin_of?: string | null;
  note: string | null;
  /** Строка документа-списка: «Список избирателей» 1917 (этап 2а). */
  list?: string | null;
  /** Год смерти этого человека, если он умер (search.rs, Mention). */
  died?: number | null;
};

export type DossierEvent = {
  entry_id: number;
  section: number;
  year: number | null;
  day: number | null;
  month: number | null;
  page: string | null;
  note: string | null;
  /** Файл скана разворота этой записи (search.rs, Event). */
  scan_file?: string | null;
  /** Год книги записи (её дело): папка сканов — у дела. */
  book_year?: number | null;
  /** Архивное дело записи (схема 15): скан — из папки её дела. */
  book_arch?: number | null;
  me: Mention;
  others: Mention[];
};

/** Кусок строки: текст или человек (на экране — ссылка на его досье). */
export type Part = string | { person: Mention };

const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа",
                "сентября", "октября", "ноября", "декабря"];
const MONTH_NAMES = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август",
                     "сентябрь", "октябрь", "ноябрь", "декабрь"];

/** «12 марта»; дня нет — «март»; месяца нет — пусто. */
export function dateOf(e: { day: number | null; month: number | null }): string {
  if (e.month === null || e.month < 1 || e.month > 12) return e.day !== null ? `${e.day}-го` : "";
  return e.day !== null ? `${e.day} ${MONTHS[e.month - 1]}` : MONTH_NAMES[e.month - 1];
}

/** Какая это группа ролей — то же деление, что у переключателей экрана. */
export function roleKind(role: string): "own" | "part" | "clergy" | "child" {
  if (role === "child") return "child";
  if (["groom", "bride", "father", "mother", "deceased"].includes(role)) return "own";
  return role.startsWith("clergy") || role === "confessor" ? "clergy" : "part";
}

/** Группа строки досье: как у роли, но смерть своего ребёнка (родственник
 *  умершего «отец», «мать») — «свои события» (Роман 19.10.2026; то же
 *  `row_kind` в search.rs). */
export function eventKind(m: Mention): "own" | "part" | "clergy" | "child" {
  const kin = (m.kinship ?? "").trim().toLowerCase();
  if (m.role_code.startsWith("deceased_") && (kin.startsWith("отец") || kin.startsWith("мать"))) return "own";
  return roleKind(m.role_code);
}

const of = (e: DossierEvent, ...roles: string[]) => e.others.filter((m) => roles.some((r) => m.role_code === r || (r.endsWith("*") && m.role_code.startsWith(r.slice(0, -1)))));
const one = (e: DossierEvent, ...roles: string[]) => of(e, ...roles)[0] as Mention | undefined;
const female = (m: Mention | undefined) => m?.gender === "Ж";

/** Возраст словами: «60 лет», «3 мес». Число без единицы — годы. */
export function ageWords(age: string | null): string {
  const a = (age ?? "").trim();
  if (!a) return "";
  if (!/^\d+$/.test(a)) return a;
  const n = Number(a), d = n % 10, h = n % 100;
  return `${n} ${d === 1 && h !== 11 ? "год" : d >= 2 && d <= 4 && (h < 12 || h > 14) ? "года" : "лет"}`;
}

/** Список людей через запятую, с подписью перед каждым, если она есть. */
function people(list: Mention[], label?: (m: Mention) => string): Part[] {
  const out: Part[] = [];
  list.forEach((m, i) => {
    if (i > 0) out.push(", ");
    const l = label?.(m);
    if (l) out.push(`${l} — `);
    out.push({ person: m });
  });
  return out;
}

/** «подпись — человек» или ничего, если человека в записи нет. */
function named(label: string, m: Mention | undefined): Part[] {
  return m ? [`${label} — `, { person: m }] : [];
}

/** Склеить непустые куски через «; ». */
function join(...chunks: Part[][]): Part[] {
  const out: Part[] = [];
  for (const c of chunks.filter((x) => x.length > 0)) {
    if (out.length) out.push("; ");
    out.push(...c);
  }
  return out;
}

/** Родство словами; не записано — по роли: «родитель», «супруг», иначе «родственник». */
const kinWord = (m: Mention) => (m.kinship ?? "").trim()
  || (m.role_code.endsWith("_parent") ? "родитель" : m.role_code.endsWith("_spouse") ? "супруг" : "родственник");
const relWord = (m: Mention, whose: string) => `${kinWord(m)} ${whose}`;

/** Имени в книге нет («***») — в досье так и сказано, ссылки на такого нет. */
export const nameless = (m: Mention) => !m.iof.trim() || m.iof.trim().startsWith("***");

/** Кто венчается и кто умер — главные лица чужой записи. */
function couple(e: DossierEvent): Part[] {
  return join(named("жених", one(e, "groom")), named("невеста", one(e, "bride")));
}

/**
 * Строка события: `what` — что произошло и кем в нём была персона, `who` —
 * кто стоит рядом в записи.
 */
export function describe(e: DossierEvent): { what: string; who: Part[] } {
  const me = e.me, role = me.role_code;
  const child = one(e, "child");
  const childWord = !child ? "ребёнка" : child.gender === "Ж" ? "дочери" : child.gender === "М" ? "сына" : "ребёнка";

  // Строка документа-списка (этап 2а): список и значения колонок строки.
  if (role === "list") {
    return { what: `в списке ${me.list ?? ""}`.trim(), who: me.note ? [me.note] : [] };
  }
  if (role === "child") {
    // Своё рождение (спека 2026-10-15-semya-celikom, п. 1.4).
    return {
      what: "рождение",
      who: join(named("отец", one(e, "father")), named("мать", one(e, "mother")),
                of(e, "godparent*").length ? ["восприемники: ", ...people(of(e, "godparent*"))] : []),
    };
  }

  if (role === "father" || role === "mother") {
    const other = one(e, role === "father" ? "mother" : "father");
    return {
      what: `рождение ${childWord}`,
      who: join(child ? [{ person: child }] : [], named(role === "father" ? "мать" : "отец", other),
                of(e, "godparent*").length ? ["восприемники: ", ...people(of(e, "godparent*"))] : []),
    };
  }
  if (role.startsWith("godparent")) {
    return {
      what: female(me) ? "восприемница" : "восприемник",
      who: join(named("ребёнок", child), named("отец", one(e, "father")), named("мать", one(e, "mother"))),
    };
  }
  if (role === "groom" || role === "bride") {
    const spouse = one(e, role === "groom" ? "bride" : "groom");
    const mine = [ageWords(me.age), (me.marriage_order ?? "").toLowerCase()].filter(Boolean).join(", ");
    const sides = (side: string) => of(e, "witness*").filter((w) => (w.note ?? "").includes(side));
    const unsided = of(e, "witness*").filter((w) => !/жених|невест/.test(w.note ?? ""));
    return {
      what: "брак" + (mine ? ` (${mine})` : ""),
      who: join(named(role === "groom" ? "невеста" : "жених", spouse),
                people(of(e, "groom_relative"), (m) => relWord(m, "жениха")),
                people(of(e, "bride_relative", "bride_parent"), (m) => relWord(m, "невесты")),
                sides("жених").length ? ["поручители по жениху: ", ...people(sides("жених"))] : [],
                sides("невест").length ? ["поручители по невесте: ", ...people(sides("невест"))] : [],
                unsided.length ? ["поручители: ", ...people(unsided)] : []),
    };
  }
  if (role.startsWith("witness")) {
    return { what: ["поручитель", (me.note ?? "").trim()].filter(Boolean).join(" "), who: couple(e) };
  }
  // Родственник восприемника, родителя, поручителя (задача 7): «муж
  // восприемника №2», а кто в записи — ребёнок с родителями или пара.
  if (role.startsWith("kin_")) {
    const whose = (me.kin_of ?? "").trim() || (role.startsWith("kin_godparent") ? "восприемника или родителя" : "поручителя");
    return { what: relWord(me, whose),
             who: role.startsWith("kin_godparent")
               ? join(named("ребёнок", child), named("отец", one(e, "father")), named("мать", one(e, "mother")))
               : couple(e) };
  }
  if (role === "groom_relative" || role === "bride_relative" || role === "bride_parent") {
    return { what: relWord(me, role === "groom_relative" ? "жениха" : "невесты"), who: couple(e) };
  }
  if (role === "deceased") {
    const tail = [ageWords(me.age), me.death_cause ? `причина: ${me.death_cause}` : ""].filter(Boolean).join(", ");
    return {
      what: "смерть" + (tail ? ` (${tail})` : ""),
      who: join(people(of(e, "deceased_relative", "deceased_parent", "deceased_spouse"), kinWord),
                of(e, "death_witness*").length ? ["свидетели: ", ...people(of(e, "death_witness*"))] : []),
    };
  }
  // Свидетель смерти (с 06.11.2026) — как поручитель в браке.
  if (role.startsWith("death_witness")) {
    return { what: "свидетель смерти", who: named(female(one(e, "deceased")) ? "умершая" : "умерший", one(e, "deceased")) };
  }
  if (role.startsWith("deceased_")) {
    return { what: relWord(me, female(one(e, "deceased")) ? "умершей" : "умершего"), who: named(female(one(e, "deceased")) ? "умершая" : "умерший", one(e, "deceased")) };
  }
  // Исповедовавший в «Смертях» (п. 113).
  if (role === "confessor")
    return { what: "исповедовал и приобщал", who: named(female(one(e, "deceased")) ? "умершая" : "умерший", one(e, "deceased")) };
  // Причт и роли, которых мы не знаем по имени: раздел и главные лица записи.
  const main = e.section === 1 ? join(named("ребёнок", child), named("отец", one(e, "father")))
    : e.section === 2 ? couple(e) : named("умерший", one(e, "deceased"));
  return { what: `${(me.rank ?? "").trim() || "упомянут"}: ${["", "рождение", "брак", "смерть"][e.section] ?? "запись"}`, who: main };
}

/** Что дописать к человеку в строке: НП, возраст, причина смерти. */
export function personTail(m: Mention, here: string): string {
  const bits = [m.place && m.place !== here ? m.place : "", m.role_code === "groom" || m.role_code === "bride" || m.role_code === "deceased" ? ageWords(m.age) : "",
                m.role_code === "deceased" && m.death_cause ? m.death_cause : ""].filter(Boolean);
  return bits.length ? ` (${bits.join(", ")})` : "";
}

/**
 * Брак персоны в блоке «Семья»: кем она в него вступала и кто рядом в записи.
 * До 10.10.2026 там стояли только год и имя супруга — звание, «каким браком»
 * и родственников приходилось искать ниже, в строке события.
 *
 * `mine` — возраст, «каким браком» и звание самой персоны на день свадьбы;
 * `spouseNote` — звание и «каким браком» супруга (пункт и возраст дописывает
 * personTail); `relatives` — родственники жениха и невесты с родством;
 * `missing` — что сказать, когда супруга в записи нет.
 */
export function marriageLine(e: DossierEvent): { mine: string; spouseNote: string; relatives: Part[]; missing: string } {
  const groomSide = e.me.role_code === "groom";
  const spouse = one(e, groomSide ? "bride" : "groom");
  const words = (m: Mention | undefined, withAge: boolean) =>
    [withAge ? ageWords(m?.age ?? null) : "", (m?.marriage_order ?? "").trim().toLowerCase(), (m?.rank ?? "").trim()].filter(Boolean).join(", ");
  return {
    mine: words(e.me, true),
    spouseNote: words(spouse, false),
    relatives: join(people(of(e, "groom_relative"), (m) => relWord(m, "жениха")),
                    people(of(e, "bride_relative", "bride_parent"), (m) => relWord(m, "невесты"))),
    missing: groomSide ? "невеста не записана" : "жених не записан",
  };
}

/** Год строки ребёнка в «Семье»: год рождения; у ребёнка, известного по
 *  смерти, — год смерти минус возраст в годах («6 лет» в 1904 — 1898), а
 *  младенца в месяцах и днях — год смерти. */
export function childYear(c: FamilyChild): number | null {
  const y = c.event.year;
  if (!c.byDeath || y == null) return y;
  const years = /^\s*(\d+)\s*(лет|года?|г\.?)?\s*$/i.exec(c.child?.age ?? "");
  return years ? y - Number(years[1]) : y;
}

/** Блок «Семья»: родители (из собственного рождения), браки персоны и её
 *  дети — по супругам. */
export type Family = {
  parents: { event: DossierEvent; father: Mention | undefined; mother: Mention | undefined } | null;
  marriages: { event: DossierEvent; spouse: Mention | undefined }[];
  spouses: { spouse: Mention | undefined; children: FamilyChild[] }[];
};
/** Ребёнок в «Семье». `byDeath` — известен только по записи о смерти: год
 *  строки — год смерти, рождения в базе нет (п. 149). */
export type FamilyChild = { event: DossierEvent; child: Mention | undefined; godparents: Mention[]; byDeath?: boolean };

/** Тот же супруг: та же персона (ключ и место) — муж под описками фамилии
 *  один человек (п. 188, Роман 17.12.2026) — или то же имя в современном
 *  написании. */
function sameSpouse(a: Mention | undefined, b: Mention | undefined): boolean {
  if (!a || !b) return !a && !b;
  if (a.key && a.key === b.key && a.place === b.place) return true;
  const name = (m: Mention) => m.iof_modern.toLowerCase().replace(/ё/g, "е");
  return name(a) === name(b);
}

export function family(events: DossierEvent[]): Family {
  const marriages = events
    .filter((e) => e.me.role_code === "groom" || e.me.role_code === "bride")
    .map((e) => ({ event: e, spouse: one(e, e.me.role_code === "groom" ? "bride" : "groom") }));
  const spouses: Family["spouses"] = [];
  for (const e of events.filter((x) => x.me.role_code === "father" || x.me.role_code === "mother")) {
    const spouse = one(e, e.me.role_code === "father" ? "mother" : "father");
    // Одна и та же жена в разных записях — та же персона или тот же
    // современный ИОФ; регистр и «ё» не важны.
    let group = spouses.find((g) => sameSpouse(g.spouse, spouse));
    if (!group) spouses.push(group = { spouse, children: [] });
    group.children.push({ event: e, child: one(e, "child"), godparents: of(e, "godparent*") });
  }
  // Дети, о которых есть только запись о смерти: персона там — «отец» или
  // «мать» умершего (Роман 12.11.2026, п. 149: у Сильвестра Белянкина в
  // «Событиях» смерти Елизаветы и Николая, а в «Семье» их не было). Смерть,
  // уже прикреплённая к рождению (тот же человек), второй строкой не идёт.
  const known = new Set(spouses.flatMap((g) => g.children.map((c) => c.child?.key)).filter(Boolean));
  for (const e of events.filter((x) => eventKind(x.me) === "own" && x.me.role_code.startsWith("deceased_"))) {
    const child = one(e, "deceased");
    if (!child || known.has(child.key)) continue;
    known.add(child.key);
    // Второй родитель в той же записи — по нему группа; нет — группа той
    // жены (мужа), чьи дети родились раньше этой смерти, а если семьи нет —
    // своя группа без супруга.
    // Жена, венчанная позже рождения ребёнка (год смерти минус возраст в
    // годах), его не получает (Ruslan, Бэклог р. 3 п. 139: дочь, родившаяся
    // ок. 1882, стояла у жены, на которой отец женился в 1888). Названную в
    // самой записи мать правило не трогает — запись главнее.
    const otherParent = of(e, "deceased_relative", "deceased_parent")
      .find((p) => p.key !== e.me.key && /^(отец|мать)/i.test((p.kinship ?? "").trim()));
    const firstYear = (g: Family["spouses"][number]) => Math.min(...g.children.map((c) => c.event.year ?? Infinity));
    const wed = (g: Family["spouses"][number]) => {
      const ys = marriages.filter((x) => g.spouse && x.spouse && sameSpouse(x.spouse, g.spouse) && x.event.year != null)
        .map((x) => x.event.year as number);
      return ys.length ? Math.min(...ys) : null;
    };
    const entry: FamilyChild = { event: e, child: { ...child, died: child.died ?? e.year }, godparents: [], byDeath: true };
    const born = childYear(entry);
    const after = (g: Family["spouses"][number]) => { const w = wed(g); return w !== null && born !== null && w > born; };
    let group = otherParent ? spouses.find((g) => sameSpouse(g.spouse, otherParent)) : undefined;
    if (!group && !otherParent) {
      group = spouses.filter((g) => (e.year == null || firstYear(g) <= e.year) && !after(g))
        .sort((a, b) => firstYear(b) - firstYear(a))[0]
        ?? (spouses.length === 1 && !after(spouses[0]) ? spouses[0] : undefined);
    }
    if (!group) {
      const spouse = otherParent;
      group = spouses.find((g) => sameSpouse(g.spouse, spouse));
      if (!group) spouses.push(group = { spouse, children: [] });
    }
    group.children.push(entry);
  }
  for (const g of spouses) g.children.sort((a, b) => (childYear(a) ?? Infinity) - (childYear(b) ?? Infinity));
  const birth = events.find((e) => e.me.role_code === "child");
  const parents = birth ? { event: birth, father: one(birth, "father"), mother: one(birth, "mother") } : null;
  return { parents, marriages, spouses };
}

/**
 * Браки и дети в блоке «Семья» — одной лентой по годам (Роман 26.10.2026:
 * «записи внутри блока „Семья“ должны выстраиваться в строгой хронологической
 * последовательности… независимо от того, к какому браку они относятся»).
 * Дети одной матери — группой с первым годом её детей; брак того же года —
 * перед детьми.
 */
export type FamilyItem =
  | { kind: "marriage"; year: number | null; marriage: Family["marriages"][number] }
  | { kind: "children"; year: number | null; group: Family["spouses"][number] };

export function familyTimeline(fam: Family): FamilyItem[] {
  const items: FamilyItem[] = [
    ...fam.marriages.map((m) => ({ kind: "marriage" as const, year: m.event.year ?? null, marriage: m })),
    ...fam.spouses.map((g) => ({
      kind: "children" as const,
      year: g.children.reduce<number | null>((y, c) => (c.event.year == null ? y : y == null ? c.event.year : Math.min(y, c.event.year)), null),
      group: g,
    })),
  ];
  const at = (y: number | null) => (y == null ? Number.MAX_SAFE_INTEGER : y);
  // sort устойчив: при равных годах брак (он раньше в списке) идёт первым.
  return items.sort((a, b) => at(a.year) - at(b.year) || (a.kind === b.kind ? 0 : a.kind === "marriage" ? -1 : 1));
}

/** Год рождения в строке поиска и в досье (задача 8): своё рождение — «р.
 *  1886»; примерные годы [от, до] — период «р. 1855–1873», если разброс
 *  больше 7 лет, иначе «р. ок. Y» по середине (Роман 25.11.2026: «если
 *  разброс больше 7 лет, то лучше период, а меньше можно около»). */
export const bornMark = (born: number | null | undefined, about?: [number, number] | null) => {
  if (born) return `р. ${born}`;
  if (!about) return "";
  const [from, to] = about;
  return to - from > 7 ? `р. ${from}–${to}` : `р. ок. ${Math.floor((from + to) / 2)}`;
};

/** Год рассчитанного рождения для первой строки «Событий» (Бэклог р. 3
 *  п. 57, Роман 30.11.2026: «если дата расчетная тоже указывать с припиской
 *  что рассчитано программой»): «ок. 1864» или «1855–1873»; своё рождение
 *  прикреплено или года нет — null (своё рождение — уже событие). */
export const computedBirth = (born: number | null | undefined, about?: [number, number] | null): string | null =>
  born || !about ? null : bornMark(null, about).replace(/^р\. /, "");

/** «(р. 1819–1872)» сразу за именем (Роман 26.11.2026, Бэклог р. 3 п. 33:
 *  год рождения слипался с годами упоминаний); пусто — года нет. */
export const bornParen = (born: number | null | undefined, about?: [number, number] | null) => {
  const mark = bornMark(born, about);
  return mark ? `(${mark})` : "";
};

/** «1 запись», «3 записи», «12 записей». */
export function entriesWord(n: number): string {
  const d = n % 10, dd = n % 100;
  const w = d === 1 && dd !== 11 ? "запись" : d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? "записи" : "записей";
  return `${n} ${w}`;
}

/** «упоминается в 1889 г., 1 запись», «… в 1885–1903 гг., 12 записей»
 *  (выбор Романа 26.11.2026); без лет — «1 запись». */
export function mentionedLine(from: number | null, to: number | null, n: number): string {
  if (from === null) return entriesWord(n);
  const span = to === null || to === from ? `${from} г.` : `${from}–${to} гг.`;
  return `упоминается в ${span}, ${entriesWord(n)}`;
}

/** Факт к «Возможно, тот же человек» — как `Fact` в search/reasons.rs. */
export type Proof = { entry_id: number; section: number; arch: number | null; year: number | null };
export type Fact = { code: string; here: string; there: string; n: number | null; role: string; female: boolean; proofs: Proof[] };
export type Reasons = { fits: Fact[]; lacks: Fact[]; doubts: Fact[] };

/** Роль словом: «восприемник», «восприемница». */
function roleWord(role: string, female: boolean): string {
  const r = role.replace(/\d+$/, "");
  if (r.startsWith("clergy") || r === "confessor") return "в причте";
  const words: Record<string, [string, string]> = {
    godparent: ["восприемник", "восприемница"], witness: ["поручитель", "поручительница"], death_witness: ["свидетель смерти", "свидетельница смерти"],
    father: ["отец", "отец"], mother: ["мать", "мать"], groom: ["жених", "жених"], bride: ["невеста", "невеста"],
    list: ["в списке", "в списке"], child: ["ребёнок", "ребёнок"], deceased: ["умерший", "умершая"],
  };
  return words[r]?.[female ? 1 : 0] ?? (female ? "названа в записи" : "назван в записи");
}
const quoted = (t: string) => `«${t}»`;
/** Чего нет и у кого: «здесь не записана, там «Пробов»». */
const whose = (f: Fact, none: string, show: (t: string) => string = quoted) =>
  !f.here && !f.there ? `${none} ни здесь, ни там` : `здесь ${f.here ? show(f.here) : none}, там ${f.there ? show(f.there) : none}`;

/** Факт полной строкой (Роман 25.12.2026: «чтобы человек принимал решения уже по фактам»). */
export function factLine(f: Fact): string {
  const y = (i: number) => f.proofs[i]?.year ?? "?";
  // Год из своего рождения — «в 1885», по возрасту — «ок. 1785».
  const born = `${f.female ? "родилась" : "родился"}${f.here.startsWith("ок.") ? "" : " в"}`;
  const age = ageWords(String(f.n ?? ""));
  const both = f.here && f.there ? `: здесь ${quoted(f.here)}, там ${quoted(f.there)}` : "";
  switch (f.code) {
    case "name_place": return `имя, отчество и пункт${both}`;
    case "name": return `имя и отчество${both}`;
    case "first_place": return `имя и пункт${both}`;
    case "first": return `имя${both}`;
    case "surname": return `фамилия: ${f.here}`;
    case "surname_variant": return `фамилия почти та же: ${quoted(f.here)} и ${quoted(f.there)}`;
    case "spouse": return `${f.female ? "муж" : "жена"}: ${f.there ? `здесь ${quoted(f.here)}, там ${quoted(f.there)}` : f.here}`;
    case "rank": return `звание: ${f.here}`;
    case "only": return "других людей с таким именем и отчеством в пункте нет";
    case "years": return `годы рождения: здесь ${f.here}, там ${f.there}`;
    case "no_patronymic": return `отчества: ${whose(f, "не записано")}`;
    case "place": return `${f.here && f.there ? "одного " : ""}пункта: ${whose(f, "не записан")}`;
    case "no_surname": return `фамилии: ${whose(f, "не записана")}`;
    case "surname_woman": return `одной фамилии: ${whose(f, "не записана")} — в браке могла смениться`;
    case "no_spouse": return `${f.female ? "мужа" : "жены"}: ${whose(f, f.female ? "не назван" : "не названа", (t) => t)}`;
    case "no_age": return `возраста: не записан ${!f.here && !f.there ? "ни здесь, ни там" : f.here ? "там" : "здесь"}`;
    case "namesakes": return `в пункте есть ещё люди с таким именем и отчеством: ${f.n}`;
    case "same_entry": return `${f.female ? "обе" : "оба"} названы в одной записи: ${roleWord(f.here, f.female)} и ${roleWord(f.there, f.female)}`;
    case "surnames": return `фамилии разные: здесь ${f.here}, там ${f.there}`;
    case "spouses": return `${f.female ? "мужья" : "жёны"} разные: здесь ${f.here}, там ${f.there}`;
    case "years_apart": return `годы рождения не сходятся: здесь ${f.here}, там ${f.there}`;
    case "role_age": return `${born} ${f.here}, тогда в ${y(1)} ${roleWord(f.role, f.female)} — ${age}`;
    case "rank_age": return `${born} ${f.here}, тогда в ${y(1)} (${f.there}) — ${age}`;
    case "before_birth": return `${born} ${f.here}, а в ${y(1)} уже ${roleWord(f.role, f.female)}`;
    case "after_death": return `смерть — ${y(0)}, а в ${y(1)} ${roleWord(f.role, f.female)}`;
    case "after_mark": return `в ${y(0)} назван${f.female ? "а" : ""} ${quoted(f.here)}, а в ${y(1)} ${roleWord(f.role, f.female)}`;
    case "two_deaths": return `две записи о смерти: ${y(0)} и ${y(1)}`;
    case "two_births": return `две записи о рождении: ${y(0)} и ${y(1)}`;
    default: return f.code;
  }
}

/** Главное одной фразой — в строке «Возможно», пока доводы свёрнуты. */
export function whyShort(r: Reasons): string {
  const doubt: Record<string, string> = {
    two_deaths: "две записи о смерти", two_births: "две записи о рождении", after_death: "есть записи после смерти", after_mark: "есть записи после смерти",
    before_birth: "есть записи до рождения", years_apart: "не сходятся годы", role_age: "проверьте возраст", rank_age: "проверьте возраст",
    surnames: "фамилии разные",
  };
  for (const code of ["same_entry", "two_deaths", "two_births", "after_death", "after_mark", "before_birth", "years_apart", "spouses", "surnames", "role_age", "rank_age"]) {
    const f = r.doubts.find((x) => x.code === code);
    if (f && code === "same_entry") return `${f.female ? "обе" : "оба"} в одной записи`;
    if (f) return code === "spouses" ? (f.female ? "мужья разные" : "жёны разные") : doubt[code];
  }
  for (const code of ["no_patronymic", "no_surname", "surname_woman", "place", "namesakes", "no_spouse", "no_age"]) {
    const f = r.lacks.find((x) => x.code === code);
    if (f) return ({ namesakes: "есть ещё тёзки", no_patronymic: "не записано отчество", no_surname: "не записана фамилия", surname_woman: "фамилии разные",
                     place: f.here && f.there ? "пункты разные" : "не записан пункт", no_spouse: f.female ? "не назван муж" : "не названа жена", no_age: "не записан возраст" } as Record<string, string>)[code];
  }
  return "противоречий нет";
}

/** «† 1887» — у умершего; пусто — у живого или неизвестного. */
export const diedMark = (died: number | null | undefined) => (died ? `† ${died}` : "");
