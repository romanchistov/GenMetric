"""Пустой шаблон выгрузки документа-списка в Excel: db/export/list_template.xlsx.

Схема 18 (спека 2026-12-09-dokumenty-spiski). Колонки у каждого списка свои,
поэтому в шаблоне только лист «Список» без строк: шапку и строки пишет
программа (src-tauri/core/src/lists.rs, excel_bytes). Запуск из корня
репозитория: python3 db/tools/make_list_template.py
"""
import sys
from pathlib import Path

from openpyxl import Workbook


def main() -> None:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[1] / "export" / "list_template.xlsx"
    wb = Workbook()
    ws = wb.active
    ws.title = "Список"
    ws.freeze_panes = "A2"
    wb.save(out)
    print(f"Готово: {out}")


if __name__ == "__main__":
    main()
