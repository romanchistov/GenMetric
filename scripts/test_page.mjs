// Проверка шага по номеру страницы (src/page.ts). Запуск:
//     node --experimental-strip-types scripts/test_page.mjs
import { knownPages, pageForSheet, stepPage, normalizePage, pageOverflow, turnPage, panStep, PAN_TAP, PAN_CRAWL, pdfPage, sheetLabel, viaRust, zoomFactor, fullPath, comparePages } from "../src/page.ts";
import { zoomStep } from "../src/keys.ts";

let ok = 0, fail = 0;
function check(title, got, want) {
  if (got === want) { ok++; console.log(`  [ок]     ${title}`); }
  else { fail++; console.log(`  [ОШИБКА] ${title} — получено «${got}», ожидалось «${want}»`); }
}

console.log("\nШаг по странице — заказчик 21.09.2026");
check("разворот, плюс: 938об-939 → 939об-940", stepPage("938об-939", 1), "939об-940");
check("разворот, минус: 938об-939 → 937об-938", stepPage("938об-939", -1), "937об-938");
// Одиночная страница — по полулистам (Роман 03.11.2026: «8об меняется сразу
// на 9об (пропускается шаг лицевой страницы 9)»).
check("одиночная, плюс: 957 → 957об", stepPage("957", 1), "957об");
check("одиночная, минус: 957 → 956об", stepPage("957", -1), "956об");
check("оборот, плюс: 8об → 9 (было 9об)", stepPage("8об", 1), "9");
check("оборот, минус: 8об → 8", stepPage("8об", -1), "8");
check("цепочка 8 → 8об → 9 → 9об",
      [1, 1, 1].reduce((v) => stepPage(v, 1), "8") + "|" + stepPage(stepPage("8", 1), 1), "9об|9");
check("первая страница, минус — остаётся", stepPage("1", -1), "1");
check("разворот с оборотом справа", stepPage("12-13об", 1), "13-14об");
check("пробелы вокруг дефиса сохраняются", stepPage("938об - 939", 1), "939об - 940");
check("пусто, плюс → 1", stepPage("", 1), "1");
check("пусто, минус → пусто", stepPage(null, -1), "");
check("ниже нуля не уходит", stepPage("0", -1), "0");
check("без чисел не меняется", stepPage("об", 1), "об");
check("нормализация: пробелы срезаются", normalizePage("  938об-939 "), "938об-939");
check("нормализация: пустое → null", normalizePage("   "), null);

console.log("\nПредохранитель «забытая страница» — Роман 07.10.2026");
// Шесть страниц по четыре записи — обычно 4; порог 150 % — шестая запись.
const usual = ["1", "2", "3", "4", "5", "6"].flatMap((p) => [p, p, p, p]);
const on = (n) => Array(n).fill("7");
check("на странице 4 записи, набирается пятая — молчит", pageOverflow([...usual, ...on(4)], "7"), null);
check("на странице 5 записей, набирается шестая — молчит (6 = 150 %)", pageOverflow([...usual, ...on(5)], "7"), null);
check("на странице 6 записей, набирается седьмая — предупреждает",
      JSON.stringify(pageOverflow([...usual, ...on(6)], "7")), JSON.stringify({ onPage: 6, usual: 4 }));
check("сменили страницу — молчит", pageOverflow([...usual, ...on(6)], "8"), null);
check("других страниц меньше пяти — судить не по чему",
      pageOverflow([...["1", "2", "3", "4"].flatMap((p) => [p, p]), ...on(9)], "7"), null);
check("страница на форме не указана — молчит", pageOverflow([...usual, ...on(9)], null), null);
check("записи без страницы в среднее не идут", pageOverflow([...usual, null, null, null, ...on(4)], "7"), null);
check("пробелы вокруг номера не мешают",
      pageOverflow([...usual, ...on(6)], " 7 ") !== null, true);

