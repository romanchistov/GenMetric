"""Словарь католических имён (Бэклог р. 1 п. 23, спека 2026-12-10-katolicheskie-imena).

Роман 10.12.2026: «Делай, только католики империи». Имена, которыми крестили
католиков Российской империи (поляков, литовцев, белорусов, немцев), — в
кириллических формах русскоязычных метрик. Перечень составлен нами; сайт
kurufin.ru («Католический календарь») — только для сверки отдельных
написаний: его условия запрещают копировать разделы целиком.

    python3 db/tools/make_catholic_names.py src-tauri/resources/seed.sqlite

База поставки — чтобы не повторить имя или отчество словаря А.К.
(`db/seed/name_dict.csv`); свои прежние строки генератор отличает по
источнику и за «уже известные» не считает.

Пишет:
- db/seed/name_dict_catholic.csv — строки словаря (колонки `name_dict.csv`);
- db/name_synonyms_catholic.csv — связи «форма → русское имя» для «Поиска»;
- db/name_patronymics_catholic.csv — отчества новых имён этих групп.
"""
import csv
import sqlite3
import sys
from pathlib import Path

SOURCE = "Католические имена (GenMetric)"
KIND = "польская"

# Пол, имя, «= русское имя» для «Поиска» (то же лицо в другом написании).
# Русское имя — из словаря или из этого же перечня, того же пола.
MALE = """
Франц = Франциск
Франциск
Францишек = Франциск
Ян = Иоанн
Юзеф = Иосиф
Тадеуш = Фаддей
Людвиг
Людвик = Людвиг
Винцент = Викентий
Войцех
Якуб = Иаков
Михал = Михаил
Мацей
Матеуш = Матфей
Томаш = Фома
Лукаш = Лука
Бартломей = Варфоломей
Шимон = Симон
Анджей = Андрей
Енджей = Андрей
Кароль = Карл
Карл
Казимеж = Казимир
Вавжинец = Лаврентий
Марцин = Мартин
Мартин
Збигнев
Мечислав
Ксаверий
Каетан
Каэтан = Каетан
Иероним
Бенедикт
Бонифаций
Бернард
Бруно
Валериан
Вильгельм
Генрик = Генрих
Густав
Гуго
Готфрид
Альберт
Альфонс
Альфред
Амброжий = Амвросий
Адольф
Адальберт
Аполинарий = Аполлинарий
Венцеслав
Гиларий = Иларий
Гилярий = Иларий
Евстахий = Евстафий
Зенон
Зыгмунт = Сигизмунд
Сигизмунд
Изидор = Исидор
Иосафат
Иоахим = Иоаким
Иоганн
Камилл
Клеменс = Климент
Конрад
Кшиштоф = Христофор
Леон
Леонард
Леопольд
Марьян
Мариан
Мавриций
Нарцисс
Норберт
Оттон
Отто = Оттон
Пий
Рафал = Рафаил
Рох
Ромуальд
Северин
Себастьян = Севастьян
Теодор = Федор
Теофил = Феофил
Урбан
Фабиан
Фердинанд
Фридрих
Габриэль = Гавриил
Габриель = Гавриил
Эдвард = Эдуард
Эдуард
Эмилиан
Эразм
Эрнест
Эрнст = Эрнест
Юлиуш = Юлий
Вит
Фелициан
Целестин
Цезарий
Цыприан = Киприан
Каспер
Мельхиор
Бальтазар
Ипполит
Леонтин
Люциан = Лукиан
Марцелий
Марцелин
Павлин
Пётр
Роберт
Рудольф
Станислав
Тибурций
Феликс
Флориан
Хенрик = Генрих
Юлиан
Юстин
"""

