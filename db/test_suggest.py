#!/usr/bin/env python3
"""
Проверка подсказок.

Зачем отдельный файл. В сборке от 17.08 поле «НП» искало населённые пункты
в плоских перечнях lookup, где их нет и быть не может — они лежат в своей
таблице place. Поле молчало на каждой записи, четыре раза, и это оказалось
самой дорогой потерей времени во всём замере. Ошибка прожила три недели
только потому, что запрос был вшит в код на Rust, который в песочнице
не собирается, и проверить его было нечем.

Теперь запросы лежат в db/statements.sql, и приложение и этот файл читают
оттуда один и тот же текст. Собирается запрос одинаково: в блоке
suggest_ranked есть место {dict}, куда подставляется один из источников.

Что проверяется:
  1. блоки на месте и подстановка {dict} даёт исполнимый SQL;
  2. населённый пункт из поставки находится по префиксу;
  3. отчества фильтруются по полу — мужчине не предлагается женское;
  4. без указания пола показываются обе формы;
  5. имена и плоские перечни ищутся по-прежнему;
  6. набранное руками обгоняет словарь, а частое обгоняет редкое;
  7. кириллица ищется без учёта регистра и «ё».

Запуск:
    python3 db/test_suggest.py
"""

import re
import sqlite3
import sys
import tempfile
import unicodedata
from pathlib import Path

DB_DIR = Path(__file__).resolve().parent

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


def norm(value) -> str:
    if not value:
        return ""
    s = unicodedata.normalize("NFC", str(value)).strip().lower().replace("ё", "е")
    return re.sub(r"\s+", " ", s)


def like_prefix(value) -> str:
    """Экранирование под LIKE — как like_prefix() в main.rs."""
    s = norm(value)
    for ch in ("\\", "%", "_"):
        s = s.replace(ch, "\\" + ch)
    return s + "%"


def load_statements() -> dict:
    text = (DB_DIR / "statements.sql").read_text(encoding="utf-8")
    blocks, name, buf = {}, None, []
    for line in text.splitlines():
        marker = line.strip()
        if marker.startswith("-- @"):
            if name:
                blocks[name] = "\n".join(buf).strip()
            name, buf = marker[4:].strip(), []
        elif name is not None:
            buf.append(line)
    if name:
        blocks[name] = "\n".join(buf).strip()
    return blocks


# Та же сборка запроса, что в suggest() в main.rs.
DICT_FOR_KIND = {
    "first_name": "suggest_first_name",
    "patronymic": "suggest_patronymic",
    "place": "suggest_place",
}


def build(sql: dict, kind: str) -> str:
    """Та же сборка, что genmetric_core::suggest_sql (src-tauri/core/src/lib.rs)."""
    clean = lambda block: block.strip().rstrip(";")
    usage = ""
    if kind == "surname":
        flt = clean(sql["surname_gender_filter"])
        usage = flt.replace("{outer}", "usage_stat")
        dict_block = clean(sql["suggest_surname"]) + "\n" + flt.replace("{outer}", "lookup")
    else:
        dict_block = sql[DICT_FOR_KIND.get(kind, "suggest_lookup")]
        if kind in GENDERED:
            usage = clean(sql["usage_gender_filter"])
    return (sql["suggest_ranked"]
            .replace("{dict}", clean(dict_block))
            .replace("{usage_gender}", usage))


GENDERED = ("first_name", "patronymic", "surname")


def suggest(db, sql, kind, prefix, gender=None, limit=8):
    params = {"kind": kind, "prefix": like_prefix(prefix), "limit": limit}
    if kind in GENDERED:
        params["gender"] = gender
    rows = db.execute(build(sql, kind), params).fetchall()
    return [r[0] for r in rows]


