#!/usr/bin/env python3
"""
Регресс-тесты по инцидентам.

ПРАВИЛО ПРОЕКТА: инцидент не закрыт, пока на него нет механической проверки.

Сюда попадает каждая поломка, которая дошла до человека — до Романа или до тестировщиков.
Список ниже не история, а действующая защита: он не даёт вернуть то, что уже
один раз стоило людям времени.

Проверки нарочно грубые и дешёвые. Они смотрят на форму кода и конфигурации,
а не на поведение — поведение проверяют db/test_*.py. Задача здесь другая:
поймать возврат конкретной ошибки, даже если её вернут в другом месте.

Как добавлять. Новая функция incident_ГГГГММДД_короткое_имя(), в docstring —
что случилось, кто пострадал и чем это стоило. Регистрация в списке ИНЦИДЕНТЫ.

Запуск:
    python3 scripts/test_incidents.py
"""

import csv
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent

ok_count = 0
fail_count = 0


def check(title, condition, detail=""):
    global ok_count, fail_count
    if condition:
        ok_count += 1
        print(f"  [ок]     {title}" + (f" — {detail}" if detail else ""))
    else:
        fail_count += 1
        print(f"  [ОШИБКА] {title}" + (f" — {detail}" if detail else ""))


def _utf8_stdout() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass


def read(rel: str) -> str:
    p = REPO / rel
    return p.read_text(encoding="utf-8") if p.exists() else ""


def zip_text(rel: str, member: str) -> str:
    """Текст файла внутри zip (xlsx): образец Familio — какой версии."""
    import zipfile
    p = REPO / rel
    if not p.exists():
        return ""
    with zipfile.ZipFile(p) as z:
        return z.read(member).decode("utf-8") if member in z.namelist() else ""


def rust_all() -> str:
    """Весь код на Rust: программа (src-tauri/src) и крейт без окна
    (src-tauri/core/src). Проверки не должны зависеть от того, в каком из
    файлов живёт функция, — 01.10.2026 перенос кода в крейт уронил шесть
    проверок, хотя поведение не менялось (техдолг Д4)."""
    files = sorted((REPO / "src-tauri" / "src").glob("*.rs")) + sorted((REPO / "src-tauri" / "core" / "src").glob("*.rs"))
    return "\n".join(f.read_text(encoding="utf-8") for f in files)


def strip_comments(text: str) -> str:
    """Убирает комментарии: в них описаны прошлые ошибки, и проверки
    не должны ругаться на собственную летопись."""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"^\s*//.*$", "", text, flags=re.M)


def block_after(text: str, start: int, open_ch: str, close_ch: str) -> str:
    """Кусок кода от первой открывающей скобки до парной ей закрывающей.

    Окно фиксированной длины для этого не годится: 28.08.2026 проверяющий
    агент вставил молчаливый перехват ошибки рядом с настоящим, и проверка
    по окну в 400 символов увидела чужой report() и пропустила подделку.
    """
    i = text.find(open_ch, start)
    if i < 0:
        return ""
    depth = 0
    for j in range(i, len(text)):
        if text[j] == open_ch:
            depth += 1
        elif text[j] == close_ch:
            depth -= 1
            if depth == 0:
                return text[i:j + 1]
    return text[i:]


# ============================================================================



def body_of(text: str, head: str) -> str:
    """Тело функции TS/JS от заголовка до следующего верхнеуровневого `}`."""
    if head not in text:
        return ""
    rest = text[text.index(head):]
    end = rest.find("\n}\n")
    return rest if end < 0 else rest[:end]

def incident_20260813_baza_ne_doehala():
    """13.08.2026. Роман поставил новую версию поверх старой, база осталась
    от прошлой сборки, и половина программы молча не работала. Стоило трёх дней.

    Защита: обновление по отпечатку поставки. Отпечаток обязан считаться по
    справочникам, схеме и файлу миграции — иначе правки до человека не доедут.
    """
    build = read("db/build_seed.py")
    check("отпечаток поставки считается",
          "seed_stamp" in build)
    for part in ("seed", "schema.sql", "migrate.sql"):
        check(f"в отпечаток входит {part}", part in build)
    check("миграция существует и не пуста", len(read("db/migrate.sql")) > 500)
    check("проверка обновления у пользователя на месте",
          (REPO / "db/test_upgrade.py").exists())


def incident_20260813_molchalivyj_perehvat():
    """13.08.2026. Пустой перехват ошибки в интерфейсе превращал поломку
    в «просто ничего не происходит». Роман потерял целый цикл проверки.

    Защита: у всех перехватов должно быть сообщение человеку через report().
    """
    bad = []
    for f in sorted((REPO / "src").rglob("*.ts")) + sorted((REPO / "src").rglob("*.tsx")):
        code = strip_comments(f.read_text(encoding="utf-8"))
        for m in re.finditer(r"\.catch\(", code):
            body = block_after(code, m.start(), "(", ")")
            if "report(" not in body:
                bad.append(f"{f.name}: .catch{body[:60].strip()}")
    check("нет перехватов ошибок без сообщения человеку", not bad, "; ".join(bad[:3]))
    check("есть общий приёмник ошибок", "export function report" in read("src/errors.ts"))


def incident_20260817_kirillica_i_lower():
    """17.08.2026 и повторно 28.08.2026. В SQLite lower() и COLLATE NOCASE
    понимают только латиницу: на кириллице поиск молча возвращает ноль строк.
    Правило было записано — и нарушено в тот же день в собственной проверке.

    Защита: этих конструкций не должно быть в запросах к данным.
    """
    for rel in ("db/statements.sql", "db/schema.sql", "db/migrate.sql"):
        text = read(rel)
        check(f"{rel} без COLLATE NOCASE", "COLLATE NOCASE" not in text.upper())
    rust = rust_all()
    check("в коде на Rust нет lower() в запросах", "lower(" not in rust)
    check("нормализация своя, не средствами SQLite", "pub fn normalize(" in rust)
    check("её поведение проверяет тест крейта (NFC, «ё», пробелы)",
          "fn nfc()" in read("src-tauri/core/src/text.rs"))
    check("нормализация есть в build_seed.py", "def norm" in read("db/build_seed.py"))


def incident_20260824_np_iskalos_ne_tam():
    """24.08.2026. Поле «НП» искало населённые пункты в плоских перечнях lookup,
    где их нет и быть не может — они в таблице place. Поле молчало три недели,
    по четыре раза на каждую запись. Роман принял поломку за недоделку.

    Защита: запросы подсказок обязаны жить в statements.sql, а не в коде,
    и населённые пункты обязаны браться из своей таблицы.
    """
    sql = read("db/statements.sql")
    # Имена блоков сверяем построчно и целиком: подстрока пропустила бы
    # переименование suggest_place → suggest_place_X.
    names = {ln.strip()[4:].strip() for ln in sql.splitlines() if ln.strip().startswith("-- @")}
    for block in ("suggest_ranked", "suggest_place", "suggest_first_name",
                  "suggest_patronymic", "suggest_lookup"):
        check(f"блок {block} в statements.sql", block in names)
    check("населённые пункты ищутся в таблице place",
          "FROM place" in sql.split("-- @suggest_place")[1].split("-- @")[0])
    rust = rust_all()
    body = rust.split("fn suggest(", 1)[-1].split("\n}\n", 1)[0]
    check("в suggest() не осталось своего SELECT", "SELECT" not in body.upper())


def incident_20260827_spisok_ne_pryatalsya():
    """24 и 27.08.2026, одна жалоба дважды. Подсказки уходят на каждое нажатие;
    при выборе строки предыдущий запрос ещё в пути и, вернувшись, открывает
    список заново. В первый раз починили не ту причину.

    Защита: закрытие списка обязано увеличивать счётчик запросов, иначе
    устаревший ответ считается актуальным.
    """
    for name in ("IofField.tsx", "Suggest.tsx"):
        code = strip_comments(read(f"src/{name}"))
        m = re.search(r"(closeSuggestions|closeList)\s*(\(\)\s*\{|=\s*\(\)\s*=>\s*\{)", code)
        check(f"{name}: есть отдельная функция закрытия списка", m is not None)
        if m:
            # Тело берём по балансу скобок: вложенный блок внутри функции
            # не должен обрывать проверку на первой закрывающей.
            body = block_after(code, m.start(), "{", "}")
            check(f"{name}: закрытие отменяет отправленные запросы",
                  "seq.current" in body)


def incident_20260827_vypusk_bez_ustanovshchikov():
    """27.08.2026. Выпуск latest-test ушёл к Роману без единого установщика,
    а конвейер отрапортовал успех: шаги проверяли, что команда вернула ноль,
    а не что человеку есть что скачать. Роман потерял день.

    Защита: сборка обязана падать, если установщиков нет, и обязана после
    выкладки спросить у GitHub, что реально лежит на странице выпуска.
    """
    wf = read(".github/workflows/build.yml")
    check("сборка падает без установщика Windows",
          "Нет установщика Windows" in wf)
    check("сборка падает без установщика macOS",
          "Нет установщика macOS" in wf)
    check("после выкладки проверяется состав выпуска",
          "gh release view" in wf and "--json assets" in wf)
    # Проверка обязана быть именно после выкладки: недостаточно посчитать файлы
    # в папке, надо спросить у GitHub, что видно на странице.
    after = wf.split("gh release create", 1)[-1]
    check("после создания выпуска проверяется, что видит человек",
          "gh release view" in after and "\\.exe$" in after and "\\.dmg$" in after)


def incident_20260828_pricht_dopushchenie():
    """28.08.2026. Причт свернули, решив, что он «меняется раз в дело».
    На первой же настоящей странице он сменился в 82% записей. Допущение
    о материале вывели, а не проверили.

    Защита формальная: правило записано в CLAUDE.md, и оттуда его читает
    каждая сессия и проверяющий агент. Проверить сам факт проверки допущений
    механически нельзя — можно только не дать правилу потеряться.
    """
    claude = read("CLAUDE.md")
    check("правило про допущения о материале записано",
          "на самом материале" in claude)
    check("правило про повторную жалобу записано",
          "жалоба дважды" in claude)
    check("правило про проверку результата, а не кода возврата",
          "команда вернула ноль" in claude)


def incident_20260828_pravilo_ispolneno_bukvalno():
    """28.08.2026. «Проверь, на какой коммит указывает тег» было исполнено
    дословно — а страницу, которую откроет Роман, никто не открыл. Установщиков
    на ней не было.

    Защита: в CLAUDE.md прямо сказано открывать страницу выпуска глазами,
    и то же требование стоит в задании проверяющего агента.
    """
    claude = read("CLAUDE.md")
    check("в CLAUDE.md требуется открыть страницу выпуска",
          "открой страницу выпуска" in claude.lower())
    agent = read(".claude/agents/проверяющий.md")
    check("проверяющий агент заведён", len(agent) > 500)
    check("агент обязан смотреть страницу выпуска глазами",
          "releases/tag/latest-test" in agent)
    check("агент не должен верить пересказу",
          "Не верь пересказу" in agent)
    # Проверка, которую можно молча выкинуть из конвейера, — не защита.
    wf = read(".github/workflows/build.yml")
    check("сами регресс-тесты стоят в конвейере",
          "scripts/test_incidents.py" in wf)


# ============================================================================

def incident_20260913_schyot_v_muzhskuyu_kolonku():
    """Найдено 28.08.2026 при наборе настоящих сканов, исправлено 13.09.2026.
    Форма всегда писала счёт в мужскую колонку независимо от пола ребёнка.
    Половина записей ложилась с неверным номером, на экране не видно,
    выгрузка в Familio ушла бы с ошибкой.

    Защита: раскладка вынесена в чистую функцию src/count.ts, форма обязана
    пользоваться ею, а не писать в колонки напрямую; функция проверяется
    отдельным тестом, который стоит в конвейере.
    """
    form = strip_comments(read("src/BirthForm.tsx"))
    check("форма раскладывает счёт через splitCount", "splitCount(" in form)
    check("в форме нет прямой записи счёта в мужскую колонку",
          not re.search(r"no_male:\s*count\b", form))
    check("в форме нет буквального null в женской колонке",
          not re.search(r"no_female:\s*null", form))
    count_ts = read("src/count.ts")
    check("при неизвестном поле функция отказывается", "return null" in count_ts)
    check("тест функции есть", (REPO / "scripts/test_count.mjs").exists())
    check("тест функции стоит в конвейере",
          "scripts/test_count.mjs" in read(".github/workflows/build.yml"))


# ============================================================================

def incident_20260913_ctrl_enter_pri_otkrytom_spiske():
    """Найдено проверяющим агентом 13.09.2026 на стенде, до выкладки.
    Ctrl+Enter при открытом списке подсказок: поле подставляло выбранное
    («Бухарино»), но событие всплывало до сохранения, и запись уходила
    с недобранным «Бух» — в place заводился НП «Бух», в person_index
    запоминалась персона с ним. Порча данных, на экране незаметная.

    Защита: поля с подсказкой при Ctrl+Enter и открытом списке только
    подставляют и гасят всплытие; сохранение — следующим Ctrl+Enter, когда
    списка уже нет. Живой сценарий прогоняется стендом (не в репозитории).
    """
    for f in ("src/Suggest.tsx", "src/IofField.tsx"):
        src = strip_comments(read(f))
        i = src.find('e.key === "Enter"')
        block = src[i:i + 400] if i >= 0 else ""
        check(f"{f}: Ctrl+Enter при открытом списке гасит всплытие",
              "stopPropagation()" in block and "ctrlKey" in block)
    form = strip_comments(read("src/BirthForm.tsx"))
    check("сохранение по Ctrl+Enter висит на обёртке формы, а не на полях",
          "function hotkeys" in form and "onKeyDown={hotkeys}" in form)


# ============================================================================

def incident_20260914_arhiv_ne_gruzitsya_na_windows():
    """Роман, 14.09.2026: «Архив не загрузился — ожидался файл архива,
    а пришло что-то другое». Команда import_archive ждала сырое тело запроса
    (tauri::ipc::Request → InvokeBody::Raw). На Windows fetch на ipc.localhost
    у WebView2 не прошёл, Tauri молча упал на postMessage, где всё уходит
    JSON-ом, — и тело пришло не сырым. В песочнице это не воспроизвести:
    стенд не Tauri, cargo build невозможен.

    Защита: байты передаются обычным аргументом Vec<u8>; сырое тело в
    командах не используется. Живой прогон — сквозной проверкой на
    Windows-раннере (scripts/e2e/, msedgedriver «attach»), она стоит в конвейере перед выкладкой.
    """
    rs = strip_comments(rust_all())
    check("команды не принимают сырое тело запроса",
          "tauri::ipc::Request" not in rs and "InvokeBody::Raw" not in rs)
    i = rs.find("fn import_archive(")
    check("import_archive принимает bytes: Vec<u8>",
          i >= 0 and "bytes: Vec<u8>" in rs[i:i + 200])
    # С 05.10.2026 блок архива живёт в своём файле (экран «О программе»).
    ts = strip_comments(read("src/ArchiveBlock.tsx"))
    check("интерфейс передаёт байты аргументом { bytes }",
          'invoke<ImportReport>("import_archive", { bytes })' in ts)
    wf = read(".github/workflows/build.yml")
    check("сквозная проверка на Windows стоит в конвейере",
          "msedgedriver" in wf and "scripts/e2e/windows.py" in wf)
    check("сквозная проверка перезапускает приложение (форма продолжает с места)",
          "def resumed(" in read("scripts/e2e/windows.py"))


# ============================================================================

def incident_20260915_neskolko_spiskov_razom():
    """Роман, 15.09.2026: «при выборе отца, матери или восприемника открывается
    сразу несколько списков, которые приходится протыкивать мышкой». Три снимка.
    Списки открывались на любое изменение значения поля, включая программную
    подстановку (НП, звание, жена по мужу, причт из списка).

    Защита: в обоих полях с подсказкой список открывается только после
    onChange с клавиатуры (флаг typed). Живой сценарий — _стенд/lists.mjs.
    """
    for f in ("src/Suggest.tsx", "src/IofField.tsx"):
        src = strip_comments(read(f))
        check(f"{f}: есть флаг набора с клавиатуры", "typed = useRef(false)" in src)
        check(f"{f}: onChange поля ставит флаг", "typed.current = true;" in src)
        check(f"{f}: без флага эффект список не открывает", "if (!byKeyboard) return;" in src)
    sql = read("db/statements.sql")
    check("частоты имён фильтруются по полу (usage_gender_filter)",
          "-- @usage_gender_filter" in sql and "{usage_gender}" in sql)
    check("тест 4б на имена из частот есть", "4б" in read("db/test_suggest.py"))


# ============================================================================

def incident_20260918_razbor_stiraet_poslednyuyu_bukvu():
    """Сквозная проверка на Windows, сборка #27, 18.09.2026: робот набрал
    «Мария», в поле осталось «Мари». Асинхронный разбор имени (parse_iof)
    отдавал родителю значение, с которым был вызван, — ответ на «Мари»
    приходил после последней буквы и перезаписывал поле. При быстром наборе
    то же случилось бы у Романа.

    Защита: у разбора счётчик запросов, как у подсказок; устаревший ответ
    отбрасывается. Живой сценарий — e2e шаг 5 на Windows.
    """
    src = strip_comments(read("src/IofField.tsx"))
    i = src.find('invoke<Parsed>("parse_iof"')
    block = src[max(0, i - 200):i + 400] if i >= 0 else ""
    check("разбор имени нумерует запросы", "parseSeq.current" in block)
    check("устаревший ответ разбора отбрасывается",
          "if (mine !== parseSeq.current) return;" in block)


# ============================================================================

def incident_20260922_prichjt_bez_imeni():
    """Проверяющий 22.09.2026: после перезапуска (с 21.09) и при правке записи
    персоны поднимались в форму без разбора ИОФ, а причт при этом свёрнут —
    поле не смонтировано, разбора нет, payload() писал имя и фамилию NULL.
    У Романа записи после перезапуска ушли с причтом «только звание».

    Защита: перед сохранением персона без разбора разбирается той же командой
    parse_iof (withParsed); число пострадавших записей считается при
    обновлении и показывается на «О программе».
    """
    form = strip_comments(read("src/BirthForm.tsx"))
    check("перед сохранением персоны без разбора разбираются", "async function withParsed(" in form)
    i = form.find("async function saveNow()")  # save() — только замок от второго Ctrl+Enter (п. 223)
    check("save() ждёт разбор всех персон", i >= 0 and "map(withParsed)" in form[i:i + 1200])
    check("записи с причтом без имени считаются при обновлении",
          "repair_clergy_noname" in read("db/migrate.sql"))
    check("… и показываются на «О программе»", "clergy_noname_entries" in read("src/App.tsx"))


def incident_20260924_sverka_ne_vezde():
    """Роман 24.09.2026: сверка имени не срабатывала у матери и восприемников —
    поле заполнялось не с клавиатуры (жена по мужу, персона из подсказки),
    фокус уходил к следующему пустому полю, «выхода из поля» не было.
    И Ctrl+Enter в окне сверки подставлял первое похожее имя, а следующий
    Ctrl+Enter сохранял запись с ним.

    Защита: разбор, пришедший не с клавиатуры, сразу идёт в ту же проверку
    (decide), что и уход из поля; в окне Enter с Ctrl/Cmd не выбирает.
    """
    iof = strip_comments(read("src/IofField.tsx"))
    check("разбор не с клавиатуры сверяется сразу",
          "if (!byKeyboard && value.trim() && inputEl.current?.offsetParent != null)" in iof)
    # 27.09.2026: только видимое поле — причт общий для трёх форм, скрытые
    # не должны открывать окна сверки на чужой набор.
    check("уход из поля и автоподстановка — одна логика decide()",
          "function decide(" in iof and "decide(p, text)" in iof)
    res = strip_comments(read("src/NameResolve.tsx"))
    check("Ctrl+Enter в окне сверки не выбирает", "if (!e.ctrlKey && !e.metaKey) pick()" in res)
    check("кнопки «Новое имя» нет (имена только из справочника)", "Новое имя" not in res)


def incident_20260924_pravka_sterla_pometku():
    """Проверяющий 24.09.2026, до выкладки: первая версия чистки пометок сверки
    помнила слово из прошлой записи и при открытии другой записи на правку
    стирала её «Имя в документе: …» — после сохранения пометка пропадала из
    базы. И при стирании отца уходил любой НП матери, совпадающий с отцовским,
    а при перенаборе отца не возвращался.

    Защита: трогается только та пометка, что дописана в этом блоке, и только
    пока она есть в примечании; НП матери убирается, только если он был
    скопирован от отца, при перенаборе отца копируется снова.
    """
    pb = strip_comments(read("src/PersonBlock.tsx"))
    check("чистка пометки сверяет её точный текст", "parts.includes(want.note)" in pb)
    form = strip_comments(read("src/BirthForm.tsx"))
    check("НП матери помнит, что скопирован от отца", "copiedPlace.current" in form)
    check("при новой или открытой записи память сбрасывается",
          form.count("copiedPlace.current = null") >= 2 and form.count("childDocFor.current = {}") >= 2)


def incident_20260925_otchestvo_bez_familii():
    """Роман 25.09.2026: «Иван Пискарев» без фамилии не сверялся — второе
    слово считалось фамилией; с фамилией сверялось. Курсор после выбора отца
    и подстановки матери вставал в ИОФ матери, а не восприемника. «Стр.» на
    100% показывала «93» вместо «938об-939».

    Защита: отчество спрашивается и без фамилии; после подстановки жены
    курсор переносится к восприемнику; первая строка — узкие год и счёт,
    страница не уже 10em, при нехватке места перенос строки.
    """
    rust = strip_comments(rust_all())
    check("отчество без фамилии сверяется", "rest.len() >= 2 && looks_like_patronymic" not in rust
          # «&& !book» — отчество «как в книге» (п. 116, 14.12.2026) не спрашивается.
          and re.search(r"!not_patr (&& !book )?&& \(?looks_like_patronymic\(first_rest\)", rust) is not None)
    form = strip_comments(read("src/BirthForm.tsx"))
    check("после подстановки жены — к первому восприемнику", "god1Iof.current?.focus()" in form)
    css = read("src/styles.css")
    check("«Стр.» не уже 10em, строка переносится",
          ".row.tight .field.wide { flex: 1 1 10em; min-width: 10em; }" in css and ".row.tight { flex-wrap: wrap;" in css)


def incident_20260925_lishnij_parametr():
    """Ревьюер 25.09.2026, до выкладки: переименование НП в собранной программе
    падало всегда — во все три блока place_rename_* передавался :name_norm, а
    в двух его нет; rusqlite на лишний именованный параметр отвечает ошибкой
    (InvalidParameterName). Python-тест те же блоки гонял через sqlite3, а он
    лишние ключи словаря прощает — «тест, который не ходит через Rust».

    Защита — механическая, на весь класс: у каждого вызова
    statement("X") … named_params! { … } в коде на Rust набор параметров
    обязан входить в набор параметров блока X в statements.sql. С 30.09.2026 —
    во всех файлах src-tauri/src (выгрузка живёт в export.rs).
    """
    rust = rust_all()
    text = read("db/statements.sql")
    blocks, name, buf = {}, None, []
    for line in text.splitlines():
        m = line.strip()
        if m.startswith("-- @"):
            if name:
                blocks[name] = "\n".join(buf)
            name, buf = m[4:].strip(), []
        elif name is not None and not m.startswith("--"):
            buf.append(re.sub(r"'[^']*'", "''", line))
    if name:
        blocks[name] = "\n".join(buf)
    calls = re.findall(r'statement\("(\w+)"\)\?[^;]{0,200}?named_params!\s*\{(.*?)\}', rust, re.S)
    check("вызовы с именованными параметрами найдены", len(calls) >= 20, f"{len(calls)}")
    bad = []
    for block, params in calls:
        passed = set(re.findall(r'":(\w+)"', params))
        declared = set(re.findall(r":(\w+)", blocks.get(block, "")))
        extra = passed - declared
        if block not in blocks or extra:
            bad.append(f"{block}: {sorted(extra) or 'нет блока'}")
    check("ни одному блоку не передаётся лишний параметр", not bad, "; ".join(bad))
    # Имя блока переменной (как было в цикле по place_rename_*) проверка выше
    # не видит — такие вызовы только без параметров или с выбором из литералов.
    loose = [m for m in re.findall(r"statement\((\w+)\)", rust) if m not in ("name",)]
    check("имя блока в statement() — литерал, не переменная", not loose, ", ".join(loose))


def incident_20260927_otchyot_27_09():
    """Роман и Mike 27.09.2026: у причта ИОФ не сверялось как у всех (исключение
    #35); причт в каждом разделе свой; «Запись пустая» пугала «это не ваша
    ошибка, пришлите текст»; память персон задваивала людей без места;
    e2e находил поле в скрытой форме; сборка предупреждала «STATIC_VCRUNTIME
    is deprecated» (CLI 2.11 ставил устаревшую переменную).

    Защита: исключения для причта нет; причт восстанавливает один
    ClergyProvider (раздел 0 — любой); проверки заполнения идут через warn();
    person_remember пишет пустую строку вместо NULL; e2e ищет видимый
    элемент; @tauri-apps/cli в lock-файле не 2.11.*.
    """
    iof = strip_comments(read("src/IofField.tsx")) + strip_comments(read("src/PersonBlock.tsx"))
    check("у причта сверка ИОФ как у всех (surnameSecond нет)", "surnameSecond" not in iof)
    forms = {f: strip_comments(read(f"src/{f}")) for f in ("BirthForm.tsx", "MarriageForm.tsx", "DeathForm.tsx")}
    check("формы не восстанавливают причт сами — общий ClergyProvider",
          all('"last_clergy"' not in t and "useFormClergy" in t for t in forms.values()))
    clergy = strip_comments(read("src/clergy.tsx"))
    check("общий причт — последняя запись любого раздела", '"last_clergy", { section: 0 }' in clergy)
    check("«Запись пустая» и «Не указан год» — предупреждение, не поломка",
          all('report("Запись пустая"' not in t and 'report("Не указан год"' not in t for t in forms.values())
          and all('warn("Запись пустая"' in t for t in forms.values()))
    bar = read("src/ErrorBar.tsx")
    check("у предупреждения нет «пришлите текст»", "error.warn" in bar)
    stm = read("db/statements.sql")
    check("память персон без NULL в UNIQUE", "coalesce(:place, ''), coalesce(:rank, '')" in stm)
    check("обновление сливает старые дубли памяти персон", "DELETE FROM person_index" in read("db/migrate.sql"))
    check("память причта — тоже без NULL в UNIQUE (ревьюер)",
          "VALUES (:iof, :iof_norm, coalesce(:rank, ''), 1," in stm and "DELETE FROM clergy_index" in read("db/migrate.sql"))
    pb = strip_comments(read("src/PersonBlock.tsx"))
    check("«+ примечание» не внутри заголовка — e2e ищет h2 по тексту «Отец»",
          "{titleExtra}{noteLink" not in pb)
    e2e = read("scripts/e2e/windows.py")
    check("e2e ищет видимое поле (формы скрыты hidden)", "def shown(" in e2e and "return shown(driver" in e2e)
    app = strip_comments(read("src/App.tsx"))
    check("автопрокрутка только для полей — щелчок по кнопке не теряется (e2e #36)",
          'el.matches("input, textarea, select")' in app and ".savebar" in app)
    lock = read("package-lock.json")
    m = re.search(r'"node_modules/@tauri-apps/cli":\s*\{\s*"version":\s*"([\d.]+)"', lock)
    ver = m.group(1) if m else "?"
    check("@tauri-apps/cli не 2.11.* (устаревший STATIC_VCRUNTIME)", m is not None and not ver.startswith("2.11."), ver)


def incident_20260927_molchalivoe_sohranenie():
    """e2e сборки #36 (27.09.2026): «Сохранить изменения» после перезапуска
    ничего не сделала и ничего не сказала. Причина на стенде не
    воспроизведена; вероятная — автопрокрутка по фокусу на кнопке.

    Защита: автопрокрутка только для полей; непойманные ошибки — в полосу;
    e2e правит и сохраняет записи во всех трёх разделах и печатает
    подробности при провале. Окна — в body (portal), фокус из формы в окно
    не уводится, первые мгновения окно не принимает набор.
    """
    main = strip_comments(read("src/main.tsx"))
    check("непойманные ошибки — в полосу", "unhandledrejection" in main and "report(" in main)
    e2e = read("scripts/e2e/windows.py")
    check("e2e правит записи в браках и смертях",
          'edit_and_save(driver, wait, m, ".marriage"' in e2e and 'edit_and_save(driver, wait, d, ".death"' in e2e)
    check("e2e проверяет, что окно на экране", "окно целиком на экране по высоте" in e2e)
    modal = strip_comments(read("src/Modal.tsx"))
    check("окно — через createPortal в body", "createPortal(" in modal and "document.body" in modal)
    check("окно первые мгновения не принимает набор",
          "onKeyDownCapture" in modal and '"beforeinput"' in modal and "GUARD_MS" in modal)
    app = strip_comments(read("src/App.tsx"))
    check("Shift+Enter на «Сохранить» — назад, а не сохранение", 'e.key === "Enter" && e.shiftKey' in app)
    iof = strip_comments(read("src/IofField.tsx"))
    check("окно сверки снимается сразу (flushSync) — фокус не теряется", "flushSync(() => setResolve(null))" in iof)
    check("скрытая форма не открывает окно после проверки", "inputEl.current?.offsetParent == null" in iof)
    rust = strip_comments(rust_all())
    check("звания причта — в перечень rank_clergy", 'is_clergy(&person.role_code) { "rank_clergy" }' in rust)
    focus = strip_comments(read("src/focus.ts"))
    check("переход из формы при открытом окне не уводит фокус из окна",
          'document.querySelector(".modal")) return []' in focus)


def incident_20260928_spisok_vslepuyu():
    """Роман 28.09.2026: «в выпадающем списке ИОФ при использовании стрелок
    фокус перемещается на нижние строки, но сам список не прокручивается …
    пользователь выбирает элементы вслепую». У НП и званий (Suggest) и в окне
    сверки прокрутка была, у ИОФ — нет.

    Защита: активная строка списка ИОФ прокручивается в видимую область —
    и у персон, и у слов.
    """
    # С 01.10.2026 прокручивается сам список (scrollInList), а не страница.
    iof = strip_comments(read("src/IofField.tsx"))
    check("строки списка ИОФ прокручиваются за стрелками — и персоны, и слова",
          iof.count("scrollInList") >= 3)
    for f in ("src/Suggest.tsx", "src/NameResolve.tsx"):
        check(f"{f}: прокрутка к активной строке на месте", "scrollInList" in read(f))
    focus = strip_comments(read("src/focus.ts"))
    check("прокручивается список, а страница — только если строка за краем окна",
          "list.scrollTop" in focus and "window.innerHeight" in focus)


# Поломки, которые уже известны, но ещё не исправлены. Проверка приходит вместе
# с починкой — до этого момента инцидент живёт здесь и печатается при каждом
# прогоне, чтобы о нём нельзя было забыть. Пустой список — хорошая новость.
ОТКРЫТЫЕ = [
    # 13.09.2026: Роман ответил, что сворачивание причта удобно. Инцидентом это
    # больше не считается — кнопка выбора становится доступной всегда,
    # см. spec/2026-09-13-sem-pravok.md, п. 6.
]

def incident_20260930_python_314():
    """Mike 29.09.2026: db/test_parse.py упал на Mac с Python 3.14 —
    именованный параметр (:name_norm) получал значения списком. В 3.12 это
    было только предупреждением, и конвейер на 3.12 оставался зелёным.

    Защита: быстрая проверка в конвейере идёт на 3.14; в тестах базы
    запросы с именованными параметрами получают словарь.
    """
    wf = read(".github/workflows/build.yml")
    check_job = wf[wf.index("  check:"):wf.index("  build:")]
    check("быстрая проверка в конвейере — на Python 3.14",
          'python-version: "3.14"' in check_job)
    tp = read("db/test_parse.py")
    check("test_parse передаёт именованные параметры словарём",
          "db.execute(q, a).fetchone()" not in tp and "isinstance(a[0], dict)" in tp)


def incident_20260930_umershij_bez_imeni():
    """Роман 30.09.2026: запись о смерти неизвестного («тело неизвестного
    человека мужеского пола») нельзя было сохранить — сверка ИОФ требовала
    имя. И стенд #39 поймал первую версию флажка: локальная переменная
    unknown в save() закрывала флажок, и форма снова говорила «Запись пустая».

    Защита: флажок «личность не установлена» (nameless) пропускает пустой
    ИОФ; имени, совпадающего с локальными переменными save(), у него нет;
    выгрузка не теряет умершего без имени.
    """
    form = strip_comments(read("src/DeathForm.tsx"))
    check("флажок «личность не установлена» есть", "личность не установлена" in form
          and "const [nameless, setNameless]" in form)
    check("пустой ИОФ сохраняется при флажке", "if (!d.iof.trim() && !nameless)" in form)
    check("при «Открыть» флажок восстанавливается по пустому ИОФ", "setNameless(!!dm && !iof(dm))" in form)
    sql = read("db/statements.sql")
    check("лист «МК» не отбрасывает умершего без имени",
          "(x.iof_b <> '' OR x.role_code = 'deceased')" in sql)


def incident_20261001_excel_vosstanovlenie():
    """Роман 01.10.2026: выгрузка в Familio открывалась в Excel с «Ошибка в
    части содержимого… Выполнить попытку восстановления?». Причина:
    drop_children() в xlsx.rs, убирая запись о calcChain из
    [Content_Types].xml, собирала обёртку заново из одних <Override> и теряла
    все <Default> (типы .rels, .xml, .bin, .vml). openpyxl, Numbers и разбор
    XML в e2e это прощали — «проверено» было не тем, чем откроет человек.

    Защита: drop_children вырезает только нужные элементы; тест xlsx.rs
    сверяет число <Default> с образцом; e2e на Windows гоняет оба файла
    выгрузки через валидатор Open XML (scripts/xlsx-validate).
    """
    # Поведение проверяет тест крейта (fills_familio: число <Default> как в
    # образце) — и теперь он идёт в быстрой проверке конвейера, как и
    # валидатор Open XML на файлах, выгруженных из тестовой базы.
    rs = read("src-tauri/core/src/xlsx.rs")
    check("тест крейта сверяет <Default> с образцом",
          'elements(&ct, "Default").len(), elements(&template_ct, "Default").len()' in rs)
    wf = read(".github/workflows/build.yml")
    check_job = wf[wf.index("  check:"):wf.index("  build:")]
    check("тесты крейта идут в быстрой проверке конвейера", "cargo test -p genmetric-core" in check_job)
    check("быстрая проверка выгружает тестовую базу и гонит файлы через валидатор",
          "export_real" in check_job and check_job.count("scripts/xlsx-validate") >= 3)
    e2e = read("scripts/e2e/windows.py")
    check("e2e проверяет оба файла выгрузки валидатором Open XML",
          'validate_xlsx(path, "Familio"' in e2e and 'validate_xlsx(path, "Excel")' in e2e)
    check("валидатор в репозитории", "OpenXmlValidator" in read("scripts/xlsx-validate/Program.cs"))
    check("провал валидатора не превращается в пропуск",
          "валидатор не запустился" in e2e and "r.returncode == 0" in e2e)


def incident_20261001_pustye_mesta():
    """Роман 01.10.2026: в выгрузке Familio на листе location пусты тип,
    губерния, уезд, волость и ссылка, в листах данных пуст full_location, а
    person_location заполнен «лишь частично». Записи ссылались на строку
    пункта без подробностей: пункт пришёл одним названием (архив, набор
    руками), а подробности поставки до него не доезжали — либо строка поставки
    лежала рядом «двойником».

    Защита: обновление дозаполняет пункт без единой подробности; выгрузка
    берёт подробности у самой полной строки с тем же названием (x_place), а
    без них пишет название; place_find выбирает полную строку. Поведение —
    в db/test_upgrade.py и db/test_export.py (§10).
    """
    mig = read("db/migrate.sql")
    check("обновление дозаполняет подробности пунктов из поставки",
          "UPDATE OR IGNORE main.place" in mig and "FROM seed.place s" in mig)
    check("…и не трогает набранное руками полное место",
          "trim(coalesce(main.place.full_location, '')) = ''" in mig)
    sql = strip_comments(read("db/statements.sql"))
    check("выгрузка берёт лучшую строку пункта по названию", "CREATE TEMP TABLE x_place" in sql
          and "LEFT JOIN place p ON p.id = xp.best_id" in sql)
    check("полное место не бывает пустым при известном пункте",
          "coalesce((SELECT nullif(trim(xc.full_loc), '') FROM x_place xc WHERE xc.id = p.id)," in sql
          and "AS place_full" in sql)
    te = read("db/test_export.py")
    check("поведение проверяется в test_export (двойник и пункт без подробностей)",
          "двойник: person_location" in te and "пункт без подробностей: person_location" in te)
    # С 08.10.2026 пунктов в поставке нет: подробности пункту даёт карточка, а
    # обновление чужих подробностей не подставляет.
    check("…и в test_upgrade", "пункт из архива без подробностей остался как был" in read("db/test_upgrade.py"))


def incident_20261002_odno_delo_na_vse_gody():
    """Разбор Excel Романа 02.10.2026: реквизиты дела (фонд, опись, дело) были
    одни на всю базу, а у каждого года книги своё архивное дело — у него 1889
    год «Ф.56 Оп.31 Д.11», 1890 — «Д.12». Выгрузка в Familio поставила бы всем
    годам одно дело; после импорта тринадцати лет — тем более.

    Защита: запись привязывает к делу своего года книги программа, а не форма
    (records.rs); новому году дело заводится копией с напоминанием; запросы
    «в своё дело» смотрят в приход. Поведение — db/test_entry.py (§9г),
    db/test_upgrade.py, db/test_export.py и тест импорта в крейте.
    """
    rec = strip_comments(read("src-tauri/core/src/records.rs"))
    check("дело записи выбирает программа по году книги",
          "case_for_year(conn, year)" in rec and "entry.rite_year.or(entry.event_year)" in rec)
    sql = strip_comments(read("db/statements.sql"))
    blocks = dict(re.findall(r"-- @(\w+)\n(.*?)(?=\n-- @|\Z)", read("db/statements.sql"), re.S))
    check("запросы дела на год есть", all(b in blocks for b in
          ("case_current", "case_years", "case_for_year", "case_adopt_year", "case_copy_for_year", "case_spread_parish")))
    check("правка записи переносит её в дело своего года", "case_id = :case_id" in blocks.get("entry_update", ""))
    for name in ("entry_list", "last_clergy", "birth_father", "infant_suggest"):
        check(f"«{name}» смотрит в приход, а не в дело года", ":case_id" not in strip_comments(blocks.get(name, ":case_id")))
    check("у установленной программы записи разных лет получают свои дела",
          "INSERT INTO mk_case" in read("db/migrate.sql") and "UPDATE entry SET case_id" in sql + read("db/migrate.sql"))
    forms = [strip_comments(read(f"src/{f}")) for f in ("BirthForm.tsx", "MarriageForm.tsx", "DeathForm.tsx")]
    check("формы не решают, к какому делу запись, и напоминают о новом годе",
          all("new_case_year" in t and "caseId: mkCase.id" not in t for t in forms))
    # С 01.12.2026 (схема 15) — архивные дела: «Дела» и «Исправить» в окне.
    check("экран «Дело» показывает дела прихода и даёт исправить реквизиты дела (задача 16)",
          '"arch_list"' in read("src/CaseHeader.tsx") and "data-case-fix={r.case.id}" in read("src/CaseHeader.tsx"))
    check("поведение проверено: test_entry, test_upgrade, test_export",
          "9г. Дело — на год книги" in read("db/test_entry.py")
          and "дело на год: у 1896 и 1897 годов" in read("db/test_upgrade.py")
          and "дело на год: у 1886 года" in read("db/test_export.py"))

    # Тот же класс, что 25.09 («тест, который не ходит через Rust»): окно зовёт
    # команду, которой в программе нет, — видно только в собранной программе.
    front = "".join(f.read_text(encoding="utf-8") for f in sorted((REPO / "src").glob("*.ts*")))
    called = set(re.findall(r'invoke(?:<[^(]*>)?\(\s*"(\w+)"', front))
    main_rs = read("src-tauri/src/main.rs")
    handler = main_rs[main_rs.index("generate_handler!["):]
    registered = set(re.findall(r"(?:\w+::)?(\w+)\s*[,\]]", handler[:handler.index("]")] + "]"))
    missing = sorted(called - registered)
    check("каждая команда, которую зовёт окно, зарегистрирована в программе", len(called) >= 30 and not missing,
          ", ".join(missing) or f"{len(called)} команд")


def incident_20261003_otvet_na_prihody():
    """Ответ Романа 03.10.2026 на сборку с приходами. Три вещи дошли до него:
    (1) порядок «сначала запись нового года, потом правка дела» — «запутался
    уже на этапе чтения описания», а привычный ему порядок молча затирал бы
    реквизиты прошлого года; (2) подсказка умершего-младенца выдала 19
    «Евдокий» — после импорта в приходе рождения за 13 лет; (3) при выборе
    младенца звание умершего оставалось пустым.

    Защита: «Сохранить дело» с новым годом заводит дело этого года, а чужой год
    переписывает только с согласия (records::save_case, тест крейта
    case_free_order); подсказка — за 2 года, по деревне и по имени родителя
    (db/test_entry.py); звание подставляется по полу ребёнка.
    """
    rec = strip_comments(read("src-tauri/core/src/records.rs"))
    check("новый год на экране «Дело» — новое дело, а не правка прежнего",
          "pub fn save_case" in rec and '"created"' in rec and '"exists"' in rec and "if !overwrite" in rec)
    check("три ветки сохранения дела проверены тестом крейта", "fn case_free_order" in read("src-tauri/core/src/records.rs"))
    ch = read("src/CaseHeader.tsx")
    # С 23.11.2026 (задача 16, Роман): «из вкладки дело убрать год».
    # С 01.12.2026 (схема 15): реквизиты — у архивного дела, год — у записи.
    check("года на экране «Дело» нет: реквизиты — у дела, год — в формах",
          'label="Год книги"' not in ch and '"arch_save"' in ch)
    blocks = dict(re.findall(r"-- @(\w+)\n(.*?)(?=\n-- @|\Z)", read("db/statements.sql"), re.S))
    inf = strip_comments(blocks.get("infant_suggest", ""))
    check("подсказка младенца: окно 4 года (с 14.10, было 2), деревня, имя родителя",
          ":year - 4 AND :year" in inf and ":place" in inf and ":parent" in inf and ":year - 7" not in inf)
    check("отец по записи о рождении — в том же окне и деревне",
          ":year - 4 AND :year" in strip_comments(blocks.get("birth_father", "")) and ":place" in blocks.get("birth_father", ""))
    te = read("db/test_entry.py")
    check("поведение проверено в test_entry", "НП набран — только дети этой деревни" in te
          and "второе слово отбирает по началу имени родителя" in te)
    df = strip_comments(read("src/DeathForm.tsx"))
    check("звание младенца подставляется по полу", '"сын младенец"' in df and '"дочь младенец"' in df and "autoRank" in df)
    check("поля вне обхода Tab: флажок и месяцы обряда",
          "tabIndex={-1}" in read("src/DeathForm.tsx") and "noTab" in read("src/BirthForm.tsx") and "noTab" in df)


def incident_20261005_enter_i_uezd():
    """Ответ Романа 05.10.2026, две ошибки. (1) «Набрал „Ник“, выбрал „Николай“,
    Enter — фокус перепрыгивает в следующее поле»: после импорта в памяти
    персон лежат дети — «персоны» из одного имени, и строка «Николай»
    оказывалась персоной, выбор которой уводит фокус. (2) Уезд в карточке
    пункта не подсказывался: в перечне уездов было 4 значения, в справочнике
    пунктов — 11 («Юрьевецкий» отсутствовал).

    Защита: персона из одного слова без места и звания в подсказке не
    показывается и выбирается как слово; уезды и губернии пунктов попадают в
    перечни при сборке поставки (проверка — в verify_seed.py).
    """
    iof = strip_comments(read("src/IofField.tsx"))
    check("персона из одного имени не уводит фокус и не показывается строкой-двойником",
          "!hint.infant && !/\\s/.test(hint.iof.trim()) && !hint.place && !hint.rank" in iof
          and "knownPersons.filter((p) => /\\s/.test(p.iof.trim()) || p.place || p.rank)" in iof)
    check("уезды и губернии пунктов — в перечнях поставки",
          '("uyezd", "uyezd"), ("guberniya", "guberniya")' in read("db/build_seed.py"))
    # С 08.10.2026 поставка чистая: уезды пополняет сама карточка пункта.
    check("…а карточка пункта пополняет перечни уезда, губернии и волости",
          'extend_lookup(conn, "uyezd", card.uyezd.as_deref())' in read("src-tauri/src/main.rs"))
    check("поля, которые подставляются сами, пропускают все клавиши перехода",
          'hasAttribute("data-skip")' in read("src/focus.ts") and "data-skip" in read("src/NumberField.tsx"))


def incident_20261005_imya_ne_ukazano():
    """Роман 05.10.2026: имя, которого в книге нет, он ставил звёздочками
    («***»), а программа считала это именем вне словаря — в списке на сверку,
    а при наборе не дала бы сохранить запись («нельзя пропускать несуществующие
    имена»). И задача 8: мы поняли её как смену правила «в записи — как в
    книге» и подготовили опросник, а он просил лишь подсказывать уже связанные
    со словарём написания.

    Защита: «***» — системное слово (records.rs, тест no_name_and_surnames):
    разбор считает имя известным, в память персон и частоты оно не идёт, в
    Familio имя пустое; связанные написания — в запросах подсказки имён.
    """
    rec = read("src-tauri/core/src/records.rs")
    check("«***» — системное слово, а не имя вне словаря",
          'pub const NO_NAME: &str = "***"' in rec and "name_missing = true" in rec and "fn no_name_and_surnames" in rec)
    sql = read("db/statements.sql")
    check("в основных полях Familio у «***» имени нет", "'***') AS first_m" in sql)
    blocks = dict(re.findall(r"-- @(\w+)\n(.*?)(?=\n-- @|\Z)", sql, re.S))
    check("связанные человеком написания — в подсказке имени и отчества",
          "FROM name_alias" in blocks.get("suggest_first_name", "") and "FROM name_alias" in blocks.get("suggest_patronymic", ""))
    check("…и это проверено в test_suggest", "связанное написание имени предлагается" in read("db/test_suggest.py"))
    check("подсказки — по частоте в приходе, яруса «дело» нет",
          "WHEN 'case' THEN 1" not in strip_comments(blocks.get("suggest_ranked", "WHEN 'case' THEN 1")))


def incident_20261006_molcha_i_padenie():
    """Спринт «Надёжность и хвосты», 06.10.2026. До человека эти поломки не
    дошли — их нашли проверяющий и ревьюер на сборках 02.10–06.10, — но каждая
    была из уже знакомых классов: «программа сделала молча» и «упала, оставив
    мусор». С `panic = "abort"` в выпуске паника при разборе битого файла
    Excel закрывала программу без объяснения, а посреди импорта оставляла
    файл прихода без строки в перечне. Набор и импорт по-разному решали, что
    такое «имени нет». «—» превращалось в «***» только в базе, лишняя цифра
    дня пропадала, запись без года уходила в чужое дело — всё без единого
    слова человеку.

    Защита: перехват паники в крейте (тесты panic_becomes_error и
    open_create_and_share), одно правило имени и его копия в окне с общими
    примерами, пометка `fallback_case`, оговорка о годе-опечатке, имя копии
    по файлу прихода, запросы к делу — в statements.sql.
    """
    cargo = strip_comments(re.sub(r"(?m)#.*$", "", read("src-tauri/Cargo.toml")))
    check('в выпуске нет panic = "abort" — паника перехватывается', "panic" not in cargo, cargo[-120:].replace("\n", " | "))
    lib = read("src-tauri/core/src/lib.rs")
    check("перехват паники — в крейте и с тестом", "pub fn guarded<" in lib and "catch_unwind" in lib and "fn panic_becomes_error" in lib)
    parish = read("src-tauri/core/src/parish.rs")
    check("наполнение нового прихода идёт под перехватом, и это проверено",
          'crate::guarded("наполнение нового прихода"' in parish and 'panic!("разбор сломался")' in parish)
    main = read("src-tauri/src/main.rs")
    inspect = main.split("async fn import_inspect(", 1)[-1].split("\n}\n", 1)[0]
    check("разбор файла перед импортом — под перехватом", "genmetric_core::guarded(" in inspect)

    rec = read("src-tauri/core/src/records.rs")
    imp = read("src-tauri/core/src/import.rs")
    check("правило «имени нет» одно: импорт зовёт records::is_no_name",
          "all(is_no_name)" in imp and "is_alphabetic" not in strip_comments(imp))
    names = read("src/names.ts")
    check("копия правила в окне — с теми же примерами в обоих тестах",
          "export function noNameWord" in names and "records::is_no_name" in names
          and all(w in read("scripts/test_names.mjs") and w in rec for w in ('"Имярек"', '"ИМЯ"', '"—"')))
    check("заглушка заменяется на «***» в самом поле при уходе из него",
          "(surnameFirst ? showNoNameFio : showNoName)(titleCase(" in read("src/IofField.tsx"))

    body = rec.split("#[cfg(test)]", 1)[0]
    check("запросов к mk_case в records.rs нет — они в statements.sql",
          "mk_case" not in strip_comments(body), "литеральный запрос к делу вернулся в код")
    sql = read("db/statements.sql")
    check("блоки case_parish_key и case_or_first на месте", "-- @case_parish_key" in sql and "-- @case_or_first" in sql)
    check("запись без года в чужом деле помечена, и формы об этом говорят",
          "fallback_case: fallback.is_some()" in rec
          and all("done.fallback_case" in read(f"src/{f}.tsx") for f in ("BirthForm", "MarriageForm", "DeathForm")))
    check("год-опечатка при импорте: оговорка в отчёте и тест", "fn odd_years(" in imp and "fn odd_year_is_reported" in imp
          and "odd_years" in read("src/ParishDialog.tsx"))

    db = read("src-tauri/core/src/db.rs")
    check("копия перед обновлением называется по файлу прихода",
          'format!("{stem}{mark}{seconds}.sqlite")' in db and "backup_marked(conn, db_path, BACKUP_MARK)" in db
          and "genmetric-до-обновления-{seconds}" not in db)
    # С 03.11.2026 копий два вида (перед обновлением и перед объединением
    # пунктов) — обе метки в одном правиле is_backup.
    check("копии и заменённые файлы приходами не становятся", "crate::db::is_backup(n)" in parish
          and "name.contains(BACKUP_MARK) || name.contains(MERGE_MARK)" in db)
    # Ревьюер 30.11.2026: каждая метка копии — в is_backup, иначе копия при
    # пропаже общего файла стала бы приходом вместо настоящего файла.
    marks = re.findall(r"pub const (\w+_MARK): &str", db)
    check("все метки копий — в is_backup", marks and all(f"name.contains({m})" in db for m in marks), str(marks))
    migrate = read("db/migrate.sql")
    check("слияние двойников: лучшая строка — с подробностями; при тёзках пустая не сливается",
          "ORDER BY (b.sig = '||||')" in migrate and "s.kinds <= 1" in migrate
          and "при тёзках пустая строка не слита" in read("db/test_upgrade.py"))

    num = read("src/NumberField.tsx")
    check("поле числа не отбрасывает набранное молча", "reject()" in num and "onBlur" in num)
    check("…и не начинает год заново с одной цифры", "Number(tail) >= Math.max(1, min)" in num)
    # Третья — выгрузка списка в Excel (схема 18, 09.12.2026), четвёртая —
    # списка в Familio (спринт К, 21.12.2026). Каждая команда выгрузки — своим
    # перехватом: число команд и перехватов совпадает.
    exp = read("src-tauri/src/export.rs")
    check("выгрузки идут под перехватом паники",
          exp.count("genmetric_core::guarded(") == 4
          and exp.count("genmetric_core::guarded(") == len(re.findall(r"pub async fn (?:export_familio|export_excel|list_export_\w+)", exp)))
    check("окно списка на сверку не закрывается при занятой форме",
          "dirtyForms().includes(form)" in read("src/CaseHeader.tsx") and "data-review-busy" in read("src/ReviewDialog.tsx"))
    forms = [read(f"src/{f}.tsx") for f in ("BirthForm", "MarriageForm", "DeathForm")]
    check("год дела, сохранённый во время правки, форма подхватывает после неё",
          all("setYear(yearWhileEditing.current ?? b.year)" in f for f in forms))
    check("пустой список младенцев из-за НП объясняется", "data-infant-elsewhere" in read("src/IofField.tsx"))
    blocks = dict(re.findall(r"-- @(\w+)\n(.*?)(?=\n-- @|\Z)", sql, re.S))
    check("фамилии в подсказке — по полу, в обеих ветках запроса",
          ":gender = 'Ж'" in blocks.get("surname_gender_filter", "") and "FROM lookup pair" in blocks.get("surname_gender_filter", "")
          and lib.count("surname_gender_filter") >= 1
          and "fn suggest_sql_runs" in lib)

    export = read("src-tauri/src/export.rs")
    check("«Найти на Familio» открывает только адрес, собранный крейтом",
          "genmetric_core::familio_search_url(" in export and "pub fn open_familio(" in export
          and "url: String" not in export.split("pub fn open_familio(", 1)[-1].split(")", 1)[0])
    check("адрес поиска — title и georequisites (параметр search страница не читает)",
          "places?title=" in lib and "&georequisites=" in lib and "places?search=" not in strip_comments(lib))
    e2e = read("scripts/e2e/windows.py")
    check("e2e грузит файл импорта несколькими частями и сверяет число частей",
          "window.__genmetricChunk = 1024" in e2e and "data-parts" in e2e and "data-familio-find" in e2e)
    css = read("src/styles.css")
    check("шрифт Inter вшит: файлы, лицензия, строка на «О программе»",
          all((REPO / "src" / "fonts" / f).exists() for f in
              ("inter-cyrillic-wght-normal.woff2", "inter-cyrillic-ext-wght-normal.woff2",
               "inter-latin-wght-normal.woff2", "OFL.txt"))
          and 'font-family: "Inter", "Segoe UI"' in css and "SIL Open Font" in read("src/App.tsx"))
    check("«всегда в столбик» — общая настройка, плотная раскладка отключается одним правилом",
          '"ui_one_column"' in parish and ":root.onecol .formroot" in css)


def incident_20261006_otvet_na_sborku_05_10():
    """Роман 06.10.2026, ответ на сборку 05.10 — он уже ведёт в программе
    чистовую индексацию. У «Поручителя 4» «Никанор Орнатский» программа «никак
    не отреагировала на неизвестное второе слово»; невесте предлагались мужские
    отчества, поручителям — женские имена; у родственников в браках не было
    подсказки персон; у нижней персоны список подсказок «обрезается нижней
    границей окна»; у новой матери Enter останавливался на подставленном НП.
    И в справочниках подсказывались тестовые строки шаблона Excel
    («Петровская», «Галический», «Лодзинский»).

    Защита: под полем ИОФ всегда видно, как понято второе слово; пол задан у
    поручителей и учтён в связанных отчествах; список открывается вверх;
    тестовые строки убраны из поставки и уходят при обновлении, только если
    никем не заняты. Заодно — правила автоподстановок: они работают только в
    новой записи, запись на правке не трогают.
    """
    iof = read("src/IofField.tsx")
    check("под полем видно, что второе слово понято как фамилия", "data-surname-only" in iof and "без отчества, фамилия" in iof)
    marriage = read("src/MarriageForm.tsx")
    check("поручителям задан мужской пол — женских имён и отчеств не предлагают",
          re.search(r'title=\{`Поручитель \$\{i \+ 1\}`\}.*?gender="М"', marriage, re.S) is not None)
    check("у родственников в браках есть подсказка персон",
          marriage.count("onPickPerson={pickRelative(") == 2)
    sql = read("db/statements.sql")
    blocks = dict(re.findall(r"-- @(\w+)\n(.*?)(?=\n-- @|\Z)", sql, re.S))
    check("связанные человеком отчества предлагаются по полу",
          ":gender = 'Ж'" in blocks.get("suggest_patronymic", "") and "связанное отчество — по полу" in read("db/test_suggest.py"))
    focus = read("src/focus.ts")
    check("список подсказок у нижнего края открывается вверх, пол пересчитывается после прокрутки",
          'classList.add("up")' in focus and "floorNow()" in focus and ".suggest.up" in read("src/styles.css"))
    birth = read("src/BirthForm.tsx")
    check("Enter в ИОФ матери ведёт к первому пустому полю", "enterToEmpty" in birth and "focusNextEmptyField(el)" in iof)
    # С 08.10.2026 пунктов в поставке нет вовсе; тот же файл теперь — пункты
    # для проверок, и тестовых строк шаблона в нём тоже быть не должно.
    place_csv = read("db/fixtures/place.csv")
    check("тестовых строк шаблона нет ни в поставке, ни в пунктах для проверок",
          place_csv != "" and not (REPO / "db" / "seed" / "place.csv").exists()
          and not any(w in place_csv for w in ("Лодзь", "Петровская", "Галический", "Котело")))
    migrate = read("db/migrate.sql")
    check("у установленных тестовые строки уходят, только если пункт не занят и не правлен",
          "name_norm = 'лодзь'" in migrate and "NOT EXISTS (SELECT 1 FROM main.person_mention m WHERE m.place_id = main.place.id)" in migrate
          and "updated_at IS NULL" in migrate and "«Котело» стоит в записи — остался" in read("db/test_upgrade.py"))
    check("…и не возвращаются из общего файла приходов", "name_norm = 'лодзь'" in read("db/parish_sync.sql"))

    # Автоподстановки — только в новой записи: «открыл, посмотрел, сохранил»
    # не должно менять старую запись.
    death = read("src/DeathForm.tsx")
    check("звание по умолчанию выключено для записи на правке",
          'defaultRank={editingId === null ? "father" : undefined}' in birth
          and birth.count("defaultRank={godRank}") == 4
          and 'const godRank = editingId === null && autoRankGod ? "godparent" as const : undefined;' in birth
          and 'defaultRank={fresh ? "groom" : undefined}' in marriage
          and 'defaultRank={fresh && autoRankWitness ? "witness" : undefined}' in marriage
          and "const fresh = editingId === null;" in marriage)
    check("НП поручителя, НП родственника младенца и фамилия матери — не в записи на правке",
          "if (editingId !== null) return;" in marriage.split("witnessPlaceManual = useRef", 1)[-1][:400]
          and "editingId !== null || relPlaceManual.current" in death
          and "if (editingId !== null) return;" in birth.split("async function appendFathersSurname()", 1)[-1][:120])
    check("сохранение дожидается дописывания фамилии матери (Ctrl+Enter из её поля)",
          "await motherLeaving.current;" in birth and "mother = latestMother.current;" in birth)
    check("поручитель из подсказки со своим НП — «набран руками»",
          "if (hint.place) witnessPlaceManual.current[i] = true;" in marriage)
    check("строки шаблона не идут в частоты; чистка частот в миграции — только этих значений",
          "NOT (kind = 'guberniya' AND value = 'Петровская')" in blocks.get("place_field_counts", "")
          and "WHERE kind IN ('guberniya', 'uyezd', 'volost')" not in migrate)
    block = read("src/PersonBlock.tsx")
    check("звание по роли и полу, а не по общим частотам перечня",
          "role_code LIKE :role" in blocks.get("rank_default", "") and 'invoke<string | null>("rank_default"' in block)
    check("правки блока персоны идут от последнего состояния — подстановки не затирают друг друга",
          "latest.current = next;" in block and "push({ ...latest.current, ...patch })" in block)
    rec = read("src-tauri/core/src/records.rs")
    names = read("src/names.ts")
    check("слова-заглушки одни и те же в крейте и в окне",
          all(f'"{w}"' in rec.split("NO_NAME_WORDS: &[&str]", 1)[-1][:160] and f'"{w}"' in names.split("NO_NAME_WORDS = [", 1)[-1][:160]
              for w in ("имя", "нрзб", "н/д", "неизвестно", "неизв", "нет", "б/и")))
    check("вероисповедание и поля карточки пункта идут в частоты",
          'remember(conn, "confession"' in rec and "pub fn remember_card" in rec and "pub fn seed_usage" in rec
          and "seed_usage(&conn)" in read("src-tauri/core/src/parish.rs"))
    conf = read("src-tauri/tauri.conf.json")
    check("текст лицензии шрифта едет в установщике и совпадает с исходным",
          '"resources/Inter-OFL.txt"' in conf and read("src-tauri/resources/Inter-OFL.txt") == read("src/fonts/OFL.txt")
          and read("src/fonts/OFL.txt") != "")


def incident_20261007_otvet_na_sborku_06_10():
    """
    07.10.2026, ответ Романа на сборку 06.10 (intent/2026-10-07…): звание по
    умолчанию у восприемников мешает — «постоянно приходится стирать и
    исправлять данные за программой» (на его данных самое частое звание
    подходит восприемнику в 31 % случаев); словарные имена «отодвигают»
    персон в подсказке; НП умершего не переходил родственнику, если умерший
    набран, а не выбран; причт — первый только «священник».
    Спека 2026-10-08-nabor-bez-stiraniya.
    """
    birth, death, marriage = read("src/BirthForm.tsx"), read("src/DeathForm.tsx"), read("src/MarriageForm.tsx")
    flags = read("src/flags.ts")
    parish = read("src-tauri/core/src/parish.rs")
    common = parish.split("COMMON_SETTINGS: &[&str] = &[", 1)[-1].split("]", 1)[0]
    check("выключатели звания помнятся в приходе, а не в общих настройках окна",
          '"auto_rank_godparent"' in flags and '"auto_rank_witness"' in flags and "auto_rank" not in common)
    check("выключатель изначально включён: выключено — только явное «0»",
          'initial = true' in flags and 'initial : v !== "0"' in flags)
    check("флажки звания — вне обхода клавишами",
          birth.count("tabIndex={-1} data-auto-rank") == 1 and marriage.count("tabIndex={-1} data-auto-rank") == 1)
    iof = read("src/IofField.tsx")
    # С 06.11.2026 (п. 128) словарное «Ив», не поднятое первым, не
    # показывается вовсе (Роман: «фантомное „Ив“ предлагаться не должно»);
    # вторая строка — только под поднятым набранным словом.
    check("подсказка ИОФ: есть персоны — одна словарная строка (и набранное слово, если оно поднято первым, — 20.10.2026)",
          "const top = ordered.slice(0, exactAt > 0 ? 2 : 1);" in iof
          and "(alex.length > 1 ? alex : top)" in iof  # 11.11.2026 — исключение «Ал» (п. 134)
          # 17.12.2026 — пара формы фамилии только в ФИО списка (п. 182)
          and 'if (kind === "surname" && surnameFirst && top.length > 0 && pair' in iof
          and iof.count("top.push(") == 1)
    check("п. 128 (06.11.2026): не поднятое словарное слово второй строкой не встаёт",
          "exactFound > 1 ? [sexed[0], sexed[exactFound]" not in iof)
    check("НП умершего идёт родственнику у любого умершего, не только у младенца",
          "!/младен/i.test(dead.rank)" not in death and "editingId !== null || relPlaceManual.current" in death)
    check("правило младенца — не у записи на правке и не поверх звания, тронутого руками",
          "if (editingId !== null || nameless || rankManual.current) return null;" in death)
    check("…и срабатывает при Ctrl+Enter прямо из ИОФ (итог не зависит от клавиши сохранения)",
          "const babyRank = babyRankFor(d, sex);" in death.split("async function saveNow()", 1)[-1][:4600])
    check("подставленное формой звание и НП умершего блок персоны не затирает своей копией",
          "rank: p.rank === prev.rank ? s.rank : p.rank," in death and "place: p.place === prev.place ? s.place : p.place," in death)
    check("НП родственника, подставленный от умершего, не мешает подставить отца выбранного ребёнка",
          death.count("relPlaceFree(") == 2 and "!relPlaceManual.current && r.place === latestDead.current.place" in death)
    check("правило младенца смотрит на возраст: взрослому с одним именем «младенец» не пишется",
          ">= BABY_MAX_YEARS" in death.split("function babyRankFor", 1)[-1][:700])
    sug = read("src/Suggest.tsx")
    check("регистр при уходе из поля правится, только если в поле набирали (старое написание не меняется)",
          "if (fix && wasTyped && pickedValue.current === null && real) {" in sug and "typedHere.current = true;" in sug)
    check("счёт — от наибольшего номера пола, а не от последней набранной записи",
          "top = Math.max(top, (of === \"М\" ? e.no_male : e.no_female) ?? 0);" in read("src/count.ts"))
    for name, form in (("рождения", birth), ("смерти", death)):
        check(f"{name}: сохранённая запись сразу попадает в список, по которому считается счёт",
              "if (editingId === null)\n        setSaved((l) => [{ id: done.id, page, no_male: columns.no_male" in form)
        check(f"{name}: счёт ставится сам по полу и не трогается у записи на правке и после набора руками",
              "if (editingId !== null || countManual.current) return;" in form and "nextCount(saved," in form
              and "countManual.current = false;" in form.split("function next()", 1)[-1][:1400])
        check(f"{name}: при сохранении счёт считается тем же правилом (Ctrl+Enter сразу после имени)",
              "editingId === null && !countManual.current ? nextCount(saved, " in form.split("async function save()", 1)[-1])
        check(f"{name}: поле «Счёт» вне обхода клавишами",
              "onChange={typeCount}" in form and "noTab" in form.split("onChange={typeCount}", 1)[-1][:120])
    clergy = read("src/ClergyBlock.tsx")
    check("причт: первое место — только «священник», остальные — все прочие",
          'const PRIEST = "священник";' in clergy
          and "known.filter((h) => (slot === 0 ? isPriest(h.rank) : !isPriest(h.rank)))" in clergy)
    check("причт: тот, кто стоит в записи, из выпадающего списка не пропадает",
          "{nowKey && !listed && (" in clergy)
    check("причт: списки не исчезают, когда выбрано «никого», а выбирать есть из кого",
          "if (!open && filled.length === 0 && known.length === 0) {" in clergy)
    check("причт: примечание прежнего человека не переезжает к выбранному",
          'rank: hint.rank ?? "", note: "",\n                                  nameSurname: !!hint.name_surname });' in clergy)
    focus = read("src/focus.ts")
    check("обход клавишами знает выпадающие списки и не зовёт у них select()",
          'FIELDS = "input[data-field], select[data-field]"' in focus and 'typeof el.select === "function"' in focus)
    check("«всегда в столбик» изначально включено и стоит на «Деле»",
          'setOn(value !== "0");' in read("src/OneColumn.tsx") and "{viewBlock}" in read("src/CaseHeader.tsx")
          and "<OneColumn" not in read("src/App.tsx").split('{screen === "about" && info && (', 1)[-1])
    block = read("src/PersonBlock.tsx")
    check("заглавная буква в НП — с исключением для названий с типа пункта",
          "fix={(text, final) => placeCase(text, placeTypes(), final)}" in block)
    check("предохранитель страницы — не у записи на правке, во всех трёх формах",
          all("pageOverflow(saved.map((e) => e.page), page)" in f for f in (birth, death, marriage))
          and "const pageGuard = editingId === null ?" in birth and "const pageGuard = fresh ?" in marriage)


def incident_20261008_chistaya_postavka():
    """
    06–08.10.2026, Роман: новый человек получал справочник пунктов и звания
    чужого прихода («Мои наработанные данные мешать не должны»); два
    «Хмельничных» из разных приходов были одним пунктом; персона с тремя
    званиями — тремя строками подсказки; «законная жена его» подставлялась
    восприемнице. Спека 2026-10-08-chistaya-postavka-i-punkty.
    """
    seed_dir = sorted(p.name for p in (REPO / "db" / "seed").glob("*.csv"))
    check("в поставке нет файла пунктов; пункты для проверок — в fixtures",
          "place.csv" not in seed_dir and (REPO / "db" / "fixtures" / "place.csv").exists())
    build = read("db/build_seed.py")
    check("сборщик без явного файла пунктов собирает пустой справочник",
          "def build(db_path: Path, places: Path | None = None)" in build
          and "rows = read_csv(places) if places else []" in build)
    check("файл пунктов для проверок в отпечаток поставки не входит",
          "fixtures" not in build.split("def seed_stamp", 1)[-1].split("return h.hexdigest()", 1)[0])
    workflow = read(".github/workflows/build.yml")
    check("установщик собирается без пунктов", "build_seed.py src-tauri/resources/seed.sqlite" in workflow
          and "TEST_PLACES" not in workflow)
    mig = read("db/migrate.sql")
    cleanup = mig.split("-- Уборка перечней", 1)[-1]
    check("уборка перечней: только то, чего нет в поставке и что нигде не стоит",
          "NOT EXISTS (SELECT 1 FROM seed.lookup s WHERE s.kind = l.kind AND s.value_norm = l.value_norm)" in cleanup
          and "NOT EXISTS (SELECT 1 FROM temp.m_used u" in cleanup)
    check("уборка смотрит записи, дела и пункты",
          all(f"FROM main.{t} WHERE" in cleanup for t in ("person_mention", "mk_case", "place")))
    check("уборка не удаляет ни записей, ни упоминаний, ни пунктов, ни памяти персон",
          not any(f"DELETE FROM main.{t}" in cleanup or f"UPDATE main.{t}" in cleanup
                  for t in ("entry", "person_mention", "place", "mk_case", "person_index", "spouse_index", "clergy_index")))
    check("убранное уходит и из общего файла приходов — иначе вернулось бы сверкой",
          "INSERT OR IGNORE INTO main.lookup_dropped" in cleanup
          and "FROM main.lookup_dropped d" in read("db/parish_sync.sql"))
    tu = read("db/test_upgrade.py")
    check("обновление проверяется снимком записей до и после — по всем колонкам",
          "snapshot(db, snap_columns)[1] == before" in tu and 'PRAGMA table_info({t})' in tu)
    # Сборка 6585a81 упала на Linux: «parser stack overflow» на вложенной
    # цепочке replace в сорок уровней. У человека так упало бы обновление.
    check("в миграции нет глубокой вложенности replace — ключ считается по шагам",
          "replace(replace(replace(" not in mig and "UPDATE temp.m_used SET norm = replace(norm," in mig)
    check("обновление базы исполняет и настоящий SQLite программы (тест крейта)",
          "fn upgrade_runs_in_app_sqlite()" in read("src-tauri/core/src/db.rs"))
    sql = read("db/statements.sql")
    blocks = dict((b.split("\n", 1)[0].strip(), b) for b in sql.split("-- @")[1:])
    check("у пункта с комментарием краткое и полное место — из чистого названия",
          all("trim(coalesce(:np_type, '') || ' ' || :clean)" in blocks[b] and ":comment" in blocks[b]
              for b in ("place_save", "place_update")))
    check("в выгрузку идёт чистое название пункта",
          "substr(p.name, 1, length(p.name) - length(trim(p.comment)) - 3)" in blocks["export_prepare"]
          # С 19.10.2026 чистое название (и без приставки типа) считает x_place.clean.
          and "(SELECT xc.clean FROM x_place xc WHERE xc.id = p.id)" in blocks["familio_location"]
          and "p.name AS place," not in blocks["export_prepare"])
    main_rs = read("src-tauri/src/main.rs")
    check("название пункта с комментарием собирает одна функция — и при заведении, и при правке",
          main_rs.count("genmetric_core::text::place_label(&clean, &comment)") == 2)
    check("общий файл приходов получает колонку комментария",
          "ALTER TABLE place ADD COLUMN comment TEXT" in read("src-tauri/core/src/parish.rs")
          and "comment         TEXT" in read("db/common.sql"))
    check("одна персона — одна строка: правило в запросе, память не переписывается",
          all("row_number() OVER (PARTITION BY p.iof, p.place" in blocks[b]
              for b in ("person_suggest", "person_suggest_infant"))
          and "person_index" not in cleanup)
    check("«законная жена его» вне поля матери — по званию мужа",
          'hint.rank = Some(genmetric_core::records::wife_rank(rank.as_deref()).to_string());' in main_rs
          and "keepWifeRank" in read("src/BirthForm.tsx").split('title="Мать"', 1)[-1][:500])
    check("версия схемы 21 — в сборщике и в программе (10 — комментарий пункта, 11 — файл скана у записи, "
          "12 — объединённые пункты, 13 — слияние приходов, 14 — «чей родственник», 15 — архивные дела, "
          "16 — вероисповедание в памяти персон, 17 — «дело набрано», 18 — документы-списки, 19 — волость дела, 20 — где погребён, 21 — слияние списков)",
          "SCHEMA_VERSION = 21" in build and "SCHEMA_VERSION: i64 = 21" in read("src-tauri/core/src/db.rs"))


def incident_20261009_otvet_na_sborku_08_10():
    """
    09.10.2026, Роман: отцу подставлялась жена его тёзки из другой деревни;
    персона показывалась в подсказке дважды — с НП и без; фамилия отца не
    дописывалась матери после окна сверки; выбранная из списка фамилия
    невесты оставалась в мужском роде; после замены отчества слова слипались
    («ВуколовБаженов»). Спека 2026-10-09-tochnost-i-udobstvo.
    """
    import sqlite3
    sql = {}
    name = None
    for line in read("db/statements.sql").splitlines():
        if line.startswith("-- @"):
            name = line[4:].strip()
            sql[name] = []
        elif name:
            sql[name].append(line)
    sql = {k: "\n".join(v) for k, v in sql.items()}
    db = sqlite3.connect(":memory:")
    db.executescript(read("db/schema.sql"))
    remember = lambda husband, wife, place, n=1: [db.execute(sql["spouse_remember"], {
        "husband_norm": husband, "wife_iof": wife, "wife_place": place, "wife_rank": None}) for _ in range(n)]
    remember("иван капитонов", "Анна Петрова", "Фетинино")
    remember("иван капитонов", "Олимпиада Иванова", "Воспица", 5)
    wife = lambda place: (db.execute(sql["spouse_lookup"], {"husband_norm": "иван капитонов", "place": place}).fetchone()
                          or [None])[0]
    check("жена — из пункта мужа, а не самая частая у его тёзок", wife("Фетинино") == "Анна Петрова", str(wife("Фетинино")))
    check("в пункте мужа жены нет или НП мужа неизвестен при жёнах из разных пунктов — никого",
          wife("Малово") is None and wife(None) is None)
    check("форма передаёт НП мужа в поиск жены", "husband: hint.iof, place: hint.place ?? (latestFather.current.place.trim() || null)" in read("src/BirthForm.tsx"))
    main_rs = read("src-tauri/src/main.rs")
    check("команда принимает НП мужа и отдаёт его запросу",
          "fn suggest_spouse(app: State<App>, husband: String, place: Option<String>)" in main_rs
          # С 27.10.2026 запрос зовётся и для мужа в другом написании (п. 91).
          and '":husband_norm": husband_norm, ":place": place' in main_rs
          and "lookup(&normalize(&husband))?" in main_rs)

    db.executemany("INSERT INTO person_index (iof, iof_norm, place, rank, gender, uses) VALUES (?,?,?,?,?,?)",
                   [("А Ф З", "а ф з", "", "псаломщик", "М", 4), ("А Ф З", "а ф з", "Борисоглебское", "псаломщик", "М", 1),
                    ("А Р", "а р", "", "священник", "М", 1)])
    for block in ("person_suggest", "person_suggest_infant"):
        got = [(r[0], r[1]) for r in db.execute(sql[block], {"prefix": "а%", "limit": 9, "gender": "М", "place": None})]
        check(f"{block}: строка без НП спрятана при строке с НП; персона вовсе без НП видна",
              sorted(got, key=str) == sorted([("А Ф З", "Борисоглебское"), ("А Р", None)], key=str), str(got))
    db.close()

    iof = read("src/IofField.tsx")
    after = iof.split("function afterResolve()", 1)[-1].split("async function resolvePick", 1)[0]
    check("после выбора в окне сверки зовётся правило ухода из поля (фамилия отца — матери)",
          "onLeaveRef.current?.()" in after and "checkOnLeave().then" in after)
    check("женщине фамилия из подсказки — в женском роде, тем же правилом, что матери",
          'kind === "surname" && askedGender === "Ж"' in iof and "feminineSurname(w.value)" in iof)
    apply = iof.split("function applyWords(", 1)[-1].split("async function checkOnLeave", 1)[0]
    check("замена слова словарным при продолжающемся наборе оставляет пробел после слова",
          "document.activeElement === inputEl.current" in apply and 'toks.join(" ") + (typingOn ? " " : "")' in apply)

    birth, death = read("src/BirthForm.tsx"), read("src/DeathForm.tsx")
    check("месяц сам — только в новой записи и пока месяц не набран руками (рождения и смерти)",
          all("const autoMonths = () => editingRef.current === null;" in f
              and "{ event: monthManual.current, rite:" in f and "if (autoMonths()) settle(" in f
              and "monthManual.current = false;" in f for f in (birth, death))
          and "eventMonthFor" not in read("src/MarriageForm.tsx"))
    clergy = read("src/ClergyBlock.tsx")
    check("закреплённый причт: списки недоступны — обход клавишами их пропускает",
          "disabled={locked}" in clergy and "!el.disabled" in read("src/focus.ts"))
    check("замки и свёрнутые блоки — настройки прихода, не общие",
          not any(k in read("src-tauri/core/src/parish.rs").split("COMMON_SETTINGS", 1)[-1].split(";", 1)[0]
                  for k in ("clergy_lock", "confession_lock", "fold_")))
    check("свёрнутый блок перед сохранением разбирается заново (иначе жена по отцу сохранялась без имени)",
          "stale(mother, motherFolded)" in birth and "if (relFolded) r = { ...r, parsed: null };" in death
          and "stale(g, groomFolded)" in read("src/MarriageForm.tsx"))
    marriage = read("src/MarriageForm.tsx")
    check("звание родственникам в браке — под флажком «звание само», только в новой записи",
          'const relativeRank = fresh && autoRankWitness ? "relative" as const : undefined;' in marriage
          and marriage.count("defaultRank={relativeRank}") == 2
          and '"relative" => "%_relative"' in main_rs
          and "role_code <> 'deceased_relative'" in read("db/statements.sql"))
    card = read("src/PlaceCard.tsx")
    check("пункт-тёзка заводится из карточки известного пункта и без комментария не сохраняется",
          "data-place-twin" in card and "if (twin && !comment)" in card)


def incident_20261010_tehnicheskij_sprint():
    """
    10.10.2026, технический спринт (спека 2026-10-10-tehnicheskij-sprint).
    Замечания проверяющего и ревьюера к двум спринтам 09.10: «Открыть» из
    поиска молча стирало набранный день, НП или звание без имени; поиск
    читал все упоминания прихода на каждую букву в главном потоке; паника в
    команде окна закрывала программу; окно «Приходы» оставляло -wal и -shm
    у каждого прихода; месяц прыгал на первой цифре дня.
    """
    birth, marriage, death = read("src/BirthForm.tsx"), read("src/MarriageForm.tsx"), read("src/DeathForm.tsx")
    dirty = lambda text: text.split("function formDirty(): boolean {", 1)[-1].split("\n  }\n", 1)[0]
    check("«форма занята» в рождениях: день, НП и звание без имён",
          "birthDay !== null || riteDay !== null" in dirty(birth)
          and 'p.place.trim() !== "" || p.rank.trim() !== ""' in dirty(birth))
    check("«форма занята» в браках: день, НП и звание без имён",
          "day !== null" in dirty(marriage) and 'p.place.trim() !== "" || p.rank.trim() !== ""' in dirty(marriage))
    check("«форма занята» в смертях: день, НП и звание без имён",
          "deathDay !== null || burialDay !== null" in dirty(death) and "p.place.trim() || p.rank.trim()" in dirty(death))
    check("запись открывается на правку только с пустой формы — во всех трёх",
          all("if (editingId === null && formDirty()) {" in f for f in (birth, marriage, death)))
    app = read("src/App.tsx")
    check("«Открыть» из поиска при занятой форме остаётся на экране поиска",
          "if (dirtyForms().includes(form)) {" in app)

    main_rs = read("src-tauri/src/main.rs")
    core = read("src-tauri/core/src/lib.rs")
    with_conn = main_rs.split("fn with_conn<T>(", 1)[-1].split("\nfn with_conn_shared", 1)[0]
    check("работа с базой в командах окна идёт под перехватом паники",
          "genmetric_core::guarded_db(conn, body)" in with_conn and "pub fn guarded_db<T>" in core
          and 'execute_batch("ROLLBACK")' in core.split("pub fn guarded_db<T>", 1)[-1].split("pub fn caught", 1)[0])
    check("замок базы, отравленный паникой, берётся всё равно — и молча нигде не пропускается",
          "let guard = lock_conn(app);" in with_conn and "poisoned.into_inner()" in main_rs
          and "app.conn.lock()" not in main_rs.replace("app.conn.lock().unwrap_or_else(|poisoned| {", ""))
    check("поиск и досье — не в главном потоке и по упоминаниям в памяти",
          "async fn search_persons(app: State<'_, App>" in main_rs and "async fn person_dossier(app: State<'_, App>" in main_rs
          and "genmetric_core::search::find_in(&index, &filter)" in main_rs
          and "genmetric_core::search::dossier_in(&index, &key, &place, &filter)" in main_rs)
    index = main_rs.split("fn search_index(", 1)[-1].split("#[tauri::command]", 1)[0]
    check("память поиска сверяется со счётчиком изменений базы и сбрасывается при смене прихода",
          "genmetric_core::search::changes(conn)?" in index and "if *at == now" in index
          and main_rs.count("drop_search(") >= 3
          and "drop_search(app);" in main_rs.split("fn switch_parish(", 1)[-1].split("#[tauri::command]", 1)[0])
    parish = read("src-tauri/core/src/parish.rs")
    peek = parish.split("pub fn list(dir: &Path)", 1)[-1].split("\n}\n", 1)[0]
    check("перечень приходов открывает файл так, что -wal и -shm после него не остаются",
          "OpenFlags::SQLITE_OPEN_READ_WRITE" in peek and "SQLITE_OPEN_CREATE" not in peek)
    check("тесты крейта без базы поставки в конвейере падают, а не пропускаются",
          'std::env::var_os("CI").is_some()' in core
          and 'eprintln!("нет resources/seed.sqlite' not in rust_all().replace('eprintln!("нет resources/seed.sqlite — {what}");', ""))

    month = read("src/month.ts")
    check("первая цифра двузначного дня месяц не двигает; решение — при уходе из поля и при сохранении",
          "export function dayUnfinished(" in month and "export function settleMonths(" in month
          and all("onLeave={leaveDay}" in f and "autoMonths() ? settle(null)" in f for f in (birth, death))
          and "onLeave?.();" in read("src/NumberField.tsx"))
    check("сохранение из поля дня пишет досчитанный месяц, а не месяц из замыкания",
          all("const now = { ...monthsNow.current, ...typed };" in f and "event_month: months.eventMonth" in f
              and "rite_month: months.riteMonth" in f for f in (birth, death)))
    check("месяц при смене года считается заново, когда пришёл список записей этого года",
          "export function monthOnYearChange(" in month
          and all("monthOnYearChange(prev, year, saved[0]," in f and "savedYear.current = year;" in f for f in (birth, death)))
    iof = read("src/IofField.tsx")
    check("пробел на конце ИОФ при уходе из поля убирается",
          'cased.replace(/\\s+$/, "")' in iof
          and "const moved = e.relatedTarget !== null && e.currentTarget.offsetParent !== null;" in iof)
    check("Ctrl+F при открытом окне: окно мигает, поиск не открывается",
          'modal.classList.add("nudge");' in app and ".modal.nudge" in read("src/styles.css"))
    search = read("src/SearchScreen.tsx")
    check("год не из четырёх цифр и «от» больше «до» — со строкой-пояснением",
          "data-year-note" in search and "badYear(yearFrom)" in search and "filter.year_from > filter.year_to" in search)
    check("брак в блоке «Семья»: возраст, «каким браком», звание и родственники",
          "export function marriageLine(" in read("src/dossier.ts") and "marriageLine(event)" in search)
    styles = read("src/styles.css")
    check("верхняя строка в узком окне — в один ряд: число процентов прячется",
          "@container app (max-width: 27.7em)" in styles and ".scale-value { display: none; }" in styles
          and "title={`Размер шрифта: ${Math.round(STEPS[index] * 100)}%`}" in read("src/FontScale.tsx"))


def incident_20261010_skany_ryadom_s_formoj():
    """
    10.10.2026, сканы рядом с формой (спека 2026-10-10-skany-ryadom-s-formoj).
    Не поломки, а то, что стенд нашёл при первой сборке и что нельзя вернуть:
    щелчок в скане уводил курсор из поля формы (и открывал сверку
    недописанного имени); разворот, на котором шёл набор, «забывался» после
    показа записи на правке. Плюс условия доставки: доступ окна только к
    выбранной папке, лицензия просмотрщика в установщике.
    """
    scan = read("src/scan.tsx")
    check("щелчок в скане не уводит курсор из поля: просмотрщик фокус не берёт, нажатие мыши не переводит его",
          "v.canvas.focus = () => undefined;" in scan
          # С 07.12.2026 (п. 90) нажатие пропускает и список вложенных папок.
          and 'onMouseDownCapture={(e) => { if (!(e.target as HTMLElement).closest("[data-scan-no], [data-scan-sub]")) e.preventDefault(); }}' in scan
          and "keyboardNavEnabled: false" in scan)
    check("кнопки блока скана курсор у формы не забирают",
          "const keep = { onMouseDown: (e: React.MouseEvent) => e.preventDefault() };" in scan and scan.count("{...keep}") >= 7)
    remember = scan.split("const remembered = useRef", 1)[-1].split("const scan = useMemo", 1)[0]
    check("открытый разворот запоминается, только когда запись ушла, и не во время показа записи на правке",
          "held.current !== null" in remember
          # С 24.11.2026 (задача 3) в отметке — и раздел.
          and remember.index("window.setTimeout") < remember.index("remembered.current = `${arch}|${year}|${sect}|${file}`;"))
    check("на следующем развороте — то же место: набор картинок у просмотрщика один, с сохранением вида",
          "sequenceMode: true" in scan and "preserveViewport: true" in scan)
    entry = scan.split("export function useEntryScan", 1)[-1].split("export function ScanLink", 1)[0]
    check("запись на правке свой файл скана не теряет, не меняет и чужой не получает без «привязать»",
          "return rebind && open ? open : own;" in entry and "if (!editing) return open;" in entry
          and 'data-scan-bind="none"' in entry)
    # С 24.11.2026 (задача 10) лист записи другого года показывается из папки
    # ЕЁ года (visit), а не одноимённый файл открытой папки.
    check("новая запись получает разворот только из папки дела своего года; ссылка «скан» — из папки года записи",
          "if (!on || (year !== null && formYear !== year)) return null;" in scan
          and "if (!base) return file;" in scan
          # С 01.12.2026 (схема 15) — и запись другого дела: папка её дела.
          and "if (entryYear !== year || otherCase) {" in scan
          and 'if (entryYear !== null) visit(name, entryYear, "edit", otherCase ? entryArch : null);' in scan
          # Свой год во время показа чужого — из отложенной папки вкладки.
          and 'if (fromBase(name, away === "edit" ? "edit" : "link")) return "ok";' in scan
          # «нет файла» — папкой вкладки, не показанного года (п. 20).
          and "const dir = visitBase.current.state.dir;" in scan and 'if (got === "сказано") return;' in scan
          and 'if (visitBase.current) { fromBase(name, "edit"); return; }' in scan)
    check("показ разворота по ссылке «скан» не затирает место набора",
          'leave(away ?? "link", i);' in scan and "data-scan-back" in scan)
    forms = [read(f"src/{f}.tsx") for f in ("BirthForm", "MarriageForm", "DeathForm")]
    check("три формы пишут файл скана, показывают разворот при «Открыть» и возвращают место набора после правки",
          all("scan_file: entryScan.forSave()," in f and "entryScan.opened(e.scan_file ?? null, " in f
              and "entryScan.closed();" in f and "<ScanLink file={e.scan_file} year={" in f
              and "useEntryScan(editingId !== null, year, (by) => setPage((p) => turnPage(p, by) ?? p), root," in f for f in forms))
    records = read("src-tauri/core/src/records.rs")
    check("в базу идёт только имя файла, без пути",
          "f.rsplit(['/', '\\\\']).next()" in records and '":scan_file": scan_file' in records)
    statements = read("db/statements.sql")
    check("колонка файла скана — в схеме и в запросах записи, списка и досье",
          "scan_file      TEXT" in read("db/schema.sql")
          # С 09.12.2026 — и строки списков (list_row_insert, list_row_update).
          and statements.count(":scan_file") == 4
          # Разбор листа PDF в выгрузке Excel (03.11.2026) — не новые места чтения колонки.
          and statements.count("e.scan_file") - statements.count("instr(lower(e.scan_file), '.pdf#')")
              # С 01.12.2026 — сканы записей дела для мягкой проверки (+2).
              - statements.count("substr(e.scan_file") == 13
          # С 01.12.2026 — и архивное дело записи (скан из папки её дела).
          and "note, scan_file,\n       (SELECT arch_id FROM mk_case WHERE mk_case.id = entry.case_id) AS arch, burial_place\n  FROM entry" in statements)
    main_rs = read("src-tauri/src/main.rs")
    conf = read("src-tauri/tauri.conf.json")
    check("окно получает доступ только к выбранной папке: в конфигурации список путей пуст, папку разрешает Rust",
          '"assetProtocol": {\n        "enable": true,\n        "scope": []' in conf
          and "asset_protocol_scope().allow_directory(dir, false)" in main_rs
          and "img-src 'self' asset: http://asset.localhost" in conf)
    check("окно выбора папки открывает Rust: команд плагина у страницы нет (он разрешил бы папку с вложенными)",
          "blocking_pick_folder()" in main_rs and "dialog:" not in read("src-tauri/capabilities/default.json")
          and "@tauri-apps/plugin-dialog" not in scan and "plugin-dialog" not in read("package.json"))
    check("чужой файл, брошенный на окно, папку сканов не меняет",
          "if !genmetric_core::scans::is_scan(&name) {" in main_rs and "if dropped == Some(true) {" in main_rs
          and "dropped: true" in scan)
    # 10.10.2026: openseadragon стоял в node_modules, но не в package.json —
    # локально всё собиралось, а конвейер (npm ci) упал бы. Каждый внешний
    # пакет, который импортирует окно, обязан быть в зависимостях и в лок-файле.
    import json
    import re as _re
    package = json.loads(read("package.json"))
    lock = json.loads(read("package-lock.json"))
    declared = set(package.get("dependencies", {}))
    used = set()
    for path in sorted((REPO / "src").rglob("*.ts*")):
        for name in _re.findall(r'''(?:from\s+|import\(\s*)["\']([^."\'][^"\']*)["\']''', path.read_text(encoding="utf-8")):
            parts = name.split("/")
            used.add("/".join(parts[:2]) if name.startswith("@") else parts[0])
    missing = sorted(u for u in used if u not in declared or f"node_modules/{u}" not in lock.get("packages", {}))
    check("каждый пакет, который импортирует окно, записан в package.json и package-lock.json",
          not missing and "openseadragon" in used, f"нет в зависимостях: {missing}; импортируется: {sorted(used)}")
    check("папка сканов — настройка прихода по году дела, вид окна — общая настройка",
          # С 01.12.2026 (схема 15) — по делу («case_<номер>»), без дела — по году.
          'format!("scan_dir_{slot}")' in main_rs and 'Some(a) => format!("case_{a}"),' in main_rs
          and all(k in read("src-tauri/core/src/parish.rs").split("pub const COMMON_SETTINGS", 1)[-1].split(";", 1)[0]
                  for k in ('"ui_scan_on"', '"ui_scan_form_width"'))
          and "scan_dir" not in read("src-tauri/core/src/parish.rs").split("pub const COMMON_SETTINGS", 1)[-1].split(";", 1)[0])
    check("лицензия просмотрщика — в ресурсах установщика и в проверках конвейера",
          '"resources/OpenSeadragon-LICENSE.txt"' in conf
          and "OpenSeadragon contributors" in read("src-tauri/resources/OpenSeadragon-LICENSE.txt")
          and read(".github/workflows/build.yml").count("OpenSeadragon-LICENSE.txt") >= 3)
    styles = read("src/styles.css")
    check("правила раскладки по ширине считают колонку программы, а не окно",
          "@media" not in styles and ".shell.withscan > .appcol {" in styles and "container: app / inline-size;" in styles)
    for form in ("BirthForm", "DeathForm"):
        text = read(f"src/{form}.tsx")
        check(f"{form}: год без записей, про который нечего сказать, не становится точкой отсчёта января",
              "if (prev === null || bothManual || saved[0] || guess !== null) monthYear.current = year;" in text)


def incident_20261012_otvet_romana_na_sborku_10_10():
    """
    12.10.2026, ответ Романа на сборку 10.10 (intent/2026-10-12-…, спека
    2026-10-13-dovodka-po-otvetu-12-10). Четыре ошибки, дошедшие до него:
    1) фамилия мужа не дописывалась матери, если отчество выбрано из списка —
       выбор оставляет пробел на конце, уход из поля его обрезает, поле
       разбирает имя заново, и ответ того разбора стирал дописанное;
    2) «Курынин» у восприемника становился «Курынина»: женская форма без
       мужской пары стояла первой строкой списка, Enter её подставлял;
    3) «Вяткинстр.» — ячейки списка «Набрано» без отступа;
    4) месяц считался по дню события, а книга идёт по дням обряда.
    Поведение правил держат scripts/test_month.mjs и scripts/test_names.mjs
    (в конвейере); здесь — что формы этими правилами пользуются.
    """
    birth, death = read("src/BirthForm.tsx"), read("src/DeathForm.tsx")
    check("фамилия матери: пока дописанное не дошло до блока, правка блока с прежним текстом его не стирает",
          # С 27.10.2026 привязка несёт и отметку «ИФ» (мать одним именем из подсказки).
          "surnamePin.current = { from: text, to: full, nameSurname: asSurname };" in birth
          and "? { ...next, iof: pin.to, parsed: null, nameSurname: pin.nameSurname || next.nameSurname } : next" in birth
          and "onChange={setMotherFromBlock}" in birth and "onChange={setMother}\n" not in birth
          and "useEffect(() => { surnamePin.current = null; }, [motherRaw.iof]);" in birth)
    names, iof = read("src/names.ts"), read("src/IofField.tsx")
    check("мужчине не показывается строка, которая лишь женская форма набранной фамилии",
          "export function onlyFeminineOf(" in names
          and 'kind === "surname" && askedGender === "М"' in iof
          and "foundWords.filter((w) => !onlyFeminineOf(w.value, currentWord))" in iof
          and "onlyFeminineOf(" in read("scripts/test_names.mjs"))
    check("между ячейками списка «Набрано» есть отступ",
          ".facts.saved td + td { padding-left:" in read("src/styles.css"))
    month = read("src/month.ts")
    check("месяц считается по дню обряда: правило знает день обряда последней записи",
          "export const bookDay = (last: Dated | undefined): number | null => last?.rite_day ?? last?.event_day ?? null;" in month
          and "export function monthAfter(" in month and "export function eventMonthFrom(" in month
          and "export function riteMonthFor(" not in month and "export function eventMonthFor(" not in month)
    statements, main_rs = read("db/statements.sql"), read("src-tauri/src/main.rs")
    check("день обряда доходит до формы в списке набранных записей",
          "       e.scan_file,\n       -- День обряда" in statements and "       e.rite_day,\n" in statements
          and "rite_day: r.get(16)?" in main_rs
          and "rite_day: riteDay, rite_month: months.riteMonth, rite_year: year, child:" in birth
          and "rite_day: burialDay, rite_month: months.riteMonth, rite_year: year, deceased:" in death)
    for form, text, rite in (("BirthForm", birth, "Rite"), ("DeathForm", death, "Burial")):
        check(f"{form}: месяц события, набранный руками, месяц обряда не двигает; уход из дня события ничего не решает",
              "const next = followEvent(was, v, follow, riteFilled.current);" in text and "riteMonthFor" not in text
              # Четвёртое место — новый год с чистого листа (16.10.2026).
              and text.count("riteFilled.current = false;") == 4
              and "export function followEvent(" in month
              and text.count("onLeave={leaveDay}") == 1
              and f"noTab={{{rite[0].lower() + rite[1:]}Month !== null}}" in text)
    check("поле месяца и «Родство» вне обхода клавишами, только пока в них стоит значение",
          all("noTab={" + m + " !== null} auto={monthAuto().event}" in t
              for m, t in (("birthMonth", birth), ("deathMonth", death)))
          and "skipFilled && value.trim()" in read("src/Suggest.tsx")
          and 'kind="kinship" value={r.kinship} browse skipFilled' in read("src/MarriageForm.tsx")
          and 'kind="kinship" value={rel.kinship} browse skipFilled' in death)
    search = read("src-tauri/core/src/search.rs")
    check("поиск персон: слово из трёх и более букв ищется и в середине, из одной-двух — только с начала",
          "typed.chars().count() >= 3 && have.contains(typed)" in search and "fn word_match(" in search)
    check("подсказка званий по вхождению — вторым запросом, после совпадений с начала",
          "pub fn rank_inside_pattern(" in read("src-tauri/core/src/lib.rs")
          and "genmetric_core::rank_inside_pattern(&kind, &pattern)" in main_rs)
    check("листание скана не сбрасывает память поиска; правка без поля скана не стирает привязку",
          # С 23.12.2026 — общей функцией (рамка строки пишет так же); обе памяти.
          main_rs[main_rs.find("fn keep_search_fresh("):].split("\n}\n")[0].count("if *at == before {\n            *at = after;") == 2
          and "keep_search_fresh(" in main_rs[main_rs.find("fn scan_remember("):].split("\n}\n")[0]
          and "scan_file = CASE WHEN :keep_scan THEN scan_file ELSE :scan_file END" in statements
          and 'deserialize_with = "present"' in read("src-tauri/core/src/records.rs"))
    suggest = read("src/Suggest.tsx")
    check("звание, найденное только в середине, заранее не выбрано: Enter оставляет набранное",
          "setActive(inside ? -1 : 0);" in suggest and "if (listOpen && active < 0) {" in suggest)
    check("колонки скана в выгрузке не ищут запись во временной таблице без индекса",
          "JOIN x_entry x ON x.id = e.id" not in statements
          # С 01.12.2026 (схема 15) — папка дела, запасным путём папка года.
          and statements.count("JOIN setting s ON s.key = coalesce((SELECT 'scan_dir_case_' || c.arch_id FROM mk_case c") == 3
          and statements.count("'scan_dir_' || coalesce(e.rite_year, e.event_year, ''))") == 3)
    check("Alt+стрелки перехватываются только при живом просмотрщике, Alt+↓ в поле с перечнем остаётся полю",
          "!onRef.current || !shown) return;" in read("src/scan.tsx")
          and "const shown = remote ? (remoteView.loaded || (paging && scanCountRef.current > 0)) : live.viewer;" in read("src/scan.tsx")
          and '?.matches?.("[data-browse], select")) return;' in read("src/scan.tsx")
          and 'data-browse={browse ? "" : undefined}' in suggest)
    check("месяц после декабря: событие не уходит в ноябрь (pastDecember)",
          "export function pastDecember(" in month and "pastDecember(last, s.riteDay ?? s.eventDay)" in month)
    scan = read("src/scan.tsx")
    check("скан: переход по номеру, вид к верху листа при смене разворота, Alt+стрелки, PNG",
          "data-scan-no" in scan and "if (opened++ > 0 && !keepRef.current) toTop(v, OpenSeadragon);" in scan
          and "panView(pan[0] * step, pan[1] * step, repeat);" in scan
          and '[".jpg", ".jpeg", ".png", ".tif", ".tiff"]' in read("src-tauri/core/src/scans.rs"))


def incident_20261014_stranica_i_dovodka():
    """
    14.10.2026, ответ Романа на сборку 13.10 (intent/2026-10-14-…, спека
    2026-10-14-stranica-i-dovodka). Не поломки, а то, что нельзя вернуть:
    страница идёт за сканом только при листании на один файл в новой записи;
    «к верху листа» сбивало выравнивание на большом мониторе — нужен режим
    «то же место»; «Анна Баженова» из двух слов не размечалась фамилией.
    Поведение держат scripts/test_page.mjs (turnPage), test_names.mjs
    (rankForRole), тест крейта (parse_iof_with, пустой файл базы).
    """
    scan = read("src/scan.tsx")
    # С 26.11.2026 (Роман, Бэклог р. 3 п. 29) номер кадра, набранный руками,
    # тоже двигает страницу — по шагу на кадр (`typed`); прочие переходы
    # по номеру (восстановление места) — нет. Решение 14.10 «при прыжках по
    # номеру скана … смену страницы делать не нужно» этим отменено.
    go_to = scan.split("goTo: (i, typed) => {", 1)[1].split("\n      },", 1)[0]
    check("страница за сканом: листание на один файл и номер, набранный руками, с разворота набора",
          # С 24.11.2026 (задача 3) — и не пока место вкладки читается (с 03.12 — placeLoading, Бэклог р. 3 п. 83).
          "if (to !== at && !wasAway && !placeLoading()) {" in scan
          and "turnListeners.current.forEach((fn) => fn(by, { from: at, to, files: state.files, typed: false }));" in scan
          and "if (typed && to !== at && !wasAway && !placeLoading()) {" in go_to
          and "if (busy || !file || !fn || frozen.current) return;" in scan
          and "root.current.offsetParent === null" in scan)
    forms = [read(f"src/{f}.tsx") for f in ("BirthForm", "MarriageForm", "DeathForm")]
    check("три формы сдвигают страницу правилом turnPage",
          all("(by) => setPage((p) => turnPage(p, by) ?? p), root," in f for f in forms)
          and "export function turnPage(" in read("src/page.ts") and "turnPage(" in read("scripts/test_page.mjs"))
    check("режим «то же место» — общая настройка окна, и toTop его слушается",
          '"ui_scan_keep_place"' in read("src-tauri/core/src/parish.rs").split("pub const COMMON_SETTINGS", 1)[-1].split(";", 1)[0]
          and "if (opened++ > 0 && !keepRef.current) toTop(v, OpenSeadragon);" in scan and "data-scan-keep" in scan)
    iof, records = read("src/IofField.tsx"), read("src-tauri/core/src/records.rs")
    check("отметка «ИФ»: доходит до разбора, второе слово не ищется среди отчеств",
          # С 16.12.2026 (поле ФИО списка) аргументы разбора — parseArgs: в
          # поле ИОФ отметка та же, в поле ФИО — «ИФ» при двух словах.
          'invoke<Parsed>("parse_iof", parseArgs(value))' in iof
          and ": { text: t, nameSurname: nameSurnameRef.current };" in iof
          and "}, [value, nameSurname]);" in iof
          and "if let Some(first_rest) = rest.first().filter(|_| !name_surname) {" in records
          and "name_surname: Option<bool>" in read("src-tauri/src/main.rs")
          and all("nameSurname: nameSurnameOf(m)," in f and "nameSurname: nameSurnameNow(p)" in f for f in forms))
    check("звание по роли при выборе персоны — отцом в рождениях и женихом в браках, только в новой записи",
          'editingId === null ? rankForRole(hint.rank, "father") : hint.rank' in forms[0]
          and 'editingId === null ? { ...hint, rank: hint.role_rank ?? rankForRole(hint.rank, "groom") } : hint' in forms[1]
          and "rankForRole(" in read("scripts/test_names.mjs"))
    block, clergy = read("src/PersonBlock.tsx"), read("src/ClergyBlock.tsx")
    # С 15.10.2026 выбор из подсказки и причт из списка ставят отметку
    # выбранного человека (его память), а не просто снимают прежнюю.
    check("отметка «ИФ» прежнего человека не переходит к новому: другое имя, пустое поле, выбор из подсказки, причт из списка",
          "nameSurname: sameHuman(latest.current.iof, iof) && latest.current.nameSurname" in block
          and "set({ nameSurname: !!hint.name_surname })" in block
          and clergy.count("nameSurname: false") == 1 and clergy.count("nameSurname: !!hint.name_surname") == 2)
    check("подсветка месяца — цвет Романа #e5bce4", ".numrow input.auto { background: #e5bce4;" in read("src/styles.css"))
    check("пустой файл базы — новый приход из поставки", "let empty = std::fs::metadata(db_path).map(|m| m.len() == 0)" in read("src-tauri/core/src/db.rs"))


def incident_20261015_pamyat_if_i_dovodka():
    """
    15.10.2026, ответ Романа на сборку 14.10 (intent/2026-10-15-…, спека
    2026-10-15-pamyat-if-i-dovodka). «Неприемлемо»: выбранный из подсказки
    человек, сохранённый именем и фамилией, приходил без отметки «ИФ», причт
    после перезапуска — тоже. Шаг Alt+стрелок — четверть блока, «полстроки
    улетает». Щелчок в поле номера скана посреди имени открывал сверку (долг
    п. 61); Alt+← и Alt+→ отнимались у числового поля и тогда, когда двигать
    лист вбок некуда (п. 58). Поведение держат тест крейта
    (spouse_by_place_and_person_rows, person_mask_patterns), db/test_entry.py,
    db/test_upgrade.py, scripts/test_page.mjs (panStep), test_names.mjs,
    e2e и стенд s58.
    """
    sql, records, main = read("db/statements.sql"), read("src-tauri/core/src/records.rs"), read("src-tauri/src/main.rs")
    block = lambda name: sql.split(f"-- @{name}\n", 1)[1].split("\n-- @", 1)[0]
    check("«ИФ» пишется в память персон и причта при каждом сохранении",
          "name_surname = excluded.name_surname" in block("person_remember")
          and "name_surname = excluded.name_surname" in block("clergy_remember")
          and records.count('":name_surname": name_surname(person),') == 2)
    check("«ИФ» отдают подсказка (обычная, умершего, по маске), список причта и причт для перезапуска",
          all("coalesce(name_surname, 0) AS name_surname" in block(b)
              for b in ("person_suggest", "person_suggest_infant", "person_suggest_mask"))
          and "max(name_surname) OVER (PARTITION BY iof), 0) AS name_surname" in block("clergy_list")
          and all("ORDER BY (p.name_surname IS NULL)" in block(b)
                  for b in ("person_suggest", "person_suggest_infant", "person_suggest_mask"))
          and "AS name_surname" in block("last_clergy")
          # Пятый и шестой — ребёнок из рождений и его родитель (29.12.2026, п. 269).
          and main.count("name_surname: r.get(") == 6
          and "nameSurname: !!r.name_surname" in read("src/clergy.tsx"))
    check("память, набранная до 15.10, получает «ИФ» по сохранённым упоминаниям — при обновлении",
          "UPDATE person_index SET name_surname = 1" in read("db/migrate.sql")
          and "UPDATE clergy_index SET name_surname = 1" in read("db/migrate.sql")
          and "name_surname" in read("db/schema.sql").split("CREATE TABLE person_index", 1)[1].split(");", 1)[0]
          and "name_surname" in read("db/schema.sql").split("CREATE TABLE clergy_index", 1)[1].split(");", 1)[0])
    check("подсказка по маске: свой запрос, образцы — records::person_mask",
          "pub fn person_mask(" in records and "genmetric_core::records::person_mask(&prefix)" in main
          and 'statement("person_suggest_mask")' in main)
    scan = read("src/scan.tsx")
    check("шаг Alt+стрелок — panStep (короткое нажатие 1/20, удержание с разгоном), не четверть блока",
          "PAN_STEP" not in scan and "const step = panStep(repeat, performance.now() - held.since);" in scan
          and "export const PAN_TAP = 0.05;" in read("src/page.ts") and "panStep(" in read("scripts/test_page.mjs"))
    check("Alt+← и Alt+→ остаются полю, когда лист виден по ширине целиком (п. 58)",
          "if (pan && pan[0] !== 0 && (remote ? remoteView.fits : fitsWidth())) return;" in scan
          # Окно скана (27.10.2026): там же лист двигается своим fitsWidth.
          and "onViewRef.current?.({ loaded: scan.files[v.currentPage()] ?? null, fits: fitsWidth() });" in scan)
    check("переход в поле номера скана — не уход из поля ИОФ и полей с подсказкой (п. 61)",
          "if (toScanNo(e.relatedTarget)) return;" in read("src/IofField.tsx")
          and "if (toScanNo(e.relatedTarget)) return;" in read("src/Suggest.tsx")
          and "setTimeout(() => { back.focus(); to.focus(); }, 0);" in scan)
    check("звание по роли у поручителя — как у отца, только в новой записи",
          'editingId === null ? { ...hint, rank: rankForRole(hint.rank, "guarantor") } : hint' in read("src/MarriageForm.tsx")
          and '"guarantor"' in read("scripts/test_names.mjs"))
    check("«воздух» между событиями досье", "padding: 0.5em 0.5em 0.5em 0;" in read("src/styles.css"))
    check("по маске заранее не выбрана ни одна строка: Enter не подставляет чужого (ревьюер 15.10.2026)",
          # С 17.10.2026 к маске добавился умерший первой строкой, с 13.11.2026 —
          # список после выбора слова (п. 145), с 28.12.2026 — ребёнок,
          # записанный в рождении другим написанием имени (п. 255).
          "setActive((twins || masked || deadFirst || otherFirst || wordPicked) && !namesFirst ? -1 : 0);" in read("src/IofField.tsx"))
    check("«ИФ» несут и жена по мужу, и отец умершего младенца",
          'statement("person_name_surname")' in main and "AS name_surname" in block("birth_father")
          # С 27.11.2026 (п. 40) выбранная строка «жена …» заменяет и набранную мать.
          and "nameSurname: chosen || !m.iof ? !!wife.name_surname : m.nameSurname," in read("src/BirthForm.tsx")
          and "nameSurname: !!f.name_surname," in read("src/DeathForm.tsx"))


def incident_20261016_oshibki_i_dovodka():
    """
    16.10.2026, ответ Романа на сборку 15.10 (intent/2026-10-16-…, спека
    2026-10-16-oshibki-i-dovodka). «Петр *** Поздняков» — «***» прилипало к
    фамилии. Папка сканов, выбранная после «Сохранить дело» с новым годом,
    записывалась в прежний год (затирала его папку). У нового пункта не было
    поля названия. Опечатка «29» в «Каким браком» стояла в подсказке навсегда.
    Обрывок имени «***кея» уходил в сверку со справочником имён. Поведение
    держат тест крейта (no_name_and_surnames), db/test_entry.py,
    db/test_upgrade.py, test_names.mjs (maskFragment), test_count.mjs и стенд
    s59.
    """
    records = read("src-tauri/core/src/records.rs")
    check("заглушка на месте отчества — «отчество не читается», не часть фамилии",
          "if rest.first().is_some_and(|w| is_no_name(w)) {" in records
          and "person.patronymic.as_deref().map(str::trim).filter(|v| !v.is_empty() && !v.contains('*'))" in records)
    case = read("src/CaseHeader.tsx")
    # С 23.11.2026 (задача 16) года на «Деле» нет: «Сохранить» год окна не
    # двигает — папка сканов не может уйти в чужой год.
    # С 01.12.2026 (схема 15) год формы — из дела вкладки (последний год с
    # записями раздела), «Дела» года форм не трогают вовсе.
    check("«Сохранить» на «Деле» год окна не меняет (папка сканов — своего года)",
          # С 14.12.2026 (п. 118) год может прийти из списка «Дело:» — выбор человека.
          "onWorkYear" not in case and "?? startYear(row, section)" in read("src/App.tsx"))
    check("обрывок со звёздочками не открывает сверку имени и по Enter при открытом списке",
          "if (maskFragment(text, surnameFirst)) return;" in read("src/IofField.tsx"))
    check("у нового пункта курсор — в «Тип», окно отдаёт data-autofocus первым",
          "autofocus={!existing && !twin && similar.length === 0}" in read("src/PlaceCard.tsx")
          and 'querySelector<HTMLElement>("[data-autofocus]")' in read("src/Modal.tsx"))
    check("новый год — форма с чистого листа во всех трёх формах",
          all("if (freshHere && editingId === null) startFresh(workYear.year);" in read(f"src/{f}.tsx") for f in ("BirthForm", "MarriageForm", "DeathForm"))
          and "setWorkYear((prev) => ({ year, fresh: r.fresh, freshSections" in read("src/App.tsx")
          and "if (!last) return 1;" in read("src/count.ts"))
    check("у нового пункта есть поле названия (кроме тёзки)", "const titleEditable = !!existing || !twin;" in read("src/PlaceCard.tsx"))
    sql = read("db/statements.sql").split("-- @usage_bump\n", 1)[1].split("\n-- @", 1)[0]
    check("закрытый перечень копит частоту только своим значениям, обновление убирает чужое",
          "k.autoextend = 0" in sql
          and "WHERE kind IN (SELECT kind FROM lookup_kind WHERE autoextend = 0)" in read("db/migrate.sql"))
    check("обрывок имени со звёздочками — «***» и пометка в примечании: при уходе из поля и при сохранении",
          "export function maskFragment(" in read("src/names.ts")
          and "maskFragment(proper, surnameFirst)" in read("src/IofField.tsx")
          and all("const masked = maskFragment(p.iof);" in read(f"src/{f}.tsx") for f in ("BirthForm", "MarriageForm", "DeathForm")))
    check("замок вероисповедания изначально закрыт",
          'useParishFlag(CONFESSION_LOCK, "замок вероисповедания");' in read("src/PersonBlock.tsx"))
    check("«ИФ» старой памяти — по ИОФ и пункту (долг п. 65)",
          "iof || '|' || coalesce(place, '') IN (" in read("db/migrate.sql"))


def incident_20261020_otvet_na_sborku_19_10():
    """
    20.10.2026, Роман (спека 2026-10-20-dosye-i-dovodka):
    1) Петр Михайлов из Лубян («Жары») — три досье: 16, 2 и 1 упоминание.
       Отцом в 56 и 64 года он не проходил по диапазону родителей 17–55, и
       разделение по возрасту шло раньше правила «та же жена»; своё рождение
       1843 не прикрепилось, «Возможно» не было.
    2) Смена года 1901 → 1902 на «Рождениях» сбросила только счёт и месяцы:
       новый год срабатывал лишь при уходе из поля «Год», дело 1902 было
       заведено заранее, окно и формы после перезапуска расходились.
    3) «д. д. Керша» в колонках сборки Familio (долг п. 75).
    4) Второй тестировщик не заметил список на сверку после импорта.
    5) «Мари» прятала «Мария»; «Александр» уступал строку «Александре».
    6) «Яготи***» запомнилась фамилией.
    7) «Ксения Александрова» и «Ксения Александровна» — две строки подсказки.
    8) Исправленная опечатка («Павлоа», «Владимир Ремов») оставалась в подсказках.
    """
    family = read("src-tauri/core/src/search/family.rs")
    # Отец — до 70 с 16.12.2026 (Роман, Олег: дети 1777–1832 у одного отца).
    check("отец — до 70 лет; та же жена держит упоминания без записанного возраста в одном досье",
          '"father" => ages(17, 70),' in family
          and "if !stated(&rows[i]) && main.1.iter().any(|&j| wed(i, j)) {" in family)
    check("своё рождение — по записанным возрастам (loose_range), рядом — «возможно»",
          "let range = loose_range(rows, mine);" in family and "within(by, NEAR_BIRTH)" in family)
    check("«возможно» у отрезанной части любого размера, если её связывает супруг или годы рядом",
          "if !infant && (list.len() == 1 || near || linked) {" in family)
    check("долг п. 70: вдовец по смерти жены — с проверкой родственника «муж»",
          "let husband_fits = spouse[d].is_none_or(" in family)
    search = read("src-tauri/core/src/search.rs")
    check("регресс «Петр Михайлов» и «та же жена» — в тесте крейта",
          "Петр Михайлов — одно досье со своим рождением" in search and "та же жена — одна женщина" in search)
    check("долг п. 72: «Возможно» — с ролями экрана",
          "let everything = Filter { own: f.own, part: f.part, clergy: f.clergy, skip: f.skip.clone(), ..Filter::default() };" in search)
    ny = read("src/newyear.ts")
    check("новый год — по смене года руками (кнопки «+/−», цифры), не только по уходу из поля",
          "byHand(v: number | null, set: (v: number | null) => void)" in ny and "window.setTimeout(() => fire(year), 500)" in ny
          and all("onChange={(v) => yearHand.byHand(v, setYear)}" in read(f"src/{f}.tsx") for f in ("BirthForm", "MarriageForm", "DeathForm")))
    app = read("src/App.tsx")
    check("окно уже на новом году, форма на прежнем — формы всё равно встают на него",
          "if (mkCase?.year === year) return false;" not in app)
    check("год с записями только в другом разделе (следующий год формы) и возврат «−» — все формы идут за ним",
          "const back = move?.to === from && move?.from === year;" in app and "const move = lastMove.current[section];" in app
          and "!(from !== null && year === from + 1)" in app
          and all("workYear.freshSections?.includes(" in read(f"src/{f}.tsx") for f in ("BirthForm", "MarriageForm", "DeathForm"))
          and "sections: [i64; 3]," in read("src-tauri/src/main.rs"))
    check("то же значение года — не смена руками", "if (v === year) return;" in read("src/newyear.ts"))
    check("страница из последней записи — только при смене года из формы, не при «Сохранить дело» (ревьюер 20.10.2026)",
          all("else if (editingId === null && workYear.freshSections) {" in read(f"src/{f}.tsx") for f in ("BirthForm", "MarriageForm", "DeathForm")))
    # С 24.11.2026 другие формы за годом не ходят вообще (Роман) — полоса
    # говорит только про опечатку.
    check("опечатка года — полосой, не молча (с 23.11.2026 — без совета про «Дело»)", "if (r.typo) warn(`Год ${year} — похоже на опечатку`," in app)
    check("«продолжить с места» не возвращает форму с начатого нового года",
          all("if (placedFresh.current) return;" in read(f"src/{f}.tsx") for f in ("BirthForm", "MarriageForm", "DeathForm")))
    check("долг п. 77: вернулись на год с записями — страница из его последней записи",
          all("if (rows[0]?.page) { setPage(rows[0].page); entryScan.align(rows[0].scan_file); }" in read(f"src/{f}.tsx") for f in ("BirthForm", "MarriageForm", "DeathForm")))
    sql = read("db/statements.sql")
    check("сборка Familio без двойной приставки: краткое и полное место пересобираются из чистого названия",
          "AS short_loc," in sql and "AS full_loc" in sql
          and "genmetric_core::text::strip_place_type(&clean)" in read("src-tauri/src/main.rs"))
    check("имя файла выгрузки и название по умолчанию — без приставки",
          "crate::text::strip_place_type(&name)" in read("src-tauri/core/src/export.rs")
          and "stripPlaceType(village)" in read("src/ExportPanel.tsx"))
    case = read("src/CaseHeader.tsx")
    check("список на сверку после импорта открывается сам и виден заметной полосой",
          "if (takeReviewMark() && n > 0) setReview(true);" in case and 'className="reviewbar"' in case
          and "markReviewAfterImport();" in read("src/ParishDialog.tsx"))
    iof = read("src/IofField.tsx")
    check("подсказка имени на первом слове не слушает пол, угаданный по нему же",
          "? (genderGuessed ? null : gender ?? null)" in iof and "genderGuessed={!!parsedSex}" in read("src/DeathForm.tsx"))
    names = read("src/names.ts")
    check("обрывок со звёздочками — в любом слове ИОФ", '"Фамилия в документе не читаема"' in names)
    records = read("src-tauri/core/src/records.rs")
    check("обрывок со звёздочками не идёт в частоты фамилий и имён",
          ".filter(|v| !v.is_empty() && !v.contains('*') && !is_clergy(&person.role_code))" in records)
    check("подсказка персон: одно отчество в двух написаниях — одна строка",
          "genmetric_core::records::person_key(conn, &hint.iof, hint.name_surname)?" in read("src-tauri/src/main.rs"))
    check("правка записи снимает вклад прежних людей в память подсказок",
          "let forgotten = match entry.id { Some(id) => forget_entry(conn, id, parish)?, None => Vec::new() };" in records
          and records.index("let forgotten = match entry.id") < records.index('conn.execute(&statement("entry_update")?')
          and 'conn.execute(&statement("spouse_unremember")?, pair)' in records
          and "drop_orphan_lookups(conn, &forgotten)?;" in records)
    check("выгрузка: тёзка с комментарием не склеивается с одноимённой деревней (ревьюер 20.10.2026)",
          # С 21.10.2026 кандидаты — двумя поисками (x_place_best), условие то же.
          "JOIN x_place0 bc ON bc.clean = a.clean JOIN place b ON b.id = bc.id\n     WHERE trim(coalesce(p.comment, '')) = '' AND trim(coalesce(b.comment, '')) = ''" in sql
          and "тёзка с комментарием — своё полное место" in read("db/test_export.py"))
    check("регрессы памяти — в тестах крейта", "fn edit_forgets_typos()" in search and "fn masked_words_stay_out_of_memory()" in search
          and "fn person_key_folds_patronymic_spellings()" in search)


def incident_20261028_mesto_okna_pri_raznom_masshtabe():
    """
    28.10.2026, ревьюер перед выкладкой окна скана: место окна хранилось в
    физических точках, а ставилось «размер, потом место». На мониторах
    разного масштаба (Windows: ноутбук 150 % и монитор 100 %) окно после
    переезда пересчитывалось системой и уменьшалось при каждом запуске; на
    macOS физические точки у каждого монитора свои — окно вставало не туда.
    Теперь: сначала место, потом размер; на macOS — логические единицы;
    место ужимается в рабочую область; файл пишется через временный и
    переименование, ошибка — в журнал. Буквы и клавиши из окна скана —
    очередью, нажатия в окне программы ждут очереди.
    """
    win = read("src-tauri/src/windows.rs")
    place = win.split("fn place(", 1)[-1].split("\nfn ", 1)[0].split("\npub fn ", 1)[0]
    mac, other = place.split("#[cfg(not(target_os = \"macos\"))]", 1)
    check("место окна: сначала set_position, потом set_size (оба варианта)",
          all(0 <= b.find("set_position") < b.find("set_size") for b in (mac, other)))
    check("на macOS место — в логических единицах, на Windows — в физических",
          "Position::Logical" in mac and "Position::Physical" in other
          and "fn units(scale: f64) -> f64 {\n    scale\n}" in win)
    check("сохранённое место ужимается в рабочую область монитора",
          "place(win, &fit(g, screen))?;" in win)
    check("файл мест окон — через временный и переименование, ошибка — в журнал",
          "std::fs::rename(&tmp, &self.path)" in win and "crate::write_log(&self.log" in win)
    check("Cmd+Q: выход отмечен до закрытия окон (ExitRequested)",
          "tauri::RunEvent::ExitRequested { .. } => windows::on_exit_requested(app)," in read("src-tauri/src/main.rs"))
    scan = read("src/scan.tsx")
    check("клавиши окна скана — очередью, нажатия окна программы ждут её",
          "if (!e.isTrusted || typingPending === 0 || e.altKey) return;" in scan
          and 'if (e.key === "Enter" || e.key === "Tab" || e.key === "Escape") {' in scan
          and 'case "key": typeFromScan({ kind: "key", key: a.key, ctrl: a.ctrl, meta: a.meta, shift: a.shift }, a.at); break;' in scan)


def incident_20261028_e2e_peremennaya_perekryla_pomoshchnika():
    """
    28.10.2026, сборка bd0b3ff: шаг e2e «скан отдельным окном» завёл в run()
    переменную shown — и перекрыл помощник модуля shown(driver, xpath).
    Следующий шаг упал с «takes 0 positional arguments but 2 were given»,
    сборка не вышла. Локально сценарий не запускается — ловить чтением.
    """
    import ast
    tree = ast.parse(read("scripts/e2e/windows.py"))
    helpers = {n.name for n in tree.body if isinstance(n, ast.FunctionDef)}
    run_fn = next(n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "run")
    local = {t.id for n in ast.walk(run_fn) if isinstance(n, ast.Assign) for t in n.targets if isinstance(t, ast.Name)}
    check("в сценарии e2e локальные имена run() не перекрывают его помощники",
          not (helpers & local), str(sorted(helpers & local)))


def incident_20261103_tiff_i_pdf_i_dolg_e2e():
    """
    03.11.2026, спринт 2: сканы TIFF и PDF (спека 2026-10-20-tiff-i-pdf) и
    долг e2e. С 13.10 по 02.11 шесть сборок из тринадцати упали в e2e на
    Windows уже в main, почти все — в новых шагах сценария (п. 106–108).
    """
    wf = read(".github/workflows/build.yml")
    check("сборка с e2e идёт и на ветках test/**, выпуск latest-test — только из main (п. 106)",
          'branches: [main, "test/**"]' in wf
          and "if: github.ref == 'refs/heads/main'" in wf.split("  release:")[1].split("steps:")[0])
    check("pyflakes по сценарию e2e и скриптам — в быстрой проверке (п. 107)",
          "python -m pyflakes scripts db" in wf.split("  build:")[0])
    e2e = read("scripts/e2e/windows.py")
    sleep_then_check = re.findall(r"time\.sleep\([^)]*\)\n\s*(?:\w+ = [^\n]*\n\s*)?check\(", e2e)
    check("шаги e2e: после паузы — ожидание, а не проверка сразу (п. 108)",
          # Остались четыре — проверки «ничего не случилось» (курсор не ушёл,
          # полосы ошибки нет) и опрос в цикле: там пауза и есть ожидание.
          "return wait_until(cond, seconds)" in e2e and len(sleep_then_check) <= 4,
          f"пауза и сразу проверка: {len(sleep_then_check)} (остались проверки «ничего не случилось»)")
    scans = read("src-tauri/core/src/scans.rs")
    check("TIFF и PDF — сканы; лист PDF — «имя.pdf#N»",
          '".tif", ".tiff"' in scans and "pub fn is_pdf(" in scans and 'format!("{file}#{page}")' in scans
          and "/^(.*\\.pdf)#(\\d+)$/i" in read("src/page.ts"))
    main = read("src-tauri/src/main.rs")
    serve = read("src-tauri/src/scanserve.rs")
    conf = read("src-tauri/tauri.conf.json")
    check("листы PDF и TIFF — протокол scan: только разрешённые папки, с CORS, в CSP",
          'register_asynchronous_uri_scheme_protocol("scan"' in main and "sheets.allow(Path::new(dir));" in main
          and '"папка не открыта в программе"' in serve and '"Access-Control-Allow-Origin", "*"' in serve
          and "scan: http://scan.localhost" in conf and 'convertFileSrc(path, "scan")' in read("src/scan.tsx"))
    check("картинки и PDF в одной папке: показаны картинки, пока не выбран «PDF» (ответ 6.2)",
          "let pdf_shown = if both { kind.as_deref() == Some(\"pdf\") } else { images.is_empty() };" in main
          and "fn scan_set_kind(" in main)
    pdf = read("src-tauri/core/src/pdf.rs")
    check("PDF: страница — только своя картинка JPEG; битый файл — ошибка, не паника",
          "fn rejects_garbage_without_panic()" in pdf and "const DEEP: usize" in pdf
          and 'genmetric_core::guarded("Разбор PDF"' in serve)
    check("выгрузка Excel: лист PDF — «имя.pdf, стр. 12»",
          read("db/statements.sql").count("|| ', стр. ' ||") == 3)
    # Находки агентов 03.11.2026 (до выкладки).
    check("битый PDF не роняет программу: /Length потока объектов внутрь него же, огромная /Length (ревьюер)",
          "if !self.busy.insert(stm)" in pdf and "start.checked_add(n)" in pdf
          and "fn object_stream_length_inside_itself_is_an_error()" in pdf and "fn huge_length_and_broken_kid()" in pdf)
    check("ответ протокола scan — всегда, и при панике; папка PDF — не в главном потоке (ревьюер)",
          "genmetric_core::caught(|| sheets.serve(&full))" in serve
          # С 01.12.2026 — и выбор вложенной папки дела (scan_set_sub); с
          # 03.12.2026 — и показ папки из окна дела (scan_preview_dir, п. 71).
          and main.count("#[tauri::command(async)]\nfn scan_") == 5)
    check("место в картинках и в листах PDF помнится раздельно (проверяющий)",
          # С 24.11.2026 (задача 3) ключ — ещё и по разделу.
          # С 01.12.2026 (схема 15) ключ — дела («case_<номер>») или года.
          'format!("scan_last_pdf_{y}")' in main and "let last_key = scan_last_key(&slot, &file, section);" in main)


def incident_20261103_obedinenie_punktov():
    """
    03.11.2026, спринт 2 «Объединение пунктов» (З4.5; Роман 12.10.2026:
    «Глиница» и «Глинница» — один пункт, переименовать в уже заведённый
    программа не давала). Объединение кнопкой в карточке, во всех приходах:
    записи, память подсказок и село дела — к оставшемуся; ушедший пункт не
    возвращается ни сверкой, ни обновлением; перед объединением — копии.
    """
    schema, common, sync_sql = read("db/schema.sql"), read("db/common.sql"), read("db/parish_sync.sql")
    check("память объединений — и в приходе, и в общем файле",
          "CREATE TABLE place_merged (" in schema and "CREATE TABLE IF NOT EXISTS place_merged (" in common)
    check("сверка разносит объединения и забывает их вместе с переименованием",
          "INSERT OR REPLACE INTO common.place_merged" in sync_sql and "INSERT OR REPLACE INTO main.place_merged" in sync_sql
          and "DELETE FROM main.place_merged WHERE old_norm NOT IN (SELECT old_norm FROM main.place_renamed);" in sync_sql)
    parish = read("src-tauri/core/src/parish.rs")
    check("другие приходы переводят записи при сверке, в её транзакции",
          "crate::place_merge::apply_merges(conn)" in parish.split("pub fn sync(", 1)[1].split("pub fn has_common", 1)[0])
    merge = read("src-tauri/core/src/place_merge.rs")
    check("ушедшее название — и в памяти переименований: обновление и сверка его не вернут",
          'statement("place_renamed_remember")' in merge and 'statement("place_merged_remember")' in merge)
    check("записи, персоны и село дела переходят к оставшемуся",
          all(f'statement("{b}")' in merge for b in ("place_merge_mentions", "place_merge_persons", "place_merge_case_set")))
    check("тесты крейта: один приход, двойник с приставкой, другой приход",
          all(t in merge for t in ("fn merge_moves_everything", "fn prefix_twin_and_chain", "fn other_parish_follows"))
          and "fn merge_reaches_other_parish" in parish)
    main_rs = read("src-tauri/src/main.rs")
    body = main_rs.split("fn place_merge(", 1)[1].split("\n}\n", 1)[0]
    check("перед объединением — копии прихода и общего файла, иначе объединения нет",
          "backup_marked(conn" in body and "MERGE_MARK" in body and body.index("backup_marked") < body.index("place_merge::merge"))
    check("копии объединения приходами не становятся",
          "name.contains(MERGE_MARK)" in read("src-tauri/core/src/db.rs"))
    check("набранное название ушедшего пункта подсказывает оставшийся",
          'statement("place_merged_target")' in main_rs)
    card = read("src/PlaceCard.tsx")
    check("кнопка — только в карточке известного пункта, и обе карточки (НП и «Село») её показывают",
          "existing && onMerge" in card and "data-place-merge" in card
          # С 24.12.2026 карточка НП — в placefield.tsx, общая со списком (п. 225).
          and "onMerged=" in read("src/placefield.tsx") and "= usePlaceCard({" in read("src/PersonBlock.tsx")
          and "\n      {placeCard}\n" in read("src/PersonBlock.tsx") and "onMerged=" in read("src/CaseHeader.tsx"))
    # Находки агентов 03.11.2026.
    check("шаги окна объединения — разные окна: фокус встаёт, Esc и Enter работают (проверяющий)",
          all(f'<Modal key="{k}"' in card for k in ("pick", "choose", "done")))
    check("после выбора пункта курсор — на выборе, не на «Объединить» (ревьюер)",
          "data-merge-go data-autofocus" not in card)
    check("«Село» на «Деле» слушает переименование и объединение из формы (ревьюер)",
          "usePlaceRenamed(" in read("src/CaseHeader.tsx"))
    upd = main_rs.split("fn place_update(", 1)[1].split("\n}\n", 1)[0]
    check("переименование оставшегося пункта ведёт за собой объединённые в него (ревьюер)",
          'statement("place_merged_chain")' in upd and 'statement("place_merged_alive")' in upd)
    check("село дела без строки пункта тоже переводится; кольцо из двух приходов разрывается (ревьюер)",
          "villages.contains(&old_norm)" in merge and "CREATE TEMP TABLE s_ring" in sync_sql)
    check("комментарий ушедшего пункта не теряется молча (проверяющий)", "комментарий «{}» у «{}» не перешёл" in merge)


def incident_20261118_otvet_na_1_0():
    """
    18.11.2026, ответ Романа на 1.0 (intent/2026-11-18-…): в ИОФ умершего на
    «Александр Васильев» пропали младенцы с отцом Василием (п. 172, регрессия
    14.11: второе слово искалось только как начало имени отца, а с п. 145
    список после выбора отчества открывается по полному слову). Ревью 18.11:
    сбой между удалением и созданием latest-test оставлял ссылку пустой (п. 171).
    """
    blocks = dict(re.findall(r"-- @(\w+)\n(.*?)(?=\n-- @|\Z)", read("db/statements.sql"), re.S))
    inf = strip_comments(blocks.get("infant_suggest", ""))
    main = strip_comments(read("src-tauri/src/main.rs"))
    check("п. 172: младенец — и по отчеству: имя отца из словаря по набранному отчеству",
          ":fathers" in inf and "json_each(:fathers)" in inf and "patronymic_forms" in blocks
          # С 27.11.2026 (Бэклог р. 2 п. 2) поиск — в крейте, records::fathers_by_patronymic.
          and '":fathers": fathers' in main and "fathers_by_patronymic(" in main
          and 'statement("patronymic_forms")' in read("src-tauri/core/src/records.rs"))
    check("п. 172: поведение проверено в test_entry",
          "второе слово — отчество: младенец с отцом Никитой находится" in read("db/test_entry.py"))
    build = read(".github/workflows/build.yml")
    step = build[build.index("name: Обновить выпуск latest-test"):build.index("name: Убедиться, что тестировщику")]
    on_place = step[step.index("\n          fi\n"):]
    check("п. 171: latest-test обновляется на месте; удаляется, только если его или тега нет",
          "gh release delete latest-test" not in on_place and "--clobber" in on_place
          and 'grep -c "HTTP 404"' in step and "gh release edit latest-test" in on_place
          and '-F force=true >/dev/null \\\n            || echo "::warning::' in on_place)
    check("п. 171: после обновления проверено, что в выпуске файлы этой сборки",
          'grep -qxF "$(basename "$f")"' in build)


def incident_20261118_sprint_165_170():
    """
    18.11.2026, находки ревью и аудита спринта 17.11: окно сверки замирало на
    1760 строках (п. 165), починки слияния без проверки (п. 166), на одну
    букву «Г» частое «с.Горелое» не находилось (п. 167), стёртая губерния
    стирала уезд и волость (п. 168), сборка брала свежий Rust (п. 169), второй
    пуш в main оставлял latest-test пустым (п. 170).
    """
    main = read("src-tauri/src/main.rs")
    check("п. 165: список на сверку собирается не в главном потоке окна",
          "#[tauri::command(async)]\nfn review_list(" in main)
    merge = read("src-tauri/core/src/merge.rs")
    check("п. 166: объединённый пункт и «Вернуть в список» — под тестом",
          '"объединённый пункт"' in merge and '"вернулась в список"' in merge)
    check("п. 167: пункты по вхождению — с одной буквы",
          'let least = if kind == "place" { 1 } else { 2 };' in read("src-tauri/core/src/lib.rs"))
    check("п. 168: стёртая губерния — не смена, уезд и волость остаются",
          "if (!value.trim()) return;\n    const was = seen.current[level].trim();" in read("src/PlaceCard.tsx"))
    build = read(".github/workflows/build.yml")
    tool = read("rust-toolchain.toml")
    check("п. 169: Rust закреплён — rust-toolchain.toml и build.yml одной версии",
          "@stable" not in build and re.search(r'channel = "([\d.]+)"', tool) is not None
          and build.count("dtolnay/rust-toolchain@" + re.search(r'channel = "([\d.]+)"', tool).group(1)) == 2)
    check("п. 170: сборка main не отменяется посреди выпуска latest-test",
          "cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}" in build)


def incident_20261117_sprint_150_164():
    """
    17.11.2026, ответ Романа на сборку 14.11 (intent/2026-11-16-…): 106 записей
    с той же правкой «с.Горелое» → «Горелое» не брались разом (п. 157), окно
    сверки без хода, итога и закреплённых кнопок (пп. 152–156); полоса «Имя
    причта «null»» (п. 164); кнопка «Да, удалить» красным на красном (п. 161);
    обрезанный список в окне объединения пунктов (п. 160); аудит 15.11 —
    пересохранение завышало частоты подсказок (п. 150).
    """
    rec = read("src-tauri/core/src/records.rs")
    check("п. 150: правка и удаление записи снимают из частот всё, что прибавило сохранение",
          'kinds.push(("death_cause", v))' in rec and 'kinds.push(("place", v))' in rec
          and "fn resave_keeps_counts()" in rec and "fn rank_canonical(" in rec)
    sql = read("db/statements.sql")
    check("п. 151: запросы записи — в statements.sql, не в Rust",
          "-- @entry_place_in_book" in sql and '"SELECT section, case_id FROM entry' not in rec
          and '"SELECT case_id, coalesce(rite_year, event_year) FROM entry' not in rec)
    merge = read("src-tauri/core/src/merge.rs")
    review = read("src/ReviewDialog.tsx")
    check("п. 157: одна правка берётся во всех записях, где она есть, — только её поля",
          "fn take_piece(" in merge and "copy_person_field(to, from, x.field)" in merge and "fn one_edit_in_many()" in merge
          and "kept        TEXT" in read("db/schema.sql"))
    check("пп. 152–156: ход, итог плашкой с именем копии, кнопки и шапка на месте, записи группы внутри блока, строка по полям",
          "data-review-progress" in review and "data-review-result" in review and "fileName(result.copy)" in review
          and ".reviewscroll { flex: 1 1 auto;" in read("src/styles.css") and "data-review-group-items" in review
          and "data-review-edit" in review and "и ещё отличий" not in review)
    forms = [read(f"src/{f}.tsx") for f in ("BirthForm", "MarriageForm", "DeathForm")]
    check("п. 164: человек без имени не останавливает сохранение отказом «Имя причта «null»»",
          all("first_name && !" in f for f in forms))
    css = read("src/styles.css")
    check("п. 161: «Да, удалить» в окне «Приходы» — светлым на красном",
          "button.toggle.danger { border-color: #a93226; color: #fff; background: #c0392b; }" in css
          and ">Да, удалить</button>" in read("src/ParishDialog.tsx"))
    check("п. 160: окно объединения пунктов не обрезает список подсказки",
          '.modal[data-modal="place-merge"] { overflow: visible; }' in css)
    check("п. 162: у умершего нет «+ примечание» — примечание открывает флажок",
          "noNoteLink rankAuto={rankCleared}" in read("src/DeathForm.tsx") and "noteInput.current" in read("src/PersonBlock.tsx"))
    check("п. 163: мать из подсказки — «законная жена его»",
          "{ ...hint, rank: MOTHER_RANK }" in read("src/BirthForm.tsx"))
    check("П2: смена губернии очищает уезд и волость, уезда — волость",
          "function leftLevel(level: 0 | 1, value: string)" in read("src/PlaceCard.tsx"))
    check("П3: «Найти в записях» — имя и отчество, современное — по словарю",
          '"first_name", "patronymic", "burial_place"]' in read("src-tauri/core/src/replace.rs") and "fn modern_of(" in read("src-tauri/core/src/replace.rs"))


def incident_20261113_sprint_139_149():
    """
    13.11.2026, ответ Романа на сборку 11.11 вечер (intent/2026-11-12-…):
    церковь 1858 года затёрла церковь дел 1914–1917 (п. 139), «Показать в
    папке» открывала «Этот компьютер» (п. 140), Ctrl+Enter и листание скана на
    Mac (пп. 141–142), подсказки ИОФ и НП (пп. 143–145), шаблон Familio с
    согласием (п. 148), «Семья» без детей по смерти (п. 149); массовая сверка
    правок слияния, найти и заменить в записях, очистка званий и причин из
    поставки.
    """
    blocks = dict(re.findall(r"-- @(\w+)\n(.*?)(?=\n-- @|\Z)", read("db/statements.sql"), re.S))
    spread = strip_comments(blocks.get("case_spread_parish", ""))
    rec = read("src-tauri/core/src/records.rs")
    check("пп. 139, 158: «Сохранить дело» не разносит церковь, село, уезд, губернию на дела других лет; частоты — за ключом прихода",
          "church" not in spread and "village" not in spread and "guberniya" not in spread and "parish_key = :parish_key" in spread
          and "move_parish_stats(conn, old, &parish)" in rec and "fn church_stays_with_its_year()" in rec)
    parish = read("src-tauri/core/src/parish.rs")
    reveal = read("src-tauri/src/export.rs")
    check("п. 140: путь файла прихода собирается по частям, «Показать в папке» на Windows — без «/»",
          "pub fn file_path(dir: &Path, file: &str) -> PathBuf" in parish and "dir.join(&file)" not in parish
          and "fn file_path_by_parts()" in parish and "path.replace('/', \"\\\\\")" in reveal
          and "путь второго прихода — без «/»" in read("scripts/e2e/windows.py"))
    keys = read("src/keys.ts")
    app = read("src/App.tsx")
    forms = [read(f"src/{f}") for f in ("BirthForm.tsx", "DeathForm.tsx", "MarriageForm.tsx")]
    check("п. 141: сохранение — и когда курсор не в поле формы; подпись на Mac — ⌘+Enter",
          'button[data-save]' in app and "e.defaultPrevented" in app
          and all("data-save onClick={save}" in t and "{SAVE_KEY}" in t for t in forms)
          and 'MAC ? "⌘+Enter" : "Ctrl+Enter"' in keys)
    scan = read("src/scan.tsx")
    check("п. 142: листание скана на Mac — ⌘+] и ⌘+[ (по коду клавиши), подсказки маковскими значками",
          'e.code === "BracketRight"' in keys and "sheetStep(e)" in scan and "{NEXT_SHEET_KEY}" in scan
          and "data-scan-keys" in scan)
    iof = read("src/IofField.tsx")
    check("п. 145: после выбора слова список ИОФ остаётся — с персонами, без заранее выбранной строки",
          "afterWord.current = true;" in iof and "wordPicked) && !namesFirst ? -1 : 0" in iof
          and "(e.ctrlKey || e.metaKey) && softList" in iof)
    lib = read("src-tauri/core/src/lib.rs")
    main = read("src-tauri/src/main.rs")
    check("п. 144: подсказка НП — название без приставки «г.», «с.» первым (п. 159 — внутри по частоте)",
          "pub fn place_order<T>" in lib and "place_order(out, &prefix" in main
          and "fn place_order_by_count()" in lib)
    exp = read("src-tauri/core/src/export.rs")
    check("п. 148: выгрузка Familio — шаблон ver.2026-10c, согласие в B29–B31, без согласия — отказ",
          'pub const CONSENT_CELLS: [&str; 3] = ["B29", "B30", "B31"];' in exp and "if !about.consent {" in exp
          and "data-familio-consent" in read("src/ExportPanel.tsx")
          and "ver.2026-10c" in zip_text("db/export/familio_template.xlsx", "xl/sharedStrings.xml"))
    # Спринт К (проверяющий 21.12.2026): у шаблона переписей согласие в
    # D29–D31, а код писал его в B29–B31, как у метрик, — файл с флажками в
    # окне оставался заблокированным. Ячейки согласия в коде — те, что
    # читает именованное CONSENT_OK самого образца, у обоих шаблонов.
    def consent_ok(template):
        wb = zip_text(template, "xl/workbook.xml")
        m = re.search(r'<definedName name="CONSENT_OK"[^>]*>([^<]*)<', wb)
        return sorted(c.replace("$", "") for c in re.findall(r"about!(\$[A-Z]+\$\d+)", m.group(1))) if m else []
    lists_rs = read("src-tauri/core/src/lists.rs")
    def cells_of(src, name):
        m = re.search(name + r': \[&str; 3\] = \[([^\]]*)\]', src)
        return sorted(re.findall(r'"([A-Z]+\d+)"', m.group(1))) if m else None
    check("спринт К: согласие списка — в ячейках CONSENT_OK шаблона переписей, у метрик — своего",
          cells_of(lists_rs, "PEREPIS_CONSENT") == consent_ok("db/export/perepis_template.xlsx") == ["D29", "D30", "D31"]
          and cells_of(exp, "CONSENT_CELLS") == consent_ok("db/export/familio_template.xlsx")
          and "PEREPIS_CONSENT.iter()" in lists_rs and 'cell("about", "D4"' in lists_rs,
          str((cells_of(lists_rs, "PEREPIS_CONSENT"), consent_ok("db/export/perepis_template.xlsx"))))
    dossier = read("src/dossier.ts")
    check("п. 149: в «Семье» — дети, известные только по записи о смерти",
          "byDeath: true" in dossier and "export function childYear" in dossier
          and "ребёнок только по смерти" in read("scripts/test_dossier.mjs"))
    merge = read("src-tauri/core/src/merge.rs")
    review = read("src/ReviewDialog.tsx")
    check("массовая сверка: одна правка помощника — группой, «во всех» одной кнопкой (с 17.11 — по полю)",
          "pub fn piece_many(" in merge and "fn one_edit_in_many()" in merge
          and '"merge_piece_many"' in review and "data-review-take-all" in review)
    # Находки ревьюера 13.11.2026 (до выкладки).
    check("«Взять правку во всех»: копия прихода, второе нажатие, правка сверяется заново (запись могли поправить)",
          "genmetric_core::db::TAKE_MARK" in main and "в записи этой правки уже нет" in merge
          and "Да, взять в ${g.length} записях" in review and 'other.push(format!("у помощника нет {who}' in merge)
    check("слияние: новое дело года — с церковью помощника и общим ключом прихода (п. 139 и в слиянии)",
          "new.church = keep(&t.church, &base.church);" in merge and "key.unwrap_or_else(|| c.parish_key())" in merge)
    check("«Сохранить дело» — одной точкой сохранения, частоты всех ключей прихода — под общий",
          'conn.execute_batch("SAVEPOINT save_case")' in rec and 'statement("case_parish_keys")' in rec)
    rep = read("src-tauri/core/src/replace.rs")
    check("найти и заменить в записях: пересохранение записи, старое значение уходит из частот, копия прихода",
          "save_entry_in_tx(&tx, &entry, &parish)?;" in rep and 'kinds.push(("death_cause", v))' in rec
          and "fn typo_found_and_replaced()" in rep and "REPLACE_MARK" in main)
    clean = read("src-tauri/core/src/cleanup.rs")
    check("очистка: звания и причины смерти из поставки — без отметки; убранное обновление не возвращает",
          "kind IN ('rank_m', 'rank_f', 'rank_clergy', 'death_cause')" in clean and "careful: v.seed" in clean
          and "lookup_seed_removed" in read("db/migrate.sql") and "CREATE TABLE lookup_seed_removed" in read("db/schema.sql"))
    death = read("src/DeathForm.tsx")
    check("«незаконнорожд./прим.» у умершего — пометка в его примечании, как в «Рождениях»",
          "data-illegitimate" in death and "titleAfter={<>{illegitBox}{namelessBox}</>}" in death)


def incident_20261111_sprint_131_138():
    """
    11.11.2026, ответ Романа на сборки 06–11.11 (intent/2026-11-11-…): п. 131
    (записи оставались в «-wal» — слияние заблокировано), пп. 132–138,
    удаление записи, волость в подсказке НП, НП восприемника, «О программе».
    """
    main = read("src-tauri/src/main.rs")
    db = read("src-tauri/core/src/db.rs")
    check("п. 131: при выходе — контрольная точка WAL и закрытие базы (набранное — в самом файле прихода)",
          "pub fn close_cleanly(conn: Connection)" in db and "PRAGMA wal_checkpoint(TRUNCATE);" in db
          and "fn close_leaves_one_file()" in db and "genmetric_core::db::close_cleanly(conn)" in main
          and "tauri::RunEvent::Exit => {" in main)
    death = read("src/DeathForm.tsx")
    check("п. 132: звание младенца решается при уходе из «Возраста», не на каждую цифру; снятое — подсвечено",
          "useEffect(() => { if (grownUp) void deadLeft(); }, [grownUp]);" not in death
          and "onBlur={() => void deadLeft()}" in death and "rankAuto={rankCleared}" in death)
    check("п. 133: «попов» и «Попов» — одна строка подсказки; импорт из Excel — с заглавной",
          "fn merge_case_twins(rows: Vec<Suggestion>)" in main and "crate::text::title_case(&iof)" in read("src-tauri/core/src/import.rs"))
    check("п. 134: «Ал» — Александр и Алексей (исключение только для этой группы)",
          'first_name: ["александр", "алексей", "александра"]' in read("src/IofField.tsx"))
    check("п. 135: «Родство» пополняется", "kinship,Родственники,1,1" in read("db/seed/lookup_kind.csv"))
    check("п. 136: в окне объединения точка выбора — слева от текста",
          ".mergechoice .mergeopt { display: flex; flex-direction: row;" in read("src/styles.css"))
    app = read("src/App.tsx")
    check("п. 138 и «О программе»: файл прихода первым; техническое — в свёрнутом «Для разработчика»",
          "data-parish-file" in app and 'reveal_path", { path: info.db_path }' in app and '<details className="devinfo" data-devinfo>' in app
          and app.index("data-parish-file") < app.index("Что внутри сборки"))
    rec = read("src-tauri/core/src/records.rs")
    check("удаление записи: память подсказок снимается, память слияния — без номера, сверка — в сделанные",
          "pub fn delete_entry(conn: &Connection, entry_id: i64)" in rec and "forget_entry(&tx, entry_id, &parish)" in rec
          and "UPDATE merge_origin SET entry_id = NULL," in read("db/statements.sql"))
    check("удаление записи: только в записи на правке, с подтверждением; запись — в журнал перед удалением",
          all("<DeleteEntry id={editingId}" in read(f"src/{f}.tsx") for f in ("BirthForm", "MarriageForm", "DeathForm"))
          and "безвозвратно" in read("src/DeleteEntry.tsx") and "Удалена запись № {id}: {snapshot}" in main)
    check("волость в подсказке НП (с 17.11 — второй строкой с типом, уездом и губернией)",
          "-- @place_where" in read("db/statements.sql") and "data-place-where" in read("src/Suggest.tsx"))
    # Находки ревьюера 11.11.2026 (до выкладки).
    check("удаление записи с ждущей правкой помощника — следующее слияние говорит «у вас удалено»",
          "UPDATE merge_origin SET entry_id = NULL, pending = NULL, pending_fp = NULL WHERE entry_id = :id;" in read("db/statements.sql")
          and "у вас удалено», а не молчит" in read("src-tauri/core/src/merge.rs"))
    check("звание младенца: Ctrl+Enter из «Возраста» не уводит курсор — правило ухода не спорит с сохранением (проверяющий 11.11.2026)",
          "if (e.ctrlKey || e.metaKey) return;" in read("src/DeathForm.tsx"))
    check("НП восприемника от отца — и при Ctrl+Enter из ИОФ (правило ухода — и в save())",
          "Ctrl+Enter прямо из ИОФ восприемника" in read("src/BirthForm.tsx"))
    birth = read("src/BirthForm.tsx")
    check("НП восприемника от отца — только набранного с нуля, в новой записи",
          "function godPlaceFromFather(" in birth and "if (editingId !== null || godPicked.current[i]) return;" in birth)


def incident_20261110_sliyanie_prihodov():
    """
    10.11.2026, слияние приходов (спека 2026-10-17-sliyanie-prihodov; Роман
    19 и 20.10: помощник набирает свои годы, его файл «регулярно, по ходу»
    вливается в приход; спорное — «обе сохранить и показать в списке на сверку»).
    """
    m = read("src-tauri/core/src/merge.rs")
    schema = read("db/schema.sql")
    check("слияние: память слитого — merge_origin (метка прихода помощника + номер записи), строка списка на сверку знает её",
          "CREATE TABLE merge_origin" in schema and "UNIQUE (source_uid, source_entry)" in schema and "origin_id   INTEGER" in schema)
    check("слияние: метку прихода ставит открытие файла программой, в поставке и в обновлении её нет",
          'statement("merge_uid_ensure")' in read("src-tauri/core/src/db.rs") and "parish_uid" not in read("db/migrate.sql")
          and "parish_uid" not in read("db/build_seed.py"))
    check("слияние: предпросмотр — то же слияние в откатываемой транзакции (числа до и после «Слить» сходятся)",
          "pub fn run(conn: &Connection, src: &Connection, file: &str, commit: bool)" in m and "if commit {" in m
          and "fn merge_story()" in m)
    check("слияние: записи идут путём сохранения (память подсказок, пункты по названию), файл помощника только читается",
          "save_entry_in_tx(conn, &entry, &parish)" in m and m.split("fn merge_in_tx", 1)[1].split("pub struct Taken", 1)[0].count("src.execute") == 0)
    check("слияние: не тот файл — отказ словами (не приход, прежняя сборка, тот же приход)",
          "fn wrong_files_are_refused()" in m and "сливать приход с самим собой нельзя" in m and "прежней сборкой" in m)
    check("слияние: правка помощника и удалённая у нас запись — на сверку, один раз; «Взять правку» / «Вернуть запись»",
          '"merge_edit"' in m and '"merge_deleted"' in m and "pending_print.as_deref() == Some(print.as_str())" in m and "pub fn take(" in m)
    check("слияние: отпечаток записи — по явному перечню полей, без файла скана (новое поле не делает все записи «поправленными»)",
          "fn fingerprint_ignores_scan_and_spaces()" in m and "FNV-1a" in m)
    check("слияние: пункт, объединённый у нас, приходит под оставшимся названием; расхождения дел и карточек — в отчёт и на сверку один раз",
          'statement("place_merged_into")' in m and "merge_note_add" in m and "WHERE NOT EXISTS" in read("db/statements.sql").split("-- @merge_note_add", 1)[1][:500])
    # Находки ревьюера и проверяющего 11.11.2026 (до выкладки).
    take = m.split("pub fn take(", 1)[1].split("#[cfg(test)]", 1)[0]
    check("слияние: «Взять правку» не снимает и не подменяет привязку скана нашей записи",
          "entry.scan_file = None;" in take and "скан не снят" in m)
    check("слияние: правка в поле вне списка отличий (пол, современное написание) молча не теряется",
          "let identical = mine.as_ref().is_some_and(|m| fingerprint(m) == fingerprint(&entry));" in m and "не показаны" in m)
    check("слияние: «Взять правку» / «Вернуть запись» — пункт под оставшимся названием, без лишнего дела и года у дела без года",
          "our_place(&tx, &name)?" in take and 'statement("case_drop_empty_after")' in take and 'statement("case_clear_year")' in take)
    check("слияние: дело, заведённое по файлу и оставшееся без записей, убирается",
          "fn empty_case_is_not_left()" in m and "-- @merge_case_drop" in read("db/statements.sql"))
    check("слияние: роль, которой нет в нашей сборке, — отказ словами, а не «FOREIGN KEY»",
          "которой нет в вашей сборке GenMetric" in m)
    # До 19.11.2026 помощник копировал файл прихода руками — только при
    # закрытой программе (иначе записи оставались в «-wal»). С 19.11.2026
    # копию делает «Сохранить копию…» (parish::export_copy, VACUUM INTO —
    # вместе с «-wal»), и окно говорит о ней.
    check("слияние: окно говорит, как помощнику получить файл — «Сохранить копию…» в «Приходах»",
          "data-merge-hint" in read("src/ParishDialog.tsx") and "нажимает «Сохранить копию…»" in read("src/ParishDialog.tsx")
          and 'conn.execute("VACUUM INTO ?1"' in read("src-tauri/core/src/parish.rs"))
    main = read("src-tauri/src/main.rs")
    check("слияние: перед слиянием — копия прихода «-до-слияния-приходов-» (копии приходами не считаются), временный файл убирается",
          "genmetric_core::db::JOIN_MARK" in main and "name.contains(JOIN_MARK)" in read("src-tauri/core/src/db.rs")
          and "impl Drop for MergeSource" in main)
    check("слияние: команды окна зарегистрированы", all(f"            {c}," in main for c in ("merge_inspect", "merge_run", "merge_take")))
    rd = read("src/ReviewDialog.tsx")
    check("слияние: «Взять правку» при несохранённом в форме отказывает; после взятого окно перечитывается",
          "const forms = dirtyForms();" in rd and "tookAny.current && dirtyForms().length === 0" in rd)
    pd = read("src/ParishDialog.tsx")
    check("слияние: окно — предпросмотр до «Слить», курсор не на «Слить», после слияния окно перечитывается",
          "merge_inspect" in pd and "merge_run" in pd and 'mode === "merge" && merged ? reload' in pd
          and "data-autofocus disabled={busy} onClick={onBack}" in read("src/MergeView.tsx"))
    check("e2e: слияние — файл помощника настоящим IPC, повторное слияние — новых 0",
          "def join_parishes(driver, wait):" in read("scripts/e2e/windows.py") and "input[data-merge-file]" in read("scripts/e2e/windows.py"))


def incident_20261106_otvet_romana_na_sborki_03_05_11():
    """
    06.11.2026, ответ Романа на сборки 03–05.11 (intent/2026-11-06-…): пп.
    124–129, свидетели в «Смертях», очистка пунктов без записей.
    """
    rec = read("src-tauri/core/src/records.rs")
    forget = rec.split("fn forget_entry", 1)[1].split("fn drop_orphan_lookups", 1)[0]
    check("п. 124: правка снимает причт и из памяти персон (пересохранение не растит счётчик)",
          '} else if o.role != "deceased"' not in forget and 'if o.role != "deceased" && !iof.contains(\'*\')' in forget)
    st = read("db/statements.sql")
    look = st.split("-- @spouse_lookup", 1)[1].split("-- @", 1)[0]
    check("п. 126: жена по мужу — последняя набранная, а не самая частая",
          "last_used_at DESC, uses DESC" in look)
    lib = read("src-tauri/core/src/lib.rs")
    check("п. 127: пункты подсказываются и по вхождению («Черн» → «с.Черняное»)",
          'kind.starts_with("rank") || kind == "place"' in lib
          and 'kind === "place" && bare(stripPlaceType(v)).startsWith(bare(query))' in read("src/Suggest.tsx"))
    pd = read("src/ParishDialog.tsx")
    check("п. 129: «Очистить» в окне «Приходы» сам делает то, что нажимали",
          "blocked((now) => void now.open(id))" in pd and "blocked((now) => void now.create())" in pd and "if (retry)" in pd)
    check("п. 129: повтор берёт действие последней отрисовки (выбор «заменить / создать», название — нынешние; ревьюер 06.11.2026)",
          "retry(actions.current)" in pd and "actions.current = { open, create, runImport, runFamilio, runMerge };" in pd)
    check("свидетели смерти не попадают на лист «МК» (кода роли у индексатора нет; ревьюер 06.11.2026)",
          "AND x.role_code NOT LIKE 'death_witness%'" in st)
    check("п. 125: «Список на сверку…» — всегда на «Деле», и когда всё сверено",
          "data-review-open" in read("src/CaseHeader.tsx") and "askedDone" in read("src/ReviewDialog.tsx"))
    death = read("src/DeathForm.tsx")
    check("свидетели смерти: две роли раздела 3, блок изначально свёрнут, сохраняются и открываются",
          "death_witness1,свидетель смерти 1,3" in read("db/seed/role.csv")
          and 'useFold("death_witnesses", "Свидетели", true)' in death
          and "payload(`death_witness${i + 1}`" in death and 'by("death_witness2")' in death)
    check("свидетели смерти: в выгрузке — в «Комментарий» Familio и «Прим.» умершего Excel",
          "AS witnesses" in st and "coalesce('; ' || t.witnesses, '')" in st and "coalesce('; ' || tw.witnesses, '')" in st)
    cl = read("src-tauri/core/src/cleanup.rs")
    check("очистка пунктов: только при известных других приходах, занятость — записи, дела, память; из общего файла и других приходов",
          "Part::Place {" in cl and "fn unused_places()" in cl and "DELETE FROM common.place WHERE name_norm" in cl
          and "memory_places" in cl)
    check("п. 130: пункты прежней поставки (справочник Романа у второго тестировщика) — в очистке подписаны, не отмечены заранее",
          "coalesce(origin, '') = 'seed'" in cl and "из поставки программы до 08.10.2026" in cl and "e.3 |= filled || seed;" in cl)
    check("очистка пунктов: перед удалением — копия и общего файла",
          "copy_common(&app, &dir, genmetric_core::db::CLEANUP_MARK)" in read("src-tauri/src/main.rs"))


def incident_20261105_familii_zhyon():
    """
    05.11.2026, спринт «Фамилии жён» (З4.4; Роман 12.10: «Нужен инструмент
    (скрипт) для проверки и массового дозаполнения БД»).
    """
    w = read("src-tauri/core/src/wife_surnames.rs")
    check("фамилии жён: только пустая фамилия; другая, двойная, мужское имя — «Проверьте вручную»; невеста не трогается",
          "fn plan_and_apply()" in w and '"у жены другая фамилия"' in w and '"у мужа двойная фамилия"' in w
          and "AND trim(coalesce(surname, '')) = ''" in w and "'bride'" not in w.split("fn pairs")[1].split("fn plan")[0])
    check("фамилии жён: женская форма — то же правило, что у формы (feminine ↔ feminineSurname)",
          "pub fn feminine(surname: &str)" in w and "export function feminineSurname" in read("src/names.ts"))
    check("фамилии жён: память подсказок — как после сохранения (персона, пара, частоты), копия прихода",
          'statement("person_unremember")' in w and 'statement("spouse_remember")' in w and 'remember(&tx, "surname"' in w
          and "genmetric_core::db::WIVES_MARK" in read("src-tauri/src/main.rs"))
    blk = read("src/WivesBlock.tsx")
    check("фамилии жён: несохранённое в форме — отказ (правка записи перезаписала бы фамилию)",
          "const forms = dirtyForms();" in blk and "<WivesBlock onOpenEntry={openEntry} />" in read("src/App.tsx"))
    check("e2e: фамилии жён через настоящий IPC", "invoke('wives_plan')" in read("scripts/e2e/windows.py"))
    # Находки агентов 05.11.2026 (до выкладки).
    check("фамилии жён: та же жена без фамилии в памяти пар дополняется (spouse_extend), второй жены у мужа нет",
          'statement("spouse_extend")' in w and "второй жены у мужа нет" in w)
    check("фамилии жён: дата изменения записи; пол в смертях — без противоречия; дореформенные написания",
          "UPDATE entry SET updated_at = datetime('now')" in w and "_ => unclear += 1," in w and "normalize_name(first)" in w)
    check("фамилии жён: «Открыть» при несохранённом — объяснение в окне, список не теряется",
          # С 23.11.2026 (п. 6) отказ — под строкой, компонентом OpenRefused;
          # окно при этом не закрывается (close() — только после открытия).
          "setBlocked({ id: p.wife_id, forms });" in blk and "<OpenRefused" in blk)


def incident_20261104_ochistka_spravochnikov_i_dolg():
    """
    04.11.2026, спринт 3: очистка неиспользуемых значений справочников (З3.4;
    Роман 20.10: опечатки «намертво оседают в справочниках») и пп. 120–123.
    """
    cl = read("src-tauri/core/src/cleanup.rs")
    check("очистка: занятое — по записям, делам и карточкам; пустое НП и звание памяти — любое",
          "fn used(conn: &Connection)" in cl and "fn has_person(&self" in cl
          and "fn typos_go_used_stays()" in cl)
    check("очистка: память архива Excel не предлагается (с запасом в сутки), перечень, занятый в другом приходе, — тоже",
          "SELECT datetime(?1, '+1 day')" in cl and "fn archive_memory_and_other_parish_stay()" in cl
          and "elsewhere.iter().any(|u| u.has(group, &value))" in cl)
    check("очистка: перечни — через lookup_dropped (сверка не вернёт), перед удалением — копия прихода",
          "INSERT OR IGNORE INTO main.lookup_dropped" in cl
          and "backup_marked(conn, std::path::Path::new(&db_path), genmetric_core::db::CLEANUP_MARK)" in read("src-tauri/src/main.rs"))
    block = read("src/CleanupBlock.tsx")
    check("очистка: окно — список с отметками, по умолчанию курсор на «Закрыть»",
          'data-cleanup-go' in block and 'className="toggle" data-autofocus onClick={close}>Закрыть (Esc)' in block
          and "<CleanupBlock />" in read("src/App.tsx"))
    check("e2e: очистка через настоящий IPC — архив не предложен, копия на месте",
          "invoke('cleanup_find')" in read("scripts/e2e/windows.py"))
    # Находки агентов 04.11.2026 (до выкладки).
    check("очистка: архив, тронутый позже загрузки («Ефим» ×49), — не мусор: охват «вся база» больше прихода; память людей ×2+ — тоже",
          "(stamp.is_some() && global > parish)" in cl and cl.count("(stamp.is_some() && uses > 1)") == 3)
    check("очистка: убранное значение перечня уходит и из других приходов; другие неизвестны — перечни не предлагаются",
          "fn dropped_lookup_leaves_other_parishes()" in cl and "find(&conn, None)" in cl
          and "fn other_parish_files(conn: &Connection, dir: &std::path::Path, own: &str) -> Option<Vec<std::path::PathBuf>>" in read("src-tauri/src/main.rs"))
    check("очистка: частое (×5+) не отмечено по умолчанию, флажок — в строке",
          "const OFTEN = 5;" in block and '.cleanupitem input[type="checkbox"]' in read("src/styles.css"))
    ch = read("src/CaseHeader.tsx")
    # С 01.12.2026 реквизиты — в окне «Новое дело» / «Исправить» (схема 15):
    # карточка села открывается в нём при уходе из «Село»; дело сохраняет
    # только «Создать»/«Сохранить» окна — второго сохранения нет.
    check("п. 120: окно дела — неизвестное село открывает карточку при уходе из поля",
          "setVillageCard({ name, similar: r.similar, defaults:" in ch and "onLeave={(v, related, typed) => void leaveVillage(v, related, typed)}" in ch)
    check("п. 120: дело сохраняет одна кнопка окна, карточка села сохранения не запускает",
          "data-case-save onClick={() => void save(false)}" in ch and "saveAfterCard" not in ch)
    card = read("src/PlaceCard.tsx")
    check("пп. 121–122: окно объединения предупреждает о нескольких строках названия и о тёзках",
          "data-merge-rows" in card and "data-merge-twin" in card and 'fn place_rows(' in read("src-tauri/src/main.rs"))
    db = read("src-tauri/core/src/db.rs")
    check("п. 123: копии перед объединением и очисткой — не больше пяти; копии перед обновлением не трогаются",
          "pub const KEEP_COPIES: usize = 5;" in db
          # С 01.12.2026 не трогается и копия перед переходом на архивные дела.
          and "if mark != BACKUP_MARK && mark != CASES_MARK {" in db
          and "fn keeps_last_copies_of_one_mark()" in db)


def incident_20261103_otvet_romana_na_sborku_03_11():
    """
    03.11.2026, ответ Романа на сборку 03.11 (пп. 114–119) и долг ревью
    TIFF/PDF (пп. 109–113): «с.Шишкино» теряло приставку в названии; «+» у
    «8об» давал «9об», а не «9»; словарное «Ив» вставало над частым «Иван»;
    у открытого и первого прихода не было ни кнопки «Удалить», ни причины;
    новое село на «Деле» не открывало карточку; повёрнутая страница PDF —
    боком; скан со штампом архива — «показать не может»; PDF читался
    целиком ради списка страниц.
    """
    card = read("src/PlaceCard.tsx")
    check("тип из приставки — в «Тип», название остаётся «с.Шишкино» (п. 114)",
          "const typed = label;" in card and "typedType?.type ?? defaultType" in card)
    page = read("src/page.ts")
    check("«+»/«−» одиночной страницы — по полулистам, разворот — по всем числам (п. 115)",
          "const half = halfStep(text, delta);" in page and "return stepPage(text, delta) || null;" in page
          and 'stepPage("8об", 1), "9"' in read("scripts/test_page.mjs")
          and 'check("«+» на странице 938об-939 даёт 939об-940"' in read("scripts/e2e/windows.py"))
    iof = read("src/IofField.tsx")
    check("набранное слово первым — только из записей: «Ив» не над «Иван» (п. 116)",
          "const used = (w: Item) => w.tier < 4;" in iof
          and "used(sexed[exactFound]) || !sexed.some(used))" in iof)
    pd = read("src/ParishDialog.tsx")
    check("«Удалить» у открытого и первого прихода — с причиной, а не пропажа кнопки (п. 117)",
          "сейчас открыт — его удалить нельзя" in pd and "первый приход программы, его удалить нельзя" in pd
          and "{!r.current && r.id !== 1 && (" not in pd)
    ch = read("src/CaseHeader.tsx")
    check("новое село на «Деле»: карточка при уходе из поля, уезд и губерния — в дело (п. 118)",
          "onLeave={(v, related, typed) => void leaveVillage(v, related, typed)}" in ch
          and "void fillFromVillage(saved, true)" in ch)
    dirty = read("src/dirty.ts")
    check("«Очистить» в отказе окна «Приходы» очищает формы (п. 119)",
          "export function clearDirtyForms(next = false)" in dirty and "data-parish-clear-forms" in pd
          and all('setClearer("' + f + '"' in read(f"src/{n}.tsx")
                  for f, n in [("Рождения", "BirthForm"), ("Браки", "MarriageForm"), ("Смерти", "DeathForm")]))
    pdf = read("src-tauri/core/src/pdf.rs")
    serve = read("src-tauri/src/scanserve.rs")
    check("повёрнутая страница PDF — пометкой EXIF, без перекодирования (п. 109)",
          "pub fn oriented(jpeg: Vec<u8>, rotate: u16)" in pdf and "pdf::oriented(b, *rotate)" in serve
          and "fn rotated_page()" in pdf)
    check("скан и маленький штамп на странице PDF — показывается скан (п. 110)",
          "covers[k] * 20.0 <= areas[main]" in pdf and "let mut cover = own;" in pdf and "fn main_image_with_small_stamp()" in pdf)
    check("большой PDF читается кусками, а не целиком (п. 111)",
          "fn sparse(" in pdf and "fn big_file_is_read_in_pieces()" in pdf and "if full <= WHOLE {" in pdf)
    scan = read("src/scan.tsx")
    # Находки ревьюера 03.11.2026 (до выкладки).
    # С 06.11.2026: дела ещё нет (новый приход) — поля пустеют (стенд s75).
    # С 01.12.2026 (схема 15) на «Делах» нет полей реквизитов — нечего
    # очищать и нечего терять: реквизиты правятся в окне дела.
    check("«Очистить» в окне «Приходы»: на «Делах» нет несохранённых полей (реквизиты — в окне дела)",
          'setDirty("Дело"' not in read("src/CaseHeader.tsx") and "function CaseDialog(" in read("src/CaseHeader.tsx"))
    # С 13.11.2026 (п. 143): и на трёх буквах — «Мар» не встаёт над «Марией».
    check("«Марк» + Enter не даёт «Маркел»: словарное слово не поднимается только при наборе до трёх букв",
          "(typedNorm.length > 3 || used(sexed[exactFound]) || !sexed.some(used))" in iof)
    check("PDF кусками: оборванная строка <…> просит дочитать; круг без дочитывания — целиком",
          "fn long_hex_string_at_piece_edge()" in pdf and "if !fresh && total > 0 {" in pdf)
    check("чужая пометка поворота у JPEG при неповёрнутой странице гасится («как есть»)",
          "_ if has_exif(&jpeg) => 1," in pdf)
    check("уезд и губерния села — в пустые поля по текущему делу, не по замыканию",
          "if (v && (card || !(prev[k] ?? \"\").trim())" in read("src/CaseHeader.tsx"))
    # Находки проверяющего 03.11.2026.
    check("«д.Лысое» при «Лысое» того же типа — тот же пункт, не двойник",
          "for (const spelled of [bare, `${typedType.type}${bare}`, `${typedType.type} ${bare}`])" in card)
    check("отказ импорта сбрасывает выбор файла — тот же файл выбирается снова после «Очистить»",
          'if (blocked()) { if (filePick.current) filePick.current.value = ""; return; }' in pd
          and 'if (blocked()) { if (famPick.current) famPick.current.value = ""; return; }' in pd)
    check("окно скана просит состояние только после подписки на ответ (сборка main 41677799727: окно осталось пустым)",
          'return listen<ScanSync>("scan-sync", setSync, () => send("main", "scan-act", { kind: "ready" } satisfies ScanAct));' in scan
          and "else { off = unlisten; ready?.(); }" in read("src/scanlink.ts"))
    check("«листов» на «Деле» — оба вида; ключ вида листов — только в Rust (пп. 112–113)",
          "function sheetCount(scan: Scan)" in scan and "scan_kind_" not in scan
          and "fn scan_remember_kind(" in read("src-tauri/src/main.rs"))


def incident_20261102_otvet_romana_na_sborku_28_10():
    """
    02.11.2026, ответ Романа на сборку 28.10 и долг ревью 28.10: «с.Шишкино»
    заводился типом «д.» (тип приставкой не разбирался); возраст жениха
    «17,5» не набирался (целое поле, целое в базе, импорт Excel его терял);
    буквы из окна скана ставились по приходу, а не по нажатию (п. 99);
    узкая ширина окна забывалась при выходе (п. 97).
    """
    card = read("src/PlaceCard.tsx")
    check("тип пункта приставкой — в поле «Тип» нового пункта (п. 104)",
          "placeTypeOf(label.name, placeTypes())" in card and "typedType?.type ?? defaultType" in card
          and "placeTypeOf(" in read("scripts/test_names.mjs"))
    mf = read("src/MarriageForm.tsx")
    check("возраст жениха и невесты — «17,5»: поле с запятой, месяцы и книжное написание (п. 105)",
          '<AgeYearsField label="Лет"' in mf and "...ageOf(g.age)" in mf and "...ageOf(b.age)" in mf
          and "age_text: t.includes(\",\") ? t : null" in mf)
    check("правка записи не теряет месяцы возраста: поле — из лет и месяцев, импорт — тем же написанием (проверяющий 02.11)",
          "age: ageForField(m) });" in mf and "yearsText(m.age_years, m.age_months)" in mf
          and "m.age_text, m.death_cause, m.age_months" in read("db/statements.sql")
          and read("src-tauri/core/src/import_familio.rs").count("crate::age::years_text(p.age_years, p.age_months)") == 2
          and "crate::age::years_text(a.years, a.months)" in read("src-tauri/core/src/import.rs"))
    st = read("db/statements.sql")
    check("выгрузки: Excel — «17,5», Familio — годы и месяцы (п. 105)",
          st.count("coalesce(g.age_text, g.age_years)") == 1 and st.count("coalesce(b.age_text, b.age_years)") == 1
          and "g.age_years, g.age_months, NULL, NULL," in st and "b.age_years, b.age_months, NULL, NULL," in st)
    check("импорт Excel-индексатора читает «17,5» (п. 105)",
          "fn marriage_half_year_age()" in read("src-tauri/core/src/import.rs")
          and "crate::age::parse_age(&raw)" in read("src-tauri/core/src/import.rs"))
    scan = read("src/scan.tsx")
    check("очередь букв — по времени нажатия (п. 99)",
          "queue.sort((x, y) => x.at - y.at);" in scan and "return performance.timeOrigin + e.timeStamp;" in scan
          and "act(typeof item === \"string\" ? { kind: \"type\", text: item, at } : { ...item, at });" in scan)
    check("узкая ширина окна — в файле мест окон, переживает выход (п. 97)",
          "wins.set_narrow(Some(((inner.width as f64 / scale).round() as u32, (pos.x as f64 / scale).round() as i32)));" in read("src-tauri/src/main.rs")
          and "narrow_width" not in read("src-tauri/src/main.rs"))
    par = read("src-tauri/core/src/parish.rs")
    check("удаление прихода: файл не стирается — в «Удалённые приходы»; открытый и первый — нельзя",
          'pub const DELETED_DIR: &str = "Удалённые приходы";' in par and "std::fs::rename(&path, &target)" in par
          and "if id == current_id(&common)" in par and "if id == 1 {" in par and "std::fs::remove_file" not in par.split("pub fn remove(")[1].split("\n}\n")[0])


def incident_20261027_ui_scan_detached_ne_obshchaya():
    """
    27.10.2026, проверка настоящей программы на Mac перед выкладкой: окно
    скана не открывалось при запуске — новая настройка «скан отдельным
    окном» (ui_scan_detached) не стояла в перечне общих настроек
    (parish::COMMON_SETTINGS) и писалась в файл прихода. Стенд этого не видит:
    в шиме база одна. Теперь каждая настройка ui_scan_*, которую читает или
    пишет окно, обязана быть общей.
    """
    common = read("src-tauri/core/src/parish.rs").split("pub const COMMON_SETTINGS", 1)[-1].split(";", 1)[0]
    used = set(re.findall(r'key: "(ui_scan_[a-z_]+)"', read("src/scan.tsx")))
    missing = sorted(k for k in used if f'"{k}"' not in common)
    check("все настройки ui_scan_* окна — общие (COMMON_SETTINGS)", bool(used) and not missing, f"не общие: {missing}")


def incident_20261021_podpis_str_v_e2e():
    """
    21.10.2026, сборка c6fc2dd: e2e на Windows упал — «видимого элемента нет:
    //div[contains(@class,'field')][./label[normalize-space()='Стр.']]//input».
    Значок заморозки листания ⏸ (долг п. 76) стоял текстом внутри подписи
    поля «Стр.», и подпись стала «Стр. ⏸» — даже скрытым стилем текст входит
    в normalize-space(). Теперь значок — содержимым стиля (::after), подпись
    остаётся «Стр.». Поведение держит стенд s66 (XPath e2e при видимом значке).
    """
    page = read("src/PageField.tsx")
    check("значок ⏸ не текстом в подписи поля «Стр.»", "⏸" not in page.split("<label>")[1].split("</label>")[0])
    css = read("src/styles.css")
    check("значок ⏸ — содержимым стиля", '.pagefrozen::after { content: " ⏸"; }' in css)


def incident_20261020_mac_povrezhdeno_i_resizeobserver():
    """
    20.10.2026, Mike: на Mac скачанная программа «повреждена, её не удаётся
    открыть» — у пакета .app была только подпись компоновщика у исполняемого
    файла (codesign: «code has no resources but signature indicates they must
    be present»). На Windows при смене высоты окна — полоса «Непредвиденная
    ошибка»: «ResizeObserver loop completed with undelivered notifications»
    (список «Набрано» менял свою высоту прямо в отклике наблюдателя).
    """
    conf = read("src-tauri/tauri.conf.json")
    check("пакет macOS подписывается целиком (ad-hoc, signingIdentity «-»)",
          '"signingIdentity": "-"' in conf)
    build = read(".github/workflows/build.yml")
    check("сборка проверяет подпись .app внутри образа (codesign --verify --deep --strict)",
          "codesign --verify --deep --strict" in build)
    fill = read("src/fill.ts")
    check("высота списка ставится в следующем кадре, а не в отклике ResizeObserver",
          "new ResizeObserver(later)" in fill and "requestAnimationFrame(fit)" in fill)
    check("высота не сбрасывается на замер и пишется только при изменении",
          'el.style.maxHeight = ""' not in fill and "if (el.style.maxHeight !== want)" in fill)
    main = read("src/main.tsx")
    check("предупреждение «ResizeObserver loop» не показывается полосой ошибки",
          "/^ResizeObserver loop/" in main)


def incident_20261019_oshibki_svyazej():
    """
    19.10.2026, ответ Романа на сборку 17.10 (intent/2026-10-19-…, спека
    2026-10-19-oshibki-svyazej-i-dovodka). Двое мужчин слились в одно досье
    из-за «Третьим браком» при одновременных жёнах (Иван Семенович, Костино);
    Соломония/Соломонида не слились; умершая 2,5 лет и восприемница-тёзка
    оказались одним человеком (база второго тестировщика, Горелое).
    Поведение держат тесты крейта (links_spouses_and_married_women,
    strips_place_type), db/test_entry.py, db/test_export.py и стенды s61, s62.
    """
    blocks = dict(re.findall(r"-- @(\w+)\n(.*?)(?=\n-- @|\Z)", read("db/statements.sql"), re.S))
    family = read("src-tauri/core/src/search/family.rs")
    check("диапазоны возраста по ролям — как у индексатора А.К. (мать 17–55, восприемники 6–60, поручители 17–60; отец до 70 — с 16.12.2026)",
          '"father" => ages(17, 70),' in family and '"mother" => ages(17, 55),' in family and '"godparent" => ages(6, 60),' in family
          and '"witness" | "death_witness" => ages(17, 60),' in family)  # свидетели смерти — с 06.11.2026
    check("несовместимые диапазоны делят персону и не дают слить", "split_by_age(&mut persons, &mut owner, rows, &spouse, first_adult, &mut maybe);" in family
          and "let Ok(both) = meet(ranges[a], ranges[b]) else { return false };" in family)
    check("женщина у того же мужа — одна при похожих именах с тем же отчеством (Соломония/Соломонида), но не две жены вдовца (Наталья и Анна Ивановны)",
          "|| (!pa.is_empty() && pa == pb && alike(na, nb));" in family and "!died_before(rows, &persons[*a].rows, &persons[*b].rows)" in family)
    check("смерть своего ребёнка — к семье, где он родился, и в «своих событиях»",
          "let anchor = |persons: &Vec<Person>, owner: &[usize], i: usize|" in family
          and "fn row_kind(row: &Row) -> Kind {" in read("src-tauri/core/src/search.rs"))
    check("ключ досье не зависит от номера упоминания (долг п. 74)", 'format!("{}.{}", r.entry_id, r.sort_order)' in family
          and "r.id" not in family)
    scan = read("src/scan.tsx")
    # С 24.11.2026 (задача 3, Роман: «да») у вкладки свой лист — заморозки
    # при переходе нет; листание (Alt+PageDown) по-прежнему не считается
    # набором.
    check("переход на вкладку не замораживает листание (свой лист у вкладки); Alt+PageDown набором не считается",
          'if (visible && !shown) freeze(true);' not in scan and "if (e.altKey || e.ctrlKey || e.metaKey) return;" in scan
          and 'invoke<ScanFiles>("scan_state", { year, section, arch })' in scan)
    check("блок скана изначально включён, выключенный руками — нет", 'if (v !== "0") setOnState(true);' in scan)
    check("новый год на любой форме — дело года, все формы с чистого листа, окно папки; дальний пустой год (опечатка) — нет",
          # С 01.12.2026 — годы внутри дела вкладки (схема 15).
          'invoke<{ case: Case | null; fresh: boolean; typo: boolean; sections: number[] }>("case_open_year",' in read("src/App.tsx")
          and "{ year, arch: tabArch[section] ?? null }" in read("src/App.tsx")
          and "if fresh && !has_case && before == 0 {" in read("src-tauri/src/main.rs") and "if last.is_none() {" in read("src-tauri/src/main.rs") and "scanCtx.askDir" in read("src/MarriageForm.tsx")
          and "fn case_open_year(" in read("src-tauri/src/main.rs"))
    # С 23.11.2026 (задача 16) смена года дело не заводит вовсе — убирать при
    # возврате нечего, и дело, заведённое человеком, не тронется.
    check("смена года дела не заводит и при возврате ничего не убирает (ревьюер 19.10.2026, задача 16)",
          'invoke<boolean>("case_delete"' not in read("src/App.tsx")
          and "fresh, typo: false, sections })" in read("src-tauri/src/main.rs")
          and "case_for_year(conn, year)" not in strip_comments(read("src-tauri/src/main.rs")))
    check("после перезапуска — пустой новый год, заведённый позже последней записи (долг п. 67)",
          "AND c.created_at > coalesce((SELECT max(e.created_at) FROM entry e), '')" in blocks["case_current"])
    check("приставка типа пункта отсекается в выгрузке и в поиске Familio",
          "pub fn strip_place_type(" in read("src-tauri/core/src/text.rs")
          and "crate::text::strip_place_type(name)" in read("src-tauri/core/src/lib.rs")
          and "WHEN substr(n, 1, 2) IN ('д.', 'с.'" in blocks["export_prepare"])
    check("полное ИОФ — в строке разбора, без второй строки", "modernOverride={fullChild ?? childByMother}" in read("src/BirthForm.tsx")
          and "data-full-iof" not in read("src/FullIof.tsx"))


def incident_20261017_semya_celikom_2():
    """
    17.10.2026, «семья целиком», часть 2 (спека 2026-10-15-semya-celikom,
    п. 2.1–2.5). Тёзки с разными супругами сливались в одно досье, женщина до
    и после замужества — два досье, родственники жениха и невесты уходили в
    выгрузки без НП. Поведение держат тесты крейта
    (links_spouses_and_married_women, relatives_get_place_of_groom_and_bride),
    db/test_upgrade.py и стенд s61.
    """
    family = read("src-tauri/core/src/search/family.rs")
    check("тёзок делят только разные имена супругов: разное отчество жены — описка, не вторая жена",
          "fn same_spouse(" in family and "parts.iter_mut().find(|part| same_spouse(" in family)
    check("варианты имени супруга («Васса» — «Василиса») и то же отчество — один супруг; безфамильный сливается только с единственным (ревьюер 17.10.2026)",
          # С 27.11.2026 (задача 13) к вариантам словаря добавлены синонимы (first_n).
          "(!a.first_c.is_empty() && a.first_c == b.first_c) || (!a.first_n.is_empty() && a.first_n == b.first_n)" in family
          and "|| (!a.patr_n.is_empty() && a.patr_n == b.patr_n);" in family
          and "[b] => { join(&mut parent, &mut ranges, a, b); }" in family and 'statement("search_name_links")' in read("src-tauri/core/src/search.rs"))
    check("НП родственника, поставленный сохранением, на правке не застывает (ревьюер и проверяющий 17.10.2026)",
          'rel?.place && side?.place && rel.place === side.place ? { ...r, place: "" } : r' in read("src/MarriageForm.tsx"))
    check("вдовый второй брак или смерть прежнего супруга — один человек (его ответ 5)",
          # С 19.10.2026 — только если прежняя семья кончилась до новой (Иван Семенович, Костино).
          '["втор", "трет", "четв", "вдов"]' in family and "if (marker || gone) && seg_to <= cur.from {" in family)
    check("женщина без записи о браке своё рождение не получает — только «возможно» (долг п. 69)",
          'if female(&persons[g], rows) && origin.role != "bride" {' in family and "!only_maybe.contains(&g)" in family)
    records = read("src-tauri/core/src/records.rs")
    check("НП родственникам жениха и невесты — при сохранении, только пустой и только у названного",
          "let (groom_place, bride_place) = (place_of(\"groom\"), place_of(\"bride\"));" in records)
    check("НП родственникам в старых записях — при обновлении, только пустой",
          "SET place_id = (SELECT g.place_id FROM person_mention g" in read("db/migrate.sql"))
    search = read("src-tauri/core/src/search.rs")
    check("НП причта — только при чтении, в запись и выгрузки не идёт",
          'if row.place.is_empty() && crate::records::is_clergy(&row.role) {' in search
          and "clergy" not in read("db/migrate.sql").split("НП родственникам жениха и невесты", 1)[1].split("Отпечаток поставки", 1)[0])


def incident_20261017_semya_celikom_1():
    """
    17.10.2026, «семья целиком», часть 1 (спека 2026-10-15-semya-celikom, ответы
    Романа на опросник 16.10). В досье не было собственного рождения
    человека, умерший предлагался в подсказках наравне с живыми. Поведение
    держат тест крейта (links_birth_death_and_adult, builds_dossier),
    test_dossier.mjs и стенд s60. Здесь — то, что легко сломать правкой рядом.
    """
    main = read("src-tauri/src/main.rs")
    family = read("src-tauri/core/src/search/family.rs")
    check("связи считаются только при чтении: family.rs ничего не пишет в базу",
          "execute" not in family and "conn" not in family)
    check("связь берётся только взаимная и однозначная, иначе «возможно»",
          "if for_group.contains(&n) && for_birth.contains(&n) && !only_maybe.contains(&g) {" in family and "maybe.push((g, b));" in family)
    check("допуск по возрасту — ± 5 лет (его ответ 3)", "const AGE_SLACK: i64 = 5;" in family)
    check("смерть младенца не прикрепляется к рождению в семье с другой фамилией (ревьюер 17.10.2026)",
          "if !a.sur_base.is_empty() && !b.sur_base.is_empty() && a.sur_base != b.sur_base {" in family)
    check("подсказка не строит память поиска сама: устаревшая — как есть, свежая — в фоне",
          "refresh_search_soon(&handle, now);" in main and "std::thread::spawn(move ||" in main
          and "SQLITE_OPEN_READ_ONLY" in main.split("fn refresh_search_soon", 1)[1].split("fn child_full_iof", 1)[0]
          and "Index::load" not in main.split("fn suggest_person", 1)[1].split("fn refresh_search_soon", 1)[0])
    check("умершие — в конце только в живых ролях; в поле «Умерший» порядок прежний",
          "if living.unwrap_or(false) {" in main and "living: !(preferInfant ?? false)," in read("src/IofField.tsx"))
    check("умерший первой строкой заранее не выбран",
          "const deadFirst = !preferInfant && !!foundPersons[0] && !foundPersons[0].infant && !!foundPersons[0].died;" in read("src/IofField.tsx"))
    full = read("src/FullIof.tsx")
    check("полное ИОФ ребёнка — только показ (его ответ 2а): в запись идёт набранное",
          'invoke<string | null>("child_full_iof"' in full and "setChild(" not in full and "onChange" not in full)
    check("смерти детей в досье отца сохраняются (его ответ 7): родственник умершего остаётся в группе отца",
          # С 16.12.2026 (п. 145) — и ребёнок до пяти лет с отчеством.
          '"deceased" if (rows[i].patr_n.is_empty()' in family and 'r.role.starts_with("deceased_")' in family)


def incident_20261123_prichet_posle_zapuska():
    """Нинель (Mac) 23.11.2026, Бэклог р. 3 п. 9: после запуска новой версии
    первые записи «Смертей» с причтом, подставленным с прошлой записи,
    сохранились с причтом «только звание» — имя, видимое в форме, пропало
    молча. Пересохранение снимало и звание, и пометку «причт без имени».

    Защита: перед сохранением ИОФ каждой персоны разбирается заново из текста
    поля (готовый разбор не берётся — он мог быть не от этого текста); имя
    видно, а разбор пуст — отказ (`nameLost`); звание причта без имени
    пересохранение не стирает.
    """
    for name in ("BirthForm", "MarriageForm", "DeathForm"):
        form = strip_comments(read(f"src/{name}.tsx"))
        i = form.find("async function withParsed")
        body = form[i:i + 1200]
        check(f"{name}: разбор перед сохранением — всегда заново, не по готовому",
              i >= 0 and "p.parsed) return p" not in body and "if (!p.iof.trim()) return p;" in body)
        j = form.find("async function save()")
        check(f"{name}: сохранение отказывает, если имя видно, а разбор пуст",
              j >= 0 and "nameLost(p.iof, p.parsed)" in form[j:])
        # Только на правке: в новую запись звание без имени не пишется
        # (ревьюер 23.11.2026 — стёртое имя оставляло звание на все записи).
        check(f"{name}: звание причта без имени пересохранение на правке не стирает, в новую запись не пишет",
              "(editingId !== null && c.rank.trim())" in form or "(editingId !== null && clergy1.rank.trim())" in form)
    names = strip_comments(read("src/names.ts"))
    check("правило «имя потеряно» — в names.ts (его проверяет test_names.mjs)", "export function nameLost(" in names)


def incident_20261120_familiya_materi_posle_slovarya():
    """Роман 20.11.2026, Бэклог р. 3 п. 8: мать «Пилагия Александрова» с
    запомненным написанием «Пелагея» — имя заменилось, примечание
    написалось, а фамилия мужа не дописалась: поле успевало заменить текст,
    пока форма разбирала прежний, и правило формы выходило. После окна
    сверки — то же (выход по открытому окну).

    Защита: замена по словарю после ухода из поля зовёт правило формы заново
    (`onIofResolved` блока персоны → `motherLeft`). Стенд — _стенд/s86.mjs.
    """
    block = strip_comments(read("src/PersonBlock.tsx"))
    i = block.find("onResolved={(iof, note) => {")
    check("блок персоны после замены по словарю зовёт правило формы",
          i >= 0 and "onIofResolved()" in block[i:i + 600])
    check("мать: правило фамилии мужа — и после замены по словарю",
          "onIofResolved={motherLeft}" in strip_comments(read("src/BirthForm.tsx")))


def incident_20261120_otkryt_molcha():
    """Олег 20.11.2026, Бэклог р. 3 п. 6: «Найти и заменить» → «Открыть» —
    «жму открыть, ничего не происходит». В форме «Рождения» был
    несохранённый набор; отказ писался серой строкой внизу блока, вне
    взгляда.

    Защита: отказ — прямо под нажатой ссылкой (`OpenRefused`), с названием
    формы и кнопкой «Очистить и открыть»; так же в «Фамилиях жён». Стенд —
    _стенд/s84.mjs.
    """
    for name in ("FindReplaceBlock", "WivesBlock"):
        src = strip_comments(read(f"src/{name}.tsx"))
        check(f"{name}: отказ «Открыть» — под строкой, с «Очистить и открыть»", "<OpenRefused" in src)
    fr = strip_comments(read("src/FindReplaceBlock.tsx"))
    check("«Найти и заменить»: отказ «Открыть» не уходит в строку внизу блока",
          "setNote(`Чтобы открыть запись" not in fr)
    check("«Очистить и открыть» очищает формы тем же, что окно «Приходы»",
          "clearDirtyForms(true)" in strip_comments(read("src/OpenRefused.tsx")))


def incident_20261120_mladenec_bez_familii():
    """Роман 20.11.2026, Бэклог р. 3 п. 7: «Елена Федорова Ермакова» набрано
    целиком, а подсказка младенца предлагает дочерей Феодора Туева и
    Феодора Вяткина — «вбито полностью ИОФ, но программа предлагает в
    подсказке персон с тем ИО, но другой фамилией». Запрос отбирал по имени
    и отчеству → имени отца, третье слово не смотрел.

    Защита: строки подсказки отбираются правилом `infant_fits` (крейт, тест
    `infant_by_surname`); копия — в шиме стенда (_стенд/s87.mjs).
    """
    main = strip_comments(read("src-tauri/src/main.rs"))
    i = main.find("fn suggest_infant(")
    check("подсказка младенца отбирает строки по фамилии (infant_fits)",
          i >= 0 and "genmetric_core::infant_fits(&prefix" in main[i:i + 4000])
    check("…по фамилии родителя из записи, а не по последнему слову его ИОФ",
          "h.parent_surname.as_deref()" in main and "AS parent_surname" in read("db/statements.sql"))
    lib = read("src-tauri/core/src/lib.rs")
    check("правило фамилии младенца — в крейте, с тестом",
          "pub fn infant_fits(" in lib and "fn infant_by_surname()" in lib)


def incident_20261120_fod_u_vseh_zapisej_goda():
    """Роман 20.11.2026 (задача 16): у рождений, браков и смертей одного года
    разные ФОД (ф. 56 оп. 6 д. 4/5/6). «Сохранить дело» с другим ФОД меняло
    его у всех записей года — у рождений оказался бы ФОД смертей, на экране
    не видно.

    Защита: реквизиты — текущие, запись ложится в дело «год + реквизиты»
    (`save_entry_window`, тест крейта `window_cases_by_reqs`); смена
    реквизитов дела не трогает (`case_spread_key` — без архива); стенд s88.
    """
    main = strip_comments(read("src-tauri/src/main.rs"))
    # С 01.12.2026 (схема 15, спека 2026-12-01-dela-arhivnye) дело — архивное:
    # запись — в дело года выбранного дела вкладки; ФОД по разделам — разные дела.
    check("запись из окна — в дело года выбранного архивного дела (схема 15)",
          "genmetric_core::records::save_entry_window(conn, &entry, arch)" in main)
    blocks = dict(re.findall(r"-- @(\w+)\n(.*?)(?=\n-- @|\Z)", read("db/statements.sql"), re.S))
    check("«Сохранить» реквизиты набранные дела не меняет (ключ и индексатор — да, архив — нет)",
          "archive" not in strip_comments(blocks.get("case_spread_key", "")) and "parish_key" in blocks.get("case_spread_key", ""))
    records = strip_comments(read("src-tauri/core/src/records.rs"))
    i = records.find("pub fn save_entry_window(")
    # С 01.12.2026 текущих реквизитов нет: «изменить» у записи — выбор другого
    # дела; новое архивное дело само не заводится (без дела — отказ).
    check("новая запись без выбранного дела — отказ, а не новое дело (схема 15)",
          i >= 0 and '"не выбрано дело — выберите его над формой"' in records[i:i + 3000])
    check("поведение держит тест крейта",
          "fn window_by_arch()" in read("src-tauri/core/src/records.rs")
          and "fn old_base_attach_then_window()" in read("src-tauri/core/src/records.rs"))


def incident_20261120_sliyanie_skrytye_otlichiya():
    """Роман 20.11.2026, Бэклог р. 3 п. 5: при слиянии с приходом Олега
    записи «отличия — в полях, которые здесь не показаны»: «даже открыв
    запись я не понимаю что именно было изначально и что изменилось у
    Олега». Отличие было в заглавной букве («владимир» → «Владимир»), а
    сравнение шло через normalize() — без регистра и «ё».

    Защита: отличия сравниваются как набраны (`squash` — только пробелы),
    в перечне — современное написание, пол, сомнение, части возраста; тест
    крейта `hidden_diffs_are_shown`.
    """
    merge = strip_comments(read("src-tauri/core/src/merge.rs"))
    i = merge.find("fn diffs(")
    body = merge[i:i + 2500]
    check("отличия слияния сравниваются как набраны, не через normalize()",
          i >= 0 and "squash(&a) != squash(&b)" in body and "squash(&x) != squash(&y)" in body
          and "normalize(&a) != normalize(&b)" not in body)
    check("в отличиях — современное написание, пол, сомнение",
          all(f in merge for f in ('"современное написание"', '"пол"', '"сомнение"', '"сомнение в записи"')))
    check("поведение держит тест крейта", "fn hidden_diffs_are_shown()" in read("src-tauri/core/src/merge.rs"))


def incident_20261124_dve_prokrutki_prihody():
    """Нинель и Роман 24.11.2026 (ответ на сборку 23.11): в окне «Приходы»
    при 12+ приходах две прокрутки — у списка и у всего окна; «Скролл должен
    быть только у списка!». Высота списка была своя (calc от экрана), а окно
    — своя.

    Защита: окно со списком — колонка, список забирает остаток высоты окна
    (flex), своей формулы высоты у списка нет. Стенд — _стенд/s89.mjs (30
    приходов: прокрутка у списка, у окна нет).
    """
    css = read("src/styles.css")
    check("окно «Приходы» со списком — колонка, список забирает остаток высоты",
          '.modal[data-modal="parish"]:has(> .parishlist) { display: flex; flex-direction: column; }' in css
          and ".modal[data-modal=\"parish\"] > .parishlist { flex: 0 1 auto;" in css)
    i = css.find(".parishlist {")
    check("у списка приходов нет своей формулы высоты от экрана", i >= 0 and "100vh" not in css[i:css.find("}", i)])


def incident_20261124_skan_po_vkladkam():
    """Роман, замечание 14 к сборке 19.10 (задача 3, сделана 24.11.2026): у
    «Рождений», «Браков» и «Смертей» каждого года — свой открытый скан; новый
    пустой год не спрашивает папку заново (дополнение 03.11).

    Защита: место — `scan_last_<год>_<раздел>` (общее место года —
    запасным), окно скана знает видимую вкладку; новый год — `scan_inherit`.
    Стенд — _стенд/s90.mjs.
    """
    main = strip_comments(read("src-tauri/src/main.rs"))
    check("место скана — у вкладки, общее место года — запасным",
          'keys.push(format!("scan_last_{y}_{s}"));' in main and "fn scan_inherit(" in main)
    scan = strip_comments(read("src/scan.tsx"))
    check("окно скана читает и запоминает место видимой вкладки",
          'invoke<ScanFiles>("scan_state", { year, section, arch })' in scan
          # С 02.12.2026 дело — тоже показанное (loadedArch), а не вкладки (стенд s91).
          and 'invoke("scan_remember", { year, file, section: sect, arch })' in scan
          and "const arch = loadedArch.current;" in scan)
    check("показ записи (peek) переживает смену вкладки; лист перед сменой запоминается сразу (ревьюер 24.11.2026)",
          "const keep = s.dir === dirRef.current ? peeked.current : null;" in scan
          and "const pend = pendingRemember.current;" in scan
          # Второй круг ревью: вперёд и сразу назад — ожидание отменено.
          and "return () => { window.clearTimeout(timer); pendingRemember.current = null; };" in scan)
    check("новый год без своей папки — папка прежнего, без окна выбора",
          'invoke<boolean>("scan_inherit", { from, to, arch: archRef.current })' in scan and "askDir(y, was)" in read("src/newyear.ts"))



def incident_20261124_skan_god_vkladki():
    """Роман 24.11.2026, сборка 0d89e00 (Бэклог р. 3 п. 16): смерти набираются
    за 1904 год, рождения — за 1905. На «Рождениях» — скан смертей; папка,
    выбранная там, становилась папкой чужого года; на «Смертях» — скан
    рождений, запись смерти сохранилась без скана, «Стр.» не шла за листанием.

    Причина: окно скана брало общий год окна (`mkCase.year`), а у каждой
    формы свой год. Защита: формы сообщают год новой записи (`onYear`), окно
    скана берёт год видимой вкладки. Стенд — _стенд/s91.mjs.
    """
    app = strip_comments(read("src/App.tsx"))
    check("окно скана — на году формы видимой вкладки, а не на общем году окна",
          "<ScanProvider year={scanYear} section={scanSection}" in app
          # С 03.12.2026 у «Дел» свой раздел скана (0, п. 72); год — формы.
          and "formYears[formSection as 1 | 2 | 3]" in app
          and "<ScanProvider year={mkCase?.year" not in app)
    for form, n in (("BirthForm", 1), ("MarriageForm", 2), ("DeathForm", 3)):
        src = strip_comments(read(f"src/{form}.tsx"))
        check(f"{form} сообщает год новой записи ({n}), запись на правке — нет",
              f"if (editingId === null && year !== null && year >= 1700 && year <= 1930) onYear?.({n}, year);" in src
              and f"onNewYear={{(y, f) => newYear(y, f, {n})}} onYear={{formYear}} />" in app.split(f"<{form} ", 1)[-1].split(chr(10), 1)[0])
    # Ревьюер 24.11.2026: перелистнул и сразу на вкладку другого года — лист
    # запоминается под показанным годом, смена года ожидание не отменяет.
    scan = strip_comments(read("src/scan.tsx"))
    i = scan.find("const year = loadedYear.current ?? null;")
    check("лист запоминается под показанным годом (loadedYear), смена года его не теряет",
          0 <= i < scan.find("pendingRemember.current = { year, section: sect, file, arch };", i)
          and "}, [file]);" in scan[i:i + 1500])



def incident_20261124_skan_zapisi_drugogo_goda():
    """Роман, замечание 8 (задача 10, сделана 24.11.2026): «Открыть скан» в
    поиске или досье для записи другого года показывал инструкцию «перейти на
    „Дело“, сменить год, открыть папку», хотя папка того года сохранена.

    Защита: ссылка «скан» и запись на правке другого года читают папку её
    года только для просмотра (`scan_state` с `peek`), место набора
    откладывается (`visitBase`) и возвращается «к набору». Стенд — s92.
    """
    scan = strip_comments(read("src/scan.tsx"))
    # С 01.12.2026 (схема 15) — и запись другого дела: папка её дела (стенд s119, шаг 5).
    i = scan.find("show: (name, entryYear, entryArch) => {")
    check("ссылка «скан» записи другого года или дела — папка её дела, а не отказ",
          0 <= i and ('if (entryYear === null || (year === null && !otherCase)) return "другое дело";' + chr(10)
                      + '          visit(name, entryYear, away === "edit" ? "edit" : "link", otherCase ? entryArch : null);' + chr(10)
                      + '          return "ok";') in scan[i:i + 700]
          and 'invoke<ScanFiles>("scan_state", { year: y, section: null, peek: true, arch: arch ?? archRef.current, open: name })' in scan
          and "arch={e.book_arch ?? null}" in read("src/SearchScreen.tsx"))
    check("место набора отложено и возвращается «к набору»; новая запись чужой лист не получает",
          "const base = visitBase.current;" in scan
          # Пока показан чужой год, новая запись получает лист места набора.
          and "return base.state.missing ? null : base.state.files[Math.min(base.index," in scan
          # Ревьюер 24.11.2026: смена вкладки во время показа обновляет место —
          # форма перечитывает его (иначе запись получала лист прежней вкладки).
          and "setBaseTick((n) => n + 1);" in scan and "fromBase, baseTick, loadedFor]);" in scan)
    main = strip_comments(read("src-tauri/src/main.rs"))
    check("просмотр (peek) не забирает папку «без года»",
          # С 01.12.2026 (схема 15) у архивного дела папка одна, «без года» — только без дела.
          "if dir.is_none() && arch.is_none() && year.is_some() && peek != Some(true) {" in main)
    check("совет «Откройте дело её года на экране «Дело»» больше не даётся",
          "Откройте дело её года" not in scan)
    # Ревьюер 24.11.2026 (останавливал): запись другого года из «Поиска» меняет
    # вкладку — чтение её места не отменяет ждущий показ листа.
    i = scan.find("const keep = s.dir === dirRef.current ? peeked.current : null;")
    check("смена вкладки не отменяет показ листа записи другого года",
          0 <= i and "apply(s, true);" in scan[i:i + 120] and "if (!keepVisit) visitSeq.current++;" in scan)
    check("начали набор в новой записи во время показа по ссылке — скан к набору",
          "const toTyping = () => { if (!now.current.editing && now.current.visitLink) now.current.back(); };" in scan
          and "freeze(false); toTyping();" in scan)


def incident_20261124_god_odnoj_formy():
    """Роман 24.11.2026 (Бэклог р. 3 п. 15): «Нажатие + или -, изменение года в
    любом разделе не должно влиять на остальные разделы, в остальных разделах
    все должно остаться на том месте, где закончил пользователь». До этого
    смена года на одной форме уводила и другие (правило 19.10.2026).

    Защита: `workYear.section` — форма, где сменили год; другие формы его
    пропускают. Стенд — s64 (шаги 1, 2б), s95.
    """
    app = strip_comments(read("src/App.tsx"))
    check("смена года несёт форму, где её сделали",
          "setWorkYear((prev) => ({ year, fresh: r.fresh, freshSections, section, n: (prev?.n ?? 0) + 1 }));" in app)
    for form, n in (("BirthForm", 1), ("MarriageForm", 2), ("DeathForm", 3)):
        src = strip_comments(read(f"src/{form}.tsx"))
        check(f"{form}: год, сменённый в другой форме, её не трогает",
              f"if (workYear.section !== {n}) return;" in src)

def incident_20261126_str_za_nomerom_kadra():
    """Роман 26.11.2026 (Бэклог р. 3 п. 29): «Если вписать номер кадра в поле
    панели скана, скан переходит на этот кадр, а «Стр.» остаётся прежним» —
    листание стрелками «Стр.» двигало, переход по номеру — нет.

    Защита: номер, набранный в поле кадра, идёт в `goTo` с отметкой `typed`
    (и из отдельного окна скана — в действии `goto`), и `goTo` зовёт
    подписчиков листания по шагу на кадр. Стенд — s101.
    """
    scan = strip_comments(read("src/scan.tsx"))
    check("набранный номер кадра — goTo с отметкой «набран руками»",
          "scan.goTo(Math.min(count, n) - 1, true);" in scan)
    # С 27.11.2026 (задача 20) подписчик получает кадр «откуда — куда» и сам
    # считает страницу; без набранных файлов — по шагу на кадр, как прежде.
    check("goTo с отметкой зовёт подписчиков листания (откуда, куда, набрано руками)",
          "turnListeners.current.forEach((fn) => fn(by, { from: at, to, files: state.files, typed: true }));" in scan
          and "for (let k = info.typed ? Math.abs(info.to - info.from) : 1; k > 0; k--) fn(by);" in scan)
    check("отдельное окно скана передаёт отметку в главное",
          'goTo: (i, typed) => act({ kind: "goto", index: i, typed })' in scan
          and 'case "goto": s.goTo(a.index, a.typed); break;' in scan)


def incident_20261126_chej_rodstvennik_chuzhie_roli():
    """Роман 26.11.2026 (Бэклог р. 3 п. 28): «в списке «Чей родств.»
    перечислены роли всех разделов. В «Рождениях» можно выбрать поручителя,
    жениха и невесту, в «Браках» — восприемника, отца и мать».

    Защита: подсказка «Чей родств.» в формах получает отбор своего раздела
    (`kinOfBirth`, `kinOfMarriage` в `src/kin.ts`). Стенд — s101.
    """
    # С 27.11.2026 (п. 41) отбор знает и число восприемников/поручителей формы.
    # С 16.12.2026 (п. 154) «Рождения» передают и пустых восприемников.
    for form, only in (("BirthForm", "kinOfBirth(godCount, [god1, god2, god3, god4].flatMap((g, n) => (g.iof.trim() ? [] : [n + 1])))"),
                       ("MarriageForm", "kinOfMarriage(witnessCount)")):
        src = strip_comments(read(f"src/{form}.tsx"))
        check(f"{form}: «Чей родств.» — только роли своего раздела",
              f'<Suggest label="Чей родств." kind="kin_of" value={{k.kinOf}} browse skipFilled only={{{only}}}' in src)
    sug = strip_comments(read("src/Suggest.tsx"))
    check("подсказка применяет отбор и к ▾, и к набору",
          sug.count("only ? all.filter((r) => only(r.value))") == 2)


def incident_20261126_skan_pod_prokrutkoj():
    """Нинель (Mac) 26.11.2026 (Бэклог р. 3 п. 30): «в списке набранного не
    открыть скан, если скролл показался… прям прицеливаться нужно». Полоса
    прокрутки macOS лежит поверх правого столбца «Набрано», а там — «скан».

    Защита: отступ справа у последней ячейки строки (не у списка — иначе цвет
    строк снова не на всю ширину, п. 11). Стенд — s102.
    """
    css = read("src/styles.css")
    check("«Набрано»: у последней ячейки строки отступ под полосу прокрутки",
          ".facts.saved td:last-child { padding-right: 1.1em; }" in css)
    i = css.find(".facts.saved { display: block;")
    check("…а не у самого списка (цвет строк — на всю ширину)",
          i >= 0 and "padding-right" not in css[i:css.find("}", i)])


def incident_20261126_kolesom_sdvigaet_stranicu():
    """Роман 26.11.2026 (Бэклог р. 3 п. 31): «окно полностью помещается по
    высоте экрана, но при скроле колесика все равно немного смещается вверх и
    вниз». Список «Набрано» тянулся до низа окна с запасом 12 px, а под ним
    18 px отступов и рамки — страница при любой высоте была выше окна на 6 px.

    Защита: `useFillDown` меряет расстояние от низа списка до низа `.app`, а
    верх списка считает от начала страницы. Стенд — s103 (и с SCALE=0.93,
    SCAN=1).
    """
    fill = strip_comments(read("src/fill.ts"))
    check("«Набрано» оставляет под собой столько, сколько там отступов, а не число",
          'const app = el.closest(".app")?.getBoundingClientRect();' in fill
          and "const below = app ? Math.max(0, app.bottom - box.bottom) : 12;" in fill
          and "getBoundingClientRect().top - 12" not in fill)
    check("верх списка — от начала страницы (прокрутка не меняет расчёт)",
          "const room = window.innerHeight - (box.top + window.scrollY) - below;" in fill)


def incident_20261130_nikita_aniita():
    """Роман 27.11.2026 (Бэклог р. 3 п. 43): младенец по отчеству «Ан»
    предлагал отца Никиту — «Мы же решили что Никита и Аникита это разные
    имена». Варианты имени брались из колонки «вариант» словаря, где Никита =
    Аникита (ошибка внесена 27.11, р. 2 п. 2).

    Защита: связь «вариант» не действует, если таблица синонимов знает оба
    имени и считает их разными (`Synonyms::differ`) — и в подсказке младенца
    (`fathers_by_patronymic`), и в сверке супругов «Поиска» (`first_c`).
    """
    rec = strip_comments(read("src-tauri/core/src/records.rs"))
    srch = strip_comments(read("src-tauri/core/src/search.rs"))
    check("подсказка младенца и сверка супругов слушаются решений по синонимам",
          "synonyms().differ(" in rec and "synonyms::synonyms().differ(" in srch)
    check("поведение закреплено тестом", 'assert!(!has("Ан", "Никита")' in read("src-tauri/core/src/records.rs"))


def incident_20261130_mat_ot_prezhnego_otca():
    """Роман 30.11.2026 (Бэклог р. 3 п. 45, случай Дениса): в новую запись
    мать подставилась не та. Вероятная причина — запоздавший ответ «жена по
    отцу» прежнего отца: он заполнял мать уже после смены отца или быстрого
    сохранения.

    Защита: ответ применяется, только если отец в поле — тот же, по которому
    его просили (`latestFather`). Поведение — стенд s113.
    """
    birth = strip_comments(read("src/BirthForm.tsx"))
    check("жена по отцу — только для отца, который сейчас в поле",
          "latestFather.current.iof.trim() !== hint.iof.trim()" in birth)


def incident_20261130_zhena_s_devichej_familiej():
    """Олег 30.11.2026 (Бэклог р. 3 п. 46): «если персона засветилась лишь в
    браке, то он ЗЖЕ подставляет с девичьей фамилией» — мать по отцу
    приходила из памяти пар с фамилией невесты.

    Защита: жена по отцу получает женскую форму фамилии мужа
    (`wifeWithHusbandSurname`); примеры — в test_names.mjs.
    """
    birth = strip_comments(read("src/BirthForm.tsx"))
    check("мать по отцу — с фамилией мужа",
          "wifeWithHusbandSurname(wife.iof, hint.iof" in birth)
    check("правило закреплено проверкой имён",
          "wifeWithHusbandSurname(" in read("scripts/test_names.mjs"))


def incident_20261202_veroispovedanie_ne_zapominaetsya():
    """Олег, сообщил Роман 02.12.2026: «отец православный, а мать католичка,
    он исправил матери вероисповедание, а когда у этой пары снова родился
    ребенок, то матери программа все равно автоматически подставила что она
    православная». Память персон вероисповедания не хранила, форма ставила
    заготовку «православного».

    Защита (схема 16, Бэклог р. 3 п. 69): колонка `person_index.confession`
    — последнее набранное непустое; её отдают подсказка персон и жена по
    отцу (`person_confession`); выбор из подсказки и подстановка жены ставят
    его в поле. Прежнюю память заполняет обновление. Тест крейта (в
    `records`), `db/test_upgrade.py`, стенд s120.
    """
    sql = read("db/statements.sql")
    check("колонка вероисповедания в памяти персон", "confession    TEXT," in read("db/schema.sql"))
    check("сохранение пишет вероисповедание, пустое не стирает",
          # С 16.12.2026 (п. 115) после него — пометки написания из книги.
          "confession = coalesce(excluded.confession, confession)," in sql
          and '":confession": person.confession.as_deref().map(str::trim).filter(|v| !v.is_empty()),'
          in read("src-tauri/core/src/records.rs"))
    # С 16.12.2026 блоков четыре: и person_suggest_fio (поле ФИО списка).
    check("четыре блока подсказки персон отдают вероисповедание",
          sql.count("coalesce(name_surname, 0) AS name_surname, confession") == 4
          and "confession: r.get(6)?" in read("src-tauri/src/main.rs"))
    check("жена по отцу — с вероисповеданием из памяти",
          sql.count("-- @person_confession") == 1
          and "wife.confession = genmetric_core::records::person_confession(" in read("src-tauri/src/main.rs")
          and "wife.confession = person_confession(conn, &wife.iof, wife.place.as_deref())?;" in read("src-tauri/core/src/records.rs"))
    check("окно ставит его: выбор из подсказки и жена по отцу",
          "if (withConfession && isNewEntry && conf && conf !== latest.current.confession) set({ confession: conf });" in read("src/PersonBlock.tsx")
          and "confession: (editingId === null ? chosen || !m.iof : chosen) && wife.confession?.trim() ? wife.confession.trim() : m.confession," in read("src/BirthForm.tsx"))
    check("прежняя память заполняется при обновлении", "CREATE TEMP TABLE m_conf AS" in read("db/migrate.sql"))


def incident_20261203_skany_posle_perehoda():
    """Олег 02.12.2026 (ответы на 1.0.5, Бэклог р. 3 п. 70): «в 1858 году …
    Скан почему-то от 1914 года и часть пути тоже присутствует»; «когда я
    выбираю папку …\\1858, он ищет файл …\\1858\\1858\\img_XXXX.jpg». Переход на
    дела учёл папку пустого дела года (1914 с номером дела 1858 года) — делу
    досталась общая папка всех книг, записям дописан путь «1858/»; окно не
    показывало лист из другой вложенной папки, мягкая проверка отвергала
    настоящую папку года.

    Защита: переход — только годы с записями (`arch_entry_years_of`); при
    открытии прихода дело с одним путём года у всех записей получает папку
    этого года, путь снимается (`year_prefix_repairs`, копия «-до-починки-
    сканов-»); смена папки на вложенную или на папку над прежней пересчитывает
    путь записей (`dir_move`); показ записи из другой вложенной папки
    переключает папку (`inOtherSub`). Тесты крейта, копия прихода Олега
    (`cases_real`).
    """
    cases = read("src-tauri/core/src/cases.rs")
    main = read("src-tauri/src/main.rs")
    check("переход — папки лет только у годов с записями",
          'years_by(statement("arch_entry_years_of")?)?' in cases
          and "AND EXISTS (SELECT 1 FROM entry e WHERE e.case_id = c.id)" in read("db/statements.sql"))
    check("при открытии прихода — починка с копией",
          "crate::cases::year_prefix_repairs(&conn)?" in read("src-tauri/core/src/parish.rs")
          and "crate::db::SCANS_FIX_MARK" in read("src-tauri/core/src/parish.rs")
          and "name.contains(SCANS_FIX_MARK)" in read("src-tauri/core/src/db.rs"))
    check("смена папки на вложенную — путь записей пересчитан, проверка ищет по нему",
          "let has = |dir: &str, m: Option<&DirMove>, f: &str| moved_name(m, f)" in cases and "cases::dir_change(b, &dir, &files)" in main
          and "genmetric_core::cases::apply_dir_move(&tx, a, m, before.as_deref()" in main)
    check("лист из другой вложенной папки дела показывается",
          main.count("arch: Option<i64>, open: Option<String>) -> Result<ScanState, String>") == 1
          and read("src/scan.tsx").count("inOtherSub(") >= 4)
    check("поведение держат тесты крейта",
          "fn adopt_ignores_empty_year_cases()" in cases and "fn repair_year_prefix_after_transition()" in cases
          and "fn dir_move_and_names()" in cases and "fn apply_dir_move_add_and_back()" in cases)
    # Ревьюер 03.12.2026: починка — один раз и только с признаком перехода
    # (пустой год со своей папкой), иначе отменяла бы выбор человека; частичная
    # вложенная папка путь записей не пересчитывает (возврат не вернул бы их).
    check("починка — один раз на приход",
          "crate::cases::PREFIX_REPAIR_DONE)?.as_deref() == Some(\"1\")" in read("src-tauri/core/src/parish.rs")
          and "empty_dirs.iter().any(|d| *d != ydir)" in cases)
    check("вложенная папка без всех листов — путь записей не меняется",
          "files.iter().all(|f| moved_name(Some(m), f).is_some())" in cases and "часть листов — не во вложенной" in cases)


def incident_20261203_dela_posle_udaleniya():
    """Олег 02.12.2026 (ответы на 1.0.5, п. 11; Бэклог р. 3 п. 75): «после
    удаления единственной записи в 1861 году, название осталось 1860-1861 и в
    делах указано, что в 1861 году рождений 1». Удаление записи не убирало
    опустевший год и не пересчитывало название; список «Дела» не перечитывался.
    """
    rec = read("src-tauri/core/src/records.rs")
    i = rec.find("pub fn delete_entry(")
    body = rec[i:i + 2500]
    check("удаление записи убирает опустевший год и пересчитывает название",
          'statement("case_drop_if_empty")' in body and "crate::cases::refresh_titles(&tx)?;" in body)
    for form in ("BirthForm", "MarriageForm", "DeathForm"):
        check(f"{form}: после удаления список «Дела» перечитывается",
              "onDeleted={() => { restoreAfterEdit(); refresh(); onSaved(mkCase.id); }} />" in read(f"src/{form}.tsx"))


def incident_20261203_dvoynik_po_shifru():
    """Олег 02.12.2026 (ответы на 1.0.5, п. 13; Бэклог р. 3 п. 76): «Такое
    дело уже есть» не сработало — у нового дела тот же архив и шифр, но пустые
    церковь и село. Проверка двойника сравнивала все реквизиты.

    Защита (Роман 03.12.2026): в окне дела двойник — совпадение архива,
    фонда, описи и номера дела (`arch_find_cipher`); церковь и село не в счёт.
    """
    cases = read("src-tauri/core/src/cases.rs")
    sql = read("db/statements.sql")
    i = sql.find("-- @arch_find_cipher")
    block = sql[i:sql.find("-- @", i + 5)]
    check("двойник в окне дела — по шифру, без церкви и села",
          "twin_by_cipher(conn, c, c.id)?" in cases
          and "a.delo" in block and "church" not in block.split("SELECT", 1)[1] and "village" not in block.split("SELECT", 1)[1])
    check("поведение держит тест крейта", "fn twin_by_cipher_only()" in cases)
    # Ревьюер 03.12.2026: объединение по шифру стирало церковь и село у дел
    # года (arch_spread), а пару с одним шифром нельзя было править.
    check("объединение по шифру не стирает церковь и село; без смены шифра — без вопроса",
          'conn.execute(&statement("arch_fill_empty")?' in cases
          and "if let Some(twin) = if recipher { twin_by_cipher(conn, c, c.id)? } else { None } {" in cases
          and "fn merge_by_cipher_keeps_places()" in cases)


def incident_20261203_knopka_papki_uzkaya():
    """Нинель 03.12.2026 (ответы на 1.0.5, снимок; Бэклог р. 3 п. 78): на узкой
    панели надпись «Сменить папку сканов дела «…»» вылезает за кнопку —
    у кнопок запрещён перенос строки.

    Защита: у кнопки папки сканов в блоке скана перенос разрешён.
    """
    check("кнопка папки сканов переносит длинное название дела",
          ".scanblock button.toggle[data-scan-pick] { white-space: normal; overflow-wrap: anywhere; }" in read("src/styles.css")
          and '<button type="button" className="toggle" data-scan-pick onClick={scan.pickDir}>' in read("src/scan.tsx"))


def incident_20261130_papka_ushla_k_chuzhomu_godu():
    """Олег 30.11.2026 (ответ на 1.0.4, переписка с Романом): «привязалась
    папка 1859ого к 1858 году. Не открываются в ней сканы»; «назад вернуть
    папку сканов для 1858 я не могу». Папка сканов была настройкой года, а на
    экране «Дело» года нет — кнопка «Папка сканов» отдавала папку году
    последней открытой вкладки.

    Защита (схема 15, спека 2026-12-01-dela-arhivnye, Д): папка — у архивного
    дела (ключ «case_<номер>»), одна на все его годы; блок скана знает дело
    вкладки; кнопка на «Делах» называет дело, к которому привяжется папка;
    смена папки дела — мягкая проверка по файлам записей. Тесты крейта
    `scan_dirs_follow_case`, `nested_subdirs`; стенд s119.
    """
    main = read("src-tauri/src/main.rs")
    check("ключ настроек скана — дело, а не год", 'Some(a) => format!("case_{a}"),' in main
          and "let slot = scan_slot(year, arch);" in main)
    # С 09.12.2026 — и вкладка «Список» (раздел 4, схема 18).
    check("блок скана получает дело вкладки", "arch={formSection !== null ? tabArch[formSection as 1 | 2 | 3 | 4] ?? null : null}" in read("src/App.tsx")
          and 'invoke<ScanFiles>("scan_state", { year, section, arch })' in read("src/scan.tsx"))
    check("кнопка папки на «Делах» называет дело", "<ScanCaseBlock caseTitle=" in read("src/App.tsx")
          and "дела «${caseTitle}»…" in read("src/scan.tsx"))
    check("смена папки дела — мягкая проверка по сканам записей",
          # С 29.12.2026 и «ни одного» — вопрос, а не отказ (п. 260).
          "} else if found == 0 {" in main and "не найдено ни одного. Записи останутся без скана" in main
          # Первая папка дела (своей ещё нет) — без проверки (проверяющий 01.12.2026).
          and ".filter(|b| *b != dir && !files.is_empty())" in main and 'statement("arch_scan_files")' in main)
    check("новый год дела папку не спрашивает и не передаёт — она одна у дела",
          "if arch.is_some() {\n        return Ok(false);\n    }" in main)
    check("поведение держат тесты крейта", "fn scan_dirs_follow_case()" in read("src-tauri/core/src/cases.rs")
          and "fn nested_subdirs()" in read("src-tauri/core/src/scans.rs"))


def incident_20261130_delo_zavodilos_molcha():
    """Олег 30.11.2026 (ответ на 1.0.4, переписка с Романом): «ну почему он не
    спросит, а сразу сохраняет? Ещё одно дело создал видимо»; выбрать, в
    какое дело набирать, было негде — дело вычислялось из года и «текущих
    реквизитов», новое заводилось при сохранении записи. Роман 01.12.2026:
    дело — архивное дело, «100% согласен и это единственно правильный путь».

    Защита (схема 15, спека 2026-12-01-dela-arhivnye): запись из окна — только
    в выбранное архивное дело (без него — отказ), дело года внутри него;
    напоминаний «Первая запись … года» нет — нечему; над каждой формой видно
    «Дело: …». Тесты крейта `window_by_arch`, `cases::tests`; стенд s118.
    """
    rec = strip_comments(read("src-tauri/core/src/records.rs"))
    i = rec.find("pub fn save_entry_window(")
    body = rec[i:rec.find("pub fn save_entry(", i)]
    check("сохранение из окна не заводит дела по реквизитам — только дело года внутри выбранного",
          i >= 0 and "case_for_reqs(" not in body and "crate::cases::year_case(conn, a, year)" in body)
    forms = [strip_comments(read(f"src/{f}")) for f in ("BirthForm.tsx", "MarriageForm.tsx", "DeathForm.tsx")]
    check("формы шлют дело вкладки и не напоминают о «новом деле»",
          all("arch: editingId !== null ? reqsEdit : mkCase.id" in t and "Первая запись" not in t for t in forms))
    app = read("src/App.tsx")
    # Четвёртая — над формой «Списка» (схема 18, 09.12.2026).
    check("над каждой формой — строка «Дело: …»", app.count("<CaseLine section=") == 4
          and "<b data-case-title>" in read("src/cases.tsx"))
    check("поведение держат тесты крейта", "fn window_by_arch()" in read("src-tauri/core/src/records.rs")
          and "fn attach_groups_by_cipher()" in read("src-tauri/core/src/cases.rs"))


def incident_20261130_flazhki_ochistki_obrezany():
    """Олег 30.11.2026 (ответ на 1.0.3, з. 2; Бэклог р. 3 п. 55): в окне
    «Неиспользуемые значения» при длинном списке две полосы прокрутки, флажки
    «некрасиво сдвигаются влево, как будто обрезаны». Список прокручивался
    сам (своя высота от экрана), и всё окно — тоже; флажок стоял вплотную к
    краю прокрутки.

    Защита: окно со списком — колонка, как «Приходы»; прокрутка — только у
    списка, у флажков — отступ от края. Стенд — _стенд/s117.mjs.
    """
    css = read("src/styles.css")
    check("окно очистки со списком — колонка, список забирает остаток высоты",
          '.modal[data-modal="cleanup"]:has(> .cleanuplist) { display: flex; flex-direction: column; }' in css
          and '.modal[data-modal="cleanup"]:has(> .cleanuplist) > .cleanuplist { flex: 0 1 auto;' in css)
    i = css.find(".cleanuplist {")
    check("у списка очистки — отступ слева под флажки", i >= 0 and "padding-left" in css[i:css.find("}", i)])


def incident_20261130_chelovek_iz_np_ne_v_podskazke():
    """Роман 30.11.2026 (Бэклог р. 3 п. 60): известный человек не
    предлагался по имени, только после первой буквы отчества. На одно имя
    подсказка брала шесть самых частых персон всего прихода — из 58 тёзок
    нужный (тот же пункт, что в поле НП) был седьмым, а НП поля не
    учитывался.

    Защита: поле передаёт свой НП (`place`), его люди — первыми; строк — 10.
    Стенд s115.
    """
    sql = read("db/statements.sql")
    iof = strip_comments(read("src/IofField.tsx"))
    check("люди из НП поля — первыми во всех четырёх запросах подсказки персон (с 16.12.2026 — и ФИО списка)",
          sql.count("(:place IS NOT NULL AND place = :place) DESC") == 4)
    check("поле передаёт свой НП и просит больше строк",
          "prefix: query, limit: 10, place: infantPlace?.trim() || null," in iof
          and '":place": place,' in read("src-tauri/src/main.rs"))


def incident_20261130_maks_v_podskazke():
    """Роман 30.11.2026 (Бэклог р. 3 п. 61): «не должно предлагаться имя
    Макс, только Максим!» — разговорная форма из словаря Петровского.

    Защита: `suggest_first_name` её не отдаёт; проверка — test_suggest.py.
    """
    check("«Макс» не в подсказке имён", "AND form_norm NOT IN ('макс')" in read("db/statements.sql"))


def incident_20261130_soglasie_familio_pomnitsya():
    """Нинель 30.11.2026 (Бэклог р. 3 п. 56): согласия с документами Familio
    помнились с прошлой выгрузки, а ссылки на документы не нажимались.
    Согласие ставит человек — каждый раз.

    Защита: окно выгрузки не берёт `consent` из сохранённой карточки; ссылки
    открывает Rust по номеру документа (`open_familio_doc`). Стенд s78.
    """
    panel = strip_comments(read("src/ExportPanel.tsx"))
    check("согласие из памяти не берётся", "saved.consent" not in panel)
    check("ссылки согласий открываются в браузере",
          'invoke("open_familio_doc", { which: i })' in panel
          and "export::open_familio_doc" in read("src-tauri/src/main.rs"))


def incident_20261130_smerti_zvanie_i_familii():
    """Олег 30.11.2026 (Бэклог р. 3 п. 48): в «Смертях» родственнику не
    ставилось звание само, умершей жене не дописывалась фамилия мужа,
    ребёнку не показывалась фамилия матери.

    Защита: блок родственника зовёт звание роли `deceased`
    (`deceased_relative`, запрос не исключает её для своего шаблона);
    фамилия мужа дописывается при уходе из ИОФ мужа и при сохранении
    (сохранение ждёт идущего дописывания); фамилия матери — в показе. Стенд s114.
    """
    death = strip_comments(read("src/DeathForm.tsx"))
    sql = read("db/statements.sql")
    check("звание родственнику умершего само",
          'defaultRank={editingId === null ? "deceased" : undefined}' in death
          and '"deceased" => "deceased_relative"' in read("src-tauri/src/main.rs")
          and sql.count("OR :role = 'deceased_relative'") == 2)
    check("фамилия мужа умершей — и при Ctrl+Enter",
          "onIofLeave={relLeftNow}" in death and "await relLeaving.current" in death
          and "husbandsSurnameFor(d, r," in death)
    check("следующая запись — снова с фамилией своего мужа (проверяющий 30.11.2026)",
          "wifeSurnameDone.current = null" in death)
    check("фамилия ребёнку по матери — в показе", "modernOverride={fullDead ?? fullByMother}" in death)
    check("и в «Поиске», и в выгрузке (Роман 30.11.2026)",
          "deceased && f.is_none()" in read("src-tauri/core/src/search/family.rs")
          and "CREATE TEMP TABLE x_kin_surname" in sql
          and "фамилия матери мужской формы" in read("db/test_export.py"))


def incident_20261130_familiya_poruchitelyu_zhenskaya():
    """Олег 30.11.2026 (Бэклог р. 3 п. 47): в памяти была женщина «…ова»,
    новому поручителю-мужчине подсказка предлагала ту же «…ова». Мужчине
    скрывалась только женская форма набранного им слова (`onlyFeminineOf`),
    а известная лишь в женской форме фамилия шла как есть.

    Защита: мужчине подсказка ставит мужскую форму (`masculineSurname`),
    как женщине — женскую (`feminineSurname`).
    """
    iof = strip_comments(read("src/IofField.tsx"))
    check("мужчине фамилия подсказки — в мужской форме, женская строка — ниже",
          "masculineSurname(w.value)" in iof and "[{ ...w, value: m }, w]" in iof)
    check("правило закреплено проверкой имён",
          'masculineSurname("Пробова"), "Пробов"' in read("scripts/test_names.mjs"))


def incident_20261130_novoe_delo_na_kazhduyu_zapis():
    """Олег 30.11.2026 (Бэклог р. 3 п. 44): «он мне для каждой записи новое
    дело создает». Объединение пунктов («с.Большая …» → «Большая …»)
    переименовало село в делах, а текущие реквизиты остались со старым селом:
    `case_for_reqs` не находил дело, заводил новое, сверка переименовывала и
    его — новое дело на каждую запись.

    Защита: объединение правит и текущие реквизиты (`reqs_rename_village` в
    `place_merge::repoint`); при открытии базы реквизиты идут за памятью
    объединений (`reqs_follow_merges`), одинаковые дела года сливаются
    (`merge_twin_cases`). Тест крейта `merge_of_village_keeps_one_case`.
    """
    merge = strip_comments(read("src-tauri/core/src/place_merge.rs"))
    db = strip_comments(read("src-tauri/core/src/parish.rs"))
    check("объединение пунктов правит и текущие реквизиты",
          "crate::records::reqs_rename_village(conn, old_norm, &keep.name)?;" in merge)
    check("при открытии базы: реквизиты за объединениями, одинаковые дела — в одно",
          "crate::records::reqs_follow_merges(&conn)" in db and "crate::records::merge_twin_cases(&conn)" in db)
    check("поведение закреплено тестом крейта",
          "fn merge_of_village_keeps_one_case()" in read("src-tauri/core/src/records.rs"))


def incident_20261127_skan_i_stranica():
    """Олег 27.11.2026 (Бэклог р. 1 задача 20): после перезагрузки скан на
    кадре 4, а «Стр.» — от последней записи; переход по номеру кадра сдвигал
    «Стр.» на число кадров («ввёл 1 и он мне показал титул»); пропущенный в
    папке лист сбивал счёт.

    Защита: страница — по набранным файлам (`pageForSheet`, `knownPages` в
    `src/page.ts`; проверки в test_page.mjs); при «продолжить с места» скан
    встаёт на файл последней записи (`align`), и двигает его только видимая
    форма; расхождение — жёлтая строка у «Стр.». Стенд s112.
    """
    scan = strip_comments(read("src/scan.tsx"))
    check("листание и номер кадра считают страницу по набранным файлам",
          "pageForSheet(info.files, info.to, known.known)" in scan and 'if (page === "keep") return;' in scan)
    check("скан — на файл последней записи, только у видимой формы",
          "scan.goTo(i, false);" in scan and "root.current.offsetParent === null) return;" in scan)
    for form in ("BirthForm", "MarriageForm", "DeathForm"):
        src = strip_comments(read(f"src/{form}.tsx"))
        check(f"{form}: связь «файл → страница», выравнивание скана и жёлтая строка",
              "knownPages(saved)" in src and "entryScan.align(" in src and "entryScan.pageHint(page)" in src)


def incident_20261127_menyu_brauzera():
    """Олег 27.11.2026 (Бэклог р. 3 п. 42): правая кнопка в любом поле — меню
    WebView «Назад», «Обновить», «Сохранить как», «Печать»; «Обновить»
    перезагрузило окно — скан остался на кадре 4, «Стр.» — от последней
    записи.

    Защита: `src/browserguard.ts` — меню вне полей ввода и клавиши браузера
    (F5, Ctrl+R, Ctrl+P, Ctrl+S, «Назад») отняты; включается в `Root.tsx` —
    общем для окна программы, окна скана и стенда. Стенд s111.
    """
    guard = strip_comments(read("src/browserguard.ts"))
    check("меню правой кнопки вне полей и клавиши браузера отняты у WebView",
          'addEventListener("contextmenu", menu, true)' in guard and '"KeyR", "KeyP", "KeyS"' in guard
          and 'e.key === "F5"' in guard and "guardBrowser();" in strip_comments(read("src/Root.tsx")))


def incident_20261127_sinonimy_imen():
    """Роман 12.11.2026 (замечание 8) и 26.11.2026 (Бэклог р. 3 п. 36):
    «Сильвестр Георгиевич» и «Сильвестр Егорович» — две строки «Поиска»;
    рождение Адриана (отец «Георгиевич») и его смерть (отец «Егорович») — две
    персоны.

    Защита (задача 13): имя и отчество в ключе персоны и в склейке семьи
    сводятся к группе синонимов (`search/synonyms.rs`, таблица
    `db/name_synonyms.csv`), отчество ребёнка — от записанного имени отца.
    Поведение — тест крейта `synonyms_join_persons_and_infant`, стенд s110.
    """
    search = strip_comments(read("src-tauri/core/src/search.rs"))
    family = strip_comments(read("src-tauri/core/src/search/family.rs"))
    check("ключ персоны и склейка семьи — со сведёнными синонимами имени и отчества",
          "syn.first(&first, female), syn.patronymic(&patr)" in search
          and "syn.patronymic(&normalize_name(p))" in family
          and "patronymic(dict, &normalize_name(rows[f].modern()[0]), female)" in family)
    links = read("db/name_synonyms.csv")
    check("в таблице: Егор → Георгий, без Никита → Аникита и Юрий → Георгий",
          "М,егор,георгий," in links and "М,никита,аникита," not in links and "М,юрий,георгий," not in links)
    check("поведение закреплено тестом крейта",
          "fn synonyms_join_persons_and_infant()" in read("src-tauri/core/src/search.rs"))


def incident_20261127_zhena_ne_menyaet_mat():
    """Нинель 27.11.2026 (ответы на 1.0.2, Бэклог р. 3 п. 40): в записи на
    правке выбор отца строкой «жена …» — «Упорно подставляет предыдущую.
    Помогает только очистить отца, очистить мать». Жена ставилась только в
    пустое поле. Роман: «Да, заменять».

    Защита: строка с видимой женой (`hint.wife` без `lone_wife`) заменяет мать
    и поверх набранной; жена по памяти — только в пустое поле. Стенд s97.
    """
    birth = strip_comments(read("src/BirthForm.tsx"))
    check("строка «жена …» в подсказке отца заменяет набранную мать",
          "const chosen = !!hint.wife && !hint.lone_wife;" in birth
          and "iof: chosen ? wife.iof : m.iof || wife.iof," in birth)


def incident_20261127_chej_rodstv_nomera():
    """Нинель 27.11.2026 (Бэклог р. 3 п. 41): «в рождениях натыкала 4
    воспреемника, а в списке родственников только 2. Или в браках у меня 4
    поручителя, а в списке родственников аж 6».

    Защита: номера в «Чей родств.» — до числа восприемников/поручителей формы
    (`kinOfBirth(godCount)`, `kinOfMarriage(witnessCount)`), в поставке есть
    «восприемника №3», «№4». Стенд s101.
    """
    kin = strip_comments(read("src/kin.ts"))
    check("«Чей родств.»: номера по числу людей формы",
          '(numberOf(v, "восприемника") ?? 0) <= gods' in kin
          and '(numberOf(v, "поручителя") ?? 0) <= witnesses' in kin)
    lookup = read("db/seed/lookup.csv")
    check("в поставке «восприемника №3» и «№4»",
          "kin_of,восприемника №3," in lookup and "kin_of,восприемника №4," in lookup)


def incident_20261127_poryadok_v_okne_familio():
    """Роман 27.11.2026 (ответы на 1.0.2, Бэклог р. 3 п. 38): «Не вижу в окне
    где написано «Порядок записей: по книге»». Строка порядка стояла только в
    панели выгрузки на «Деле», а в окне «Выгрузка в Familio», куда человек
    смотрит перед выгрузкой, её не было.

    Защита: строка с переключателем — и в окне Familio (`data-familio-order`);
    шаг e2e и стенд s78 её ищут.
    """
    panel = strip_comments(read("src/ExportPanel.tsx"))
    dialog = panel[panel.find("function FamilioDialog"):]
    check("в окне «Выгрузка в Familio» — строка «Порядок записей» с переключателем",
          "data-familio-order" in dialog and "<EntryOrderToggle bare byBook={byBook} onChange={onOrder} />" in dialog
          and "data-familio-order" in read("scripts/e2e/windows.py"))


def incident_20261126_spravochnik_pereimenovanie():
    """Ревьюер 26.11.2026 (задача 9, до выкладки): карточка пункта из
    «Справочника населённых пунктов» переименовывала и объединяла пункт, не
    сообщая формам. Формы во время «О программе» только скрыты; недонабранная
    запись со старым названием НП при сохранении молча завела бы пустой пункт
    (тот же класс, что проверяющий 25.09.2026 в PersonBlock).

    Защита: `PlacesBlock` шлёт `PLACE_RENAMED` и после сохранения, и после
    объединения — как `PersonBlock` и `CaseHeader`.
    """
    block = strip_comments(read("src/PlacesBlock.tsx"))
    check("справочник сообщает формам о переименовании и объединении пункта",
          "new CustomEvent(PLACE_RENAMED" in block
          and "onSaved={(saved) => { renamed(card.name, saved);" in block
          and "onMerged={(kept, dropped) => { renamed(dropped, kept);" in block)


def incident_20261126_polosa_uezzhaet():
    """Роман 26.11.2026 (Бэклог р. 3 п. 32): жёлтая полоса «У 1905 года уже
    есть дело с другими реквизитами» — «не закреплено сверху и становится не
    видным, так как окно скролится вниз». Полоса стояла в начале страницы и
    уезжала вместе с ней.

    Защита: `.errorbar` закреплена вверху окна (sticky) и лежит поверх формы;
    появившаяся полоса сдвигает «Набрано» — `useFillDown` следит и за `.app`.
    Стенд — s104 (полоса видна после прокрутки), s103 (полоса над формой —
    страница не выше окна).
    """
    css = read("src/styles.css")
    i = css.find(".errorbar {")
    bar = css[i:css.find("}", i)]
    check("жёлтая и оранжевая полосы закреплены вверху окна",
          i >= 0 and "position: sticky;" in bar and "top: 0.4em;" in bar and "z-index: 40;" in bar)
    fill = strip_comments(read("src/fill.ts"))
    check("«Набрано» пересчитывает место, когда над формой появилась полоса",
          'const app = el.closest(".app");' in fill and "if (app) sized.observe(app);" in fill)


def incident_20261204_obshchaya_papka_del():
    """Олег 04.12.2026 (ответы на 1.0.6, Бэклог р. 3 пп. 87, 89): «завожу
    новое дело, выбираю общую папку дел … открывается скан самого первого
    дела 1758 года и этот год я не могу сменить». Роман: «по общей папке
    надо убрать возможность выбирать папку над папкой дела». И: «когда
    выбираешь дела из списка во вкладках рождения, браки, смерти … было бы
    удобно чтобы там эти написания присутствовали, сейчас их там нет» —
    разделы ушли из названия дела (п. 74) и пропали и над формой.

    Защита: `cases::dir_above` — отказ папке, в которой лежит папка другого
    дела (над своей прежней — можно: многолетнее дело), `scan_set_dir` зовёт
    его до смены; над формой —
    `withSections` (название в базе — без разделов). Тест крейта
    `no_dir_above_case`, стенд s126.
    """
    cases = read("src-tauri/core/src/cases.rs")
    main = read("src-tauri/src/main.rs")
    ui = read("src/cases.tsx")
    check("папку над папкой дела не выбрать — отказ до смены",
          "pub fn dir_above(" in cases and "fn no_dir_above_case()" in cases
          and "genmetric_core::cases::dir_above(conn, a, &dir, before.as_deref())" in main)
    check("над формой — название дела с разделами",
          "export function withSections(" in ui
          # С 14.12.2026 (п. 118) строки — caseOptions: дело — withSections, год — yearLabel с разделами года.
          and "<b data-case-title>{row ? withSections(row)" in ui
          and "label: withSections(r)" in body_of(ui, "export function caseOptions(")
          and "label: yearLabel(r, y)" in body_of(ui, "export function caseOptions(")
          and "y[k] > 0" in body_of(ui, "export function yearLabel("))


def incident_20261207_otvety_na_1_0_8():
    """Роман и Олег 07.12.2026 (ответы на 1.0.8, Бэклог р. 3 пп. 90–93):
    список вложенных папок скана не раскрывался мышью («тыкаю в него и
    ничего не происходит»); на «Браках» и «Смертях» дела над формой — «не по
    годам»; правка «Евдокия» → «Евдоким» оставила номер из счёта девочек;
    незаконнорожденному не досталась фамилия матери.

    Защита: перехват нажатия в блоке скана пропускает `[data-scan-sub]`, и
    уход в список — не уход из поля (`toScanNo`); `CaseLine` — порядок
    `arch_list` без деления на «свои» дела; `countOnSexChange` на правке —
    в эффекте и в `save()` обеих форм (тесты `test_count.mjs`);
    `with_mother_surname` знает «Рождения», отбор набранных — UNION по
    ребёнку (тест крейта `infant_gets_mother_surname`). Стенды s128, s129.
    """
    scan = read("src/scan.tsx")
    focus = read("src/focus.ts")
    cases = read("src/cases.tsx")
    count = read("src/count.ts")
    birth = read("src/BirthForm.tsx")
    death = read("src/DeathForm.tsx")
    rec = read("src-tauri/core/src/records.rs")
    sql = read("db/statements.sql")
    check("список вложенных папок скана получает нажатие мыши",
          'closest("[data-scan-no], [data-scan-sub]")) e.preventDefault()' in scan
          and 'matches("[data-scan-no], [data-scan-sub]")' in focus and "function leaveSub()" in scan)
    check("дела над формой — по годам на всех вкладках",
          # С 14.12.2026 (п. 118) строки строит caseOptions — по порядку rows, без отбора по разделу.
          "rows.filter(own)" not in cases and "for (const r of rows) {" in body_of(cases, "export function caseOptions("))
    check("правка пола меняет номер — в эффекте и при Ctrl+Enter, обе формы",
          "export function countOnSexChange(" in count
          and all(f.count("countOnSexChange(saved, editingId") == 2 for f in (birth, death))
          and all("?? null) ?? columnSex(e);" in f for f in (birth, death)))
    check("ребёнку без отца в «Рождениях» — фамилия матери",
          'let who = if birth { "child" } else { "deceased" };' in rec
          and "WHERE c.role_code = 'child' AND trim(coalesce(c.surname, '')) = ''" in sql
          and "fn infant_gets_mother_surname()" in rec and "Рождения (Роман 07.12.2026, п. 93)" in rec)
    # Ревьюер 07.12.2026: дописанная фамилия в поле ребёнка разбиралась бы
    # отчеством («Христина Петрова»); отбор брал все рождения; выгрузки.
    check("дописанная фамилия матери не идёт в поле ребёнка, иная — с «ИФ»",
          'setChild(ch ? (byMother ? iof({ ...ch, surname: null }) : iof(ch)) : "");' in birth
          and "nameSurname: nameSurnameNow({ iof: properChild, nameSurname: childIF })" in birth)
    check("отбор при открытии прихода — только рождения без отца",
          "AND NOT EXISTS (SELECT 1 FROM person_mention f WHERE f.entry_id = c.entry_id AND f.role_code = 'father'" in sql)
    check("выгрузки: «МК» — фамилия ребёнка без отца, Familio — без ложного «Имена в МК»",
          "coalesce(nullif(p.father_surname, ''), nullif(p.surname_base, ''))" in sql
          and "coalesce(f.surname_base, p.surname_b)" in sql)


def incident_20261210_skany_mac12_i_pdf_mupdf():
    """Мария 10.12.2026, macOS 12.1, версия 1.0.9: «Непредвиденная ошибка
    программы» (internalCacheCreate в OpenSeadragon) — не показывался ни
    один скан, и JPG тоже; а лист её PDF «48-5-206.pdf» — «страница — не
    одна картинка».

    1) WebKit до 16.4 не знает `OffscreenCanvasRenderingContext2D`, а
       OpenSeadragon 6 проверяет им каждый лист. Защита — `oldWebKit()` в
       `src/scan.tsx` перед загрузкой просмотрщика; стенд s131 убирает
       объект и смотрит, что лист показан без ошибок.
    2) MuPDF кладёт фотографию страницы в два вложенных рисунка (Form).
       Разбор заглядывает в них (`images_in` в `core/src/pdf.rs`); тест
       крейта `photo_inside_nested_forms`. Ревьюер: без учёта пройденных
       объектов злой файл в 3 КБ разбирался минуты — `seen`.
    """
    scan = strip_comments(read("src/scan.tsx"))
    at = scan.find('import("openseadragon").then')
    check("заглушка OffscreenCanvasRenderingContext2D ставится до загрузки просмотрщика",
          "g.OffscreenCanvasRenderingContext2D = class {}" in scan
          and at > 0 and "oldWebKit();" in scan[max(0, at - 200):at])
    pdf = strip_comments(read("src-tauri/core/src/pdf.rs"))
    check("разбор PDF заглядывает во вложенные рисунки (Form)",
          'Some("Form") if depth < 4' in pdf and "self.images_in(inner, out, seen, depth + 1)" in pdf
          and "self.images_in(xobj, &mut images, &mut HashSet::new(), 0)" in pdf)
    check("каждый объект — один раз на страницу (злой PDF не подвешивает разбор)",
          "if !seen.insert(n) { continue }" in pdf)
    check("поведение закреплено тестом крейта",
          "fn photo_inside_nested_forms()" in read("src-tauri/core/src/pdf.rs"))


def incident_20261211_vopros_na_mac_i_spisok():
    """Нинель 10.12.2026 (Mac, документы-списки): «Command plugin:dialog|
    confirm not allowed by ACL» — непредвиденная ошибка при удалении строки
    списка. В окне Tauri на macOS `window.confirm` идёт через плагин dialog,
    а разрешений `dialog:*` у страницы нет; на Windows вопрос работал. Тем же
    вопросом спрашивала смена папки дела (мягкая проверка) — на Mac сломана
    с 01.12.2026. Защита — свой вопрос окном (`src/ask.tsx`, `AskHost` в
    `Root.tsx`); стандартные окна браузера в `src/` запрещены.

    Там же (Нинель, Олег): кнопка «Удалить строку» с классом `toggle`
    растягивалась и вылезала за колонку формы на скан. Стенд s133 (в нём
    `window.confirm` бросает ошибку, как на Mac).
    """
    used = []
    for f in sorted((REPO / "src").rglob("*.ts")) + sorted((REPO / "src").rglob("*.tsx")):
        text = strip_comments(f.read_text(encoding="utf-8"))
        if re.search(r"(?<![\w.])(?:(?:window|globalThis|self)\.)?(?:confirm|alert|prompt)\(", text):
            used.append(f.name)
    check("стандартных окон браузера (confirm, alert, prompt) в окне нет", not used, ", ".join(used))
    root = strip_comments(read("src/Root.tsx"))
    check("вопрос «да / нет» рисуется в каждом окне программы", "<AskHost />" in root)
    app = strip_comments(read("src/App.tsx"))
    check("«Открыть» у дела и новое дело не стирают несохранённое (ревьюер 11.12.2026)",
          app.count("busyFor(s, id)") >= 2)
    lists = strip_comments(read("src/lists.tsx"))
    check("«Удалить строку» — кнопкой, как «Удалить запись», не растянутым переключателем",
          'className="danger" data-list-delete' in lists and 'className="toggle danger" data-list-delete' not in lists)



def incident_20261214_spiski_posle_sborki():
    """Роман, Олег, Нинель 14.12.2026 — замечания к спискам после сборки
    11.12 (Бэклог р. 3 пп. 121–124, 133; стенды s145, s149, s150).
    - пп. 121–122: после «Создать» нового дела-списка и после перезапуска на
      списке «Дела» показывали скан метрической книги: вне форм скан брал
      дело последней формы МК. Теперь при открытом списке — дело «Списка»
      (`docKind === "list" ? 4` в `App.tsx`).
    - п. 123: при открытии списка поля «повторять» были пусты: колонки и
      строки читались порознь, колонок ещё не было.
    - п. 124: значение колонки «повторять», набранное руками, не считалось
      набором — «Открыть» другое дело шло без жёлтой полосы.
    - п. 133: номер строки — от последней набранной, «Блока» нет."""
    app = strip_comments(read("src/App.tsx"))
    check("вне форм при открытом списке скан — дело «Списка» (пп. 121–122)",
          re.search(r'screen === "list" \? 4\s*:\s*docKind === "list" \? 4', app) is not None
          and "<ScanCaseBlock caseTitle={archs?.find((r) => r.case.id === tabArch[(formSection ?? 1)" in app)
    lists = strip_comments(read("src/lists.tsx"))
    check("колонки и строки списка читаются вместе (п. 123)",
          'Promise.all([invoke<{ columns: Column[] }>("list_case"' in lists and "started.current = keep;" in lists)
    check("«повторять», набранное руками, — набор (п. 124)",
          # С 17.12.2026 (п. 183): перенесённое («повторять» или замок) — не набор.
          'return v !== "" && v !== (started.current[c.id] ?? "").trim();' in lists)
    check("поля «Блок» в форме нет, номер — только по делу (п. 133)",
          "data-list-block" not in lists and 'invoke<number>("list_next_no", { arch })' in lists)
    stmts = read("db/statements.sql")
    blk = stmts[stmts.index("-- @list_next_no"):][:600]
    check("номер — последней набранной строки + 1 (п. 133)", "ORDER BY id DESC LIMIT 1" in blk and ":block" not in blk)
    check("правка строки не стирает прежний блок (п. 133)", "block = coalesce(:block, block)" in stmts)


def incident_20261215_umershij_skleen_s_zhivym():
    """Андрей, чат сообщества 14.12.2026 (Бэклог р. 3 п. 138): «Поиск»
    склеил «умершего крестьянина» (муж восприемницы, август) с живым тёзкой —
    восприемником в ноябре того же года. Звание «умерший …» первым словом
    теперь граница: живые роли строго позже — отдельное досье с «возможно»
    (`split_by_death_mark` в `search/family.rs`, копия — в шиме стенда).
    «Умершего крестьянина сын» и родственники умершего не разводят."""
    fam = strip_comments(read("src-tauri/core/src/search/family.rs"))
    check("шаг «умерший …» стоит после деления по возрасту",
          "split_by_age(&mut persons, &mut owner, rows, &spouse, first_adult, &mut maybe);\n    split_by_death_mark(" in fam)
    check("«умерший» — только первым словом, именительный падеж", 'Some("умерший" | "умершая")' in fam)
    check("тест крейта на месте", "fn dead_rank_splits_later_living" in read("src-tauri/core/src/search.rs"))


def incident_20261216_papka_otkaz_pod_oknom():
    """Нинель, ответы 16.12.2026 (Бэклог р. 3 п. 158): при смене папки дела
    жёлтое «Папка сканов дела не изменена» оказывалось под окном «Дело» —
    его не было видно, и было непонятно, почему папка не сменилась. Теперь
    у дела с записями отказ — в самом окне (`data-case-dir-refused`), окно
    остаётся открытым. Папка меняется после реквизитов: двойник по шифру
    ничего не меняет (проверяющий 16.12.2026)."""
    ch = strip_comments(read("src/CaseHeader.tsx"))
    save = ch[ch.index("async function save(merge: boolean)"):][:2500]
    check("папка — после реквизитов и двойника", 0 < save.index("if (done.twin !== null)") < save.index("await applyDir(done.id)"))
    check("отказ у дела с записями — в окне, не жёлтой полосой", "if (refused && !created && !merge) {" in save
          and "setDirRefused(" in save and "data-case-dir-refused" in ch
          and save.index("setDirRefused(") < save.index('warn("Папка сканов дела не изменена"'))


def incident_20261216_stroka_spiska_vtoroj_raz():
    """Проверяющий и ревьюер 16.12.2026 (этап 2а): строка списка, открытая из
    «Поиска», открывалась на правку снова, когда человек уходил в другое дело
    и возвращался (форма «Список» создаётся заново, запрос в `App` оставался).
    Набор в «новую» строку переписал бы чужую. Запрос снимается после
    открытия (`onRowOpened`)."""
    app = strip_comments(read("src/App.tsx"))
    check("запрос открытия строки снимается после открытия", "onRowOpened={() => setListOpen(null)}" in app
          and "onRowOpened?.();" in read("src/lists.tsx"))
    check("тёзка из списка не снимает «†» (люди списков не в by_book)",
          'r.role != "list" && !matches!(kind_of(&r.role), Kind::Child | Kind::Clergy)' in read("src-tauri/core/src/search.rs"))


def incident_20261216_razvernut_za_kraem():
    """Нинель, ответы 16.12.2026 (Бэклог р. 3 п. 153): на самой узкой
    панели «развернуть» у блока «Родственники восприемников и родителей»
    уходило за край — заголовок свёрнутого блока не переносился."""
    css = read("src/styles.css")
    check("заголовок свёрнутого блока переносится", ".foldline h2 { margin: 0; flex: 0 1 auto; min-width: 0;" in css)


def incident_20261216_net_v_voprose_papki():
    """Ревьюер 16.12.2026 (Бэклог р. 3 п. 161): «Нет» в вопросе «Сменить
    папку дела всё равно?» закрывало окно дела молча, папка оставалась
    прежней без единого слова. 16.12 окно стало оставаться открытым с
    рамкой «Вы ответили «Нет»». Нинель и Роман 17.12.2026 (п. 184): после
    явного «Нет» сообщение не нужно — окно закрывается, реквизиты
    сохранены, папка прежняя. Проверка держит это решение: «Нет» не
    отказ, рамки нет."""
    ch = strip_comments(read("src/CaseHeader.tsx"))
    check("«Нет» в вопросе о папке — окно закрывается без рамки (п. 184)",
          "if (await applyDir(done.id)) setDirWas(dir);" in ch and "Вы ответили «Нет»" not in ch
          and "else refused = " not in ch)


def incident_20261216_zvezdochki_v_spiske():
    """Роман 16.12.2026 (Бэклог р. 3 п. 170): в поле ФИО списка «Аверина
    Анна Фитис*» сохранялось как есть — звёздочки, заглушка «имени нет» и
    подсказка по маске в поле «фамилия первой» были отключены («Весь
    функционал со звёздочками и прочим, как из МК надо перенести в
    списки»). Теперь правила те же, по месту слова в ФИО: при уходе из
    поля, при сохранении строки (Ctrl+Enter ухода не даёт) и в подсказке."""
    iof = strip_comments(read("src/IofField.tsx"))
    check("ФИО: заглушка и обрывок — при уходе из поля",
          "(surnameFirst ? showNoNameFio : showNoName)(titleCase(" in iof
          and "moved && onResolved ? maskFragment(proper, surnameFirst)" in iof)
    lists = strip_comments(read("src/lists.tsx"))
    check("ФИО: заглушка и обрывок — при сохранении строки",
          "showNoNameFio(titleCase(" in lists and "maskFragment(text, true)" in lists
          and "note: rowNote, vals: rowVals" in lists)
    names = read("src/names.ts")
    check("правило обрывка знает порядок «фамилия первой»",
          "export function maskFragment(text: string, surnameFirst = false)" in names
          and "export function showNoNameFio(" in names)
    main = strip_comments(read("src-tauri/src/main.rs"))
    check("подсказка по маске — и в поле ФИО",
          "lists::fio_to_iof(&prefix).and_then(|(iof, _)| genmetric_core::records::person_mask(&iof))" in main
          and "if mask.is_some() { statement(\"person_suggest_mask\")? }" in main)


def incident_20261216_muzhskie_imena_materi():
    """Олег 16.12.2026 (Бэклог р. 3 п. 141): матери на «К» подсказывались
    «Кирей», «Калинник» — имена без словаря и без пола в соответствии шли
    обоим полам. Теперь пол таких имён — по памяти персон: имя, которое
    носили только люди другого пола, не показывается (частоты и «новые
    имена» окна сверки)."""
    sql = read("db/statements.sql")
    usage = sql.split("-- @usage_gender_filter\n", 1)[1].split("\n-- @", 1)[0]
    names = sql.split("-- @suggest_first_name\n", 1)[1].split("\n-- @", 1)[0]
    rule = "HAVING sum(p.gender = :gender) = 0 AND sum(p.gender IS NOT NULL) > 0"
    check("частоты имён: пол по памяти персон", "FROM person_index p" in usage and rule in usage)
    check("«новые имена» окна сверки: пол по памяти персон", "FROM person_index p" in names and rule in names)
    check("проверено исполнением в Rust", "assert!(!run(\"first_name\", Some(\"Ж\")).contains(&\"Томик\".to_string())" in read("src-tauri/core/src/lib.rs"))


def incident_20261216_galoftifonova_ne_vidit():
    """Евгения, Роман 14.12.2026 (Бэклог р. 3 п. 115): «Я ввожу Агафья
    Галофтифонова, программа автоматом правит на Агафью Галактионову. И если
    я в следующий раз пишу Агафью Галофтифонову, то программа ее не видит».
    Подсказка персон ищет и по написанию книги, выбор пишет пометку; память
    персоны помнит пометку последнего сохранения."""
    main = strip_comments(read("src-tauri/src/main.rs"))
    check("подсказка персон ищет и по написанию книги",
          "genmetric_core::records::book_spellings(conn, &prefix, surname_first)?" in main
          and "book_note: Some(note.clone())" in main)
    check("память персон помнит пометки последнего сохранения",
          "doc_note = CASE WHEN :doc_clear = 1 THEN NULL ELSE coalesce(excluded.doc_note, doc_note) END;" in read("db/statements.sql")
          and "(old_docs.contains(&iof) || person.doc_dropped)" in read("src-tauri/core/src/records.rs")
          and '":doc_note": doc_notes(person.note.as_deref().unwrap_or("")),' in read("src-tauri/core/src/records.rs"))
    check("пересохранение без пометки память не стирает, обновление заполняет её один раз (ревьюер 16.12.2026)",
          "doc_dropped: docDropped(p)" in read("src/BirthForm.tsx") and "doc_dropped: docDropped(p)" in read("src/DeathForm.tsx")
          and "doc_dropped: docDropped(p)" in read("src/MarriageForm.tsx")
          and "INSERT OR IGNORE INTO setting (key, value) VALUES ('doc_note_filled', '1');" in read("db/migrate.sql"))
    pb = strip_comments(read("src/PersonBlock.tsx"))
    check("выбор персоны дописывает пометку в примечание (метрика и списки)",
          "const book = pickedNote(hint);" in pb and "appendNote(latest.current.note, book)" in pb
          and "const book = pickedNote(hint);" in strip_comments(read("src/lists.tsx")))
    check("проверено тестом крейта", "fn book_spelling_finds_person()" in read("src-tauri/core/src/records.rs"))


def incident_20261216_anna_ne_skleilas():
    """Олег 16.12.2026 (Бэклог р. 3 п. 145): «Анна 1827 года рождения,
    которая умерла в 1829 году, почему не объединил?» — смерть двухлетней
    с записанным отчеством и отцом-родственником шла взрослой и к своему
    рождению не прикреплялась. Теперь ребёнок до пяти лет — младенцем и с
    отчеством; на копии его базы связей рождение — смерть стало 303 вместо
    181, ложных склеек со взрослыми ролями — 0 вместо 6."""
    fam = strip_comments(read("src-tauri/core/src/search/family.rs"))
    check("умерший до пяти лет с отчеством — к своему рождению",
          '"deceased" if (rows[i].patr_n.is_empty() || rows[i].age_small || rows[i].age_years.is_some_and(|a| a <= INFANT_SPAN))' in fam)
    check("проверено тестом крейта", "смерть с записанным отчеством — к рождению (п. 145)" in read("src-tauri/core/src/search.rs"))


def incident_20261216_knopki_prihodov_plyashut():
    """Нинель, ответы 16.12.2026 (Бэклог р. 3 п. 160): в окне «Приходы» у
    открытого прихода кнопки стояли иначе, чем у остальных («Открыть» нет —
    остальные сдвигались). Теперь на месте «Открыть» — пустое место."""
    pd = strip_comments(read("src/ParishDialog.tsx"))
    check("у открытого прихода — пустое место вместо «Открыть»", "data-parish-open-slot" in pd)


def incident_20261216_okna_shire_paneli():
    """Нинель, ответы 16.12.2026 (Бэклог р. 3 пп. 155, 156): на узкой панели
    список «Документ» в окне «Новое дело» был шире окна (прокрутка), а
    «Сохранить как шаблон…» в окне «Колонки…» уходила за край; название
    колонки стояло дважды (в поле и подписью)."""
    css = read("src/styles.css")
    check("«Документ» — не шире окна", "select[data-case-kind] { min-width: 0; width: 100%;" in css)
    check("кнопки под колонками — переносом", ".listcolsbar { flex-wrap: wrap; }" in css
          and 'className="row listcolsbar"' in read("src/lists.tsx"))
    check("вид колонки подписью — только у своего названия",
          "c.title.trim() !== KIND_NAME[c.kind] && <span className=\"fieldhint\">" in read("src/lists.tsx"))


def incident_20261216_rodstvennik_pustogo_vospriemnika():
    """Нинель, ответы 16.12.2026 (Бэклог р. 3 п. 154, Роман: «да»): можно
    было выбрать «восприемника №2» в «Чей родств.», когда восприемника 2 в
    записи нет. Пустой восприемник теперь не предлагается."""
    kin = strip_comments(read("src/kin.ts"))
    check("пустые восприемники не предлагаются", "export const kinOfBirth = (gods: number, empty: number[] = [])" in kin
          and "!empty.includes(" in kin)
    check("форма передаёт пустых", "kinOfBirth(godCount, [god1, god2, god3, god4]" in read("src/BirthForm.tsx"))


def incident_20261215_napisanie_so_strochnoj():
    """Олег, проверка сборки b1ede46 15.12.2026 (Бэклог р. 3 п. 143): в
    «Запомненных написаниях» стояло «кондратей» со строчной — окно сверки
    запоминало написание как набрано. Теперь `alias_save` пишет написание с
    заглавной (`text::title_case`), и шим стенда — тоже."""
    main = strip_comments(read("src-tauri/src/main.rs"))
    body = main[main.index("fn alias_save("):][:2500]
    check("написание соответствия — с заглавной", '":form": genmetric_core::text::title_case(form.trim())' in body)
    # Прежние строчные — сверка прихода приводит (ревьюер 15.12.2026: иначе
    # Олег увидел бы своё «кондратей» и на новой сборке).
    parish = strip_comments(read("src-tauri/core/src/parish.rs"))
    sync = parish[parish.index("pub fn sync("):][:1500]
    check("прежние написания — с заглавной при сверке", "crate::aliases::capitalize(conn)" in sync
          and "fn capitalized_on_sync" in read("src-tauri/core/src/aliases.rs"))


def incident_20261215_rebyonok_u_pozdnej_zheny():
    """Ruslan, чат сообщества 15.12.2026 (Бэклог р. 3 п. 139): в «Поиске»
    дочь, известная только по записи о смерти (1894, 12 лет — род. ок.
    1882), стояла в «Семье» у жены, на которой отец женился в 1888. Ребёнок
    по смерти выбирал жену по году смерти, а не рождения, и венчание не
    смотрел. Теперь жена, венчанная позже рождения, ребёнка не получает
    (`family` в `src/dossier.ts`)."""
    dossier = strip_comments(read("src/dossier.ts"))
    body = dossier[dossier.index("export function family("):][:4000]
    check("ребёнок по смерти — по году рождения и венчанию",
          "const born = childYear(entry)" in body and "w > born;" in body and "&& !after(g))" in body)
    check("проверки правила — в test_dossier.mjs", "(п. 139)" in read("scripts/test_dossier.mjs") or "П. 139" in read("scripts/test_dossier.mjs"))


def incident_20261215_vospriemnik1_svernut():
    """Роман 14.12.2026 (проверка сборки 5945b3c, пп. 33–34; Бэклог р. 3
    п. 136): «восприемника 1 тоже должна быть возможность свернуть… каждого
    независимо друг от друга или обоих». В п. 107 своё «свернуть» получил
    только второй. Теперь — и первый (`birth_godparent1`); свёрнутого
    сохранение разбирает заново, как других свёрнутых."""
    birth = strip_comments(read("src/BirthForm.tsx"))
    check("своё «свернуть» у первого", 'useFold("birth_godparent1", "Восприемник 1")' in birth
          and '<FoldLink block="birth_godparent1"' in birth and "<PersonBlock hidden={god1Folded}" in birth)
    check("свёрнутый первый — разбор заново при сохранении", "(i === 0 && god1Folded)" in birth)


def incident_20261215_poisk_bez_sinonimov():
    """Роман 14.12.2026 (проверка сборки 5945b3c, п. 13; Бэклог р. 3 п. 135):
    «Поиск» по «Юзеф» не находил «Иосифа» и наоборот, хотя новость сборки
    обещала синонимы. Синонимы склеивали досье (ключ персоны), а слово
    запроса сравнивалось только с написанным. Теперь целое имя или отчество
    из таблицы синонимов подходит персоне той же группы (`find_in`,
    `Synonyms::groups_of`)."""
    search = strip_comments(read("src-tauri/core/src/search.rs"))
    body = search[search.index("pub fn find_in"):][:2500]
    check("запрос расширяется группами синонимов", "syn.groups_of(w)" in body and "by_synonym" in body)
    check("тест крейта — «Юзеф» находит «Иосифа»", "fn query_by_synonym" in read("src-tauri/core/src/search.rs"))


def incident_20261215_otcu_zhenskoe_imya():
    """Роман 14.12.2026 (Бэклог р. 3 п. 137): отцу на «Иул» первой строкой
    подсказки шла «Иульяния». Её нет в словаре; человек связал её в окне
    сверки с «Юлиания», но пол у соответствия не записан (у Романа — у 46
    из 47), а частоты и соответствия без пола шли к любой роли. Теперь пол
    берётся у словарной цели — и в частотах (`usage_gender_filter`), и в
    ветке соответствий (`suggest_first_name`). Проверка исполняет сам запрос."""
    import sqlite3
    st = read("db/statements.sql")

    def blk(name):
        body = st.split("-- @" + name + "\n")[1].split("\n-- @")[0]
        return "\n".join(line for line in body.split("\n") if not line.strip().startswith("--"))
    q = (blk("suggest_ranked").replace("{usage_gender}", blk("usage_gender_filter"))
         .replace("{dict}", blk("suggest_first_name")))
    db = sqlite3.connect(":memory:")
    db.executescript("""
        CREATE TABLE name_form (name_id, form, form_norm, kind, gender);
        CREATE TABLE name_alias (kind, form, form_norm, target, gender);
        CREATE TABLE usage_stat (kind, scope, value, value_norm, count);
        CREATE TABLE person_index (iof, iof_norm, gender);
        INSERT INTO name_form VALUES (1, 'Юлиания', 'юлиания', 'name', 'Ж'), (2, 'Иулий', 'иулий', 'name', 'М');
        INSERT INTO name_alias VALUES ('name', 'Иульяния', 'иульяния', 'Юлиания', NULL);
        INSERT INTO usage_stat VALUES ('first_name', 'global', 'Иульяния', 'иульяния', 9);
    """)

    def got(g):
        return [r[0] for r in db.execute(q, {"kind": "first_name", "prefix": "иул%", "gender": g, "limit": 10})]
    check("отцу «Иульяния» не подсказывается", got("М") == ["Иулий"], str(got("М")))
    check("матери — подсказывается", "Иульяния" in got("Ж"), str(got("Ж")))
    check("случаи — в test_suggest.py", "(п. 137)" in read("db/test_suggest.py"))


def incident_20261214_mat_sidorov_vopros():
    """Роман 14.12.2026 (проверка сборки 5945b3c, пп. 5–6; Бэклог р. 3
    п. 134): отец «Иван Петров Сидоров?», мать «Анна Ивановна» — мать
    становилась «Анна Иванова Сидоров?» и так сохранялась. Правило п. 117
    («фамилия мужа не из букв — у матери фамилии нет») стояло только в
    `wifeWithHusbandSurname` (отец из подсказки); отца, набранного руками,
    фамилию матери дописывали уход из поля (`appendFathersSurname`) и
    сохранение (`save()`) в «Рождениях», а умершей жене — «Смерти». Теперь
    все места зовут `husbandSurnameUsable` из `src/names.ts`."""
    names = strip_comments(read("src/names.ts"))
    check("правило одно — husbandSurnameUsable", "export function husbandSurnameUsable" in names)
    birth = strip_comments(read("src/BirthForm.tsx"))
    leave = birth[birth.index("async function appendFathersSurname"):][:600]
    check("«Рождения»: уход из поля матери — через правило",
          "husbandSurnameUsable(fathers)" in leave)
    check("«Рождения»: сохранение — через правило",
          "fathers && husbandSurnameUsable(fathers) && needsFathersSurname(mother.parsed)" in birth)
    death = strip_comments(read("src/DeathForm.tsx"))
    check("«Смерти»: фамилия мужа умершей — через правило", "if (!husbandSurnameUsable(husband) || !female" in death)
    check("случаи — в test_names.mjs", "(п. 134)" in read("scripts/test_names.mjs"))


def incident_20261214_pol_pod_oknom_sverki():
    """Роман (14.12.2026, Бэклог р. 3 п. 120): незнакомое имя ребёнка —
    под полем кнопки «мальчик / девочка», но нажать их нельзя: в тот же миг
    открывается окно сверки и закрывает их. Теперь пол спрашивает само окно
    («Оставить как в книге», если роль пол не задаёт), кнопки в форме —
    только когда имя уже сверено; отчество «как в книге» пол не угадывает.
    Стенд s140, тест крейта `kept_as_in_book`.
    """
    birth = read("src/BirthForm.tsx")
    death = read("src/DeathForm.tsx")
    check("кнопки пола ребёнка — только у сверенного имени",
          "!childParsed.gender && (childParsed.known_name || childParsed.name_missing) && (" in birth)
    check("кнопки пола умершего — только у сверенного имени",
          "dead.parsed && (dead.parsed.known_name || dead.parsed.name_missing) && !parsedSex" in death)
    resolve = read("src/NameResolve.tsx")
    iof = read("src/IofField.tsx")
    check("окно сверки спрашивает пол при «Оставить как в книге»",
          "askSex ? setSexAsked(true)" in resolve
          and "askSex={!roleSex && (resolve.kind === \"name\" || !!resolve.sexless)}" in iof)
    rec = read("src-tauri/core/src/records.rs")
    check("отчество «как в книге» пол не угадывает", "bare.ends_with('а') { \"Ж\" }" not in rec)


def incident_20261214_iul_v_okne_sverki():
    """Мария (предложения пользователей 14.12.2026, Бэклог р. 3 п. 116): в
    окне сверки по «Иул» находилась только «Иулитта» — поиск окна шёл по
    основам словаря, а «Иулиания» — старая форма «Юлиании». Теперь старая
    форма даёт свою основу с пометкой «Иулиания — старая форма»
    (`dict_name_prefix`); тест крейта `kept_as_in_book`, стенд s137.
    """
    stmts = read("db/statements.sql")
    blk = stmts[stmts.index("-- @dict_name_prefix"):][:1400]
    check("окно сверки находит основу по началу старой формы",
          "usage_note LIKE 'Стар%'" in blk and "старая форма" in blk)
    main = read("src-tauri/src/main.rs")
    check("пометка доходит до окна", "distance: 0, note: r.get(2)?" in main)


def incident_20261214_otkryt_v_neaktivnom_okne():
    """Алекс и Андрей (Бэклог р. 3 п. 108, 14.12.2026): первый щелчок по
    «Открыть» в «Набрано», когда окно программы неактивно, открывал не
    запись, а ставил курсор в поле формы; второй — работал. Окно,
    становясь активным, само возвращает фокус последнему полю, а
    автопрокрутка к полю в фокусе (`App.tsx`, `focusin`) двигала страницу
    между нажатием и отпусканием мыши. Теперь фокус, вернувшийся после
    ухода из окна (`blur` окна), страницу не прокручивает. Стенд s136.
    """
    app = strip_comments(read("src/App.tsx"))
    on = app[app.index("let away = false;"):][:900] if "let away = false;" in app else ""
    check("возврат фокуса окну не прокручивает к полю (п. 108)",
          'window.addEventListener("blur", leave)' in app and "if (away) { away = false; return; }" in on
          and on.index("if (away)") < on.index("scrollIntoView") if "scrollIntoView" in on else False)


def incident_20261214_mat_god_dela_i_otchestva():
    """Денис (Бэклог р. 3 п. 45; видео 14.12.2026, версия 1.0.9): после
    «Сохранить и следующая» мать оставалась в новой записи — уже с фамилией
    мужа, которую ей дописало само сохранение. Ответ разбора полного имени в
    блоке матери приходил после очистки формы, но до её перерисовки, и блок
    отдавал форме сохранённую мать целиком. Не заметив, следующую запись
    сохраняли с чужой матерью. Защита — `src/staleguard.ts` в «Рождениях»
    (мать) и «Смертях» (умерший): очистка запоминает ИОФ, правка блока с ним
    отбрасывается; выбор отца и открытие записи снимают защиту. Стенд s135,
    случаи в `test_names.mjs`.

    Мария 12.12.2026 (п. 111): к «Сергиева» подсказка давала «Сергиев» с
    пометкой «ж» — опечатка словаря (женское отчество = мужскому); так же у
    «Мартемьяна». Исправлено в `name_dict.csv` и в извлечении из Excel;
    `verify_seed.py` проверяет. Роман 14.12.2026 (п. 117): фамилия мужа с
    «?» — мать без фамилии, а не с девичьей.

    Мария 14.12.2026 (п. 119): на «Делах» не было 1868 года — импорт из
    Familio (и из Excel) клал многолетнее дело в одно дело года. Теперь
    импорт и открытие прихода (с копией «-до-раскладки-по-годам-»)
    раскладывают записи по делам своего года того же архивного дела
    (`cases::split_years`). Попутно: шаг «дело — на год книги» в
    `migrate.sql` при каждом обновлении переносил запись в первое дело её
    года — и в чужое архивное дело, и крещение «в следующем году»; теперь он
    только для дел без архивного дела (`test_upgrade.py`, раздел 6).
    """
    guard = strip_comments(read("src/staleguard.ts"))
    check("защита от запоздавшей правки блока есть (п. 45)", "export function staleGuard" in guard and "arm(" in guard and "drop(" in guard)
    birth = strip_comments(read("src/BirthForm.tsx"))
    check("«Рождения»: правка блока матери проходит через защиту",
          re.search(r"function setMotherFromBlock\(next: Person\) \{\s*if \(motherGone\.drop\(next\.iof\)\) return;", birth) is not None)
    check("«Рождения»: очистка формы ставит защиту, выбор отца и открытие записи снимают",
          re.search(r"function next\(\) \{\s*motherGone\.arm\(", birth) is not None
          and birth.count("motherGone.disarm()") >= 2)
    death = strip_comments(read("src/DeathForm.tsx"))
    check("«Смерти»: правка блока умершего проходит через защиту",
          "if (deadGone.drop(p.iof)) return;" in death and re.search(r"function next\(\) \{\s*deadGone\.arm\(", death) is not None)
    tn = read("scripts/test_names.mjs")
    check("случаи защиты — в test_names.mjs", "(п. 45)" in tn and "(п. 117)" in tn)
    rows = list(csv.DictReader(read("db/seed/name_dict.csv").splitlines()))
    bad = [r["name"] for r in rows if (r["patr_old_f"] and r["patr_old_f"] == r["patr_old_m"]) or (r["patr_f"] and r["patr_f"] == r["patr_m"])]
    check("в словаре нет женского отчества, равного мужскому (п. 111)", not bad, ", ".join(bad))
    names = strip_comments(read("src/names.ts"))
    body = names[names.index("export function wifeWithHusbandSurname"):][:1500]
    check("фамилия мужа не из букв — мать без фамилии, не как есть (п. 117)",
          "return same;\n  const surname" not in body and "husbandSurnameUsable(hs) ? feminineSurname(hs)" in body)
    cases = strip_comments(read("src-tauri/core/src/cases.rs"))
    check("записи раскладываются по делам своего года, тест есть (п. 119)",
          "pub fn split_years" in cases and "fn split_years_moves_to_own_year" in cases)
    parish = strip_comments(read("src-tauri/core/src/parish.rs"))
    check("открытие прихода раскладывает — с копией", "crate::cases::split_years(&conn" in parish and "YEARS_MARK" in parish)
    for f in ("import.rs", "import_familio.rs"):
        check(f"импорт ({f}) раскладывает многолетнее дело по годам",
              "crate::cases::split_years(conn" in strip_comments(read(f"src-tauri/core/src/{f}")))
    mig = read("db/migrate.sql")
    step = mig[mig.index("-- 3) запись — к делу своего года."):][:700]
    check("обновление не переносит записи архивных дел", "(SELECT arch_id FROM mk_case WHERE id = entry.case_id) IS NULL" in step)
    stmts = read("db/statements.sql")
    blk = stmts[stmts.index("-- @entries_out_of_year"):][:900]
    check("крещение «в следующем году» на месте: год дела — год обряда или события",
          "m.year IS NOT e.rite_year AND m.year IS NOT e.event_year" in blk)

def incident_20261211_arhiv_i_familiya_materi():
    """Роман 11.12.2026 (Бэклог р. 3 пп. 101–103). 1) Подсказка «Архив» в
    окне дела искала только с начала названия («по первым буквам»). 2) Отец
    без фамилии — мать подставлялась с девичьей фамилией (два написания жены
    в памяти пар, свёрнутые в одно, — с фамилией). 3) Отец с фамилией —
    мать-невеста из брака двумя словами подставлялась без фамилии:
    `wifeWithHusbandSurname` правила только три слова. Правило теперь полное:
    у матери фамилия мужа, нет её у мужа — нет и у матери (`test_names.mjs`,
    стенд s134).

    Олег 10.12.2026 (п. 104): «разделил по мужу и девичью на две персоны» —
    женщина под фамилией мужа ни разу не мать, и «Поиск» не знал её мужа.
    Правило 2.4 в `search/family.rs`, тест крейта.
    """
    lib = strip_comments(read("src-tauri/core/src/lib.rs"))
    check("архив подсказывается и по вхождению (п. 101)", 'kind == "archive"' in lib)
    sug = strip_comments(read("src/Suggest.tsx"))
    check("окно не выбирает заранее строку архива, найденную в середине", 'kind === "archive"' in sug)
    names = strip_comments(read("src/names.ts"))
    body = names[names.index("export function wifeWithHusbandSurname"):][:1500]
    check("фамилия матери — и у жены в два слова, и снимается без фамилии мужа (пп. 102–103)",
          "w.length !== 3" not in body and "h.length < 3" not in body and "husbandIF" in body)
    birth = strip_comments(read("src/BirthForm.tsx"))
    check("форма передаёт правилу отметки «ИФ» мужа и жены",
          re.search(r"wifeWithHusbandSurname\(wife\.iof, hint\.iof,\s*\{[^}]*husbandIF", birth) is not None)
    tn = read("scripts/test_names.mjs")
    check("проверки правила — в test_names.mjs", "(п. 102)" in tn and "(п. 103)" in tn)
    search = read("src-tauri/core/src/search.rs")
    family = strip_comments(read("src-tauri/core/src/search/family.rs"))
    check("«Поиск»: женщина по фамилии мужа — правило и тест (п. 104)",
          "fn joins_woman_by_husband_surname" in search and "glue.push((d, g))" in family)


def incident_20261217_enter_v_voprose():
    """Роман, ответы 17.12.2026 (Бэклог р. 3 п. 178): в вопросах «Начать
    новую запись?», «Отменить правку?», «Сменить папку дела всё равно?»
    Enter нажимал «Отмена» — курсор стоял на ней; Олег: «ctr-N потом enter
    работает как esc … только мышкой ткнуть можно». Теперь курсор — на
    главной кнопке, на ней «(Enter)»; удаление без возврата (`danger`) —
    по-прежнему с курсором на «Отмена». Enter первых долей секунды и
    повтор зажатой клавиши не отвечают на вопрос."""
    a = strip_comments(read("src/ask.tsx"))
    check("главная кнопка вопроса — по Enter и с «(Enter)»",
          "data-autofocus={q.danger ? undefined : true}" in a and "`${q.yes} (Enter)`" in a
          and "data-autofocus={q.danger ? true : undefined} data-ask-no" in a)
    check("Enter, вызвавший вопрос, и зажатый Enter на него не отвечают",
          'e.key === "Enter" && (e.repeat || performance.now() - q.at < ENTER_GUARD_MS)' in a)


def incident_20261217_polosa_posle_otmeny():
    """Роман, ответы 17.12.2026 (п. 176): выбрал в окне дела пустую папку,
    прочёл объяснение, нажал «Отмена» — под окном всё равно всплыла жёлтая
    «В папке нет сканов». Показ выбранной папки (`preview`) полосы не
    ставит: пустую папку показывает сам блок скана."""
    scan = strip_comments(read("src/scan.tsx"))
    body = scan[scan.index("const preview = useCallback("):][:1800]
    check("показ папки окна дела — без жёлтой полосы", 'warn("В папке нет сканов"' not in body
          and "setVisitLabel(label);" in body)


def incident_20261217_okno_papki_samo():
    """Нинель, 16.12.2026 (Бэклог р. 3 п. 159): после смены прихода
    программа сама открыла окно выбора папки. Сама она его открывает только
    по просьбе нового года (`askDir`); просьба теперь живёт 15 секунд и
    только для своего дела — устаревшая окно не откроет."""
    scan = strip_comments(read("src/scan.tsx"))
    check("просьба выбрать папку — недолгая и для своего дела",
          "arch === askArch.current" in scan and "performance.now() - askAt.current < ASK_DIR_MS" in scan
          and "askArch.current = archRef.current;" in scan)


def incident_20261217_stranica_ot_ruchnoj():
    """Роман, ответы 17.12.2026 (п. 177): в «Списке» вписал «Стр.»
    «11об-12» вместо «5», перелистнул скан — встало «5об» (от набранных
    файлов), ждал «12об-13». Страница, поправленная руками, — основа шага
    до сохранения записи; так и в метрических формах."""
    scan = strip_comments(read("src/scan.tsx"))
    check("правленая руками «Стр.» — шаг от неё",
          "known && !pageByHand.current ? pageForSheet(" in scan
          and "useEffect(() => { pageByHand.current = false; }, [knownNow, editing]);" in scan)
    check("поле «Стр.» помечено для этого", "data-page-input" in read("src/PageField.tsx"))


def incident_20261218_kursor_na_spiske():
    """Роман, ответы 18.12.2026 (п. 192): «курсор не стоит в поле ФИО» —
    п. 179 ставил его туда только после очистки и Ctrl+N, а при показе
    вкладки «Список» — нет. Теперь форма ставит курсор, когда вкладка
    показана и колонки прочитаны."""
    lists = strip_comments(read("src/lists.tsx"))
    app = strip_comments(read("src/App.tsx"))
    check("форма знает, что вкладка показана", 'visible={screen === "list"}' in app)
    check("показ — курсор в первое поле строки",
          "if (!visible || !hasCols || editing !== null) return;" in lists
          and "root.current?.querySelector<HTMLInputElement>(START_AT)?.focus();" in lists
          and "}, [visible, hasCols]);" in lists)


def incident_20261221_otchestvo_v_familiyu():
    """Надежда через Романа, 21.12.2026 (п. 198): «Антоний Артемьевич
    Тестосумов» — в словаре «Артемиевич», отчество не узнано и ушло в
    фамилию «Артемьевич Тестосумов»; её получили ребёнок и мать. Роман:
    двойная фамилия — только через дефис или со скобками."""
    rec = read("src-tauri/core/src/records.rs")
    check("«‑ьевич» = «‑иевич» при разборе отчества",
          "WHERE f.kind LIKE 'patr%' AND f.form_norm IN (?1, ?2)" in rec and "let other = patr_spelling(&w);" in rec)
    check("незнакомое слово перед фамилией — отчество, не фамилия",
          "if after_patr_surname(rest) {" in rec
          and "rest.len() >= 2 && rest[1].chars().next().is_some_and(char::is_alphabetic) && !is_no_name(rest[1])" in rec)
    check("тест крейта", "fn patronymic_never_joins_surname()" in rec
          and '(Some("Артемьевич"), true, Some("Тестосумов"), None), "«‑ьевич» = «‑иевич»"' in rec)


def incident_20261221_sverka_ne_snimaet():
    """Олег, Роман 19–21.12.2026 (п. 200): строки сверки имён и отчеств
    висели после правки через «Поиск» и «Найти и заменить» — «заходишь в
    них, а там всё исправлено». Роман: «Само при открытии»."""
    main_rs = read("src-tauri/src/main.rs")
    check("список и счётчик сначала снимают исправленное",
          main_rs.count("genmetric_core::review::prune_fixed(conn)?;") == 2)
    rv = read("src-tauri/core/src/review.rs")
    check("тест крейта", "fn prunes_only_fixed()" in rv and "assert_eq!(left, vec![1, 5, 7, 8]);" in rv)
    # Ревьюер 21.12.2026: отчество импорта Excel «записано в фамилию» и имя с
    # «(?)» не снимаются — слово ищется во всех полях записи, по словам.
    check("слово — во всех полях записи", "present.extend(words_of(&v));" in rv
          and "SELECT first_name, patronymic, surname FROM person_mention WHERE entry_id = :entry;" in read("db/statements.sql"))


def incident_20261221_if_vsegda():
    """Нинель, ответы 21.12.2026 (п. 204): «ИФ» не поставить сразу после
    «Иван » — флажок появлялся только со вторым словом. Роман: «чекбокс ИФ
    был доступен всегда, даже при пустом поле ИОФ». Отметка, поставленная
    до набора, не должна сниматься набором имени."""
    iof = strip_comments(read("src/IofField.tsx"))
    check("флажок — при любом тексте поля", "const nameSurnameBox = onNameSurname ? (" in iof)
    # Сборка 21.12.2026: флажок перед полем стал первым input строки — e2e
    # печатала в него («on» вместо имени). Флажок — после поля.
    check("флажок «ИФ» — после поля ИОФ в разметке",
          iof.find('<div className="fieldbody">') < iof.find("{nameSurnameBox}") and iof.count("{nameSurnameBox}") == 1)
    pb = strip_comments(read("src/PersonBlock.tsx"))
    check("набор того же имени отметку не снимает",
          'return now.trim() !== "" && (a === "" || a.startsWith(b) || b.startsWith(a));' in pb)


def incident_20261221_primechanie_propadaet():
    """Нинель, ответы 21.12.2026 (п. 207): в «Рождениях» поставила флажок
    «незаконнорожд./прим.», стёрла пометку, чтобы написать своё, — поле
    «Прим.» пропало: оно было видно, только пока в нём есть текст."""
    birth = strip_comments(read("src/BirthForm.tsx"))
    check("поле держится до очистки формы",
          "{(entryNote || noteShown) && (" in birth and "useEffect(() => { if (entryNote) setNoteShown(true); }, [entryNote]);" in birth)
    check("очистка формы и открытие записи сбрасывают", "setNoteShown(false);" in birth and "setNoteShown(!!e.note);" in birth)


def incident_20261221_flazhok_primechaniya():
    """Роман, ответы 21.12.2026 (п. 208): после п. 207 поле «Прим.» остаётся,
    когда примечание стёрли, а флажок «незаконнорожд./прим.» снимался —
    «выглядит нелогичным». Роман уточнил: «пока есть поле, неважно пустое
    оно или в нем что-то написано, флажок … должен быть, если флажка …
    нет, значит и поля нет». Флажок = поле открыто; снятие закрывает поле,
    своё примечание — после вопроса. И в «Рождениях», и у умершего."""
    birth = strip_comments(read("src/BirthForm.tsx"))
    check("«Рождения»: флажок — пока поле «Прим.» открыто",
          "checked={noteShown || !!entryNote}" in birth)
    check("«Рождения»: снятие закрывает поле, своё — после вопроса",
          'if (rest.length && !(await ask(`Убрать примечание «${rest.join("; ")}»?`, { yes: "Убрать" }))) return;\n    setEntryNote("");\n    setNoteShown(false);' in birth)
    death = strip_comments(read("src/DeathForm.tsx"))
    pb = strip_comments(read("src/PersonBlock.tsx"))
    check("«Смерти»: флажок — пока «Прим.» умершего открыто, снятие закрывает поле",
          "checked={illegitimate || deadNoteShown}" in death
          and 'setDead((d) => ({ ...d, note: "" }));\n    setDeadNoteClose((n) => n + 1);' in death
          and death.count("setDeadNoteClose((n) => n + 1);") == 3 and "onNoteShown={setDeadNoteShown} noteClose={deadNoteClose}" in death
          and "useEffect(() => { onNoteShown?.(noteVisible); }, [noteVisible]);" in pb
          and "if (noteClose && !latest.current.note) setNoteOpen(false);" in pb)


def incident_20261221_fon_zamka():
    """Олег, ответы 21.12.2026 (п. 209): у закрытого замка своя голубая
    подложка, а поле прозрачное — «фон у замка не соответствует фону
    строки». Подложки у значка нет. Затенение всего поля Роман отменил
    22.12.2026: закрытое поле — белое, как было раньше, открытое — как поле
    для набора."""
    css = read("src/styles.css")
    on = re.search(r"\.fieldbody \.browse\.lock\.on \{([^}]*)\}", css)
    locked = re.search(r"\.fieldbody input\.locked \{([^}]*)\}", css)
    check("у закрытого замка нет своей подложки", bool(on) and "background" not in on.group(1))
    check("закрытое поле — белое, без затенения",
          bool(locked) and "background: var(--field-focus);" in locked.group(1))
    check("открытое поле с замком своего фона не имеет",
          not re.search(r"input\.with(browse|two)[^{]*\{[^}]*background", css))


def incident_20261222_nesohranennoe_zalipaet():
    """Олег 22.12.2026 (п. 210): запись, открытая из сверки, после правки или
    «Отменить» открывалась сама при смене дела, и «Открыть» у дел отказывало
    «Несохранённое: „Смерти“» до смены прихода. Запрос на открытие
    исполняется один раз. Стенд s172."""
    app = strip_comments(read("src/App.tsx"))
    check("запрос «Открыть запись» снимается, когда форма его взяла",
          "const entryOpened = useCallback(() => setOpenReq(null), []);" in app
          and app.count("openReq={openReq} onOpened={entryOpened}") == 3)
    for f, n in (("BirthForm", 1), ("MarriageForm", 2), ("DeathForm", 3)):
        src = strip_comments(read(f"src/{f}.tsx"))
        check(f"{f}: взяла запрос — сообщила",
              re.search(r"openReq\.section !== %d\) return;\s*void openEntry\(openReq\.id\);\s*onOpened\?\.\(\);" % n, src) is not None)
        check(f"{f}: «Отменить» снимает жёлтый отказ",
              re.search(r"function cancelEdit\(\) \{\s*dismissWarn\(\);\s*restoreAfterEdit\(\);", src) is not None
              and "onClick={cancelEdit}" in src and "useEscCancel(root, editingId, cancelEdit)" in src)
    body = app[app.find("function openCase("):]
    lists = strip_comments(read("src/lists.tsx"))
    check("«Список»: сохранение и «Отменить» снимают жёлтый отказ",
          re.search(r"function clear\(keep: boolean\) \{\s*dismissWarn\(\);", lists) is not None)
    check("удачное «Открыть» снимает прежний отказ", "dismissWarn();" in body[:body.find("return true;")])


def incident_20261222_otkryt_to_zhe_delo():
    """Проверяющий 22.12.2026: год выбран в строке «Дело:», в форме набрано
    несохранённое, «Открыть» у того же дела на «Делах» — форма создавалась
    заново, набранное пропадало молча. Стенд s172."""
    app = strip_comments(read("src/App.tsx"))
    body = app[app.find("function openCase("):]
    body = body[:body.find("return true;")]
    check("«Открыть» у того же дела форму с несохранённым не пересоздаёт",
          "const keep = tabArch[s] === id && dirtyForms().includes(" in body and "if (!keep) chooseArch(s, id);" in body)


def incident_20261223_vashe_slovo():
    """Роман 23.12.2026 (п. 221): в подсказке причины смерти стояло неверное
    название с подписью «словарь» — а слово добавил человек. П. 113:
    исповедовавший в следующую запись не переходит; «Где погребён» — само,
    только по галочке, изначально выключенной (чат 23.12.2026). Стенд s175."""
    st = read("db/statements.sql")
    check("слово, добавленное человеком, подписано «ваше слово»",
          '5: "ваше слово"' in read("src/Suggest.tsx")
          and st.count("CASE origin WHEN 'user' THEN 5 ELSE 4 END, 0 FROM lookup") == 2)
    death = strip_comments(read("src/DeathForm.tsx"))
    nxt = death[death.find("  function next()"):]
    nxt = nxt[:nxt.find("\n  }\n")]
    check("следующая смерть: исповедовавший пуст, место — заново по галочке",
          "setConf({ ...EMPTY_PERSON })" in nxt and "confGone.arm(conf.iof)" in nxt
          and "burialByHand.current = false;" in nxt and "setBurialTurn(" in nxt)
    check("место погребения само — изначально выключено, набранное руками и правку не трогает",
          'useParishFlag(AUTO_BURIAL, "место погребения само", false)' in death
          and "if (editingId !== null || burialByHand.current) return;" in death)
    check("место погребения само — перечитано при возврате на вкладку (после «Найти и заменить»)",
          "burialTurn, mkCase.id, visible]" in death and 'visible={screen === "deaths"} mkCase' in read("src/App.tsx"))
    check("второй Ctrl+Enter до ответа базы смерть дважды не пишет",
          "if (saving.current) return;" in death and "finally { saving.current = false; }" in death
          and "try { await saveNow(); }" in death and death.count("saveNow()") == 2)
    check("место погребения новой записи возвращается после правки",
          "setBurialPlace(b.burialPlace)" in death and "beforeEdit.current = { ...workNow.current, byHand: burialByHand.current };" in death
          and "if (beforeEdit.current) { beforeEdit.current = { ...beforeEdit.current, ...fill(beforeEdit.current) }; return; }" in death)
    check("Ctrl+F из «Кто исповедовал» — поиск с причтом",
          '.closest(".clergyslot, [data-confessor]")' in read("src/App.tsx"))


def incident_20261223_pravki_pered_1_1():
    """Ответы на сборку 6700702 (23.12.2026). П. 216, Олег: после «Отменить»
    «Стр.» новой строки списка оставалась от открытой — следующая строка
    сохранялась на чужую страницу. П. 217, Нинель: имя умершего стёрли, а
    «дочь младенец» осталось и не давало открыть другое дело. П. 220, Нинель,
    Mac: замок из шрифта системы выглядел закрытым всегда. Стенд s174."""
    lists = strip_comments(read("src/lists.tsx"))
    check("«Открыть» строку списка запоминает место новой",
          "if (editing === null) { carried.current = keepOf(vals); placeBefore.current = { place, page }; }" in lists)
    clear = lists[lists.find("function clear(keep: boolean)"):]
    clear = clear[:clear.find("} else {")]
    check("конец правки строки возвращает НП и «Стр.»",
          "setPlace(placeBefore.current.place); setPage(placeBefore.current.page);" in clear)
    death = strip_comments(read("src/DeathForm.tsx"))
    check("имя умершего стёрли — подставленное по нему уходит",
          "if (!text) { deadErased(); return; }" in death
          and 'rank: rank !== null && s.rank === rank ? "" : s.rank' in death)
    check("НП и звание взрослого из подсказки — тоже; у родителя правка остаётся",
          "picked.current?.rank" in death and 'rank: r.rank === was.rank ? "" : r.rank' in death)
    check("замок — свой рисунок, а не символ шрифта системы",
          not [f.name for f in sorted((REPO / "src").glob("*.ts*"))
               if any(c in f.read_text(encoding="utf-8") for c in "\U0001F512\U0001F513")]
          and "<LockIcon on=" in lists and "<LockIcon on=" in read("src/Suggest.tsx"))


def incident_20261222_mat_ot_prezhnego_otca():
    """Надежда 22.12.2026 (п. 215): отца, выбранного из подсказки, сменили на
    другого, а подставленная по нему мать осталась и сохранялась женой
    нового. Стенд s173."""
    src = strip_comments(read("src/BirthForm.tsx"))
    father = src[src.find("function setFather("):src.find("function pickFather(")]
    check("смена ИОФ отца доходит до подставленной матери",
          "if (next.iof !== prev.iof) motherFollowsFather(next);" in father)
    rule = src[src.find("function motherFollowsFather("):src.find("function setFather(")]
    check("мать, набранная руками, и запись на правке не трогаются",
          "editingId !== null) return;" in rule and "if (latestMother.current.iof.trim() !== auto.iof)" in rule)
    check("подставленная мать уходит, запоздавший разбор её не возвращает",
          'iof: "", parsed: null' in rule and "motherGone.arm(auto.iof)" in rule)
    pick = src[src.find("function pickFather("):src.find("const latestMother = useRef(")]
    check("подстановка матери запоминает отца", "autoMother.current = { father: hint.iof.trim()," in pick)
    reset = src[src.find("function next() {"):]
    # Ревьюер и проверяющий 23.12.2026: возврат матери затирал поправленное
    # руками; стёртый отец, набранный с фамилией, получал жену тёзки.
    check("вернувшаяся мать не затирает поправленное руками",
          "auto.kept = latestMother.current;" in rule and "m.rank === left.rank" in rule and "rank: auto.rank" not in rule)
    check("стёртый и набранный заново отец с фамилией — другой человек",
          "if (!now) auto.erased = true;" in rule and "!auto.erased ||" in rule)
    check("очистка формы забывает подставленную мать", "autoMother.current = null;" in reset[:reset.find("setMother(")])


def incident_20261222_poisk_iz_spiska():
    """Олег 22.12.2026 (п. 211): Ctrl+F в ФИО «Списка» открывал пустой
    «Поиск» — у списка нет блока персоны с полем «ИОФ». Стенд s172."""
    app = strip_comments(read("src/App.tsx"))
    check("из списка в «Поиск» идёт ФИО именем вперёд",
          "fioToIof(input('[data-list-value=\"fio\"]'))" in app and 'closest<HTMLElement>("[data-list-form]")' in app)


def incident_20261218_maska_v_spiske():
    """Роман, ответы 18.12.2026 (п. 195): «Аверин ***» в ФИО списка —
    «В подсказке нет ничего!», хотя Аверины в списке есть: маска искала
    только людей метрики. Теперь — и строки списков (`list_people_by`)."""
    main_rs = read("src-tauri/src/main.rs")
    check("маска ФИО — и строки списков",
          "if surname_first {" in main_rs
          and "list_people_by(conn, &prefix, mask.as_ref())" in main_rs)
    rec = read("src-tauri/core/src/records.rs")
    check("маска к строке — как person_suggest_mask (и после отчества)",
          'like_match(first, name) && (like_match(tail, rest) || like_match(tail, &format!("% {rest}")))' in rec)
    check("тест крейта", 'assert_eq!(masked("Лапин ***"), 2, "и после «***» на месте отчества");' in read("src-tauri/core/src/lists.rs"))


def incident_20261217_kursor_v_np():
    """Олег, ответы 17.12.2026 (п. 179): Ctrl+N в пустой форме «Списка»
    ставил курсор в «НП», а с набранным — оставлял где был; нужно — в ФИО.
    Форма объявляет поле начала (`data-start-at`), Ctrl+N ставит туда."""
    ne = strip_comments(read("src/newentry.ts"))
    check("Ctrl+N — в поле начала формы", "root.dataset.startAt ? root.querySelector<HTMLElement>(root.dataset.startAt)" in ne
          and "if (root.dataset.startAt || !root.contains(document.activeElement)) firstField(root);" in ne)
    check("у «Списка» начало — первая колонка", "data-start-at={START_AT}" in strip_comments(read("src/lists.tsx")))


def incident_20261217_spisok_po_knige():
    """Роман, ответы 17.12.2026 (пп. 174, 173): «по книге» в «Набрано»
    списка «показывает ровно как «По вводу»» — внутри страницы шёл порядок
    ввода; строки не окрашены по полу, как в метрических книгах. Теперь
    внутри страницы — номер строки (Rust и окно), строки — цветом пола."""
    lists_rs = read("src-tauri/core/src/lists.rs")
    check("по книге: страница, номер, ввод (Rust)",
          "(crate::book_order::page_key(r.page.as_deref()), r.no.is_none(), r.no, r.id)" in lists_rs
          and "на странице 5 № 1 раньше № 3" in lists_rs)
    lists = strip_comments(read("src/lists.tsx"))
    check("по книге: номер внутри страницы (окно)", "comparePages(a.page, b.page) || noKey(a) - noKey(b) || a.id - b.id" in lists)
    check("строки «Набрано» списка — цветом пола", "rowSexClass(NO_COUNT, r.gender)" in lists)


def incident_20261217_knopki_raznoj_vysoty():
    """Нинель, ответы 17.12.2026 (п. 181): в окне «Приходы» «Открыть» ниже
    соседней «Сохранить копию…» в две строки — «высота хромает»."""
    css = read("src/styles.css")
    check("кнопки панели прихода — одной высоты", ".parishactions.parishbuttons { align-items: stretch; }" in css)


def incident_20261217_if_otchestvo():
    """Евгения, чат 16.12.2026 (Бэклог р. 3 п. 171): «программа же предлагает
    отчество даже при нажатом чекбоксе "ИФ"» — вид подсказки шёл по номеру
    слова, Enter брал отчество вместо фамилии. При «ИФ» второе слово —
    подсказка фамилий."""
    iof = strip_comments(read("src/IofField.tsx"))
    check("«ИФ»: второе слово подсказывается фамилией",
          "const ifSurname = !surnameFirst && !!nameSurname && wordIndex === 1;" in iof
          and 'const kind = ifSurname ? "surname" : KINDS[' in iof)


def incident_20261217_familiya_v_dvuh_formah():
    """Олег, ответы 17.12.2026 (п. 182): в ФИО списка подсказка фамилии —
    только мужская форма («Аверин»), а пол строки меняется постоянно. Пока
    пол не известен — обе формы."""
    iof = strip_comments(read("src/IofField.tsx"))
    check("ФИО списка: фамилия в мужской и женской форме",
          'kind === "surname" && surnameFirst' in iof
          and "const f = feminineSurname(w.value), m = masculineSurname(w.value);" in iof)
    check("свёрнутый вид не отрезает пару формы",
          'const pair = ordered.find((w) => !top.includes(w) && forms.includes(w.value));' in iof
          and 'if (kind === "surname" && surnameFirst && top.length > 0 && pair) top.push(pair);' in iof
          and iof.count("top.push(") == 1)


def incident_20261217_hover_vyrazhennee():
    """Роман 16.12.2026 (п. 172): подсветка строки под мышью — «надо сделать
    более выраженным». На стенде выбрал вариант 4 — затемнение 30 %."""
    css = read("src/styles.css")
    check("строка под мышью — затемнение 30 %",
          "background-image: linear-gradient(rgba(30, 60, 100, 0.3), rgba(30, 60, 100, 0.3));" in css)


def incident_20261217_god_rozhdeniya_spiska():
    """Роман, ответы 17.12.2026 (п. 175): у человека из списка с возрастом
    52 в 1917 году — «р. 1859–1871», ждал «около 1865». Возраст списка —
    ± 2 года (Rust и шим стенда), проверка — тест крейта."""
    fam = strip_comments(read("src-tauri/core/src/search/family.rs"))
    check("год рождения из списка — ± 2 года", 'Some(a) if a > 10 && narrow && r.role == "list" => (y - a - LIST_SPREAD, y - a + LIST_SPREAD)' in fam
          and "born_years(rows, mine, true)" in fam
          and "const LIST_SPREAD: i64 = 2;" in fam)
    check("закреплено тестом крейта", "assert_eq!(yb.1 - yb.0, 4" in read("src-tauri/core/src/search.rs"))
    check("связи («возможно», тёзки) — прежним разбросом, узкий год только на экране",
          "or_else(|| born_span(rows, &p.rows))" in fam and "family::born_span(&self.rows, &p.rows)" in read("src-tauri/core/src/search.rs"))
    check("списки не сходятся — год не пропадает", "Err(()) => common(&|r| age_years_shown(r, false))," in fam)


def incident_20261217_spisok_i_metrika_odno_dosje():
    """Роман, ответы на сборки 16.12 (п. 20; Бэклог р. 3 п. 186): «если
    понимает что и в списках и в МК один человек, то так и показывала … а не
    возможно». Единственный подходящий из метрики — одно досье; умер до
    списка, двое на одного, нет лет — «возможно» (Олег: в списки попадают и
    умершие). Поведение — тест крейта list_people_in_search."""
    fam = strip_comments(read("src-tauri/core/src/search/family.rs"))
    check("список и метрика: единственный кандидат — одно досье",
          "let [m] = metric[..] else { continue };" in fam
          and "persons[m].possible.iter().filter(|&&x| x >= first_list).count() != 1" in fam
          and "persons[m].died.zip(list_year).is_some_and(|(d, y)| d < y)" in fam
          and "or_else(|| born_stated(rows, &persons[m].rows))" in fam
          and "persons[l].merged_into = Some(m);" in fam)
    test = read("src-tauri/core/src/search.rs")
    check("закреплено тестом крейта", "умерший в 1900 и строка списка 1917 — разные досье" in test
          and "отец и два тёзки списка — три досье" in test
          and "годы отца только по роли — два досье" in test)


def incident_20261217_familiya_muzha_v_poiske():
    """Олег, ответы на сборки 16.12 (п. 34, доп. 3; Бэклог р. 3 п. 180): у
    женщины есть венчание, но все её записи под девичьей — заголовок досье
    одна девичья, поиск по фамилии мужа — «Никого не нашлось»."""
    srch = strip_comments(read("src-tauri/core/src/search.rs"))
    check("фамилия мужа — в заголовке и в словах поиска",
          "fn married_of(rows: &[Row], p: &Person, spouse: &[Option<usize>]) -> Option<String>" in srch
          and "have.extend(married.as_ref());" in srch
          and "Self::woman_name(last, married)" in srch)
    check("закреплено тестом крейта", "fn married_woman_under_maiden_name()" in read("src-tauri/core/src/search.rs"))


def incident_20261217_tezka_venchan():
    """Олег, ответы на сборки 16.12 (п. 28; Бэклог р. 3 п. 185): у старшего
    тёзки дети за полвека, а дети после венчания младшего (на 40 лет моложе)
    — его. Правило п. 105 брало в тёзки только неженатых. Тёзка, венчанный к
    году ребёнка, — тоже «возможно»."""
    srch = strip_comments(read("src-tauri/core/src/search.rs"))
    check("тёзка со своей семьёй — «возможно», если венчан к году ребёнка",
          'p.rows.iter().any(|&i| self.rows[i].role == "groom" && self.rows[i].year.is_some_and(|w| w <= year))' in srch)
    check("закреплено тестом крейта", "fn married_namesake_after_wedding()" in read("src-tauri/core/src/search.rs"))


def incident_20261217_zamki_spiska():
    """Олег, ответы на сборки 16.12 (доп. 2; Бэклог р. 3 п. 183): «у всех
    полей, кроме ФИО, возраста нужен замок»; пол — сам по имени, под замком
    (Роман с Олегом). Закрытое поле не правится, Tab его обходит, значение
    переходит в следующую строку."""
    lists = strip_comments(read("src/lists.tsx"))
    check("замок у колонок, кроме ФИО и возраста; пол закрыт изначально",
          'const NO_LOCK = ["fio", "age"];' in lists
          and '(locks[c.id] ?? c.kind === "sex")' in lists)
    check("закрытое значение переходит в следующую строку (пол — нет)",
          'const carries = (c: Column) => c.repeat || (locked(c) && c.kind !== "sex");' in lists
          and "cols.filter(carries).map((c) => [c.id, carriedValue(c, v, from)])" in lists)
    # Роман 18.12.2026 (п. 194): замок — последнее заполненное значение
    # колонки, и сразу, когда замок закрыли у пустого поля.
    check("замок берёт последнее заполненное значение колонки (п. 194)",
          "if (own.trim() || c.repeat || !carries(c)) return own;" in lists
          and "toggle: () => lockClick(c)" in lists and lists.count("toggleLock(c)") == 1)
    check("закрытое поле — только чтение и вне Tab",
          'readOnly={shut} tabIndex={shut ? -1 : undefined} data-skip={shut ? "" : undefined}' in lists)
    sug = strip_comments(read("src/Suggest.tsx"))
    check("закрытое поле с перечнем: выбор не меняет, «▾» скрыта (ревьюер)",
          "if (lock?.on) { closeList(); return; }" in sug and "{browse && !lock?.on && (" in sug)

def incident_20261223_np_v_spiske() -> None:
    """23.12.2026. В списке новый населённый пункт не заводился (Олег, п. 225).

    Поведение — тесты крейта new_places_reach_directory и
    open_adds_list_places_once, вид — стенд s178."""
    lists = strip_comments(read("src/lists.tsx"))
    field = strip_comments(read("src/placefield.tsx"))
    check("все поля-пункты списка — с карточкой: НП и колонки мест",
          lists.count("<PlaceField ") == 2 and 'kind="place"' not in lists
          and 'const PLACE_KINDS = ["residence", "birthplace", "registry"];' in lists)
    check("поле открывает карточку по уходу и по слову «карточка», закрытое замком — нет",
          "onLeave={(v, related, typed) => { if (!lock?.on && !notPlace(v)) void check(v, related, typed); }}" in field
          and 'action={{ label: "карточка", onClick: () => void open() }}' in field and "{card}" in field)
    check("переименованный пункт меняется и в недонабранной строке", "usePlaceRenamed((oldName, newName) => {" in lists)
    rust = read("src-tauri/core/src/lists.rs")
    body = rust[rust.find("pub fn row_save("):].split("\n}\n")[0]
    check("сохранение строки кладёт пункты в справочник, и карточка не обязательна",
          body.count("known_place(conn, ") == 2)
    # Агенты 24.12.2026: карточка вставала над следующей записью и писала
    # в неё пункт прошлого человека — во всех формах.
    for name in ("BirthForm", "MarriageForm", "DeathForm", "lists"):
        form = strip_comments(read(f"src/{name}.tsx"))
        body = form[form.rfind("async function save"):]
        i = body.find("if (await placeCardFirst()) return;")
        check(f"{name}: сохранение из поля с новым пунктом сначала ждёт карточку", 0 <= i < 120)
    check("пока ждём проверку пункта, повторное Ctrl+Enter не сохраняет",
          "if (waiting) return true;" in field and "return await checking;" in field)
    check("«там же», прочерк и адрес карточку не открывают и пунктом не становятся",
          "&& !notPlace(v)" in field and rust.count("place_add(conn, n") == 2)
    check("Ctrl+Enter в карточке не выбирает похожий пункт за человека",
          "if (!e.ctrlKey && !e.metaKey) onPick(similar[active].value);" in read("src/PlaceCard.tsx"))
    check("два Ctrl+Enter без паузы — одна строка списка", "if (busy || saving.current) return;" in lists)
    check("пункты прежних строк добавляются один раз",
          "crate::lists::places_to_directory(&conn)" in read("src-tauri/core/src/parish.rs")
          and "setting_set(&conn, crate::lists::PLACES_DONE, \"1\")" in read("src-tauri/core/src/parish.rs"))


def incident_20261224_zhena_dvazhdy() -> None:
    """24.12.2026. Подсказка отца показывала одного человека дважды: жена из
    венчания под девичьей фамилией и она же из рождений под мужниной (п. 224).

    Поведение — тест крейта wives_of_collapses_spellings и стенд s97."""
    rust = read("src-tauri/core/src/records.rs")
    body = rust[rust.find("pub fn wives_of("):].split("\n}\n")[0]
    check("девичья и мужнина фамилия — одна жена, две девичьи — разные",
          "crate::wife_surnames::feminine(&s)" in body and "if married.contains(&surname) && others.len() == 1 {" in body)
    check("сведение — до предела в три жены",
          0 < body.find("married.contains(") < body.find(".take(WIVES_SHOWN)"))
    check("случай в тесте крейта", "девичья и мужнина — одна жена, с фамилией мужа" in rust)


def incident_20261216_ramka_stroki() -> None:
    """16.12.2026. Рамка строки на скане (Олег); с 25.12.2026 держится за лист.

    Лист сдвигает только новая запись; клавиши — только при включённой рамке;
    место строки пишется своему делу и память «Поиска» не сбрасывает.
    Счёт — scripts/test_scanrow.mjs, вид — стенды s176, s177."""
    for section, f in enumerate(("BirthForm", "MarriageForm", "DeathForm"), 1):
        t = strip_comments(read(f"src/{f}.tsx"))
        check(f"{f}: строку сдвигает только сохранённая новая запись",
              t.count("rowSaved(") == 1 and f"onSaved(done.case_id);\n      if (editingId === null) scanCtx.rowSaved({section});" in t)
    lists = strip_comments(read("src/lists.tsx"))
    check("список: строку сдвигает только сохранённая новая строка",
          lists.count("rowSaved(") == 1 and 'await invoke<number>("list_row_save", { row });\n      if (editing === null) scan.rowSaved(4);' in lists)
    scan = strip_comments(read("src/scan.tsx"))
    check("Ctrl+стрелки — полю, пока рамки нет (и в окне скана)",
          "const line = rowShownRef.current ? rowStep(e) : 0;" in scan and "if (line !== 0 && rowShown.current && liveRow.ready?.())" in scan
          and "if (line !== 0 && (remote || liveRow.ready?.()))" in scan
          and "rowShownRef.current = scan.row.on && !scan.row.hidden;" in scan)
    check("рамка изначально выключена, настройка — общая",
          "const [rowOn, setRowOnState] = useState(false);" in scan and '"ui_scan_row"' in read("src-tauri/core/src/parish.rs"))
    check("место строки — делу, чья рамка прочитана, а не вкладке, на которую перешли",
          "if (!rowSlot.current) return;" in scan and "rowSlot.current = null;" in scan
          and "if (!rowSlot.current || (loading.current && loadingSeq.current === loadSeq.current)) return;" in scan)
    check("после чужого листа рамка появляется вместе с просьбой вернуть строку",
          "hidden: rowHidden || !rowReady," in scan and "setRowReady(!rowHidden);" in scan)
    check("сдвиги, накопленные без рамки, — своему делу и разделу",
          "rowOwed.current.set(key, (rowOwed.current.get(key) ?? 0) + 1)" in scan and "owed.current++" not in read("src/RowFrame.tsx"))
    check("вернулись на рабочий лист — та же строка, а не первая запись",
          "return sheets.get(file) ?? (first ?" in read("src/scanrow.ts") and "placeFor(name, rowPlace.current, rowSheets.current" in scan)
    check("с чужого листа перелистнули на рабочий — накопленные сдвиги не пропали",
          "if (was && was.file !== name) {" in scan and "if (rowHiddenRef.current) return;" in scan
          and "[rowHidden, detached, on, file, state, restoreRow]" in scan)
    check("блок сменил размер — масштаб и строка прежние: просмотр по ссылке «скан» лист не увеличивает",
          'v.addHandler("resize", resized);' in read("src/RowFrame.tsx"))
    check("лист не уезжает из блока: удержание Ctrl+↓ останавливает последняя строка",
          "Math.min(Math.max((mid - span.top) / span.height + by, 0), 1)" in read("src/RowFrame.tsx"))
    check("строка списка без скана на правке рамку тоже прячет",
          "scan.peek(r.scan_file ?? null, null, arch);" in lists)
    rust = read("src-tauri/src/main.rs")
    body = rust[rust.find("fn scan_row_remember("):]
    check("запись места строки память «Поиска» не сбрасывает",
          "keep_search_fresh(" in body[:body.find("\n}\n")] and "            scan_row_remember,\n" in rust)


def incident_20261225_fokusirovanie() -> None:
    """25.12.2026. Ответы на сборку 24.12: вернулись на прежний лист — в рамке не
    та строка (Роман, п. 233): места листов помнил блок скана, а он при скрытии
    скана, отдельном окне и перезапуске создаётся заново. Рамка сбивалась
    масштабом и сдвигом скана (Роман, Нинель, п. 235). Порядок блоков «Смертей»
    (Роман, п. 234). Вид — стенды s183, s184."""
    frame, scan = strip_comments(read("src/RowFrame.tsx")), strip_comments(read("src/scan.tsx"))
    check("строки листов — в настройке дела и раздела, а не в блоке скана (п. 233)",
          "sheets: [...rowSheets.current.values()]" in scan and "rowSheets.current = new Map(got.sheets" in scan
          and "useRef(new Map" not in frame)
    check("рамка держится за точку листа: место на экране считается по ней при каждом движении (п. 235)",
          "pixelFromPoint(new o.Point(a.x, a.y), current)" in frame and '["animation", "animation-finish", "rotate", "open"]' in frame)
    check("мышь внутри рамки берётся у просмотрщика: колесо и щипок остаются ему",
          'v.addHandler("canvas-drag", drag' in frame and "e.preventDefaultAction = true;" in frame
          and '"canvas-scroll"' not in frame and '"canvas-pinch"' not in frame)
    check("новый лист с рамкой на том же месте экрана — рамка показывается", "was.of === of" in frame and "box.of !== of" in frame)
    # Ревьюер: перелистнули вперёд и сразу назад — листа в просмотрщике нет, а
    # сохранение падало после записи («Не удалось сохранить» → дубль) или гасило
    # окно. Живьём — стенд s185 (лист открывается 1,5 с).
    check("листа в просмотрщике нет — рамка не стоит: сдвиг ждёт, пока он откроется",
          "&& !!v.world.getItemAt(0);" in frame and 'v.addHandler("open", arrived);' in frame and "loaded, opened, row.slot" in frame)
    death = read("src/DeathForm.tsx")
    order = [death.find(x) for x in ("{confFolded && (", "<ConfessorBlock ", "{burialFolded && (", "data-burial-place>", "{witFolded && (", "data-death-witnesses>")]
    check("«Смерти»: кто исповедовал — где погребён — свидетели (п. 234)", -1 not in order and order == sorted(order), str(order))


def incident_20261228_otvety() -> None:
    """28.12.2026. Ответы на 1.1 и сборку 25.12 (спека 2026-12-28-otvety-testirovshchikov):
    сжатый PDF не показывался, папку сканов после переименования было не выбрать,
    рамка на прежнем листе вставала под последней записью. Вид — стенд s187."""
    pdf = read("src-tauri/core/src/pdf.rs")
    check("PDF: пустые слои не в счёт, слой с написанным — прежний отказ (п. 242)",
          "let images = self.painted(images)?;" in pdf and "fn blank_layers_of_compressed_pdf()" in pdf)
    main = strip_comments(read("src-tauri/src/main.rs"))
    check("сканов нет ни в прежней папке, ни в новой — вопрос, а не отказ; путь записей цел (п. 243)",
          "cases::dir_change(b, &dir, &files)" in main and "} else if lost {" in main
          and "fn lost_scan_dir()" in read("src-tauri/core/src/cases.rs"))
    frame, scan = strip_comments(read("src/RowFrame.tsx")), strip_comments(read("src/scan.tsx"))
    check("сохранили на новом листе — на прежних в рамке последняя запись (п. 244)",
          "closeSheets(rowSheets.current, before.file)" in scan and "lastRow.current = spot;" in frame)
    check("папку перетащили на окно — тот же вопрос, что у кнопки", scan.count("if (s.confirm) {") == 1 and scan.count("force: true") == 2)
    check("рамку переставили мышью или клавишей — это уже новая строка; высота и наклон — нет (п. 244)",
          frame.count("moved();") == 2 and "touched.current = true;\n        now.current.onFrame(next);" in frame)
    check("вернулись на законченный лист и набрали дальше — рамка не отстаёт на строку",
          "if (ended.current) moveRow(" in frame and "ended.current = !!place?.ended;" in frame)
    check("ручки наклона не у края: там полоса прокрутки окна на Mac (п. 247)",
          "const GRIP_IN = 18;" in frame and "grip(GRIP_IN, p.left)" in frame and "grip(w - 9 - GRIP_IN, p.right)" in frame)
    check("мать по отцу в новой записи — «законная жена его», а не звание из памяти (п. 249)",
          "rank: editingId === null ? (chosen ? MOTHER_RANK : m.rank || MOTHER_RANK) : wife.rank ?? m.rank" in read("src/BirthForm.tsx"))
    names = read("src/NameResolve.tsx")
    check("«Ни к какому» — кнопка в ряду, без похожих — главная (п. 251)",
          names.find('className="modalbar" data-keep-relate') < names.find("data-keep-relate-none")
          and 'className={shown.length ? "toggle" : "primary"} data-keep-relate-none' in names)


def incident_20261224_slijanie_spiskov():
    """Слияние приходов вместе со списками (спека 2026-12-24-sliyanie-spiskov)
    и мелочи того же спринта: пп. 222, 223, 226, 229."""
    lists = read("src-tauri/core/src/merge_lists.rs")
    merge = read("src-tauri/core/src/merge.rs")
    sql = read("db/statements.sql")
    check("строки списков помощника сливаются, а не остаются в файле с предупреждением",
          "merge_lists::merge(" in merge and "строки списков не попадут" not in merge)
    check("правка строки списка — на сверку, как у метрических записей; «Взять» и «по полям» знают строку списка",
          "merge_list_review_add" in lists and merge.count("list_origin(") >= 3)
    check("удалили строку — память слияния снята, строка сверки сделана",
          all(b in read("src-tauri/core/src/lists.rs") for b in ("list_row_delete_origin", "list_row_delete_review")))
    view = read("src/MergeView.tsx")
    check("окно слияния показывает списки, а без списков говорит прежними словами",
          "data-merge-lists" in view and "seen.lists.length > 0" in view and '"Записей в файле помощника"' in view)
    form = read("src/lists.tsx")
    check("строка, открытая со сверки, возвращает на сверку",
          "editEnded(editing, true);" in form and "notFromReview(); openLatest.current(r);" in form
          and '"Смерти", "Список"][section]' in read("src/CaseHeader.tsx"))
    for name in ("BirthForm", "MarriageForm", "DeathForm"):
        check(f"{name}: второе Ctrl+Enter, пока первое сохраняет, запись не удваивает (п. 223)",
              "if (saving.current) return;\n    saving.current = true;" in read(f"src/{name}.tsx"))
    blocks = {b.split("\n", 1)[0].strip(): b for b in sql.split("-- @")[1:]}
    check("число записей у пункта — вместе со строками списков (п. 226)",
          all("FROM list_row l" in blocks[b] and "'birthplace', 'registry'" in blocks[b]
              for b in ("place_directory", "place_merge_uses")))
    check("рамка строки: сдвиги ждут свой лист и открывающийся лист (п. 222)",
          "rowLeft.current.set(" in read("src/scan.tsx") and "postpone(1, 0)" in read("src/RowFrame.tsx")
          and "postpone(0, by)" in read("src/RowFrame.tsx"))
    # Находки проверяющего и ревьюера 24.12.2026.
    check("«Вернуть» узнаёт дело не по одному номеру, ключи — от колонок помощника",
          "statement(\"list_case_made\")" in lists and "line.cols = home.columns;" in lists
          and all(f"fn {t}()" in lists for t in ("restored_to_own_list", "columns_changed_meanwhile", "same_kind_columns",
                                                     "restored_with_twin_lists")))
    check("«Открыть строку» читает строку из базы: прежняя отменяла бы взятую правку",
          'invoke<Row[]>("list_rows", { arch })' in form.split("if (!openRow ||", 1)[-1][:500])
    check("возврат на сверку различает запись и строку списка с одним номером",
          "waiting.row !== row" in read("src/reviewback.ts") and "editEnded(editing, true)" in form)
    check("битый JSON одной строки справочник пунктов не закрывает", sql.count("json_valid(l.vals)") == 2)
    check("подсказка отца: отличие в имени жены выделено (п. 229)", "data-wife-diff" in read("src/IofField.tsx"))


def incident_20261225_umershij_v_podskazke():
    """25.12.2026 — прежний псаломщик и его тёзка в подсказке выше нынешнего (Роман, п. 238)"""
    # Частота причта прибавлялась каждому пункту ИОФ; «†» не ставилась: запись
    # восприемника 66 лет отрезана пределом роли 60 и считалась живым тёзкой.
    # Сами правила — db/test_suggest.py (6б) и тест крейта рядом с died_of.
    sql = (REPO / "db" / "statements.sql").read_text(encoding="utf-8")
    one = "own + CASE WHEN row_number() OVER (PARTITION BY iof ORDER BY own DESC, place) = 1 THEN extra ELSE 0 END AS uses"
    for b in ("person_suggest", "person_suggest_fio", "person_suggest_mask", "person_suggest_infant"):
        body = sql.split(f"-- @{b}\n", 1)[1].split("\n-- @", 1)[0]
        check(f"{b}: частота строки без НП — одному пункту", body.count(one) == 1)
        check(f"{b}: причт — не в счёт", body.count("max(p.uses - coalesce(c.uses, 0), 0)") == 2
              and "LEFT JOIN clergy_index c ON p.place = '' AND c.iof = p.iof AND c.rank = p.rank" in body)
    core = REPO / "src-tauri" / "core" / "src"
    search = (core / "search.rs").read_text(encoding="utf-8")
    check("«†»: часть умершего, отрезанная пределом роли, — не живой тёзка",
          "persons[n].died.or(persons[n].old_part)?" in search
          and "fn old_part_of(" in (core / "search" / "family.rs").read_text(encoding="utf-8"))


def incident_20261225_otchestvo_kak_v_knige():
    """25.12.2026 — «Стафеев», оставленный «как в книге», не стал «Стафеевичем» (Роман, п. 241)"""
    # Правило окончаний — тест крейта patronymic_modern_by_ending, разбор —
    # kept_as_in_book. Здесь — что оба места разбора зовут правило.
    rec = (REPO / "src-tauri" / "core" / "src" / "records.rs").read_text(encoding="utf-8")
    parse = rec.split("pub fn parse_iof_with(", 1)[1].split("\npub struct Case", 1)[0]
    check("оба незнакомых отчества осовремениваются по окончанию",
          parse.count("Some(unknown_patr_modern(conn, first_rest)?)") == 2)
    check("второе имя перед фамилией («Анна Екатерина Шмидт») — не отчество на «‑инична»",
          "Ok(if second_name { word" in rec.split("fn unknown_patr_modern(", 1)[1].split("\n}", 1)[0])
    search = (REPO / "src-tauri" / "core" / "src" / "search.rs").read_text(encoding="utf-8")
    check("«Поиск»: прежний «Стафеев» и новый «Стафеевич» — один ключ",
          "crate::records::patr_modern_by_ending(&patr)" in search
          and "let p = &crate::records::patr_modern_by_ending(p);" in
          (REPO / "src-tauri" / "core" / "src" / "search" / "family.rs").read_text(encoding="utf-8"))


def incident_20261228_ioann_i_ivan() -> None:
    """28.12.2026: «Поиск» и «Смерти» не находили человека по другому написанию

    Олег, версия 1.2: «если у персоны только рождение, других событий нет, то
    ее по поиску находит только когда отчество задано в современном виде»;
    «Если в рождениях был Иоанн, а после в смертях Иван, то не предлагает
    выбрать готовую запись и приходится вводить отца самому».
    Защита: тесты крейта `child_by_old_patronymic` и
    `name_variants_for_infant`, запрос — `db/test_entry.py`, стенд s189.
    """
    core = read("src-tauri/core/src/search.rs")
    check("старое отчество ребёнка — в словах «Поиска» (тест крейта)",
          "fn child_by_old_patronymic()" in core and "r.old_patr_fits(w)" in core)
    check("…только в запросе из двух слов: «Иванова» не поднимает дочерей Иванов",
          "(words.len() > 1 && mine.iter().any(|r| r.old_patr_fits(w)))" in core)
    check("другие написания имени — тест крейта", "fn name_variants_for_infant()" in core)
    main = read("src-tauri/src/main.rs")
    i = main.find("fn suggest_infant(")
    check("подсказка умершего спрашивает и другие написания имени",
          i >= 0 and "search::name_variants(" in main[i:i + 4000] and '":names": names' in main[i:i + 4000])
    iof = read("src/IofField.tsx")
    check("в поле остаётся набранное имя, строка заранее не выбрана",
          "hint.infant?.other_name && typedName" in iof and "deadFirst || otherFirst" in iof)


def incident_20261229_rebenok_bez_otca() -> None:
    """29.12.2026 (Олег, п. 269). «Смерти»: выбрали ребёнка без отца — вставлялось
    имя с фамилией матери, и окно сверки спрашивало фамилию как отчество.
    Правило — test_names.mjs, вид — стенд s193."""
    field = strip_comments(read("src/IofField.tsx"))
    check("выбор ребёнка идёт через pickedChild", "pickedChild(whole, hint.infant, motherInForm" in field and "name_surname: child.name_surname" in field)
    check("Rust отдаёт окну фамилию родителя и отметку", "name_surname: r.get(11)?" in read("src-tauri/src/main.rs")
          and "k.name_surname" in read("db/statements.sql"))
    check("«ИФ» матери доходит до родственника: иначе её фамилия — отчество, а ребёнок без фамилии (ревьюер)",
          "nameSurname: !!k.parent_name_surname" in strip_comments(read("src/DeathForm.tsx")))


def incident_20261229_prezhnij_chelovek() -> None:
    """29.12.2026 (Олег, п. 271). «Смерти»: после «Сохранить и следующая» в новой
    записи остался отец прошлой — ответ разбора имени пришёл между очисткой формы и
    перерисовкой. 14.12 так было у матери, а защиту получили только мать и умерший.
    Теперь она в самом блоке персоны, у всех сразу. Поймано стендом s194."""
    block = strip_comments(read("src/PersonBlock.tsx"))
    check("блок персоны не отдаёт форме человека прежнего захода",
          re.search(r"function push\(next: Person\) \{\s*if \(isLate\(turn\)\) return;", block) is not None
          and block.count("onChangeRef.current(") == 1 and "const turn = useContext(FormTurn);" in block)
    field = strip_comments(read("src/IofField.tsx"))
    check("поле ИОФ отбрасывает ответ разбора прежнего захода",
          "if (isLate(turnRef.current) || valueRef.current !== value) return;" in field and "turnRef.current = turn;" in field)
    for form in ("BirthForm", "MarriageForm", "DeathForm"):
        src = strip_comments(read(f"src/{form}.tsx"))
        body = src[src.index("  function next() {"):]
        check(f"{form}: очистка и открытие записи начинают новый заход, до перевода курсора",
              0 < body.find("nextTurn();") < body.find(".focus()") and src.count("nextTurn();") == 2
              and re.search(r'"entry_load", \{ id \}\);\s*nextTurn\(\);', src) is not None)
        check(f"{form}: все блоки людей — под заходом формы",
              0 < src.index("<FormTurn.Provider value={turn}>") < src.index("<PersonBlock")
              and src.rindex("<PersonBlock") < src.index("</FormTurn.Provider>"))


def incident_20261229_schyot_s_serediny() -> None:
    """29.12.2026 (пп. 267, 270). Раздельную книгу начали набирать с середины года —
    счёт принимался за сквозной, и девочке предлагался номер из ряда мальчиков.
    Фамилия с девичьей в скобках без отчества не получала «ИФ»."""
    check("сквозной счёт — по тому, чей ряд идёт подряд", "return joined > apart" in strip_comments(read("src/count.ts")))
    check("… случаи — в test_count.mjs", "(п. 267" in read("scripts/test_count.mjs"))
    sql = read("db/statements.sql")
    check("«ИФ» в запросах не считает девичью в скобках вторым словом",
          re.search(r"instr\(trim\(\w\.surname\), ' '\) = 0", sql) is None and sql.count(".surname || '(', '(') - 1)), ' ') = 0") == 3)


def incident_20261229_novaya_versiya() -> None:
    """29.12.2026 (Александр). Сообщение о новой версии: наружу — один адрес и
    только номер; ссылку собирает Rust. Правила — test_page.mjs и `release_url`."""
    conf = read("src-tauri/tauri.conf.json")
    connect = re.search(r"connect-src ([^;]*);", conf)
    check("окну открыт наружу один адрес — api.github.com",
          connect is not None and re.findall(r"https://\S+", connect.group(1)) == ["https://api.github.com"])
    used = [p.name for p in (REPO / "src").rglob("*.ts*") if re.search(r"\bfetch\(", strip_comments(p.read_text(encoding="utf-8")))]
    check("в сеть ходит только строка о новой версии", used == ["NewVersionLine.tsx"], ", ".join(used))
    check("запрос — без данных прихода", "fetch(LATEST_URL, { signal: stop.signal, credentials: \"omit\"" in read("src/NewVersionLine.tsx"))


def incident_20261230_ochistka_i_skorost() -> None:
    """30.12.2026 (Олег, пп. 278, 279). «Очистить и открыть» в «Поиске» стирало у списка
    и повторяемые поля, и поля под замком. Набор на старом компьютере отставал тем
    больше, чем больше набрано: «Набрано» рисовалось заново на каждую букву.
    Вид — стенд s197, замер — skorost_spiska.mjs."""
    check("«Очистить и открыть» чистит как «следующая», смена прихода — всё",
          "clearDirtyForms(true)" in strip_comments(read("src/OpenRefused.tsx"))
          and "clearers.get(form)?.(next);" in read("src/dirty.ts")
          and "clearDirtyForms();" in strip_comments(read("src/ParishDialog.tsx")))
    for name, deps in (("BirthForm", "[shown, editingId]"), ("MarriageForm", "[shown, editingId]"),
                       ("DeathForm", "[shown, editingId]"), ("lists", "[sorted, cols, editing]")):
        src = strip_comments(read(f"src/{name}.tsx"))
        table = src.split('<table className="facts saved"', 1)[1].split("</table>", 1)[0]
        check(f"{name}: строки «Набрано» не рисуются заново на каждую букву",
              "{savedRows}" in table and ".map(" not in table and f")), {deps});" in src
              and "openLatest.current(" in src)
    check("«Набрано» — отдельно от формы и для браузера",
          ".facts.saved { contain: layout paint style; }" in read("src/styles.css"))


def incident_20261230_zvaniya_po_prihodu() -> None:
    """30.12.2026 (Надежда, пп. 275, 274, 273, 240). «У меня в селе у всех написано
    Крестьянин», а выбранному жениху всегда ставился «крестьянский сын». Люди старых
    книг стояли в подсказке выше людей набираемых лет. Правила — тесты
    `role_rank_by_parish`, `people_by_near_years`, `clergy_goes_with_its_share`."""
    form = strip_comments(read("src/MarriageForm.tsx"))
    check("звание выбранного жениха и невесты — сначала по обычаю прихода",
          'hint.role_rank ?? rankForRole(hint.rank, "groom")' in form and "rank: hint.role_rank ?? hint.rank" in form)
    check("отец жениха или невесты — не «крестьянский сын»",
          re.search(r'=== "отец"\s*\? rankForRole\(hint\.rank, "father"\)', form) is not None)
    block, field = strip_comments(read("src/PersonBlock.tsx")), strip_comments(read("src/IofField.tsx"))
    check("звание выбранного уходит, только когда ИОФ стёр человек",
          'set({ iof, parsed, ...(!iof.trim() && isNewEntry && rankPicked.current ? { rank: "" } : {})' in block
          and "useEffect(() => { if (!hasIof) rankPicked.current = false; }, [hasIof]);" in block)
    check("причт: набранное руками звание выбор человека не помечает", "isNewEntry && !!onPickPerson && !hint.from_wife" in block)
    check("подсказка знает год формы и роль", "year: formYear, role: rankRole ?? null" in field)
    main = read("src-tauri/src/main.rs")
    check("память лет сбрасывается вместе с приходом",
          "*app.near.lock()" in main.split("fn drop_search", 1)[1].split("\n}", 1)[0])
    core = read("src-tauri/core/src/records.rs")
    check("тесты правил на месте", all(f"fn {t}()" in core for t in ("role_rank_by_parish", "people_by_near_years"))
          and "fn clergy_goes_with_its_share()" in read("src-tauri/core/src/cleanup.rs"))


def incident_20261229_schyot_i_kopiya() -> None:
    """29.12.2026. Пропущенный номер искали руками (Данила, п. 258); копию
    прихода забывали сделать и забывали, где она (Алекс, Александр, п. 261).
    Правила — test_count.mjs и core/src/autocopy.rs, вид — стенд s192."""
    for form in ("BirthForm", "MarriageForm", "DeathForm"):
        check(f"{form}: «Набрано» говорит, что счёт не сходится", "<CountGaps saved={saved}" in strip_comments(read(f"src/{form}.tsx")))
    main = strip_comments(read("src-tauri/src/main.rs"))
    leave = main[main.index("tauri::RunEvent::Exit =>"):][:1500]
    check("копия при закрытии — после закрытия базы прихода и не дольше полуминуты",
          0 < leave.find("close_cleanly(") < leave.find("auto_copy_on_exit(") and "recv_timeout(" in main)
    check("строка о копии на «Делах» видна всегда", "<CopyLine />" in strip_comments(read("src/CaseHeader.tsx")))
    core = strip_comments(read("src-tauri/core/src/autocopy.rs"))
    check("чужие файлы в папке копий не заменяются и не удаляются",
          "target(to, &parish::export_default_name(dir, id, &date), &st.files)" in core and core.split("mod tests")[0].count("remove_file(") == 2
          and "remove_file(st.files.remove(0))" in core and "if st.who == who { st }" in core)
    e2e = read("scripts/e2e/windows.py")
    check("закрытие программы проверяется в том запуске, где выбрали папку (ревьюер 29.12.2026)",
          e2e.count("copy_on_exit(app)") == 2 and e2e.index("resumed(driver, wait)\n            except") < e2e.rindex("copy_on_exit(app)"))


def incident_20261229_soobshcheniya() -> None:
    """29.12.2026. Сообщения пользователей (спека 2026-12-29-ispravleniya): папку
    дела было не сменить, если ошиблись (Алекс, п. 260); год рождения взрослого
    не записать, а записанный терялся при правке (Алексей, п. 262); невеста
    получала фамилию мужа (Данила, п. 259). Вид — стенд s191."""
    main = strip_comments(read("src-tauri/src/main.rs"))
    body = main[main.index("fn scan_set_dir("):main.index("fn scan_inherit(")]
    check("в новой папке нет ни одного скана — вопрос, а не отказ (п. 260)",
          "Папка не изменена" not in body and body.count("confirm: Some(") == 1)
    check("файлы с теми же именами в другой папке — записи к ним только с согласия (ревьюер 29.12.2026)",
          "Some(if rebind.is_some() {" in body and "moved = moved.or(rebind);" in body
          and "if dir_move(old, new).is_some() { return None }" in read("src-tauri/core/src/cases.rs"))
    check("вернули прежнюю папку — путь листа, верный и без приписки, не меняется (ревьюер 29.12.2026)",
          "map(|b| (b, dir.as_str()))" in body and all(":stay" in read("db/statements.sql").split(f"-- @{b}\n", 1)[1].split("-- @", 1)[0]
                  for b in ("arch_scan_add", "list_scan_add")))
    for form in ("BirthForm", "DeathForm"):
        src = strip_comments(read(f"src/{form}.tsx"))
        check(f"{form}: свой год события открывается, сохраняется и не заменяется годом книги (п. 262)",
              "setOwnYear(ownYearOf(e));" in src and "NextYear, ownYear)," in src
              and "ownYearWrong(ownYear, year)" in src and "<OwnYearField label=" in src and "<OwnYearLink value=" in src)
        check(f"{form}: свой год в следующую запись не переходит", src.count("setOwnYear(undefined);") == 2
              and "setOwnYear(undefined);" in src.split("function startFresh(", 1)[1][:900])
    check("невеста, известная женой, — без фамилии мужа, звания и НП; запись на правке не меняется (п. 259)",
          "brideOnly ? brideFromWife(hint) : null" in read("src/IofField.tsx")
          and 'place: "", rank: "", name_surname: false, from_wife: true' in read("src/IofField.tsx")
          and "brideOnly={editingId === null}" in read("src/MarriageForm.tsx"))


ИНЦИДЕНТЫ = [
    incident_20261229_soobshcheniya,
    incident_20261225_otchestvo_kak_v_knige,
    incident_20261224_slijanie_spiskov,
    incident_20261223_vashe_slovo,
    incident_20261221_otchestvo_v_familiyu,
    incident_20261221_sverka_ne_snimaet,
    incident_20261221_if_vsegda,
    incident_20261221_primechanie_propadaet,
    incident_20261221_flazhok_primechaniya,
    incident_20261222_nesohranennoe_zalipaet,
    incident_20261222_otkryt_to_zhe_delo,
    incident_20261223_pravki_pered_1_1,
    incident_20261222_mat_ot_prezhnego_otca,
    incident_20261222_poisk_iz_spiska,
    incident_20261221_fon_zamka,
    incident_20261218_kursor_na_spiske,
    incident_20261218_maska_v_spiske,
    incident_20261217_tezka_venchan,
    incident_20261217_zamki_spiska,
    incident_20261217_spisok_i_metrika_odno_dosje,
    incident_20261217_familiya_muzha_v_poiske,
    incident_20261217_if_otchestvo,
    incident_20261217_familiya_v_dvuh_formah,
    incident_20261217_god_rozhdeniya_spiska,
    incident_20261217_hover_vyrazhennee,
    incident_20261217_enter_v_voprose,
    incident_20261217_polosa_posle_otmeny,
    incident_20261217_okno_papki_samo,
    incident_20261217_stranica_ot_ruchnoj,
    incident_20261217_kursor_v_np,
    incident_20261217_spisok_po_knige,
    incident_20261217_knopki_raznoj_vysoty,
    incident_20261215_rebyonok_u_pozdnej_zheny,
    incident_20261215_napisanie_so_strochnoj,
    incident_20261215_umershij_skleen_s_zhivym,
    incident_20261216_papka_otkaz_pod_oknom,
    incident_20261216_stroka_spiska_vtoroj_raz,
    incident_20261216_razvernut_za_kraem,
    incident_20261216_net_v_voprose_papki,
    incident_20261216_zvezdochki_v_spiske,
    incident_20261216_muzhskie_imena_materi,
    incident_20261216_anna_ne_skleilas,
    incident_20261216_galoftifonova_ne_vidit,
    incident_20261216_knopki_prihodov_plyashut,
    incident_20261216_okna_shire_paneli,
    incident_20261216_rodstvennik_pustogo_vospriemnika,
    incident_20261215_vospriemnik1_svernut,
    incident_20261215_poisk_bez_sinonimov,
    incident_20261215_otcu_zhenskoe_imya,
    incident_20261214_spiski_posle_sborki,
    incident_20261214_mat_sidorov_vopros,
    incident_20261214_pol_pod_oknom_sverki,
    incident_20261214_iul_v_okne_sverki,
    incident_20261214_otkryt_v_neaktivnom_okne,
    incident_20261214_mat_god_dela_i_otchestva,
    incident_20261211_arhiv_i_familiya_materi,
    incident_20261211_vopros_na_mac_i_spisok,
    incident_20261210_skany_mac12_i_pdf_mupdf,
    incident_20261207_otvety_na_1_0_8,
    incident_20261204_obshchaya_papka_del,
    incident_20261202_veroispovedanie_ne_zapominaetsya,
    incident_20261203_skany_posle_perehoda,
    incident_20261203_dela_posle_udaleniya,
    incident_20261203_dvoynik_po_shifru,
    incident_20261203_knopka_papki_uzkaya,
    incident_20261130_papka_ushla_k_chuzhomu_godu,
    incident_20261130_delo_zavodilos_molcha,
    incident_20261130_flazhki_ochistki_obrezany,
    incident_20261130_chelovek_iz_np_ne_v_podskazke,
    incident_20261130_maks_v_podskazke,
    incident_20261130_soglasie_familio_pomnitsya,
    incident_20261130_smerti_zvanie_i_familii,
    incident_20261130_nikita_aniita,
    incident_20261130_familiya_poruchitelyu_zhenskaya,
    incident_20261130_mat_ot_prezhnego_otca,
    incident_20261130_zhena_s_devichej_familiej,
    incident_20261130_novoe_delo_na_kazhduyu_zapis,
    incident_20261127_skan_i_stranica,
    incident_20261127_menyu_brauzera,
    incident_20261127_sinonimy_imen,
    incident_20261127_zhena_ne_menyaet_mat,
    incident_20261127_chej_rodstv_nomera,
    incident_20261127_poryadok_v_okne_familio,
    incident_20261126_spravochnik_pereimenovanie,
    incident_20261126_polosa_uezzhaet,
    incident_20261126_kolesom_sdvigaet_stranicu,
    incident_20261126_skan_pod_prokrutkoj,
    incident_20261126_str_za_nomerom_kadra,
    incident_20261126_chej_rodstvennik_chuzhie_roli,
    incident_20261124_god_odnoj_formy,
    incident_20261124_skan_zapisi_drugogo_goda,
    incident_20261124_skan_god_vkladki,
    incident_20261124_skan_po_vkladkam,
    incident_20261124_dve_prokrutki_prihody,
    incident_20261120_sliyanie_skrytye_otlichiya,
    incident_20261120_fod_u_vseh_zapisej_goda,
    incident_20261120_mladenec_bez_familii,
    incident_20261120_otkryt_molcha,
    incident_20261120_familiya_materi_posle_slovarya,
    incident_20261123_prichet_posle_zapuska,
    incident_20261118_otvet_na_1_0,
    incident_20261118_sprint_165_170,
    incident_20261117_sprint_150_164,
    incident_20261113_sprint_139_149,
    incident_20261111_sprint_131_138,
    incident_20261110_sliyanie_prihodov,
    incident_20261106_otvet_romana_na_sborki_03_05_11,
    incident_20261105_familii_zhyon,
    incident_20261104_ochistka_spravochnikov_i_dolg,
    incident_20261103_obedinenie_punktov,
    incident_20261103_otvet_romana_na_sborku_03_11,
    incident_20261103_tiff_i_pdf_i_dolg_e2e,
    incident_20261020_otvet_na_sborku_19_10,
    incident_20261027_ui_scan_detached_ne_obshchaya,
    incident_20261028_mesto_okna_pri_raznom_masshtabe,
    incident_20261028_e2e_peremennaya_perekryla_pomoshchnika,
    incident_20261102_otvet_romana_na_sborku_28_10,
    incident_20261021_podpis_str_v_e2e,
    incident_20261020_mac_povrezhdeno_i_resizeobserver,
    incident_20261019_oshibki_svyazej,
    incident_20261017_semya_celikom_2,
    incident_20261017_semya_celikom_1,
    incident_20261016_oshibki_i_dovodka,
    incident_20261015_pamyat_if_i_dovodka,
    incident_20261014_stranica_i_dovodka,
    incident_20261012_otvet_romana_na_sborku_10_10,
    incident_20261010_skany_ryadom_s_formoj,
    incident_20261010_tehnicheskij_sprint,
    incident_20261009_otvet_na_sborku_08_10,
    incident_20261008_chistaya_postavka,
    incident_20261007_otvet_na_sborku_06_10,
    incident_20261006_otvet_na_sborku_05_10,
    incident_20261006_molcha_i_padenie,
    incident_20261005_imya_ne_ukazano,
    incident_20261005_enter_i_uezd,
    incident_20261003_otvet_na_prihody,
    incident_20261002_odno_delo_na_vse_gody,
    incident_20261001_pustye_mesta,
    incident_20261001_excel_vosstanovlenie,
    incident_20260930_umershij_bez_imeni,
    incident_20260930_python_314,
    incident_20260928_spisok_vslepuyu,
    incident_20260927_molchalivoe_sohranenie,
    incident_20260927_otchyot_27_09,
    incident_20260925_lishnij_parametr,
    incident_20260925_otchestvo_bez_familii,
    incident_20260924_sverka_ne_vezde,
    incident_20260924_pravka_sterla_pometku,
    incident_20260813_baza_ne_doehala,
    incident_20260813_molchalivyj_perehvat,
    incident_20260817_kirillica_i_lower,
    incident_20260824_np_iskalos_ne_tam,
    incident_20260827_spisok_ne_pryatalsya,
    incident_20260827_vypusk_bez_ustanovshchikov,
    incident_20260828_pricht_dopushchenie,
    incident_20260828_pravilo_ispolneno_bukvalno,
    incident_20260913_schyot_v_muzhskuyu_kolonku,
    incident_20260913_ctrl_enter_pri_otkrytom_spiske,
    incident_20260914_arhiv_ne_gruzitsya_na_windows,
    incident_20260915_neskolko_spiskov_razom,
    incident_20260918_razbor_stiraet_poslednyuyu_bukvu,
    incident_20260922_prichjt_bez_imeni,
    incident_20261216_ramka_stroki,
    incident_20261225_fokusirovanie,
    incident_20261228_ioann_i_ivan,
    incident_20261228_otvety,
    incident_20261225_umershij_v_podskazke,
    incident_20261224_zhena_dvazhdy,
    incident_20261223_np_v_spiske,
    incident_20261229_schyot_i_kopiya,
    incident_20261229_rebenok_bez_otca,
    incident_20261229_prezhnij_chelovek,
    incident_20261230_ochistka_i_skorost,
    incident_20261230_zvaniya_po_prihodu,
    incident_20261229_schyot_s_serediny,
    incident_20261229_novaya_versiya,
]


def main() -> int:
    _utf8_stdout()
    print(f"\nРегресс-тесты по инцидентам: {len(ИНЦИДЕНТЫ)} инцидентов\n")
    for fn in ИНЦИДЕНТЫ:
        head = (fn.__doc__ or "").strip().split("\n")[0]
        print(f"{fn.__name__.replace('incident_', '')} — {head}")
        fn()
        print()
    if ОТКРЫТЫЕ:
        print("ОТКРЫТЫЕ ИНЦИДЕНТЫ — известны, но ещё не исправлены:")
        for дата, текст in ОТКРЫТЫЕ:
            print(f"  · {дата}. {текст}")
        print()
    print(f"Итог: успешно {ok_count}, ошибок {fail_count}, "
          f"открытых инцидентов {len(ОТКРЫТЫЕ)}")
    return 1 if fail_count else 0


if __name__ == "__main__":
    raise SystemExit(main())