FEMALE = """
Михалина
Юзефа
Юзефина = Юзефа
Францишка = Франциска
Франциска
Текля = Фекла
Текла = Фекла
Анеля
Аниела = Анеля
Петронеля = Петронилла
Петронилла
Барбара = Варвара
Зофия = София
Зофья = София
Мариянна = Марианна
Казимира
Казимера = Казимира
Станислава
Леокадия
Ванда
Гелена = Елена
Агата
Аполлония
Аполония = Аполлония
Констанция
Тереза
Тереса = Тереза
Терезия = Тереза
Магдалена = Магдалина
Людвика
Цецилия
Цицилия = Цецилия
Схоластика
Регина
Владислава
Болеслава
Эмилия
Иоанна
Янина
Катажина = Екатерина
Малгожата = Маргарита
Эльжбета = Елизавета
Ельжбета = Елизавета
Агнешка = Агния
Агнесса
Доминика
Каролина
Луиза
Вильгельмина
Генриетта
Гертруда
Амалия
Матильда
Розалия
Розалья = Розалия
Розалина
Кунегунда
Кунигунда = Кунегунда
Бригида
Изабелла
Камилла
Клара
Клементина
Кристина
Ксаверия
Леония
Марцелина
Паулина = Павлина
Павлина
Сабина
Северина
Стефания
Урсула
Фелиция
Филомена
Целина
Эвелина
Эмма
Бенедикта
Вацлава
Вероника
Викентия
Винцента
Габриэла
Гонората
Доротея
Дорота = Доротея
Адела
Адель
Анастазия = Анастасия
Беата
Бернарда
Альфонса
Альбертина
Ангела
Валентина
Валерия
Виктория
Ева
Елеонора
Йоанна = Иоанна
Ирена
Леонтина
Люцина
Марта
Мечислава
Наталия
Октавия
Оттилия
Пелагия
Розина
Сильвия
Флорентина
Фортуната
Юлиана
Юлия
Ядвига
"""


def norm(s: str) -> str:
    return s.strip().lower().replace("ё", "е")


def parse(block: str, gender: str):
    out = []
    for line in block.strip().splitlines():
        name, _, link = line.partition("=")
        out.append((gender, name.strip(), link.strip() or None))
    return out


def patronymics(name: str):
    """Отчества мужского имени по правилу: (старое м, старое ж, современное м,
    современное ж). Имя на гласную (кроме «‑й») — без отчеств."""
    n = name
    if n.endswith("ий"):
        # «Ксаверий» → «Ксаверьевич»; короткое «Пий» → «Пиевич»; после
        # шипящих и «ц» — «и»: «Бонифаций» → «Бонифациевич» (проверяющий)
        stem = n[:-1] if len(n) <= 3 or n[-3] in "цжшчщ" else n[:-2] + "ь"
        return stem + "ев", stem + "ева", stem + "евич", stem + "евна"
    if n.endswith(("й", "ь")):
        stem = n[:-1]
        return stem + "ев", stem + "ева", stem + "евич", stem + "евна"
    if n[-1] in "аеёиоуыэюя":
        return None
    if n.endswith("ец"):
        n = n[:-2] + "ц"     # беглое «е»: «Вавжинец» → «Вавжинцевич» (ревьюер)
    ending = "ев" if n[-1] in "цжшчщ" else "ов"
    return n + ending, n + ending + "а", n + ending + "ич", n + ending + "на"


def genitive(gender: str, name: str) -> str:
    if gender == "М":
        if name.endswith("ий"):
            return name[:-1] + "я"
        if name.endswith(("й", "ь")):
            return name[:-1] + "я"
        if name[-1] in "оуэиы":
            return name
        if name.endswith("ец"):
            return name[:-2] + "ца"
        return name + "а"
    if name.endswith("ия"):
        return name[:-1] + "и"
    if name.endswith("я"):
        return name[:-1] + "и"
    if name.endswith("а"):
        return name[:-1] + ("и" if name[-2] in "гкхжшчщц" else "ы")
    return name