def main() -> int:
    _utf8_stdout()
    sys.path.insert(0, str(DB_DIR))
    import build_seed

    sql = load_statements()

    print("\n1. Блоки подсказок на месте")
    for required in ("suggest_ranked", "suggest_first_name", "suggest_patronymic",
                     "suggest_place", "suggest_lookup"):
        check(f"блок {required}", required in sql)
    check("в suggest_ranked есть место для источника",
          "{dict}" in sql.get("suggest_ranked", ""))

    # Проверка ниже держит договорённость: подсказки собираются из этого файла,
    # а не из строк внутри кода. Если запрос вернётся в main.rs, проверка упадёт,
    # и ошибка вроде «НП ищется в lookup» больше не проживёт три недели.
    print("\n1а. Приложение берёт запросы отсюда, а не из своего кода")
    rust = (DB_DIR.parent / "src-tauri" / "src" / "main.rs").read_text(encoding="utf-8")
    body = rust.split("fn suggest(", 1)[-1].split("\n}\n", 1)[0]
    # С 06.10.2026 запрос собирает крейт (suggest_sql в core/src/lib.rs, со
    # своим тестом) — команда окна только вызывает сборку.
    core = (DB_DIR.parent / "src-tauri" / "core" / "src" / "lib.rs").read_text(encoding="utf-8")
    builder = core.split("pub fn suggest_sql(", 1)[-1].split("\n}\n", 1)[0]
    check("suggest() в main.rs собирает запрос через genmetric_core::suggest_sql",
          "genmetric_core::suggest_sql(" in body)
    for block in ("suggest_ranked", "suggest_first_name", "suggest_patronymic",
                  "suggest_place", "suggest_lookup", "suggest_surname", "surname_gender_filter"):
        check(f"крейт берёт {block} из statements.sql", f'"{block}"' in builder)
    check("в suggest_sql не осталось своего SELECT", "SELECT" not in builder.upper())
    check("в suggest() не осталось своего SELECT",
          "SELECT" not in body.upper(), "запрос должен жить в statements.sql")

    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "db.sqlite"
        build_seed.build(path, places=build_seed.TEST_PLACES)
        db = sqlite3.connect(path)

        print("\n2. Запросы исполняются")
        for kind in ("first_name", "patronymic", "place", "rank_m", "confession"):
            try:
                suggest(db, sql, kind, "а")
                check(f"источник для «{kind}»", True)
            except sqlite3.Error as e:
                check(f"источник для «{kind}»", False, str(e))

        print("\n3. Населённые пункты из поставки находятся")
        places = db.execute("SELECT count(*) FROM place").fetchone()[0]
        check("справочник НП не пуст", places > 100, f"{places} пунктов")
        got = suggest(db, sql, "place", "Черте")
        check("«Черте» находит Чертеж", any("Чертеж" in v for v in got), ", ".join(got))
        check("оба Чертежа в выдаче", len([v for v in got if "Чертеж" in v]) >= 2)
        check("Борисоглебское находится по «борис»",
              "Борисоглебское" in suggest(db, sql, "place", "борис"))
        check("несуществующий пункт не выдумывается",
              suggest(db, sql, "place", "Зззз") == [])

        print("\n4. Отчества по полу")
        # «Алексеев» — мужское отчество, «Алексеева» — женское.
        m = suggest(db, sql, "patronymic", "Алексее", gender="М", limit=20)
        f = suggest(db, sql, "patronymic", "Алексее", gender="Ж", limit=20)
        both = suggest(db, sql, "patronymic", "Алексее", gender=None, limit=20)
        check("мужчине предлагается мужское", any(v.endswith("ев") or v.endswith("евич") for v in m),
              ", ".join(m[:4]))
        check("мужчине НЕ предлагается женское",
              not any(v.endswith("евна") or v.endswith("ева") for v in m), ", ".join(m[:6]))
        check("женщине предлагается женское", any(v.endswith("евна") or v.endswith("ева") for v in f),
              ", ".join(f[:4]))
        check("женщине НЕ предлагается мужское",
              not any(v.endswith("евич") for v in f), ", ".join(f[:6]))
        check("без пола показываются обе формы", len(both) >= max(len(m), len(f)),
              f"м {len(m)}, ж {len(f)}, обе {len(both)}")

        print("\n4а. Имена по полу — заказчик 13.09.2026: «матери подставляет мужские имена»")
        f_names = suggest(db, sql, "first_name", "Ан", gender="Ж", limit=30)
        m_names = suggest(db, sql, "first_name", "Ан", gender="М", limit=30)
        both = suggest(db, sql, "first_name", "Ан", gender=None, limit=60)
        check("матери на «Ан» не предлагается «Ананий»", "Ананий" not in f_names, ", ".join(f_names[:5]))
        check("матери предлагается «Анна»", "Анна" in f_names)
        check("отцу предлагается «Ананий»", "Ананий" in m_names)
        check("отцу не предлагается «Анна»", "Анна" not in m_names)
        check("без пола — обе стороны", "Анна" in both and "Ананий" in both)
        # Роман 20.10.2026: «Мари» — и «Мария» пропала. Без частот словарь шёл
        # по алфавиту, и в шесть строк влезали только Мариав … Марианна.
        mari = suggest(db, sql, "first_name", "Мари", gender=None, limit=6)
        check("«Мари» без частот: «Мария» в первых шести строках", "Мария" in mari, ", ".join(mari))
        check("«Мари» матери: «Мария» есть", "Мария" in suggest(db, sql, "first_name", "Мари", gender="Ж", limit=6))

        print("\n4б. Имена из частот тоже по полу — заказчик 15.09.2026 после архива: «предлагаются все имена»")
        # Архив приносит usage_stat с именами обоих полов и без пола.
        for name in ("Ананий", "Анна", "Анфимоглея"):
            db.execute(
                "INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count, last_used_at)"
                " VALUES ('first_name','global','',?,?,50,datetime('now'))", (name, name.lower()))
        f_names = suggest(db, sql, "first_name", "Ан", gender="Ж", limit=30)
        m_names = suggest(db, sql, "first_name", "Ан", gender="М", limit=30)
        check("частый «Ананий» из архива матери не предлагается", "Ананий" not in f_names, ", ".join(f_names[:5]))
        check("частая «Анна» из архива матери идёт первой", f_names and f_names[0] == "Анна", ", ".join(f_names[:3]))
        check("частая «Анна» отцу не предлагается", "Анна" not in m_names)
        check("имя, которого нет в словаре, показывается обоим",
              "Анфимоглея" in f_names and "Анфимоглея" in m_names)
        db.execute("DELETE FROM usage_stat WHERE kind='first_name' AND value IN ('Ананий','Анна','Анфимоглея')")

        print("\n4в. Весь перечень по пустому префиксу — заказчик 21.09.2026: архив из выпадающего списка")
        archives = suggest(db, sql, "archive", "", limit=200)
        check("перечень архивов отдаётся целиком", len(archives) == 53, f"{len(archives)}")
        check("«ГА Костромской области» в перечне", "ГА Костромской области" in archives)
        db.execute("INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count, last_used_at)"
                   " VALUES ('archive','global','','ГА Костромской области','га костромской области',3,datetime('now'))")
        db.execute("INSERT OR IGNORE INTO lookup (kind, value, value_norm, sort_order, origin)"
                   " VALUES ('archive','Свой домашний архив','свой домашний архив',9999,'user')")
        archives = suggest(db, sql, "archive", "", limit=200)
        check("использованный архив — первым", archives[0] == "ГА Костромской области", archives[0])
        check("свой архив, добавленный при сохранении дела, в перечне есть", "Свой домашний архив" in archives)
        # Предел выдачи в приложении задаётся в main.rs и тестом не исполняется —
        # проверяющий 21.09.2026 нашёл clamp(1, 50), из-за которого «весь перечень»
        # терял часть губерний. Держим предел не ниже самого длинного перечня.
        import re as _re
        rust = (DB_DIR.parent / "src-tauri" / "src" / "main.rs").read_text(encoding="utf-8")
        # С 27.11.2026 у пунктов свой предел (Бэклог р. 3 п. 3): у перечней — ветка else.
        m = _re.search(r"clamp\(1, if kind == \"place\" \{ \d+ \} else \{ (\d+) \}\)", rust)
        longest = db.execute("SELECT max(n) FROM (SELECT count(*) AS n FROM lookup GROUP BY kind)").fetchone()[0]
        check("предел выдачи в main.rs не меньше самого длинного перечня",
              m is not None and int(m.group(1)) >= longest, f"clamp={m.group(1) if m else '?'}, перечень={longest}")
        db.execute("DELETE FROM usage_stat WHERE kind='archive'")
        db.execute("DELETE FROM lookup WHERE kind='archive' AND origin='user'")

        print("\n5. Имена и плоские перечни не сломались")
        check("имя «Никит» находится",
              any(v.startswith("Никит") for v in suggest(db, sql, "first_name", "Никит")))
        # Роман 30.11.2026 (Бэклог р. 3 п. 61): «не должно предлагаться имя Макс, только Максим!»
        maks = suggest(db, sql, "first_name", "Макс", "М")
        check("на «Макс» — «Максим», без разговорного «Макс»", "Максим" in maks and "Макс" not in maks, str(maks))
        check("другие разговорные формы словаря — на месте («Аким»)", "Аким" in suggest(db, sql, "first_name", "Аким", "М"))
        check("звание находится", len(suggest(db, sql, "rank_m", "крест")) > 0)
        check("вероисповедание по умолчанию есть в перечне",
              "православного" in suggest(db, sql, "confession", "правосл"))

        print("\n6. Набранное руками впереди словаря")
        db.execute(
            "INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count, last_used_at)"
            " VALUES ('place','case','1','Чертеж Малый',?,5,datetime('now'))",
            (norm("Чертеж Малый"),))
        db.execute(
            "INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count, last_used_at)"
            " VALUES ('place','global','','Чертеж Большой',?,99,datetime('now'))",
            (norm("Чертеж Большой"),))
        got = suggest(db, sql, "place", "Черте")
        check("значение из текущего дела первое", got[0] == "Чертеж Малый", ", ".join(got))
        check("значение из базы обгоняет словарь",
              got.index("Чертеж Большой") < len(got) - 1 or len(got) == 2, ", ".join(got))
        check("дубликатов нет", len(got) == len(set(got)), ", ".join(got))

        print("\n6а. Одна персона — одна строка в подсказке (Роман 06.10.2026)")
        # Память хранит строку на каждое звание; подсказка сворачивает их по
        # ИОФ и НП: звание — последнее набранное, частота — сумма.
        db.executemany(
            "INSERT INTO person_index (iof, iof_norm, place, rank, gender, uses, last_used_at) VALUES (?,?,?,?,?,?,?)",
            [("Арсений Харитонов Шошин", "арсений харитонов шошин", "Бухарино", "крестьянин", "М", 5, "2026-10-01 10:00:00"),
             ("Арсений Харитонов Шошин", "арсений харитонов шошин", "Бухарино", "отставной рядовой", "М", 2, "2026-10-07 10:00:00"),
             ("Арсений Харитонов Шошин", "арсений харитонов шошин", "Бухарино", "", "М", 1, "2026-10-08 10:00:00"),
             ("Арсений Харитонов Шошин", "арсений харитонов шошин", "Малово", "мещанин", "М", 1, "2026-09-01 10:00:00")])
        for block in ("person_suggest", "person_suggest_infant"):
            got = db.execute(sql[block], {"prefix": "арсений харитонов%", "limit": 6, "gender": "М", "place": None}).fetchall()
            check(f"{block}: у ИОФ и НП одна строка; другой НП — своя", [(r[0], r[1]) for r in got]
                  == [("Арсений Харитонов Шошин", "Бухарино"), ("Арсений Харитонов Шошин", "Малово")], str(got))
            check(f"{block}: звание — последнее набранное непустое, частота — сумма",
                  got[0][2] == "отставной рядовой" and got[0][4] == 8, str(got[0]))
        check("память персон не переписана: строк по-прежнему четыре",
              db.execute("SELECT count(*) FROM person_index WHERE iof = 'Арсений Харитонов Шошин'").fetchone()[0] == 4)
        got = db.execute(sql["person_suggest"], {"prefix": "арсений харитонов%", "limit": 6, "gender": "Ж", "place": None}).fetchall()
        check("по полу роли строка по-прежнему отсеивается", got == [], str(got))
        # Роман 30.11.2026 (Бэклог р. 3 п. 60): НП поля — его люди первыми, хоть и реже.
        for block in ("person_suggest", "person_suggest_infant", "person_suggest_mask"):
            params = ({"name": "арсений", "rest": "%шошин%", "limit": 6, "gender": "М", "place": "Малово"} if block.endswith("mask")
                      else {"prefix": "арсений харитонов%", "limit": 6, "gender": "М", "place": "Малово"})
            got = db.execute(sql[block], params).fetchall()
            check(f"{block}: при НП «Малово» — строка Малово первой", bool(got) and got[0][1] == "Малово", str(got[:2]))

        print("\n6б. Строка без НП не показывается рядом с той же персоной с НП (Роман 09.10.2026)")
        # «Александр Флегонтов Златоустовский… показывается дважды: одна запись
        # с заполненным НП, вторая — без». Без НП человек попадает в память
        # причтом. Строка без НП прячется, её частота уходит строкам с НП.
        db.executemany(
            "INSERT INTO person_index (iof, iof_norm, place, rank, gender, uses) VALUES (?,?,?,?,?,?)",
            [("Александр Флегонтов Златоустовский", "александр флегонтов златоустовский", "", "псаломщик", "М", 4),
             ("Александр Флегонтов Златоустовский", "александр флегонтов златоустовский", "Бухарино", "псаломщик", "М", 1),
             ("Александр Рождественский", "александр рождественский", "", "священник", "М", 2)])
        for block in ("person_suggest", "person_suggest_infant"):
            got = db.execute(sql[block], {"prefix": "александр%", "limit": 6, "gender": "М", "place": None}).fetchall()
            check(f"{block}: с НП — одна строка, частота с учётом спрятанной",
                  [(r[0], r[1], r[4]) for r in got if "Златоустовский" in r[0]]
                  == [("Александр Флегонтов Златоустовский", "Бухарино", 5)], str(got))
            check(f"{block}: персона, у которой НП нет вовсе, остаётся",
                  [(r[0], r[1]) for r in got if "Рождественский" in r[0]] == [("Александр Рождественский", None)], str(got))
        # П. 238 (Роман 25.12.2026): частота причта шла каждому пункту этого ИОФ —
        # тёзка из другого пункта, набранный дважды, стоял выше нынешнего псаломщика.
        db.executemany(
            "INSERT INTO person_index (iof, iof_norm, place, rank, gender, uses) VALUES (?,?,?,?,?,?)",
            [("Вавила Ильин Промов", "вавила ильин промов", "", "псаломщик", "М", 303),
             ("Вавила Ильин Промов", "вавила ильин промов", "Малово", "псаломщик", "М", 40),
             ("Вавила Ильин Промов", "вавила ильин промов", "Бухарино", "столоначальник", "М", 2),
             ("Вавила Андреев Хохлов", "вавила андреев хохлов", "Малово", "псаломщик", "М", 50),
             ("Вавила Попов", "вавила попов", "", "священник", "М", 90)])
        # 300 и 90 раз — причтом: в частоту людей не идут.
        db.executemany("INSERT INTO clergy_index (iof, iof_norm, rank, uses) VALUES (?,?,?,?)",
                       [("Вавила Ильин Промов", "вавила ильин промов", "псаломщик", 300),
                        ("Вавила Попов", "вавила попов", "священник", 90)])
        for block, params in (("person_suggest", {"prefix": "вавила%"}), ("person_suggest_infant", {"prefix": "вавила%"}),
                              ("person_suggest_mask", {"name": "вавила", "rest": "%"}),
                              ("person_suggest_fio", {"sur": "промов", "name": "вавила%"})):
            got = [(r[0].split()[-1], r[1], r[4]) for r in
                   db.execute(sql[block], {**params, "limit": 6, "gender": "М", "place": None})]
            want = [("Хохлов", "Малово", 50), ("Промов", "Малово", 43), ("Промов", "Бухарино", 2), ("Попов", None, 0)]
            check(f"{block}: причт — не в счёт, прочее без НП — одному пункту (п. 238)",
                  got == [w for w in want if block != "person_suggest_fio" or w[0] == "Промов"], str(got))
        db.execute("DELETE FROM clergy_index WHERE iof LIKE 'Вавила %'")
        # П. 273 (Роман 29.12.2026): поровну — кого набирали последним, а не по алфавиту.
        db.executemany("INSERT INTO person_index (iof, iof_norm, place, rank, gender, uses, last_used_at) VALUES (?,?,?,?,?,?,?)",
                       [("Гурий Петров", "гурий петров", "Малово", "", "М", 2, "2026-10-01"),
                        ("Гурий Петров Тестов", "гурий петров тестов", "Малово", "", "М", 2, "2026-12-01"),
                        ("Гурий Яковлев", "гурий яковлев", "Малово", "", "М", 3, "2026-09-01")])
        for block, params in (("person_suggest", {"prefix": "гурий%"}), ("person_suggest_infant", {"prefix": "гурий%"}),
                              ("person_suggest_mask", {"name": "гурий", "rest": "%"})):
            got = [r[0] for r in db.execute(sql[block], {**params, "limit": 6, "gender": "М", "place": None})]
            check(f"{block}: чаще — выше, поровну — последний набранный (п. 273)",
                  got == ["Гурий Яковлев", "Гурий Петров Тестов", "Гурий Петров"], str(got))
        check("память персон не переписана: обе строки на месте",
              db.execute("SELECT count(*) FROM person_index WHERE iof LIKE 'Александр Флегонтов%'").fetchone()[0] == 2)
        db.executemany("INSERT INTO person_index (iof, iof_norm, place, rank, gender, uses) VALUES (?,?,?,?,?,?)",
                       [("Анна Иванова Шошина", "анна иванова шошина", "Бухарино", "законная жена его", "Ж", 3)])
        db.execute("INSERT INTO spouse_index (husband_norm, wife_iof, wife_place, wife_rank, uses) "
                   "VALUES ('арсений харитонов шошин', 'Анна Иванова Шошина', 'Бухарино', 'законная жена его', 3)")
        got = db.execute(sql["wife_husband_rank"], {"iof": "Анна Иванова Шошина", "place": "Бухарино"}).fetchone()
        check("звание мужа для жены из памяти — последнее набранное", got == ("отставной рядовой",), str(got))
        check("у женщины без мужа в памяти звания мужа нет",
              db.execute(sql["wife_husband_rank"], {"iof": "Дарья Петрова", "place": None}).fetchone() is None)
        db.execute("DELETE FROM person_index WHERE iof IN ('Арсений Харитонов Шошин', 'Анна Иванова Шошина')")
        db.execute("DELETE FROM spouse_index WHERE wife_iof = 'Анна Иванова Шошина'")

        print("\n7. Причт запоминается и выдаётся списком")
        # Заказчик 27.08.2026: причт надо выбирать из списка, а не набирать.
        for iof, rank, times in [("Иоанн Предтеченский", "священник", 3),
                                 ("Василий Смирнов", "псаломщик", 1)]:
            for _ in range(times):
                db.execute(sql["clergy_remember"],
                           {"iof": iof, "iof_norm": norm(iof), "rank": rank, "name_surname": 0})
        rows = db.execute(sql["clergy_list"], {"limit": 20}).fetchall()
        check("список причта не пуст", len(rows) == 2, f"{len(rows)}")
        check("частый впереди", rows[0][0] == "Иоанн Предтеченский", str(rows[0]))
        check("звание рядом с именем", rows[0][1] == "священник")
        check("повторный ввод не задваивает", rows[0][2] == 3, str(rows[0][2]))

        print("\n8. Звания женщине и мужчине — разные перечни")
        fem = suggest(db, sql, "rank_f", "крестьян", limit=40)
        mas = suggest(db, sql, "rank_m", "крестьян", limit=40)
        check("«крестьянский сын» только среди мужских",
              "крестьянский сын" in mas and "крестьянский сын" not in fem)
        check("«крестьянская вдова» только среди женских",
              "крестьянская вдова" in fem and "крестьянская вдова" not in mas)

        print("\n9. Кириллица: регистр и «ё»")
        db.execute(
            "INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count, last_used_at)"
            " VALUES ('rank_m','global','','бобыль дер. Кнышёво',?,1,datetime('now'))",
            (norm("бобыль дер. Кнышёво"),))
        check("верхний регистр находит",
              "Борисоглебское" in suggest(db, sql, "place", "БОРИС"))
        check("«е» находит «ё»",
              any("Кнышёво" in v for v in suggest(db, sql, "rank_m", "бобыль дер. Кнышев")))

        print("\nДоводка набора, часть Б (05.10.2026)")
        ins = ("INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count, last_used_at)"
               " VALUES (?,?,?,?,?,?,datetime('now'))")
        # Порядок — по частоте в приходе; ярус «дело» выше прихода больше не стоит.
        db.execute("DELETE FROM usage_stat WHERE kind = 'rank_m'")
        db.execute(ins, ("rank_m", "parish", "п", "мещанин", "мещанин", 40))
        db.execute(ins, ("rank_m", "case", "7", "мастеровой", "мастеровой", 3))
        db.execute(ins, ("rank_m", "parish", "п", "мастеровой", "мастеровой", 3))
        db.execute(ins, ("rank_m", "global", "", "мельник", "мельник", 90))
        got = suggest(db, sql, "rank_m", "м", limit=4)
        check("самое частое в приходе — первым, набранное в деле года его не обгоняет; вся база — после прихода",
              got[:3] == ["мещанин", "мастеровой", "мельник"], str(got))
        # Фамилии прихода — третьим словом ИОФ: только из частот, словаря у них нет.
        db.execute(ins, ("surname", "parish", "п", "Томилин", "томилин", 12))
        db.execute(ins, ("surname", "parish", "п", "Томский", "томский", 2))
        check("фамилии прихода подсказываются, частая первой",
              suggest(db, sql, "surname", "том") == ["Томилин", "Томский"], str(suggest(db, sql, "surname", "том")))
        # По полу персоны (06.10.2026): из частот и из перечня, куда фамилию
        # кладёт сохранение записи.
        for value, n in (("Томилина", 9), ("Томенко", 5), ("Томская", 1)):
            db.execute(ins, ("surname", "parish", "п", value, norm(value), n))
        for value in ("Томилин", "Томилина", "Томский", "Томская", "Томенко", "Томилинъ"):
            db.execute("INSERT OR IGNORE INTO lookup (kind, value, value_norm) VALUES ('surname', ?, ?)", (value, norm(value)))
        got_f = suggest(db, sql, "surname", "том", gender="Ж")
        got_m = suggest(db, sql, "surname", "том", gender="М")
        check("женщине — женские фамилии и фамилии без родового окончания",
              got_f == ["Томилина", "Томенко", "Томская"], str(got_f))
        check("мужчине — мужские, в том числе с «ъ» на конце",
              got_m == ["Томилин", "Томенко", "Томский", "Томилинъ"], str(got_m))
        for value in ("Сова", "Петров", "Палий"):
            db.execute(ins, ("surname", "parish", "п", value, norm(value), 2))
        check("без пары в приходе фамилия не прячется: «Сова» — мужчине, «Петров» и «Палий» — женщине",
              suggest(db, sql, "surname", "сов", gender="М") == ["Сова"]
              and suggest(db, sql, "surname", "петр", gender="Ж") == ["Петров"]
              and suggest(db, sql, "surname", "пал", gender="Ж") == ["Палий"])
        check("пол неизвестен — все фамилии",
              len(suggest(db, sql, "surname", "том")) == 6, str(suggest(db, sql, "surname", "том")))
        check("опечатка в начале фамилии ничего не находит — видно, что фамилия новая",
              suggest(db, sql, "surname", "там") == [])
        # Написания, связанные человеком со словарём, — в подсказке имени.
        db.execute(sql["alias_save"], dict(kind="name", form="Пескарь", form_norm="пескарь", target="Кесарь", gender="М", book=None))
        db.execute(sql["alias_save"], dict(kind="patr", form="Пескарев", form_norm="пескарев", target="Кесаревич", gender=None, book=None))
        db.execute(sql["alias_save"], dict(kind="patr", form="Пескунов", form_norm="пескунов", target=None, gender=None, book=None))
        db.execute(sql["alias_save"], dict(kind="patr", form="Пескарева", form_norm="пескарева", target="Кесаревна", gender=None, book=None))
        check("связанное отчество — по полу: невесте женское, жениху мужское (Роман 06.10.2026)",
              suggest(db, sql, "patronymic", "пескар", gender="Ж") == ["Пескарева"]
              and suggest(db, sql, "patronymic", "пескар", gender="М") == ["Пескарев"]
              and len(suggest(db, sql, "patronymic", "пескар")) == 2,
              str(suggest(db, sql, "patronymic", "пескар", gender="Ж")))
        check("связанное написание имени предлагается («Пес» → «Пескарь»)",
              "Пескарь" in suggest(db, sql, "first_name", "пес", gender="М"), str(suggest(db, sql, "first_name", "пес", gender="М")))
        check("…и только своему полу", "Пескарь" not in suggest(db, sql, "first_name", "пес", gender="Ж"))
        patr = suggest(db, sql, "patronymic", "песк")
        check("связанное отчество предлагается, «это не отчество» — нет",
              "Пескарев" in patr and "Пескунов" not in patr, str(patr))
        # П. 137 (Роман 14.12.2026): у соответствия «Иульяния» → «Юлиания» пола
        # нет, слова нет в словаре — и отцу на «Иул» оно шло первым (частота).
        db.execute(sql["alias_save"], dict(kind="name", form="Иульяния", form_norm="иульяния", target="Юлиания", gender=None, book=None))
        db.execute("INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count, last_used_at)"
                   " VALUES ('first_name','global','','Иульяния','иульяния',9,datetime('now'))")
        db.execute(sql["alias_save"], dict(kind="name", form="Зюзя", form_norm="зюзя", target="Зюзя", gender=None, book=None))
        father = suggest(db, sql, "first_name", "иул", gender="М")
        mother = suggest(db, sql, "first_name", "иул", gender="Ж")
        check("соответствие без пола — по полу словарной цели: отцу «Иульяния» нет (п. 137)",
              "Иульяния" not in father and father, str(father))
        check("…а матери есть, первой (частота)", mother[:1] == ["Иульяния"], str(mother))
        check("«как в книге» без пола — обоим, как раньше",
              "Зюзя" in suggest(db, sql, "first_name", "зюз", gender="М")
              and "Зюзя" in suggest(db, sql, "first_name", "зюз", gender="Ж"))
        # П. 141 (Олег 16.12.2026): «Кирей» — ни словаря, ни пола в
        # соответствии; в памяти персон только мужчины — матери не идёт.
        # «Кантакист» в памяти нет — обоим. Новое имя «Калинник» (соответствие
        # без цели и пола), бывшее только у мужчин, — тоже не матери.
        for form, cnt in (("Кирей", 7), ("Кантакист", 3), ("Калинник", 2)):
            db.execute("INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count, last_used_at)"
                       " VALUES ('first_name','global','',?,?,?,datetime('now'))", (form, form.lower(), cnt))
        db.execute(sql["alias_save"], dict(kind="name", form="Калинник", form_norm="калинник", target=None, gender=None, book=None))
        for iof, g in (("Кирей Петров Лапин", "М"), ("Кирей Иванов", "М"), ("Калинник Сидоров", "М"), ("Анна Кирей", "Ж")):
            db.execute("INSERT INTO person_index (iof, iof_norm, place, rank, gender, uses) VALUES (?, ?, 'Горелое', '', ?, 1)", (iof, iof.lower(), g))
        mother = suggest(db, sql, "first_name", "к", gender="Ж", limit=200)
        father = suggest(db, sql, "first_name", "к", gender="М", limit=200)
        check("имя только мужчин из памяти персон — матери не идёт (п. 141)",
              "Кирей" not in mother and "Калинник" not in mother, str([x for x in mother if x[0] == "К"][:12]))
        check("…отцу идёт, и не встречавшееся — обоим",
              "Кирей" in father and "Калинник" in father and "Кантакист" in father and "Кантакист" in mother,
              str(father[:12]))

        # П. 221 (Роман 23.12.2026): слово, добавленное человеком, подписывалось
        # «словарь». Подпись своя, а место в списке — прежнее, среди словарных.
        db.execute("INSERT INTO lookup (kind, value, value_norm, origin) VALUES "
                   "('death_cause', 'горжа', 'горжа', 'user'), ('death_cause', 'горжаа', 'горжаа', 'seed')")
        got = [tuple(r[:2]) for r in db.execute(build(sql, "death_cause"),
                                                {"kind": "death_cause", "prefix": like_prefix("горж"), "limit": 8}).fetchall()]
        check("п. 221: своё слово — ярус 5, слово поставки — 4, порядок общий",
              got == [("горжа", 5), ("горжаа", 4)], str(got))

        db.close()

    # Первая выборка пунктов до place_order (Бэклог р. 2, п. 1, 19.11.2026):
    # предел 200 при 197 пунктах у Романа — ни разу не набранный пункт выпал
    # бы из подсказки на первую букву. Сам предел живёт в main.rs (команда
    # окна), поэтому сверяем по тексту, как test_parse.py.
    main_rs = (DB_DIR.parent / "src-tauri" / "src" / "main.rs").read_text(encoding="utf-8")
    m = re.search(r"const PLACE_FIRST_LIMIT: i64 = (\d+);", main_rs)
    check("первая выборка пунктов — не меньше 5000 строк (было 200 при 197 пунктах)",
          m is not None and int(m.group(1)) >= 5000, m.group(0) if m else "PLACE_FIRST_LIMIT не найден")
    check("первая выборка пунктов идёт с этим пределом",
          'if kind == "place" { PLACE_FIRST_LIMIT }' in main_rs)

    print(f"\nИтого: {ok_count} ок, {fail_count} ошибок")
    return 1 if fail_count else 0


if __name__ == "__main__":
    raise SystemExit(main())