// Перелистывание скана (Роман 14.10.2026): разворот — как кнопка, страница — по листу.
for (const [from, by, want] of [
  ["938об-939", 1, "939об-940"], ["938об-939", -1, "937об-938"],
  ["938", 1, "938об"], ["938об", 1, "939"], ["939", -1, "938об"], ["938об", -1, "938"],
  ["12 об", 1, "13"], ["12об.", -1, "12"], ["0", -1, "0"], ["1", -1, "1"], ["2", -1, "1об"],
  ["", 1, null], [null, 1, null], ["   ", -1, null],
  ["л. 5", 1, "л. 6"], ["без номера", 1, "без номера"],
]) {
  const got = turnPage(from, by);
  const good = got === want;
  if (good) ok++; else fail++;
  console.log(`  ${good ? "[ок]    " : "[ОШИБКА]"} листание ${by > 0 ? "вперёд" : "назад"}: «${from}» → «${got}»${good ? "" : ` (ждали «${want}»)`}`);
}

console.log("\nШаг Alt+стрелок — Роман 15.10.2026");
check("короткое нажатие — 1/20 блока (было 1/4)", panStep(false, 0), 0.05);
check("короткое нажатие не зависит от времени", panStep(false, 5000), PAN_TAP);
check("удержание начинается медленно — 1/100", panStep(true, 0), PAN_CRAWL);
check("через полсекунды — ещё медленнее короткого нажатия", panStep(true, 500) < PAN_TAP / 2, true);
check("шаг растёт с удержанием", panStep(true, 1000) > panStep(true, 500), true);
check("к полутора секундам — полный шаг", panStep(true, 1500), PAN_TAP);
check("дальше не растёт", panStep(true, 9000), PAN_TAP);
// п. 50 (Олег 30.11.2026): Alt+плюс / Alt+минус — масштаб скана.
const k = (code, alt = true, ctrl = false) => zoomStep({ code, altKey: alt, ctrlKey: ctrl, metaKey: false }, false);
check("Alt+плюс цифровой клавиатуры — крупнее", k("NumpadAdd"), 1);
check("Alt+минус цифровой клавиатуры — мельче", k("NumpadSubtract"), -1);
check("Alt+«=» и Alt+«-» основного ряда — так же", [k("Equal"), k("Minus")].join(), "1,-1");
check("на Mac ⌥+«-» и ⌥+«=» — тире и «≠» полю, не масштаб", [zoomStep({ code: "Minus", altKey: true, ctrlKey: false, metaKey: false }, true),
  zoomStep({ code: "Equal", altKey: true, ctrlKey: false, metaKey: false }, true), zoomStep({ code: "NumpadAdd", altKey: true, ctrlKey: false, metaKey: false }, true)].join(), "0,0,1");
// п. 77 (Нинель 03.12.2026): на Mac без цифровой клавиатуры — ⌘+«=» / ⌘+«−».
const cmd = (code, alt = false) => zoomStep({ code, altKey: alt, ctrlKey: false, metaKey: true }, true);
check("на Mac ⌘+«=» — крупнее, ⌘+«−» — мельче", [cmd("Equal"), cmd("Minus")].join(), "1,-1");
check("⌘ с другой клавишей и ⌘+⌥ — не масштаб", [cmd("KeyS"), cmd("Equal", true)].join(), "0,0");
check("на Windows Ctrl/Win+«=» — не масштаб", zoomStep({ code: "Equal", altKey: false, ctrlKey: false, metaKey: true }, false), 0);
check("без Alt и с Ctrl — не масштаб", [k("NumpadAdd", false), k("NumpadAdd", true, true)].join(), "0,0");
check("крупнее и мельче — взаимно обратны", Math.abs(zoomFactor(1, false) * zoomFactor(-1, false) - 1) < 1e-9, true);
check("удержание — шаг мельче нажатия", zoomFactor(1, true) < zoomFactor(1, false) && zoomFactor(1, true) > 1, true);

