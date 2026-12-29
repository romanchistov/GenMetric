/**
 * Заглавные буквы в ИОФ (Роман 03.10.2026, задача 9): «Пользователи часто
 * вводят имена строчными буквами для скорости. Программа должна сама
 * приводить их к правильному формату» — «иван иванов» → «Иван Иванов».
 *
 * Только первая буква слова; остальные не трогаются («де Толли» станет
 * «Де Толли», но «МакАртур» останется как набран). Слово — после начала
 * строки, пробела, дефиса, скобки или кавычки.
 */
export function titleCase(text: string): string {
  return text.replace(/(^|[\s\-(«"])(\p{Ll})/gu, (_m, before: string, letter: string) => before + letter.toUpperCase());
}

/** Системное слово «имя в книге не указано» — как `records::NO_NAME`. */
export const NO_NAME = "***";

/**
 * Слово-заглушка вместо имени: одни знаки («***», «—», «?») или «Имя».
 * Копия `records::is_no_name` из крейта: правишь одно — правь другое
 * (scripts/test_names.mjs и тест крейта сверяют одни и те же примеры).
 */
export function noNameWord(word: string): boolean {
  const w = word.trim();
  if (w === "") return false;
  if (!/[\p{L}\p{N}]/u.test(w)) return true;
  return NO_NAME_WORDS.includes(w.toLowerCase().replace(/\.+$/, ""));
}

/** Слова-заглушки вместо имени — как `records::NO_NAME_WORDS` (Роман
 *  06.10.2026: «общепринятые текстовые сокращения»). */
export const NO_NAME_WORDS = ["имя", "нрзб", "н/д", "неизвестно", "неизв", "нет", "б/и"];

/**
 * Фамилия отца — матери (Роман 06.10.2026): «Сидоров» → «Сидорова»,
 * «Томский» → «Томская». Фамилия без родового окончания («Шевченко»,
 * «Черных», «Сова») остаётся как есть; прилагательные не на «-ский»
 * («Палий») не трогаем — там не угадать. Дореформенный «ъ» отбрасывается.
 */

export function feminineSurname(surname: string): string {
  const s = surname.trim().replace(/ъ$/, "");
  if (/(ов|ев|ёв|ин|ын)$/i.test(s)) return s + "а";
  if (/(ск|цк)(ий|ой)$/i.test(s)) return s.slice(0, -2) + "ая";
  if (/(ый|ой)$/i.test(s)) return s.slice(0, -2) + "ая";
  return s;
}

/**
 * Жена по отцу — с фамилией мужа (Олег 30.11.2026, Бэклог р. 3 п. 46: «если
 * персона засветилась лишь в браке, то он ЗЖЕ подставляет с девичьей
 * фамилией»). В памяти пар невеста лежит как записана в браке — с девичьей
 * фамилией или без фамилии; матери в «Рождениях» нужна фамилия мужа.
 * С 11.12.2026 (Роман, Бэклог р. 3 пп. 102–103) правило полное: у матери
 * фамилия мужа в женской форме — и дописывается к двум словам («Александра
 * Алексеева» при «Василии Иванове Горлове»), а у мужа без фамилии её нет и у
 * матери («Ольга Степанова Цыплова» при «Флоре Семенове» — «Ольга
 * Степанова»). Отметка «ИФ» — второе слово фамилия: у мужа — его фамилия, у
 * жены — заменяется (и снимается, если фамилии у мужа нет). Больше трёх слов
 * — как есть. Фамилия мужа не из букв («Горлов?») — у матери фамилии нет
 * (Роман 14.12.2026, Бэклог р. 3 п. 117: «мать в таком случае должна быть
 * записана без фамилии»).
 */
/** Фамилию мужа можно дать жене: только буквы и дефис. «Сидоров?» и
 *  прочее «не из букв» — у матери фамилии нет (Роман 14.12.2026, п. 117;
 *  п. 134 — то же при отце, набранном руками). */
export function husbandSurnameUsable(s: string | null | undefined): s is string {
  return !!s && /^[А-ЯЁа-яёІіѢѣѲѳ-]+$/.test(s.trim());
}

export function wifeWithHusbandSurname(
  wife: string, husband: string, flags: { wifeIF?: boolean; husbandIF?: boolean } = {},
): { iof: string; nameSurname: boolean } {
  const h = husband.trim().split(/\s+/).filter(Boolean), w = wife.trim().split(/\s+/).filter(Boolean);
  const wifeIF = !!flags.wifeIF && wordsBeforeBracket(wife).length === 2;
  const same = { iof: wife, nameSurname: !!flags.wifeIF };
  if (w.length === 0 || w.length > 3) return same;
  const hs = h.length >= 3 ? h[h.length - 1] : h.length === 2 && flags.husbandIF ? h[1] : "";
  const surname = husbandSurnameUsable(hs) ? feminineSurname(hs) : "";
  // Имя и отчество жены — без её фамилии.
  const given = wifeIF ? w.slice(0, 1) : w.slice(0, 2);
  const iof = [...given, surname].filter(Boolean).join(" ");
  return { iof, nameSurname: !!surname && given.length === 1 };
}

/**
 * Звание персоны, выбранной из подсказки, — по роли (Роман 14.10.2026;
 * согласовано Mike): «крестьянский сын» из записи о браке отцом в рождениях
 * становится «крестьянином», «крестьянин» из рождений женихом в браке —
 * «крестьянским сыном». По его базе так верно примерно в 70 % случаев (те же
 * люди женихом и отцом: «крестьянский сын» → «крестьянин» 314 раз из 470).
 * Пары — только те, где сословие одно и то же; остальные звания как есть.
 * Поручитель — как отец (Роман 15.10.2026: «в поручителях не могли выступать
 * „крестьянские сыновья“ — ими записывали только взрослых полноправных
 * „крестьян“»); восприемников правило не касается.
 * Регистр, «ъ» на конце слова и «і» не различаются.
 */
const RANK_FOR_FATHER: Record<string, string> = {
  "крестьянский сын": "крестьянин",
  "умершего крестьянина сын": "крестьянин",
  "умершаго крестьянина сын": "крестьянин",
  "мещанский сын": "мещанин",
  "умершего мещанина сын": "мещанин",
  "умершаго мещанина сын": "мещанин",
};
const RANK_FOR_GROOM: Record<string, string> = {
  "крестьянин": "крестьянский сын",
  "мещанин": "мещанский сын",
};
/**
 * Невестой выбрана женщина, известная женой (Данила, 28.12.2026, п. 259): в
 * памяти она под фамилией мужа, а невеста венчается под девичьей — остаются
 * имя и отчество. null — это не жена: девица, вдова (у вдовы фамилия мужа
 * верна), «умершего солдата жена».
 */
export function brideFromWife(hint: { iof: string; rank?: string | null; name_surname?: boolean | null }): string | null {
  const rank = (hint.rank ?? "").toLowerCase();
  if (!/(^|[^а-яёѣі])жена(?![а-яёѣі])/.test(rank) || /умерш|вдов/.test(rank)) return null;
  return hint.iof.trim().split(/\s+/).slice(0, hint.name_surname ? 1 : 2).join(" ");
}

export function rankForRole(rank: string | null | undefined, role: "father" | "groom" | "guarantor"): string | null {
  if (!rank) return rank ?? null;
  const key = rank.trim().toLowerCase().replace(/і/g, "и").replace(/ѣ/g, "е").replace(/ъ(?=\s|$)/g, "").replace(/\s+/g, " ");
  return (role === "groom" ? RANK_FOR_GROOM : RANK_FOR_FATHER)[key] ?? rank;
}

/**
 * «Каким браком» цифрой — словами перечня (Олег 30.11.2026, Бэклог р. 3
 * п. 51: «1 – Первым браком 2 – Вторым браком 3 – Третьим браком»). Иное —
 * как есть. Написание — как в `db/seed/lookup.csv`.
 */
export function marriageOrderWord(value: string): string {
  return ({ "1": "Первым браком", "2": "Вторым браком", "3": "Третьим браком" } as Record<string, string>)[value.trim()] ?? value;
}

/**
 * Мужская форма фамилии, известной только в женской (Олег 30.11.2026, Бэклог
 * р. 3 п. 47: «ранее была персона женского пола …а, сейчас поручитель …
 * Ему предлагает фамилию на женский лад»). Обратное `feminineSurname` для
 * явных окончаний; прочее — как есть (лучше показать, чем исказить).
 */
export function masculineSurname(surname: string): string {
  const s = surname.trim();
  // Короткие («Сова», «Зина») — как есть: основа меньше трёх букв.
  // Двойная — по частям, как `records::masculine_surname` (правишь одно — правь другое).
  if (s.includes("-")) return s.split("-").map(masculineSurname).join("-");
  if (/[а-яё]{3}(ов|ев|ёв|ин|ын)а$/i.test(s)) return s.slice(0, -1);
  if (/(ск|цк)ая$/i.test(s)) return s.slice(0, -2) + "ий";
  return s;
}

/** Слова ИОФ без девичьей фамилии в скобках: «Марфа Кузина (Ветрова)» — два,
 *  имя и фамилия (п. 270). Копии — `records::name_surname`, `statements.sql`. */
export const wordsBeforeBracket = (t: string): string[] => t.split("(")[0].trim().split(/\s+/).filter(Boolean);

/**
 * Ребёнок без отца записан в рождениях с фамилией матери («Михаил Вяткин»):
 * выбрали его умершим — в поле одно имя, фамилию по матери допишет сохранение
 * (Олег 29.12.2026, п. 269: окно сверки спрашивало фамилию как отчество).
 * Фамилия другая или матери в форме не будет (`motherInForm`) — остаётся, с
 * отметкой «ИФ»: дописать её было бы не от кого (ревьюер).
 */
export function pickedChild(iof: string, child: { kin: string | null; parent_surname?: string | null; name_surname?: boolean },
                            motherInForm: boolean):
  { iof: string; name_surname: boolean } {
  const words = iof.trim().split(/\s+/);
  if (!child.name_surname || words.length < 2) return { iof, name_surname: false };
  const bare = (t: string) => t.trim().toLowerCase().replace(/ё/g, "е").replace(/ъ$/, "");
  const mother = motherInForm && child.kin === "мать" ? (child.parent_surname ?? "").split("(")[0].trim() : "";
  const last = bare(words[words.length - 1]);
  const same = mother !== "" && (last === bare(mother) || last === bare(masculineSurname(mother)));
  return same ? { iof: words.slice(0, -1).join(" "), name_surname: false } : { iof, name_surname: wordsBeforeBracket(iof).length === 2 };
}

/**
 * Строка словаря фамилий отличается от набранного слова только женским
 * окончанием: набрано «Курынин», в словаре «Курынина». Мужчине такую строку
 * не показываем — она стояла в списке первой, и Enter подставлял её вместо
 * набранного (Роман 12.10.2026: «я удаляю „а“ на конце, но при переходе к
 * следующему полю программа снова возвращает „а“»). Регистр и конечный «ъ»
 * не различаются.
 */
export function onlyFeminineOf(value: string, typed: string): boolean {
  const bare = (t: string) => t.trim().toLowerCase().replace(/ъ$/, "");
  return typed.trim() !== "" && bare(value) !== bare(typed) && bare(value) === bare(feminineSurname(typed));
}

/**
 * «— Иванова Петрова» → «*** Иванова Петрова»: в записи заглушка всегда
 * хранится как «***», и поле должно показывать то, что сохранится, а не то,
 * что набрано (проверяющий 05.10.2026: замена шла молча).
 */
export function showNoName(text: string): string {
  const m = /^(\s*)(\S+)/.exec(text);
  if (!m || m[2] === NO_NAME || !noNameWord(m[2])) return text;
  return m[1] + NO_NAME + text.slice(m[0].length);
}

/** То же для поля ФИО списка — фамилия первой, имя вторым словом:
 *  «Аверина — Петрова» → «Аверина *** Петрова» (Роман 16.12.2026, п. 170:
 *  «весь функционал со звёздочками и прочим, как из МК»). */
export function showNoNameFio(text: string): string {
  const m = /^(\s*\S+\s+)(\S+)/.exec(text);
  if (!m || m[2] === NO_NAME || !noNameWord(m[2])) return text;
  return m[1] + NO_NAME + text.slice(m[0].length);
}

/** Первая буква строки — заглавная (губерния, уезд, волость в карточке
 *  пункта; Роман 07.10.2026). Остальное не трогается. */
export function capFirst(text: string): string {
  return text.replace(/^(\s*)(\p{Ll})/u, (_m, before: string, letter: string) => before + letter.toUpperCase());
}

/** Типы пункта из поставки — пока перечень `np_type` не прочитан из базы. */
export const NP_TYPES = ["д.", "с.", "г.", "погост", "посад", "б.г.", "з.г.", "завод", "починок",
                         "приселок", "с-цо", "слобода"];

/**
 * Заглавная буква в названии населённого пункта (Роман 07.10.2026: «точно
 * так же, как это уже реализовано при вводе ИОФ»).
 *
 * Исключение — название, начинающееся с типа пункта: «д.Балахонка,
 * Заобнорская волость», «починок Смыгарев» — его принятые написания (Роман
 * 08.10.2026: «делать первую букву заглавной не нужно»).
 *
 * `final = false` — идёт набор: пока набранное может оказаться типом («по» —
 * начало «починок» и «погост»), букву не трогаем; как только это уже не тип
 * («пок»), первая буква становится заглавной задним числом.
 * `final = true` — ушли из поля: тип без названия после него («слобода»,
 * «починок») — это само название, «Слобода».
 *
 * У названия после типа заглавной становится его первая буква: «починок
 * смыгарев» → «починок Смыгарев», «д.балахонка» → «д.Балахонка» — так
 * написаны его пункты.
 */
export function placeCase(text: string, types: string[], final: boolean): string {
  const lead = /^\s*/.exec(text)![0];
  const body = text.slice(lead.length);
  if (body === "" || !/^\p{Ll}/u.test(body)) return text;
  const low = body.toLowerCase();
  let maybeType = false;
  for (const raw of types) {
    const type = raw.trim().toLowerCase();
    if (type === "") continue;
    if (!final && type.startsWith(low)) maybeType = true; // «по» — ещё может стать «починок»
    if (!low.startsWith(type)) continue;
    const rest = body.slice(type.length);
    // После «д.» название идёт сразу, после «починок» — через пробел.
    const gap = /^\s*/.exec(rest)![0];
    if (!type.endsWith(".") && gap === "" && rest !== "") continue; // «починковский» — не тип
    const name = rest.slice(gap.length);
    if (name === "") {
      if (final) break; // тип без названия — это само название
      return text;
    }
    return lead + body.slice(0, type.length) + gap + name[0].toUpperCase() + name.slice(1);
  }
  if (maybeType) return text;
  return lead + body[0].toUpperCase() + body.slice(1);
}

/**
 * Поправить регистр прямо в поле во время набора — общий приём полей ИОФ, НП
 * и карточки пункта. Длина текста не меняется, курсор возвращается на место
 * сразу, до того как React применит состояние: отложенный возврат при быстром
 * наборе вставлял бы следующую букву не туда.
 *
 * Не при стирании: стёрли первую букву «иван», чтобы поправить, — «ван» не
 * должно тут же стать «Ван» (проверяющий 05.10.2026). И не во время
 * композиции системного метода ввода — ввод сорвётся (ревьюер 05.10.2026).
 */
export function typedCase(e: { target: HTMLInputElement; nativeEvent: Event },
                          fix: (text: string) => string): string {
  const el = e.target;
  const native = e.nativeEvent as InputEvent;
  if (native.isComposing || (native.inputType ?? "").startsWith("delete")) return el.value;
  const proper = fix(el.value);
  if (proper !== el.value) {
    const at = el.selectionStart;
    el.value = proper;
    if (at !== null) el.setSelectionRange(at, at);
  }
  return proper;
}

/**
 * Название пункта в программе: у деревни-тёзки с комментарием — «Хмельничное
 * (Столпино)» (Роман 06.10.2026). Копия `text::place_label` из крейта: правишь
 * одно — правь другое (примеры одни и те же в scripts/test_names.mjs и в
 * тесте крейта place_comment).
 */
export function placeLabel(name: string, comment: string): string {
  const n = name.trim(), c = comment.trim();
  return c === "" ? n : `${n} (${c})`;
}

/**
 * Название без приставки типа: «д.Керша», «с-цо Керша» → «Керша». Копия
 * `text::strip_place_type` из крейта: правишь одно — правь другое.
 */
export function stripPlaceType(name: string): string {
  const n = name.trim();
  for (const p of ["с-цо ", "С-цо ", "дер.", "пос.", "сел.", "Дер.", "Пос.", "Сел.", "с-цо", "С-цо",
                   "сл.", "Сл.", "д.", "с.", "г.", "п.", "Д.", "С.", "Г.", "П."]) {
    if (n.startsWith(p)) {
      const rest = n.slice(p.length).trimStart();
      if (rest) return rest;
    }
  }
  return n;
}

/** Сокращения, которых нет в перечне типов, — к типу из перечня. */
// «пос.» — не «посад»: обычно это посёлок (проверяющий 02.11.2026).
const TYPE_ALIASES: Record<string, string> = { "дер.": "д.", "сел.": "с.", "сц.": "с-цо", "с/ц": "с-цо", "хут.": "х." };

/**
 * Тип пункта, набранный приставкой к названию нового пункта: «с.Шишкино»,
 * «с. Шишкино», «погост Никола» → тип «с.» и название без приставки (Роман
 * 02.11.2026: «программа должна распознавать стандартные сокращения… из
 * строки названия»). Карточка берёт только тип, название оставляет как
 * набрано (Роман 03.11.2026). Типы — перечень `np_type` (его пополняют), длинные
 * сначала. Тип-слово («погост») — только с пробелом после: «Погостово» не
 * тип. Нет приставки или после неё пусто — null.
 */
export function placeTypeOf(label: string, types: string[]): { type: string; name: string } | null {
  const n = label.trim();
  const low = n.toLowerCase();
  const all = [...types.map((t) => [t, t] as const), ...Object.entries(TYPE_ALIASES)
    .filter(([, to]) => types.includes(to))]
    .sort((a, b) => b[0].length - a[0].length);
  for (const [prefix, type] of all) {
    const p = prefix.toLowerCase();
    if (!low.startsWith(p)) continue;
    const after = n.slice(p.length);
    const glued = p.endsWith(".") || p.endsWith("/");
    if (!glued && !/^\s/.test(after)) continue;
    const rest = after.trimStart();
    if (/^[А-ЯЁа-яёA-Za-z]/.test(rest)) return { type, name: rest };
  }
  return null;
}

/**
 * Метка пункта для показа: название и комментарий в скобках на конце — он
 * рисуется серым. Только для экрана: настоящий комментарий лежит в карточке
 * пункта, а здесь он угадывается по скобкам — у названия со своими скобками
 * («Никольское (Старое)») серым окажется его хвост, и только.
 */
export function splitPlaceLabel(label: string): { name: string; comment: string } {
  const m = /^(.*\S) \(([^()]+)\)$/.exec(label.trim());
  return m ? { name: m[1], comment: m[2] } : { name: label, comment: "" };
}

/**
 * Обрывки со звёздочками — «***кея», «Ф***», «Яготи***» (Роман 16.10.2026):
 * «этот огрызок нельзя пускать в справочник имен и базу. Но и удалять эту
 * информацию жалко». С 20.10.2026 — в любом слове ИОФ, не только в имени
 * (Роман: «должна работать универсально для всех частей ФИО»): слово
 * становится «***», обрывок без крайних звёздочек — пометкой в примечание.
 * Какое это слово — по месту: первое — имя; из трёх и более второе —
 * отчество, последнее — фамилия; второе из двух — «отчество или фамилия».
 * Обрывков нет (нет звёздочки или букв) — null.
 */
export function maskFragment(text: string, surnameFirst = false): { text: string; note: string } | null {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  if (!m) return null;
  const words = m[2].split(/(\s+)/);
  const tokens = words.filter((_, i) => i % 2 === 0);
  const notes: string[] = [];
  let k = 0;
  for (let i = 0; i < words.length; i += 2, k++) {
    const w = words[i];
    if (!w.includes("*") || !/\p{L}/u.test(w)) continue;
    const frag = w.replace(/^\*+|\*+$/g, "");
    // Поле ФИО списка (п. 170): первое — фамилия, второе — имя, дальше — отчество.
    const what = surnameFirst
      ? (k === 0 ? "Фамилия в документе не читаема" : k === 1 ? "Имя в документе не читаемо" : "Отчество в документе не читаемо")
      : k === 0 ? "Имя в документе не читаемо"
      : tokens.length >= 3 && k === tokens.length - 1 ? "Фамилия в документе не читаема"
      : tokens.length >= 3 ? "Отчество в документе не читаемо"
      : "Отчество или фамилия в документе не читаемы";
    notes.push(`${what}: ${frag}`);
    words[i] = NO_NAME;
  }
  return notes.length ? { text: m[1] + words.join("") + m[3], note: notes.join("; ") } : null;
}

/** Дата в списке набранных — «01.09», двумя цифрами (Роман 20.10.2026: «1.9»
 *  в общем списке легко потерять); неизвестное — «?». */
export function dayMonth(day: number | null | undefined, month: number | null | undefined): string {
  const two = (v: number | null | undefined) => (v == null ? "?" : String(v).padStart(2, "0"));
  return `${two(day)}.${two(month)}`;
}

/**
 * Имя, видимое в форме, но потерянное разбором (Нинель 23.11.2026, Бэклог
 * р. 3 п. 9): ИОФ в поле есть, а в разборе нет ни имени, ни отчества, ни
 * фамилии — сохранение записало бы человека «только званием». Слово «имени
 * нет» и «***» — не потеря (`name_missing`). Без зависимостей: проверяет
 * scripts/test_names.mjs.
 */
export function nameLost(iof: string, parsed: {
  first_name?: string | null; patronymic?: string | null; surname?: string | null; name_missing?: boolean;
} | null): boolean {
  if (!iof.trim()) return false;
  if (!parsed) return true;
  if (parsed.name_missing) return false;
  return ![parsed.first_name, parsed.patronymic, parsed.surname].some((v) => (v ?? "").trim() !== "");
}

/** Пол из колонки «Пол» списка — копия `lists::sex_of`: «м», «муж.», «1» —
 *  «М»; «ж», «жен.», «2» — «Ж»; иное — null. */
export function sexWord(text: string): "М" | "Ж" | null {
  const t = text.trim().toLowerCase().replace(/\.+$/, "");
  if (["м", "муж", "мужской", "1"].includes(t)) return "М";
  if (["ж", "жен", "женский", "2"].includes(t)) return "Ж";
  return null;
}

/** Пары «мужское — женское», которые окончанием не вывести (Роман 16.12.2026,
 *  п. 169: «Татарин» → «Татарка»), и краткие формы («грамотен» — «грамотна»). */
const GENDER_PAIRS: [string, string][] = [
  ["татарин", "татарка"], ["еврей", "еврейка"], ["мордвин", "мордовка"], ["немец", "немка"],
  ["поляк", "полька"], ["латыш", "латышка"], ["эстонец", "эстонка"], ["литовец", "литовка"],
  ["финн", "финка"], ["грек", "гречанка"], ["армянин", "армянка"], ["грузин", "грузинка"],
  ["цыган", "цыганка"], ["чуваш", "чувашка"], ["черемис", "черемиска"], ["вотяк", "вотячка"],
  ["зырянин", "зырянка"], ["карел", "карелка"], ["белорус", "белоруска"], ["малоросс", "малороссиянка"],
  ["великоросс", "великороссиянка"], ["русин", "русинка"], ["серб", "сербка"], ["чех", "чешка"],
  ["швед", "шведка"], ["француз", "француженка"], ["англичанин", "англичанка"], ["турок", "турчанка"],
  ["крестьянин", "крестьянка"], ["мещанин", "мещанка"], ["дворянин", "дворянка"], ["казак", "казачка"],
  ["купец", "купчиха"], ["солдат", "солдатка"], ["однодворец", "однодворка"], ["разночинец", "разночинка"],
  ["грамотен", "грамотна"], ["неграмотен", "неграмотна"], ["малограмотен", "малограмотна"],
  ["болен", "больна"], ["здоров", "здорова"], ["слеп", "слепа"], ["глух", "глуха"],
  ["сын", "дочь"], ["брат", "сестра"], ["внук", "внучка"], ["племянник", "племянница"],
  ["пасынок", "падчерица"], ["свёкор", "свекровь"], ["тесть", "тёща"], ["дед", "бабка"],
  ["работник", "работница"], ["вдовец", "вдова"],
];

/** Существительные на «‑ий», «‑ой», «‑ый» — не прилагательные: остаются
 *  как набраны (проверяющий 16.12.2026). */
const GENDER_KEEP = ["лесничий", "дворецкий", "городовой", "мастеровой", "портной", "рулевой", "часовой",
  "вестовой", "понятой", "вожатый", "управляющий", "заведующий", "служащий", "рабочий", "дежурный",
  "конюший", "ловчий", "кравчий", "подьячий", "звонарь"];

/** Слово (или несколько) — в форме пола `sex` (п. 169): прилагательные —
 *  окончанием («Русский» → «Русская», «грамотная» → «грамотный»), прочее —
 *  по перечню; сокращения («гр», «н»), числа и незнакомое — как есть.
 *  Заглавная буква сохраняется. */
export function genderForm(value: string, sex: "М" | "Ж"): string {
  // Несколько слов меняются, только если последнее — из перечня пар
  // («крестьянская вдова», «не грамотен»): «дворовый человек», «Новый
  // Посёлок» остаются как набраны (ревьюер 16.12.2026).
  const words = value.trim().split(/\s+/);
  const last = (words[words.length - 1] ?? "").toLowerCase();
  if (words.length > 1 && !GENDER_PAIRS.some(([m, f]) => last === m || last === f)) return value;
  return value.replace(/[\p{L}ё-]+/gu, (word) => {
    const low = word.toLowerCase();
    // Регистр — как у набранного: «РУССКИЙ» → «РУССКАЯ», «Русский» → «Русская».
    const cap = (w: string) => (word.length > 1 && word === word.toUpperCase() ? w.toUpperCase()
      : word[0] !== low[0] ? w[0].toUpperCase() + w.slice(1) : w);
    if (low.length < 3 || GENDER_KEEP.includes(low)) return word;
    for (const [m, f] of GENDER_PAIRS) {
      if (low === m || low === f) return cap(sex === "Ж" ? f : m);
    }
    if (sex === "Ж") {
      // «помещичий» → «помещичья» (притяжательные на «‑ичий»).
      if (/ичий$/.test(low)) return cap(low.slice(0, -2) + "ья");
      if (/[кгхжшчщ]ий$/.test(low)) return cap(low.slice(0, -2) + "ая");
      // «Нижний», «Синий» — но не имена «Арсений», «Евгений» (ревьюер 16.12.2026).
      if (/([бвгджзклмпрстфхцчшщ]ний|^синий)$/.test(low)) return cap(low.slice(0, -2) + "яя");
      if (/(ый|ой)$/.test(low)) return cap(low.slice(0, -2) + "ая");
      return word;
    }
    if (/ичья$/.test(low)) return cap(low.slice(0, -2) + "ий");
    if (/[кгхжшчщ]ая$/.test(low)) return cap(low.slice(0, -2) + "ий");
    if (/няя$/.test(low)) return cap(low.slice(0, -2) + "ий");
    if (/ая$/.test(low)) return cap(low.slice(0, -2) + "ый");
    return word;
  });
}

/**
 * Дописать пометку в примечание, не повторяя её. Пометка бывает составной
 * («Имя в документе: Семион; Отчество в документе: …» — память персоны,
 * п. 115): дописывается по частям, уже стоящая часть не повторяется
 * (проверяющий 16.12.2026). Пометка сверки — только целой частью: «Имя в
 * документе: Ив» не стоит внутри «Имя в документе: Иван».
 */
export function appendNote(note: string, add: string): string {
  let out = note.trim();
  let added = false;
  for (const part of add.split(";").map((p) => p.trim()).filter(Boolean)) {
    const parts = out.split(";").map((p) => p.trim());
    const doc = /^(Имя|Отчество) в документе/.test(part);
    if (parts.includes(part) || (!doc && out.includes(part))) continue;
    out = out ? `${out}; ${part}` : part;
    added = true;
  }
  return added ? out : note;
}

/** Кандидат подсказки колонки списка (`lists::ValueHint`): счёт в приходе у
 *  мужчин, женщин и строк без пола; `sex` — чьё значение без счёта (звания
 *  метрик). */
export type ListHint = { value: string; m: number; f: number; u: number; sex?: string | null };

/**
 * Подсказка колонки списка (спринт И, Роман 21.12.2026): пол строки не
 * известен — значения как набраны, по общему счёту; известен — в форме
 * этого пола (`gendered`: колонка, где пол бывает): «крестьянин» женщине —
 * «крестьянка»; значение только другого пола, которое форма не переводит,
 * не показывается. Счёт формы — свой пол, без пола и переведённое; одна
 * форма — одна строка. Порядок — по счёту, потом как пришло.
 */
export function rankListHints(hints: ListHint[], sex: "М" | "Ж" | null, gendered: boolean, limit: number, prefix = "")
  : { value: string; tier: number; count: number }[] {
  const out = new Map<string, { value: string; count: number; at: number }>();
  hints.forEach((h, at) => {
    let value = h.value, count = h.m + h.f + h.u;
    if (sex && gendered) {
      const own = sex === "М" ? h.m : h.f, other = sex === "М" ? h.f : h.m;
      const form = genderForm(h.value, sex);
      const otherOnly = own + h.u === 0 && (other > 0 || (!!h.sex && h.sex !== sex));
      if (otherOnly && form === h.value) return;
      value = form;
      count = own + h.u + (form !== h.value || other === 0 ? other : 0);
    }
    const key = value.toLowerCase().replace(/ё/g, "е");
    const was = out.get(key);
    if (was) was.count += count;
    else out.set(key, { value, count, at });
  });
  // Начинается с набранного — выше (как звания метрик), внутри — по счёту.
  const p = prefix.trim().toLowerCase().replace(/ё/g, "е");
  const head = (v: string) => (p && v.toLowerCase().replace(/ё/g, "е").startsWith(p) ? 0 : 1);
  return [...out.values()]
    .sort((a, b) => head(a.value) - head(b.value) || b.count - a.count || a.at - b.at)
    .slice(0, limit)
    .map((r) => ({ value: r.value, tier: r.count > 0 ? 1 : 2, count: r.count }));
}

/** Не название пункта, а отсылка («там же»), прочерк или адрес с запятой: в
 *  списке карточку на такое не открываем. Копия — `lists::not_place`. */
export function notPlace(text: string): boolean {
  const s = text.trim().toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").replace(/\.+$/, "");
  return !/\p{L}/u.test(s) || s.includes(",") || ["там же", "то же", "тоже", "та же", "тот же"].includes(s);
}

/** Чем имя жены отличается от имён других жён того же мужа — слова по
 *  порядку, отличие отмечено (Роман 24.12.2026, п. 229: «не вижу разницы
 *  между жёнами» — у «Ильиной» и «Игнатьевой» всё остальное совпало).
 *  Других нет — отмечать нечего. */
export function nameDiff(name: string, others: string[]): { word: string; diff: boolean }[] {
  const plain = (w: string) => w.toLowerCase().replace(/ё/g, "е");
  const sets = others.map((o) => new Set(o.split(/\s+/).map(plain)));
  return name.split(/\s+/).filter(Boolean).map((word) => ({ word, diff: sets.some((s) => !s.has(plain(word))) }));
}