def declension(gender: str, name: str) -> str:
    gen = genitive(gender, name)
    if gen == name:
        return f"нескл., {'м' if gender == 'М' else 'ж'}. Катол."
    return f"-{gen[-1]}, {'м' if gender == 'М' else 'ж'}. Катол."


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
    have_names = {(g, n.replace("ё", "е")) for n, g in db.execute(
        "SELECT f.form_norm, d.gender FROM name_form f JOIN name_dict d ON d.id = f.name_id "
        "WHERE f.kind IN ('name', 'variant') AND d.source IS NOT ?", (SOURCE,))}
    have_patr = {n.replace("ё", "е") for (n,) in db.execute(
        "SELECT f.form_norm FROM name_form f JOIN name_dict d ON d.id = f.name_id "
        "WHERE f.kind LIKE 'patr%' AND d.source IS NOT ?", (SOURCE,))}

    entries = parse(MALE, "М") + parse(FEMALE, "Ж")
    bad = [n for _, n, _ in entries if not all(c.isalpha() or c == "-" for c in n) or not n[0].isupper()
           or any(c.isascii() for c in n)]
    if bad:
        print("не кириллица или не с заглавной:", bad)
        return 1
    seen, rows, skipped = set(), [], []
    for g, name, _ in entries:
        key = (g, norm(name))
        if key in seen:
            continue
        seen.add(key)
        if key in have_names:
            skipped.append(name)
            continue
        patr = patronymics(name) if g == "М" else None
        if patr:
            patr = tuple(None if norm(p) in have_patr else p for p in patr)
        rows.append({
            "gender": g, "name": name, "variant": "", "base_name": "", "usage_note": "Катол.",
            "declension": declension(g, name),
            "genitive": genitive(g, name),
            "patr_old_m": (patr or (None,) * 4)[0] or "", "patr_old_f": (patr or (None,) * 4)[1] or "",
            "patr_m": (patr or (None,) * 4)[2] or "", "patr_f": (patr or (None,) * 4)[3] or "",
            "source": SOURCE})

    new_names = {(r["gender"], norm(r["name"])) for r in rows}
    links, lost = [], []
    for g, name, link in entries:
        # Связь — только у нового имени: два имени словаря А.К. «Поиск» не
        # склеивает без решения Романа («Евстахий» ≠ «Евстафий», ревьюер).
        if not link or (g, norm(name)) not in new_names:
            continue
        target = (g, norm(link))
        if target in have_names or target in new_names:
            links.append((g, norm(name), norm(link)))
        else:
            lost.append(f"{name} = {link}")
    root = Path(__file__).resolve().parents[1]
    fields = ["gender", "name", "variant", "base_name", "usage_note", "declension", "genitive",
              "patr_old_m", "patr_old_f", "patr_m", "patr_f", "source"]
    rows.sort(key=lambda r: (norm(r["name"]), r["gender"]))
    with open(root / "seed" / "name_dict_catholic.csv", "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields, lineterminator="\n")
        w.writeheader()
        w.writerows(rows)
    with open(root / "name_synonyms_catholic.csv", "w", encoding="utf-8", newline="") as f:
        f.write("gender,form,documental,kind\n")
        for g, a, b in sorted(set(links)):
            f.write(f"{g},{a},{b},{KIND}\n")
    # Отчества имён групп: «Поиск» сводит «Юзефович» к той же метке, что
    # «Иосифович». Только мужские имена, у которых отчества есть.
    # Русскому имени группы — его отчества из словаря, если общая таблица
    # «Поиска» (name_patronymics.csv) их не знает: «Иосифович» — к «Юзефовичу».
    grouped = {a for g, a, _ in links if g == "М"} | {b for g, _, b in links if g == "М"}
    with open(root / "name_patronymics.csv", encoding="utf-8") as f:
        known = {line.split(",", 1)[0] for line in f.read().splitlines()[1:]}
    out = []
    for r in rows:
        if r["gender"] == "М" and norm(r["name"]) in grouped:
            out += [(norm(r["name"]), r[col]) for col in ("patr_old_m", "patr_old_f", "patr_m", "patr_f") if r[col]]
    for name in sorted(grouped - {norm(r["name"]) for r in rows} - known):
        for (form,) in db.execute(
                "SELECT DISTINCT f.form FROM name_form f JOIN name_dict d ON d.id = f.name_id "
                "WHERE d.name_norm = ? AND d.gender = 'М' AND f.kind LIKE 'patr%' "
                "AND coalesce(d.base_name, '') = '' ORDER BY f.form", (name,)):
            out.append((name, form))
    with open(root / "name_patronymics_catholic.csv", "w", encoding="utf-8", newline="") as f:
        f.write("name,patronymic\n")
        for name, form in out:
            f.write(f"{name},{form}\n")
    print(f"новых имён {len(rows)} (М {sum(r['gender'] == 'М' for r in rows)}, "
          f"Ж {sum(r['gender'] == 'Ж' for r in rows)}); уже в словаре {len(skipped)}: {', '.join(skipped)}")
    print(f"связей для «Поиска» {len(set(links))}; без пары в словаре {len(lost)}: {', '.join(lost)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