console.log("\nЛисты PDF и TIFF — спринт 2 от 03.11.2026");
check("лист PDF — «имя.pdf · стр. 12»", sheetLabel("Ф627 МК 1875г.pdf#12"), "Ф627 МК 1875г.pdf · стр. 12");
check("картинка — как есть", sheetLabel("лист 1.jpg"), "лист 1.jpg");
check("«#» в имени PDF — номер с конца", pdfPage("Дело #3.PDF#2")?.file, "Дело #3.PDF");
check("«#» в имени картинки — не страница", pdfPage("лист #2.jpg"), null);
check("страница 0 — не лист", pdfPage("дело.pdf#0"), null);
check("PDF без номера — не лист", pdfPage("дело.pdf"), null);
check("TIFF отдаёт Rust", viaRust("Лист.TIFF") && viaRust("лист.tif"), true);
check("лист PDF отдаёт Rust, JPG — нет", viaRust("дело.pdf#1") && !viaRust("лист.jpg") && !viaRust("лист.png"), true);

// Задача 20 (Олег 27.11.2026): страница — по набранному файлу, а не сдвигом.
const files = ["титул.jpg", "1.jpg", "2.jpg", "3.jpg", "4.jpg", "5.jpg"];
const known = knownPages([{ page: "75", scan_file: "4.jpg" }, { page: "74", scan_file: "2.jpg" }, { page: "73", scan_file: "2.jpg" }]);
check("у файла с записями — страница последней записи на нём", pageForSheet(files, 2, known), "74");
check("файл без записей после набранного — сдвиг от него", pageForSheet(files, 3, known), "74об");
check("через лист — два шага", pageForSheet(files, 5, known), "75об");
check("свой набранный файл важнее сдвига", pageForSheet(files, 4, known), "75");
check("титул до набранных — страницу не трогать", pageForSheet(files, 0, known), "keep");
check("ничего не набрано — шаг на шаг", pageForSheet(files, 3, new Map()), "step");
check("разворот — шагом разворота", pageForSheet(["a", "b"], 1, new Map([["a", "96об-97"]])), "97об-98");

// «Скопировать полный путь» (Олег 02.12.2026).
check("полный путь — Windows", fullPath("D:\\Книги\\Горелое", "\\", "IMG_1.JPG"), "D:\\Книги\\Горелое\\IMG_1.JPG");
check("вложенная папка — разделителем системы", fullPath("D:\\Горелое", "\\", "1858/IMG_1.JPG"), "D:\\Горелое\\1858\\IMG_1.JPG");
check("лист PDF — сам файл", fullPath("/Users/n/Книги", "/", "дело.pdf#3"), "/Users/n/Книги/дело.pdf");
check("«#» в имени PDF — файл целиком", fullPath("/k", "/", "Дело #3.PDF#2"), "/k/Дело #3.PDF");
check("«#» в имени картинки — не страница", fullPath("/k", "/", "лист #2.jpg"), "/k/лист #2.jpg");
check("папка с разделителем на конце", fullPath("D:\\", "\\", "лист.jpg"), "D:\\лист.jpg");

console.log("\nПорядок строк списка по странице — п. 133, как book_order::page_key");
check("5 раньше 5об", comparePages("5", "5об") < 0, true);
check("5об раньше 6", comparePages("5об", "6") < 0, true);
check("9 раньше 10 (числом, не буквами)", comparePages("9", "10") < 0, true);
check("разворот 5об-6 — как 5об", comparePages("5об-6", "5об"), 0);
check("без страницы — раньше любой", comparePages(null, "1") < 0, true);
// Сообщение о новой версии (Александр 29.12.2026).
{
  const { isNewer } = await import("../src/newversion.ts");
  check("версия новее — и по второму, и по третьему числу", isNewer("v1.3.0", "1.2.9") && isNewer("v1.2.10", "1.2.9") && isNewer("v2.0", "1.9.9"), true);
  check("та же и прежняя — не новее", !isNewer("v1.2.1", "1.2.1") && !isNewer("v1.2", "1.2.0") && !isNewer("v1.2.0", "1.2.1"), true);
  check("непонятный номер — молчим", !isNewer("latest-test", "1.2.1") && !isNewer("", "1.2.1") && !isNewer("v1.3", "стенд"), true);
}

console.log(`\nИтог: успешно ${ok}, ошибок ${fail}`);
process.exit(fail ? 1 : 0);
