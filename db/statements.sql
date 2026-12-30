-- ============================================================================
--  Запросы записи и чтения, общие для приложения и тестов.
--
--  Зачем файл. Код на Rust в песочнице не собирается, поэтому запросы, которые
--  трогают данные пользователя, обязаны проверяться отдельно. Приложение
--  и тест db/test_entry.py читают отсюда один и тот же текст — значит
--  проверяется именно то, что работает у человека, а не похожая копия.
--
--  Формат: блоки разделены строкой «-- @имя». Загрузчики есть в обоих языках.
-- ============================================================================

-- @case_upsert
-- Шапка дела. Заводится один раз и держится, пока пользователь сам не изменит:
-- архив, фонд, опись, дело, приход, год. parish_key связывает годы одного
-- прихода — по нему переносится накопленная статистика подсказок.
INSERT INTO mk_case (id, archive, fond, opis, delo, church, village, uyezd,
                     guberniya, year, parish_key, indexer, updated_at)
VALUES (:id, :archive, :fond, :opis, :delo, :church, :village, :uyezd,
        :guberniya, :year, :parish_key, :indexer, datetime('now'))
ON CONFLICT(id) DO UPDATE SET
    archive = excluded.archive, fond = excluded.fond, opis = excluded.opis,
    delo = excluded.delo, church = excluded.church, village = excluded.village,
    uyezd = excluded.uyezd, guberniya = excluded.guberniya,
    -- Год дела пустым не затирается: экран «Дело» мог быть открыт до первой
    -- записи и прислать прежний пустой год, а дело за это время стало делом
    -- 1897 года. Иначе следующий год забрал бы это дело вместе с записями
    -- прошлого (ревьюер 02.10.2026).
    year = coalesce(excluded.year, mk_case.year),
    parish_key = excluded.parish_key, indexer = excluded.indexer,
    updated_at = datetime('now');

-- @case_current
-- Дело, с которым сейчас работают. С 02.10.2026 дело — на год книги: у
-- каждого года своя строка mk_case (в Excel Романа 1889 год — «Д.11», 1890 —
-- «Д.12»), а экран «Дело» остаётся одной формой (Роман 02.10: «менять эту
-- логику не нужно»). :year задан — дело этого года; иначе — дело последней
-- записи; записей нет — последнее сохранённое.
SELECT id, archive, fond, opis, delo, church, village, uyezd, guberniya, year, indexer
  FROM mk_case
 WHERE id = coalesce((SELECT c.id FROM mk_case c WHERE c.year = :year ORDER BY c.id LIMIT 1),
                     -- Год без записей, заведённый позже последней записи, — новый
                     -- год, на который человек встал («Сохранить дело» или смена
                     -- года на форме): после перезапуска окно на нём, а не на
                     -- прежнем годе (долг п. 67, ревьюер 16.10.2026).
                     (SELECT c.id FROM mk_case c
                       WHERE c.year IS NOT NULL
                         AND NOT EXISTS (SELECT 1 FROM entry e WHERE e.case_id = c.id)
                         AND c.created_at > coalesce((SELECT max(e.created_at) FROM entry e), '')
                       ORDER BY c.created_at DESC, c.id DESC LIMIT 1),
                     (SELECT e.case_id FROM entry e ORDER BY e.id DESC LIMIT 1),
                     (SELECT c.id FROM mk_case c ORDER BY c.updated_at DESC, c.id DESC LIMIT 1));

-- @case_years
-- Годы, у которых есть дело, и сколько записей в каждом — для выбора года
-- на экране «Дело» (поправить реквизиты прошлого года). Строка — дело, а не
-- год: после импорта у года бывает два дела с разными номерами (п. 94).
SELECT c.year, (SELECT count(*) FROM entry e WHERE e.case_id = c.id) AS entries,
       c.id, nullif(trim(c.delo), '') AS delo
  FROM mk_case c WHERE c.year IS NOT NULL ORDER BY c.year, c.id;

-- @case_by_id
-- Дело, выбранное в списке экрана «Дело» (у года их может быть два, п. 94).
SELECT id, archive, fond, opis, delo, church, village, uyezd, guberniya, year, indexer
  FROM mk_case WHERE id = :id;

-- @entry_set_case
-- Импорт: дело записи — по реквизитам её строки (Роман 26.10.2026), а не дело
-- года, которое поставило сохранение.
UPDATE entry SET case_id = :case_id WHERE id = :id;

-- @case_drop_empty_after
-- Импорт: дела, заведённые сохранением под год записи сверх дел импорта
-- (номера больше :last), без единой записи — убрать.
DELETE FROM mk_case WHERE id > :last AND NOT EXISTS (SELECT 1 FROM entry e WHERE e.case_id = mk_case.id);

-- @case_for_year
SELECT id FROM mk_case WHERE year = :year ORDER BY id LIMIT 1;

-- @case_by_entries_of_year
-- Год без своего дела, но с записями в деле другого года (дело по
-- реквизитам, 27.10.2026): дело, где записей этого года больше всего.
SELECT case_id FROM entry
 WHERE coalesce(rite_year, event_year) = :year
 GROUP BY case_id
 ORDER BY count(*) DESC, case_id
 LIMIT 1;

-- @case_adopt_year
-- Дело без года (первое дело новой базы: год набирают на форме, не в деле)
-- становится делом первого встреченного года. Дело с номером — только
-- пустое: дело импорта, ни одна строка которого не дала года, держит свои
-- записи без года и чужой год не получает (п. 95, ревьюер 27.10.2026).
-- Дело без номера (новая база, первая запись сохранена без года) год
-- получает, как раньше (ревьюер 28.10.2026).
UPDATE mk_case SET year = :year
 WHERE id = (SELECT id FROM mk_case c WHERE c.year IS NULL
               AND (coalesce(trim(c.delo), '') = ''
                    OR NOT EXISTS (SELECT 1 FROM entry e WHERE e.case_id = c.id))
             ORDER BY c.id LIMIT 1);

-- @case_clear_year
-- Импорт: дело без единой строки с годом остаётся без года, даже если
-- сохранение записи другого года успело дать ему год (`case_adopt_year`
-- видит его пустым, пока записи импорта не легли в свои дела; п. 95).
UPDATE mk_case SET year = NULL WHERE id = :id;

-- @case_copy_for_year
-- Новый год книги — новое дело копией того, с которым работали: приход тот
-- же, а фонд, опись и дело человек поправит (программа напомнит полосой).
INSERT INTO mk_case (archive, fond, opis, delo, church, village, uyezd, guberniya,
                     year, parish_key, indexer, arch_id, updated_at)
SELECT archive, fond, opis, delo, church, village, uyezd, guberniya,
       :year, parish_key, indexer, arch_id, datetime('now')
  FROM mk_case
 ORDER BY (id = (SELECT e.case_id FROM entry e ORDER BY e.id DESC LIMIT 1)) DESC, updated_at DESC, id DESC
 LIMIT 1;

-- @case_parish_keys
-- Все ключи прихода у дел: при смене ключа частоты каждого переходят под новый.
SELECT DISTINCT parish_key FROM mk_case WHERE coalesce(parish_key, '') <> '';

-- @case_parish_key
-- Ключ прихода для частот подсказок: дела :id, а нет такого — первого дела.
SELECT parish_key FROM mk_case ORDER BY (id = :id) DESC, id LIMIT 1;

-- @case_or_first
-- Дело :id, а если его убрали («Убрать дело этого года») — первое дело
-- прихода. Для записи без года: года нет, дело ей назначает форма. Вторым
-- значением — год найденного дела: форма скажет, куда легла запись.
SELECT id, year FROM mk_case ORDER BY (id = :id) DESC, id LIMIT 1;

-- @case_new_id
SELECT coalesce(max(id), 0) + 1 FROM mk_case;

-- @case_year_of
SELECT year FROM mk_case WHERE id = :id;

-- @case_brief
-- Реквизиты дела одной строкой — для вопроса «заменить реквизиты дела N года?».
SELECT trim(coalesce('Ф.' || nullif(trim(fond), ''), '') || coalesce(' Оп.' || nullif(trim(opis), ''), '')
            || coalesce(' Д.' || nullif(trim(delo), ''), ''))
  FROM mk_case WHERE id = :id;

-- @case_delete_empty
-- Убрать дело года без единой записи (опечатка года; год, из которого ушла
-- последняя запись). Дело с записями и последнее дело прихода не убираются.
DELETE FROM mk_case
 WHERE year = :year
   AND NOT EXISTS (SELECT 1 FROM entry e WHERE e.case_id = mk_case.id)
   AND (SELECT count(*) FROM mk_case) > 1;

-- @case_spread_parish
-- Индексатор — свойство прихода, не года: правка на экране «Дело» расходится
-- на дела всех лет. Архив — туда, где пуст. Церковь (п. 139, 13.11.2026), село,
-- уезд и губерния (п. 158, Роман 16.11.2026: «бывает, что в разные годы
-- одного прихода дело велось в другом селе») — нет: у каждого дела свои.
-- Ключ прихода — общий для всех лет: по нему частоты подсказок «по приходу».
UPDATE mk_case
   SET parish_key = :parish_key, indexer = :indexer,
       archive = coalesce(nullif(trim(archive), ''), :archive)
 WHERE id <> :id;

-- @case_find_reqs
-- Дело года с этими реквизитами (задача 16, Роман 23.11.2026: «ФОД не
-- меняется, он меняется только после того как пользователь сам руками его
-- изменил»). Реквизиты сравниваются как набраны, без пробелов по краям;
-- пустое = пустое. Таких дел несколько (импорт) — с бо́льшим числом записей.
SELECT c.id FROM mk_case c
 WHERE c.year = :year
   AND coalesce(trim(c.archive), '') = :archive AND coalesce(trim(c.fond), '') = :fond
   AND coalesce(trim(c.opis), '') = :opis AND coalesce(trim(c.delo), '') = :delo
   AND coalesce(trim(c.church), '') = :church AND coalesce(trim(c.village), '') = :village
   AND coalesce(trim(c.uyezd), '') = :uyezd AND coalesce(trim(c.guberniya), '') = :guberniya
 ORDER BY (SELECT count(*) FROM entry e WHERE e.case_id = c.id) DESC, c.id
 LIMIT 1;

-- @case_twins
-- Дела одного года с одинаковыми реквизитами (Бэклог р. 3 п. 44, Олег
-- 30.11.2026: объединение пунктов оставляло в текущих реквизитах старое село,
-- и каждая запись заводила себе дело). Для каждого дела — то, куда его
-- слить: из одинаковых — с бо́льшим числом записей, затем меньший номер.
SELECT c.id,
       (SELECT k.id FROM mk_case k
         WHERE k.year = c.year
           -- Одного архивного дела (схема 15). Дело года без дела (импорт,
           -- слияние, до перехода) сливается с любым — оставляется то, у
           -- которого дело есть.
           AND (k.arch_id IS c.arch_id OR k.arch_id IS NULL OR c.arch_id IS NULL)
           AND coalesce(trim(k.archive), '') = coalesce(trim(c.archive), '')
           AND coalesce(trim(k.fond), '') = coalesce(trim(c.fond), '')
           AND coalesce(trim(k.opis), '') = coalesce(trim(c.opis), '')
           AND coalesce(trim(k.delo), '') = coalesce(trim(c.delo), '')
           AND coalesce(trim(k.church), '') = coalesce(trim(c.church), '')
           AND coalesce(trim(k.village), '') = coalesce(trim(c.village), '')
           AND coalesce(trim(k.uyezd), '') = coalesce(trim(c.uyezd), '')
           AND coalesce(trim(k.guberniya), '') = coalesce(trim(c.guberniya), '')
         ORDER BY k.arch_id IS NULL, (SELECT count(*) FROM entry e WHERE e.case_id = k.id) DESC, k.id
         LIMIT 1) AS keep
  FROM mk_case c WHERE c.year IS NOT NULL;

-- @case_twin_move
UPDATE entry SET case_id = :keep WHERE case_id = :id;

-- @case_twin_clergy
-- Причт дубля — оставляемому делу, если у того своего нет (ревьюер
-- 30.11.2026: причт уходил вместе с делом по ON DELETE CASCADE).
UPDATE clergy SET case_id = :keep
 WHERE case_id = :id AND NOT EXISTS (SELECT 1 FROM clergy WHERE case_id = :keep);

-- @case_twin_fill
-- Индексатор и примечание дубля — туда же, если у оставляемого пусто.
UPDATE mk_case SET
  indexer = coalesce(nullif(trim(indexer), ''), (SELECT d.indexer FROM mk_case d WHERE d.id = :id)),
  note    = coalesce(nullif(trim(note), ''), (SELECT d.note FROM mk_case d WHERE d.id = :id))
 WHERE id = :keep;

-- @infant_mother_surname_candidates
-- Записи о смерти, где умершему без фамилии и отчества, может быть, нужна
-- фамилия матери (Бэклог р. 3 п. 58); окончательно решает
-- records::with_mother_surname.
SELECT DISTINCT d.entry_id
  FROM person_mention d
  JOIN person_mention r ON r.entry_id = d.entry_id AND r.role_code LIKE 'deceased\_%' ESCAPE '\'
                       AND substr(trim(r.kinship), 1, 4) IN ('мать', 'Мать') AND trim(coalesce(r.surname, '')) <> ''
 WHERE d.role_code = 'deceased' AND trim(coalesce(d.surname, '')) = '' AND trim(coalesce(d.patronymic, '')) = ''
   AND trim(coalesce(d.first_name, '')) <> ''
-- Ребёнок в «Рождениях» без отца (Роман 07.12.2026, п. 93).
UNION
SELECT DISTINCT c.entry_id
  FROM person_mention c
  JOIN person_mention m ON m.entry_id = c.entry_id AND m.role_code = 'mother'
                       AND trim(coalesce(m.surname, '')) <> ''
 WHERE c.role_code = 'child' AND trim(coalesce(c.surname, '')) = '' AND trim(coalesce(c.patronymic, '')) = ''
   AND trim(coalesce(c.first_name, '')) <> ''
   -- Отец с именем или фамилией — не кандидат: иначе отбор брал почти все
   -- рождения и проверял их при каждом открытии прихода (ревьюер 07.12.2026).
   AND NOT EXISTS (SELECT 1 FROM person_mention f WHERE f.entry_id = c.entry_id AND f.role_code = 'father'
                     AND (trim(coalesce(f.first_name, '')) <> '' OR trim(coalesce(f.surname, '')) <> ''));

-- @case_twin_drop
DELETE FROM mk_case WHERE id = :id;

-- @case_sections
-- Разделы, набранные в деле (1 — рождения, 2 — браки, 3 — смерти): слияние
-- различает «то же дело с опечаткой в ФОД» и «дело другого раздела»
-- (Бэклог р. 3 п. 13).
SELECT DISTINCT section FROM entry WHERE case_id = :id;

-- @case_count
SELECT count(*) FROM mk_case;

-- @case_other_of_year
-- Другое дело того же года с записями того же раздела (больше записей —
-- первым): запись легла в новое дело, а этот раздел года уже набирался с
-- другими реквизитами — похоже, вернулись к году и забыли его ФОД (ревьюер
-- 23.11.2026). Другой раздел с другим ФОД (рождения Д.4, смерти Д.6) — так
-- и задумано, не сюда.
SELECT c.id FROM mk_case c
 WHERE c.year = :year AND c.id <> :id
   AND EXISTS (SELECT 1 FROM entry e WHERE e.case_id = c.id AND e.section = :section)
 ORDER BY (SELECT count(*) FROM entry e WHERE e.case_id = c.id) DESC, c.id
 LIMIT 1;

-- @case_drop_if_empty
-- Дело, из которого ушла последняя запись (правка «изменить» реквизиты),
-- — по номеру, не по году: у года бывает несколько дел (задача 16).
DELETE FROM mk_case
 WHERE id = :id
   AND NOT EXISTS (SELECT 1 FROM entry e WHERE e.case_id = mk_case.id)
   AND (SELECT count(*) FROM mk_case) > 1;

-- @case_spread_key
-- Текущие реквизиты сохранены (задача 16): ключ прихода и индексатор — на
-- все дела, как у «Сохранить дело». Архив — нет: уже набранные записи не
-- меняются.
UPDATE mk_case SET parish_key = :parish_key, indexer = :indexer;

-- @case_list
-- Дела прихода для экрана «Дело» (задача 16): год, реквизиты, число записей.
SELECT c.id, c.year, c.archive, c.fond, c.opis, c.delo, c.church, c.village, c.uyezd, c.guberniya,
       (SELECT count(*) FROM entry e WHERE e.case_id = c.id) AS entries
  FROM mk_case c
 ORDER BY c.year IS NULL, c.year, c.id;

-- @case_fix
-- «Исправить реквизиты» дела (задача 16): опечатка в ФОД — у всех записей
-- этого дела. Год, ключ прихода и индексатор дела не меняются.
UPDATE mk_case
   SET archive = :archive, fond = :fond, opis = :opis, delo = :delo, church = :church,
       village = :village, uyezd = :uyezd, guberniya = :guberniya, updated_at = datetime('now')
 WHERE id = :id;

-- ============================================================================
--  Архивные дела (схема 15, спека 2026-12-01-dela-arhivnye, Роман 01.12.2026):
--  дело — архивное дело, год и раздел — у записи. Записи одного года лежат в
--  «деле года» (mk_case) этого дела; реквизиты дела копируются во все его
--  дела года. Логика — src-tauri/core/src/cases.rs.
-- ============================================================================

-- @arch_orphans
-- Дела года без архивного дела: старая база (переход), импорт, слияние.
SELECT c.id, c.year, c.archive, c.fond, c.opis, c.delo, c.church, c.village, c.uyezd, c.guberniya
  FROM mk_case c
 WHERE c.arch_id IS NULL OR NOT EXISTS (SELECT 1 FROM arch_case a WHERE a.id = c.arch_id)
 ORDER BY c.year IS NULL, c.year, c.id;

-- @arch_find_reqs
-- Архивное дело с этими реквизитами — только при непустом номере дела (дела
-- без номера не склеиваются: шифр неизвестен). Пустое = пустое, без пробелов
-- по краям. :skip — кроме этого дела (проверка «такое дело уже есть»).
SELECT a.id FROM arch_case a
 WHERE :delo <> '' AND a.id <> :skip
   AND coalesce(trim(a.archive), '') = :archive AND coalesce(trim(a.fond), '') = :fond AND coalesce(trim(a.opis), '') = :opis
   AND coalesce(trim(a.delo), '') = :delo AND coalesce(trim(a.church), '') = :church AND coalesce(trim(a.village), '') = :village
   AND coalesce(trim(a.uyezd), '') = :uyezd AND coalesce(trim(a.guberniya), '') = :guberniya
   AND coalesce(a.doc_kind, '') = ''  -- дела года — только к метрическим делам (схема 18)
 ORDER BY a.id LIMIT 1;

-- @arch_find_cipher
-- Двойник дела в окне «Новое дело» / «Исправить»: тот же шифр — архив,
-- фонд, опись и номер дела; церковь и село не сравниваются (Олег и Роман
-- 03.12.2026, Бэклог р. 3 п. 76). Номер дела пуст — двойника нет; нет ни
-- архива, ни фонда — тоже (одно «дело 5» с любым «делом 5» не склеивается,
-- проверяющий 03.12.2026).
SELECT a.id FROM arch_case a
 WHERE :delo <> '' AND (:archive <> '' OR :fond <> '') AND a.id <> :skip
   AND coalesce(trim(a.archive), '') = :archive AND coalesce(trim(a.fond), '') = :fond AND coalesce(trim(a.opis), '') = :opis
   AND coalesce(trim(a.delo), '') = :delo
   AND coalesce(a.doc_kind, '') = :doc_kind  -- список не склеивается с метрикой (схема 18)
 ORDER BY a.id LIMIT 1;

-- @arch_insert
INSERT INTO arch_case (archive, fond, opis, delo, church, village, uyezd, guberniya, title, title_manual, updated_at,
                       doc_kind, list_title, list_year, volost)
VALUES (:archive, :fond, :opis, :delo, :church, :village, :uyezd, :guberniya, :title, :title_manual, datetime('now'),
        :doc_kind, :list_title, :list_year, :volost);

-- @arch_update
-- «Исправить»: реквизиты и название. Пустое название — снова считает программа.
UPDATE arch_case
   SET archive = :archive, fond = :fond, opis = :opis, delo = :delo, church = :church, village = :village,
       uyezd = :uyezd, guberniya = :guberniya, title = :title, title_manual = :title_manual,
       list_title = :list_title, list_year = :list_year, volost = :volost,
       updated_at = datetime('now')
 WHERE id = :id;

-- @arch_fill_empty
-- Объединение по шифру (п. 76): у остающегося дела пустые церковь, село,
-- уезд и губерния берутся из уходящего; заполненные остаются (ревьюер
-- 03.12.2026: иначе arch_spread стирал набранное в делах года).
UPDATE arch_case
   SET church = coalesce(nullif(trim(church), ''), :church),
       village = coalesce(nullif(trim(village), ''), :village),
       uyezd = coalesce(nullif(trim(uyezd), ''), :uyezd),
       guberniya = coalesce(nullif(trim(guberniya), ''), :guberniya),
       volost = coalesce(nullif(trim(volost), ''), :volost)
 WHERE id = :keep;

-- @arch_spread
-- Реквизиты дела — во все его дела года (их читают выгрузка, поиск, слияние).
UPDATE mk_case
   SET archive = (SELECT a.archive FROM arch_case a WHERE a.id = :id),
       fond = (SELECT a.fond FROM arch_case a WHERE a.id = :id),
       opis = (SELECT a.opis FROM arch_case a WHERE a.id = :id),
       delo = (SELECT a.delo FROM arch_case a WHERE a.id = :id),
       church = (SELECT a.church FROM arch_case a WHERE a.id = :id),
       village = (SELECT a.village FROM arch_case a WHERE a.id = :id),
       uyezd = (SELECT a.uyezd FROM arch_case a WHERE a.id = :id),
       guberniya = (SELECT a.guberniya FROM arch_case a WHERE a.id = :id),
       updated_at = datetime('now')
 WHERE arch_id = :id;

-- @arch_set_case
UPDATE mk_case SET arch_id = :arch WHERE id = :id;

-- @arch_by_id
SELECT id, archive, fond, opis, delo, church, village, uyezd, guberniya, title, title_manual, done,
       doc_kind, list_title, list_year, volost
  FROM arch_case WHERE id = :id;

-- @arch_set_done
-- «Набрано» / «Вернуть в работу» (схема 17, Олег 02.12.2026): 1 — набрано,
-- пусто — в работе.
UPDATE arch_case SET done = :done, updated_at = datetime('now') WHERE id = :id;

-- @arch_all
SELECT id, archive, fond, opis, delo, church, village, uyezd, guberniya, title, title_manual, done,
       doc_kind, list_title, list_year, volost
  FROM arch_case ORDER BY id;

-- @arch_counts
-- Записей по годам книги и разделам у каждого дела — для списка «Дела» и
-- названия. Год — год дела года (книги), как в «Делах прихода».
SELECT c.arch_id, c.year, e.section, count(*)
  FROM entry e JOIN mk_case c ON c.id = e.case_id
 WHERE c.arch_id IS NOT NULL
 GROUP BY c.arch_id, c.year, e.section
 ORDER BY c.arch_id, c.year IS NULL, c.year, e.section;

-- @arch_set_title
UPDATE arch_case SET title = :title WHERE id = :id AND coalesce(title_manual, 0) = 0;

-- @open_year_counts
-- Смена года на форме (case_open_year): записи года внутри дела вкладки (:arch
-- пуст — во всём приходе), есть ли дело года, последний год с записями, записи
-- года по разделам и записи прошлого года. Прежде — пять запросов прямо в
-- main.rs (ревьюер 01.12.2026, Бэклог р. 3 п. 67).
SELECT (SELECT count(*) FROM entry e JOIN mk_case c ON c.id = e.case_id
         WHERE c.year = :year AND (:arch IS NULL OR c.arch_id = :arch)) AS entries,
       (SELECT count(*) FROM mk_case WHERE year = :year AND (:arch IS NULL OR arch_id = :arch)) AS cases,
       (SELECT max(c.year) FROM entry e JOIN mk_case c ON c.id = e.case_id
         WHERE (:arch IS NULL OR c.arch_id = :arch)) AS last,
       (SELECT count(*) FROM entry e JOIN mk_case c ON c.id = e.case_id
         WHERE c.year = :year AND e.section = 1 AND (:arch IS NULL OR c.arch_id = :arch)) AS births,
       (SELECT count(*) FROM entry e JOIN mk_case c ON c.id = e.case_id
         WHERE c.year = :year AND e.section = 2 AND (:arch IS NULL OR c.arch_id = :arch)) AS marriages,
       (SELECT count(*) FROM entry e JOIN mk_case c ON c.id = e.case_id
         WHERE c.year = :year AND e.section = 3 AND (:arch IS NULL OR c.arch_id = :arch)) AS deaths,
       (SELECT count(*) FROM entry e JOIN mk_case c ON c.id = e.case_id
         WHERE c.year = :year - 1 AND (:arch IS NULL OR c.arch_id = :arch)) AS before;

-- @arch_year_case
-- Дело года внутри дела: записи года :year (NULL — без года) ложатся сюда.
-- Их несколько (импорт) — с бо́льшим числом записей.
SELECT c.id FROM mk_case c
 WHERE c.arch_id = :arch AND c.year IS :year
 ORDER BY (SELECT count(*) FROM entry e WHERE e.case_id = c.id) DESC, c.id
 LIMIT 1;

-- @arch_latest_case
-- Запись без года — в дело года последнего года дела.
SELECT id FROM mk_case WHERE arch_id = :arch ORDER BY year IS NULL, year DESC, id DESC LIMIT 1;

-- @arch_new_year_case
-- Новое дело года внутри дела: реквизиты дела, ключ прихода и индексатор —
-- общие (последнего дела года прихода).
INSERT INTO mk_case (archive, fond, opis, delo, church, village, uyezd, guberniya, year,
                     parish_key, indexer, arch_id, updated_at)
SELECT a.archive, a.fond, a.opis, a.delo, a.church, a.village, a.uyezd, a.guberniya, :year,
       :parish_key, (SELECT indexer FROM mk_case WHERE coalesce(trim(indexer), '') <> '' ORDER BY updated_at DESC, id DESC LIMIT 1),
       a.id, datetime('now')
  FROM arch_case a WHERE a.id = :arch;

-- @arch_of_case
SELECT arch_id FROM mk_case WHERE id = :id;

-- @entries_out_of_year
-- Записи не в деле своего года (Бэклог р. 3 п. 119, Мария 14.12.2026):
-- импорт до 14.12.2026 клал многолетнее дело (один шифр) в одно дело года —
-- самого частого. Год записи — год обряда, нет его — события; на месте
-- запись, если год её дела — год обряда или год события (крещение «в
-- следующем году» лежит в деле года рождения). Дело года без архивного
-- дела не трогается.
SELECT e.id, m.arch_id, coalesce(e.rite_year, e.event_year), m.id
  FROM entry e JOIN mk_case m ON m.id = e.case_id
 WHERE m.arch_id IS NOT NULL
   AND coalesce(e.rite_year, e.event_year) IS NOT NULL
   AND (m.year IS NULL OR (m.year IS NOT e.rite_year AND m.year IS NOT e.event_year))
 ORDER BY e.id;

-- @case_indexer_from
-- Только что заведённое дело года — индексатор того дела, откуда пришли записи.
UPDATE mk_case SET indexer = (SELECT indexer FROM mk_case WHERE id = :from)
 WHERE id = :id AND NOT EXISTS (SELECT 1 FROM entry WHERE case_id = :id)
   AND (SELECT indexer FROM mk_case WHERE id = :from) IS NOT NULL;

-- @entry_move_case
UPDATE entry SET case_id = :case WHERE id = :id;

-- @arch_entries
-- Записи дела: метрики и строки списка (схема 18) — дело с ними не удаляется.
SELECT (SELECT count(*) FROM entry e JOIN mk_case c ON c.id = e.case_id WHERE c.arch_id = :id)
     + (SELECT count(*) FROM list_row WHERE arch_id = :id);

-- @arch_drop_years
-- Пустые дела года удаляемого дела (их причт уходит каскадом).
DELETE FROM mk_case
 WHERE arch_id = :id AND NOT EXISTS (SELECT 1 FROM entry e WHERE e.case_id = mk_case.id);

-- @arch_drop
DELETE FROM arch_case WHERE id = :id;

-- @arch_forget
-- Настройки дела :id — папка, вид листов, места вкладок, дело вкладки —
-- уходят вместе с делом: номер без AUTOINCREMENT достанется следующему
-- новому делу, и оно получило бы чужую папку (проверяющий 01.12.2026).
DELETE FROM setting
 WHERE key GLOB ('scan_*case_' || :id)
    OR key GLOB ('scan_*case_' || :id || '_*')
    OR (key GLOB 'tab_case_*' AND value = CAST(:id AS TEXT));

-- @arch_move
-- Объединение дел: дела года :id переходят к :keep.
UPDATE mk_case SET arch_id = :keep WHERE arch_id = :id;

-- @arch_last_of_section
-- Дело последней записи раздела — дело вкладки по умолчанию.
SELECT c.arch_id FROM entry e JOIN mk_case c ON c.id = e.case_id
 WHERE e.section = :section AND c.arch_id IS NOT NULL
 ORDER BY e.id DESC LIMIT 1;

-- @arch_last_created
-- Последнее заведённое дело своего вида: вкладкам метрик — метрическое,
-- вкладке «Список» (раздел 4) — список (схема 18).
SELECT id FROM arch_case WHERE (coalesce(doc_kind, '') = 'list') = (:section = 4)
 ORDER BY created_at DESC, id DESC LIMIT 1;

-- @list_last_arch
-- Дело последней набранной строки списка — дело вкладки «Список» по умолчанию.
SELECT arch_id FROM list_row ORDER BY id DESC LIMIT 1;

-- @arch_entries_total
-- Есть ли записи в приходе — копия перед переходом нужна только тогда.
SELECT count(*) FROM entry;

-- @arch_scan_files
-- Сканы записей дела — мягкая проверка при смене папки дела (спека п. 22).
SELECT DISTINCT e.scan_file FROM entry e JOIN mk_case c ON c.id = e.case_id
 WHERE c.arch_id = :arch AND trim(coalesce(e.scan_file, '')) <> ''
-- И строки дела-списка (схема 18; ревьюер 09.12.2026).
UNION SELECT l.scan_file FROM list_row l
 WHERE l.arch_id = :arch AND trim(coalesce(l.scan_file, '')) <> '';

-- @arch_years_of
SELECT DISTINCT year FROM mk_case WHERE arch_id = :arch AND year IS NOT NULL ORDER BY year;

-- @arch_entry_years_of
-- Годы дела, где есть записи. Пустое дело года (его заводила прежняя
-- программа при смене года — у Олега 1914 год с номером дела 1858 года) своей
-- папкой лет переходу не мешает (Бэклог р. 3 п. 70, 03.12.2026).
SELECT DISTINCT c.year FROM mk_case c
 WHERE c.arch_id = :arch AND c.year IS NOT NULL
   AND EXISTS (SELECT 1 FROM entry e WHERE e.case_id = c.id)
 ORDER BY c.year;

-- @arch_scan_strip
-- Папка дела сменилась на её вложенную папку :prefix («1858/»): у записей
-- дела путь внутри папки дела теряет эту часть (п. 70).
UPDATE entry SET scan_file = substr(scan_file, length(:prefix) + 1)
 WHERE case_id IN (SELECT id FROM mk_case WHERE arch_id = :arch)
   AND substr(scan_file, 1, length(:prefix)) = :prefix
   AND length(scan_file) > length(:prefix);

-- @arch_scan_add
-- Папка дела сменилась на папку над ней: к пути записей — путь от новой
-- папки до прежней (п. 70). :stay — JSON-массив листов, чей путь уже от новой
-- папки (cases::added_stays, п. 260): их не трогаем.
UPDATE entry SET scan_file = :prefix || scan_file
 WHERE case_id IN (SELECT id FROM mk_case WHERE arch_id = :arch)
   AND trim(coalesce(scan_file, '')) <> ''
   AND scan_file NOT IN (SELECT value FROM json_each(:stay));

-- @list_scan_strip
-- То же у строк дела-списка (схема 18).
UPDATE list_row SET scan_file = substr(scan_file, length(:prefix) + 1)
 WHERE arch_id = :arch
   AND substr(scan_file, 1, length(:prefix)) = :prefix
   AND length(scan_file) > length(:prefix);

-- @list_scan_add
UPDATE list_row SET scan_file = :prefix || scan_file
 WHERE arch_id = :arch AND trim(coalesce(scan_file, '')) <> ''
   AND scan_file NOT IN (SELECT value FROM json_each(:stay));

-- @list_place_rename
-- Пункт переименовали или объединили: НП над строками списков (схема 18).
UPDATE list_row SET place = :name WHERE place = :old_name;

-- @list_rows_all
-- Все строки списков с колонками дела — для правки мест в значениях колонок.
SELECT l.id, l.vals, a.list_columns FROM list_row l JOIN arch_case a ON a.id = l.arch_id;

-- @list_rows_places
-- Пункты строк списков (п. 225): НП над строкой и колонки мест в значениях.
SELECT l.place, l.vals, a.list_columns FROM list_row l JOIN arch_case a ON a.id = l.arch_id;

-- @list_rows_values
-- Подсказки колонок списка (спринт И, 21.12.2026): значения всех строк
-- списков прихода с полом строки; колонки — у дела.
SELECT l.arch_id, l.vals, l.gender, a.list_columns FROM list_row l JOIN arch_case a ON a.id = l.arch_id;

-- @list_value_kind_add
-- Перечень значений колонки списка (`list:<ключ>`) — общий для приходов:
-- сверка разносит строки lookup только видов из lookup_kind.
INSERT OR IGNORE INTO lookup_kind (kind, title) VALUES (:kind, :title);

-- @list_value_add
INSERT INTO lookup (kind, value, value_norm, origin)
SELECT :kind, :value, :value_norm, 'user'
 WHERE NOT EXISTS (SELECT 1 FROM lookup WHERE kind = :kind AND value_norm = :value_norm);

-- @list_value_lookup
SELECT value FROM lookup WHERE kind = :kind;

-- @list_vals_set
UPDATE list_row SET vals = :vals WHERE id = :id;

-- @arch_scan_prefix
-- Переход (п. 27): папки лет одного дела — вложенные в общей папке дела; к
-- скану записи года дописывается путь от папки дела до папки года.
UPDATE entry SET scan_file = :prefix || scan_file
 WHERE case_id IN (SELECT id FROM mk_case WHERE arch_id = :arch AND year = :year)
   AND trim(coalesce(scan_file, '')) <> '' AND instr(scan_file, '/') = 0;

-- @arch_common_key
-- Ключ прихода для частот подсказок — общий для всех дел года.
SELECT parish_key FROM mk_case WHERE coalesce(parish_key, '') <> '' ORDER BY id LIMIT 1;

-- @entry_insert
INSERT INTO entry (case_id, section, page, no_male, no_female,
                   event_day, event_month, event_year,
                   rite_day, rite_month, rite_year, note, uncertain, created_by, scan_file, burial_place)
VALUES (:case_id, :section, :page, :no_male, :no_female,
        :event_day, :event_month, :event_year,
        :rite_day, :rite_month, :rite_year, :note, :uncertain, :created_by, :scan_file, :burial_place);

-- @entry_update
UPDATE entry SET case_id = :case_id, page = :page, no_male = :no_male, no_female = :no_female,
                 event_day = :event_day, event_month = :event_month, event_year = :event_year,
                 rite_day = :rite_day, rite_month = :rite_month, rite_year = :rite_year,
                 note = :note, uncertain = :uncertain, burial_place = :burial_place,
                 -- :keep_scan = 1 — вызывающий поля скана не прислал: привязка
                 -- записи к развороту остаётся как была (12.10.2026).
                 scan_file = CASE WHEN :keep_scan THEN scan_file ELSE :scan_file END,
                 updated_at = datetime('now')
 WHERE id = :id;

-- @entry_place_in_book
-- Дело, год книги и раздел записи — сохранение решает, менять ли дело, а
-- удаление — какой список обновить (п. 151: запросы — здесь, не в Rust).
SELECT case_id, coalesce(rite_year, event_year), section FROM entry WHERE id = :id;

-- @mentions_before_edit
-- Люди записи до правки — их вклад в память подсказок снимается перед
-- сохранением новых (Роман 20.10.2026: исправленная опечатка «Павлоа»,
-- «Владимир Ремов» оставалась в подсказках и в списке причта навсегда).
-- С 17.11.2026 (п. 150) — и всё остальное, что сохранение кладёт в частоты:
-- звание, НП, причина смерти, родство, «каким браком», вероисповедание.
SELECT m.role_code, m.first_name, m.patronymic, m.surname, m.rank, p.name, e.case_id,
       m.gender, m.kinship, m.death_cause, m.marriage_order, m.confession, m.kin_of
  FROM person_mention m JOIN entry e ON e.id = m.entry_id LEFT JOIN place p ON p.id = m.place_id
 WHERE m.entry_id = :entry_id;

-- @burial_before_edit
-- Где погребён (п. 113) — до правки: вклад в частоты снимается, как у людей записи.
SELECT burial_place, case_id FROM entry WHERE id = :id;

-- @usage_unbump
-- Обратное usage_bump: частота минус один; дошла до нуля — строки нет.
-- Значение из архива Excel или из других записей остаётся: его частота
-- больше единицы.
UPDATE usage_stat SET count = count - 1
 WHERE kind = :kind AND scope = :scope AND scope_key = :scope_key AND value = :value;

-- @usage_drop_empty
DELETE FROM usage_stat WHERE kind = :kind AND value = :value AND count <= 0;

-- @lookup_drop_orphan
-- Перечень, пополненный набором, теряет значение, которого больше нет ни в
-- частотах, ни в записях. Значения поставки (origin = 'seed') не трогаются.
DELETE FROM lookup
 WHERE kind = :kind AND value = :value AND origin = 'user'
   AND NOT EXISTS (SELECT 1 FROM usage_stat u WHERE u.kind = :kind AND u.value = :value)
   AND NOT EXISTS (SELECT 1 FROM person_mention m
                    WHERE (:kind = 'first_name' AND m.first_name = :value)
                       OR (:kind = 'surname' AND m.surname = :value)
                       OR (:kind = 'patronymic' AND m.patronymic = :value));

-- @person_unremember
UPDATE person_index SET uses = uses - 1
 WHERE iof = :iof AND place = coalesce(:place, '') AND rank = coalesce(:rank, '');

-- @person_drop_empty
DELETE FROM person_index WHERE iof = :iof AND uses <= 0;

-- @spouse_unremember
UPDATE spouse_index SET uses = uses - 1 WHERE husband_norm = :husband_norm AND wife_iof = :wife_iof;

-- @spouse_drop_empty
DELETE FROM spouse_index WHERE husband_norm = :husband_norm AND wife_iof = :wife_iof AND uses <= 0;

-- @clergy_unremember
UPDATE clergy_index SET uses = uses - 1 WHERE iof = :iof AND rank = coalesce(:rank, '');

-- @clergy_drop_empty
DELETE FROM clergy_index WHERE iof = :iof AND uses <= 0;

-- @mentions_clear
-- Персоны записи переписываются целиком: так проще и надёжнее, чем сверять
-- построчно, а записей на одну правку немного.
DELETE FROM person_mention WHERE entry_id = :entry_id;

-- @mention_insert
INSERT INTO person_mention
    (entry_id, role_code, sort_order, surname, first_name, patronymic,
     surname_modern, first_name_modern, patronymic_modern, maiden_surname,
     gender, rank, confession, place_id, note, uncertain,
     birth_year_from, birth_year_to, age_years, marriage_order, kinship, kin_of,
     age_months, age_weeks, age_days, age_text, death_cause)
VALUES (:entry_id, :role_code, :sort_order, :surname, :first_name, :patronymic,
        :surname_modern, :first_name_modern, :patronymic_modern, :maiden_surname,
        :gender, :rank, :confession, :place_id, :note, :uncertain,
        :birth_year_from, :birth_year_to, :age_years, :marriage_order, :kinship, :kin_of,
        :age_months, :age_weeks, :age_days, :age_text, :death_cause);

-- @place_find
-- Если строк с одним названием несколько («двойник» без подробностей рядом
-- с пунктом поставки), запись ссылается на самую полную — иначе в выгрузке
-- у персоны не было бы полного места (ревьюер #40, Роман 01.10.2026).
-- Правило «лучшей строки» одно на всю программу (place_find, place_get,
-- выгрузка, migrate.sql, parish_sync.sql): сначала строка с полным местом,
-- затем с типом, затем не из архива, затем самая ранняя.
SELECT id, name FROM place WHERE name_norm = :name_norm
 ORDER BY (full_location IS NULL OR trim(full_location) = ''),
          (np_type IS NULL OR trim(np_type) = ''), (origin = 'archive'), id LIMIT 1;

-- @place_directory
-- Справочник населённых пунктов (задача 9, 26.11.2026): одна строка на
-- название — лучшая по правилу place_find; записей — по всем строкам с этим
-- названием (двойники одного пункта), одним проходом; запись с отцом и
-- матерью из одного пункта — одна (как place_merge_uses). Строки списков —
-- тоже записи (п. 226): пункт у них — текстом, в «Место жительства» и в
-- колонках-местах; строка с двумя одинаковыми местами — одна.
WITH list_places AS (
  SELECT l.id, trim(l.place) AS name FROM list_row l WHERE trim(coalesce(l.place, '')) <> ''
  UNION
  SELECT l.id, trim(json_extract(CASE WHEN json_valid(l.vals) THEN l.vals END, '$."' || json_extract(c.value, '$.id') || '"'))
    FROM list_row l JOIN arch_case a ON a.id = l.arch_id, json_each(CASE WHEN json_valid(a.list_columns) THEN a.list_columns ELSE '[]' END) c
   WHERE json_extract(c.value, '$.kind') IN ('residence', 'birthplace', 'registry')
), found AS (
  SELECT q.name_norm, count(DISTINCT m.entry_id) AS n
    FROM person_mention m JOIN place q ON q.id = m.place_id
   GROUP BY q.name_norm
  UNION ALL
  SELECT q.name_norm, count(DISTINCT lp.id)
    FROM list_places lp JOIN (SELECT DISTINCT name, name_norm FROM place) q ON q.name = lp.name
   GROUP BY q.name_norm
), uses AS (
  SELECT name_norm, sum(n) AS n FROM found GROUP BY name_norm
)
SELECT p.name, p.np_type, p.volost, p.uyezd, p.guberniya, p.familio_url, coalesce(u.n, 0)
  FROM place p LEFT JOIN uses u ON u.name_norm = p.name_norm
 WHERE p.id = (SELECT x.id FROM place x WHERE x.name_norm = p.name_norm
                ORDER BY (x.full_location IS NULL OR trim(x.full_location) = ''),
                         (x.np_type IS NULL OR trim(x.np_type) = ''), (x.origin = 'archive'), x.id
                LIMIT 1)
 ORDER BY p.name_norm;

-- @place_insert
-- Населённый пункт заводится по первому упоминанию — запасной путь, если
-- карточка (place_save) почему-то не открылась и НП дошёл до сохранения
-- записи неизвестным. Подробности тогда пусты, дозаполняются позже.
INSERT INTO place (name, name_norm, origin) VALUES (:name, :name_norm, 'user');

-- @place_save
-- Карточка населённого пункта при первом вводе (Роман, приоритет 2 от
-- 23.09.2026): губерния и уезд по умолчанию из дела, тип, волость, ссылка
-- на Familio. short/full_location собираются здесь же — как в place.csv
-- из Excel, чтобы выгрузка не различала свои и перенесённые места.
-- :name — название в программе, у деревни-тёзки с комментарием:
-- «Хмельничное (Столпино)»; :clean — чистое название, из него собираются
-- краткое и полное место: в выгрузки комментарий не идёт (Роман 06.10.2026).
INSERT INTO place (name, name_norm, np_type, guberniya, uyezd, volost,
                   short_location, full_location, familio_url, origin, updated_at, comment)
VALUES (:name, :name_norm, :np_type, :guberniya, :uyezd, :volost,
        trim(coalesce(:np_type, '') || ' ' || :clean),
        trim(coalesce(:np_type, '') || ' ' || :clean)
          || CASE WHEN :volost    IS NULL OR :volost    = '' THEN '' ELSE ', ' || :volost    || ' волость'  END
          || CASE WHEN :uyezd     IS NULL OR :uyezd     = '' THEN '' ELSE ', ' || :uyezd     || ' уезд'     END
          || CASE WHEN :guberniya IS NULL OR :guberniya = '' THEN '' ELSE ', ' || :guberniya || ' губерния' END,
        :familio_url, 'user', strftime('%Y-%m-%d %H:%M:%f', 'now'), :comment);

-- @place_get
-- Карточка известного пункта на правку (Роман 24.09.2026: «должна быть
-- возможность отредактировать НП, вдруг при вводе пользователь совершил ошибку»).
-- Порядок: если строк с одним названием несколько (поставка и архив), берётся
-- самая полная — не из архива, самая ранняя (техдолг, ревьюер 24.09.2026).
SELECT id, name, np_type, guberniya, uyezd, volost, familio_url, origin, coalesce(comment, '')
  FROM place WHERE name_norm = :name_norm
 ORDER BY (full_location IS NULL OR trim(full_location) = ''),
          (np_type IS NULL OR trim(np_type) = ''), (origin = 'archive'), id LIMIT 1;

-- @place_update
-- Правка карточки, включая название (Роман 25.09.2026: «да, вдруг
-- пользователь допустил ошибку в названии»). Записи ссылаются на пункт по id
-- и получают новое название сами; short/full_location пересобираются.
UPDATE place
   SET name = :name, name_norm = :name_norm,
       np_type = :np_type, guberniya = :guberniya, uyezd = :uyezd, volost = :volost,
       familio_url = :familio_url, updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now'),
       comment = :comment,
       short_location = trim(coalesce(:np_type, '') || ' ' || :clean),
       full_location = trim(coalesce(:np_type, '') || ' ' || :clean)
          || CASE WHEN :volost    IS NULL OR :volost    = '' THEN '' ELSE ', ' || :volost    || ' волость'  END
          || CASE WHEN :uyezd     IS NULL OR :uyezd     = '' THEN '' ELSE ', ' || :uyezd     || ' уезд'     END
          || CASE WHEN :guberniya IS NULL OR :guberniya = '' THEN '' ELSE ', ' || :guberniya || ' губерния' END
 WHERE id = :id;

-- @place_name_taken
-- Другой пункт с тем же названием — переименование в него запрещено.
SELECT name FROM place WHERE name_norm = :name_norm AND id <> :id LIMIT 1;

-- @place_renamed_remember
-- REPLACE: повторное переименование того же названия освежает время — по
-- нему сверка приходов понимает, что было позже: переименование или карточка.
INSERT OR REPLACE INTO place_renamed (old_norm, renamed_at) VALUES (:old_norm, strftime('%Y-%m-%d %H:%M:%f', 'now'));

-- @place_rename_persons_merge
-- Переименование в название, под которым этот же человек уже запомнен:
-- частоты складываются в строку с новым названием (техдолг после #36 —
-- раньше строка со старым названием просто оставалась, частоты терялись).
UPDATE person_index
   SET uses = uses + (SELECT sum(p2.uses) FROM person_index p2
                       WHERE p2.iof = person_index.iof AND p2.place = :old_name
                         AND p2.rank IS person_index.rank),
       last_used_at = nullif(max(coalesce(last_used_at, ''),
                          coalesce((SELECT max(p2.last_used_at) FROM person_index p2
                                     WHERE p2.iof = person_index.iof AND p2.place = :old_name
                                       AND p2.rank IS person_index.rank), '')), ''),
       -- Вероисповедание (схема 16) — своё, а нет его — уходящей строки
       -- (проверяющий 02.12.2026: удаляемая строка уносила его с собой).
       confession = coalesce(confession, (SELECT p2.confession FROM person_index p2
                                           WHERE p2.iof = person_index.iof AND p2.place = :old_name
                                             AND p2.rank IS person_index.rank AND p2.confession IS NOT NULL
                                           ORDER BY coalesce(p2.last_used_at, '') DESC LIMIT 1)),
       -- Пометки написания из книги (п. 115) — своя, а нет её — уходящей строки.
       doc_note = coalesce(doc_note, (SELECT p2.doc_note FROM person_index p2
                                       WHERE p2.iof = person_index.iof AND p2.place = :old_name
                                         AND p2.rank IS person_index.rank AND p2.doc_note IS NOT NULL
                                       ORDER BY coalesce(p2.last_used_at, '') DESC LIMIT 1))
 WHERE place = :name
   AND EXISTS (SELECT 1 FROM person_index p2
                WHERE p2.iof = person_index.iof AND p2.place = :old_name
                  AND p2.rank IS person_index.rank);

-- @place_rename_persons_drop
-- …и строка со старым названием уходит: её частоты уже в новой.
DELETE FROM person_index
 WHERE place = :old_name
   AND EXISTS (SELECT 1 FROM person_index p2
                WHERE p2.iof = person_index.iof AND p2.place = :name
                  AND p2.rank IS person_index.rank);

-- @place_rename_persons
-- Память подсказок хранит название текстом: персоны с местом, жёны, частоты
-- (три блока ниже). Без этого выбор персоны подставлял бы старое название,
-- которого в справочнике уже нет, и открывал карточку нового пункта.
UPDATE person_index SET place = :name WHERE place = :old_name
   AND NOT EXISTS (SELECT 1 FROM person_index p2
                    WHERE p2.iof = person_index.iof AND p2.place = :name
                      AND p2.rank IS person_index.rank);

-- @place_rename_spouses
UPDATE spouse_index SET wife_place = :name WHERE wife_place = :old_name;

-- @place_rename_usage_merge
-- Частоты места: то же слияние, что у персон (ключ — kind, scope, scope_key).
UPDATE usage_stat
   SET count = count + (SELECT u2.count FROM usage_stat u2
                         WHERE u2.kind = 'place' AND u2.value = :old_name
                           AND u2.scope = usage_stat.scope AND u2.scope_key = usage_stat.scope_key),
       last_used_at = nullif(max(coalesce(last_used_at, ''),
                          coalesce((SELECT u2.last_used_at FROM usage_stat u2
                                     WHERE u2.kind = 'place' AND u2.value = :old_name
                                       AND u2.scope = usage_stat.scope AND u2.scope_key = usage_stat.scope_key), '')), '')
 WHERE kind = 'place' AND value = :name
   AND EXISTS (SELECT 1 FROM usage_stat u2
                WHERE u2.kind = 'place' AND u2.value = :old_name
                  AND u2.scope = usage_stat.scope AND u2.scope_key = usage_stat.scope_key);

-- @place_rename_usage_drop
DELETE FROM usage_stat
 WHERE kind = 'place' AND value = :old_name
   AND EXISTS (SELECT 1 FROM usage_stat u2
                WHERE u2.kind = 'place' AND u2.value = :name
                  AND u2.scope = usage_stat.scope AND u2.scope_key = usage_stat.scope_key);

-- @place_rename_usage
UPDATE OR IGNORE usage_stat SET value = :name, value_norm = :name_norm
 WHERE kind = 'place' AND value = :old_name;

-- @place_merge_card
-- Объединение пунктов (спека 2026-10-20-obedinenie-punktov.md): карточка
-- одного из двух пунктов по id.
SELECT id, name, name_norm, coalesce(np_type, ''), coalesce(guberniya, ''), coalesce(uyezd, ''),
       coalesce(volost, ''), coalesce(familio_url, ''), coalesce(comment, '')
  FROM place WHERE id = :id;

-- @place_merge_uses
-- Сколько записей прихода стоит у пункта (у всех строк с этим названием) —
-- для выбора, какой пункт остаётся, и для отчёта. Со строками списков, как
-- в place_directory (п. 226).
WITH list_places AS (
  SELECT l.id, trim(l.place) AS name FROM list_row l WHERE trim(coalesce(l.place, '')) <> ''
  UNION
  SELECT l.id, trim(json_extract(CASE WHEN json_valid(l.vals) THEN l.vals END, '$."' || json_extract(c.value, '$.id') || '"'))
    FROM list_row l JOIN arch_case a ON a.id = l.arch_id, json_each(CASE WHEN json_valid(a.list_columns) THEN a.list_columns ELSE '[]' END) c
   WHERE json_extract(c.value, '$.kind') IN ('residence', 'birthplace', 'registry')
)
SELECT (SELECT count(DISTINCT m.entry_id) FROM person_mention m
          JOIN place p ON p.id = m.place_id
         WHERE p.name_norm = :name_norm)
     + (SELECT count(DISTINCT id) FROM list_places
         WHERE name IN (SELECT name FROM place WHERE name_norm = :name_norm));

-- @place_merge_old_names
-- Написания ушедшего пункта: память подсказок хранит название текстом.
SELECT DISTINCT name FROM place WHERE name_norm = :old_norm;

-- @place_merge_mentions
-- Записи ушедшего пункта — к оставшемуся (ко всем строкам с его названием).
UPDATE person_mention SET place_id = :keep_id
 WHERE place_id IN (SELECT id FROM place WHERE name_norm = :old_norm);

-- @place_merge_persons
UPDATE person SET place_id = :keep_id
 WHERE place_id IN (SELECT id FROM place WHERE name_norm = :old_norm);

-- @place_merge_cases
-- Село в деле хранится текстом — свои названия дел приход прочитает в Rust
-- (нормализация там), здесь только перечень.
SELECT id, village, coalesce(church, ''), coalesce(uyezd, ''), coalesce(guberniya, ''), coalesce(parish_key, '')
  FROM mk_case WHERE trim(coalesce(village, '')) <> '';

-- @place_merge_case_set
UPDATE mk_case SET village = :village, parish_key = :parish_key WHERE id = :id;

-- @place_merge_arch_villages
-- Сёла архивных дел (схема 15) — их тоже переводит объединение пунктов.
SELECT id, village FROM arch_case WHERE trim(coalesce(village, '')) <> '';

-- @place_merge_arch_set
UPDATE arch_case SET village = :village, updated_at = datetime('now') WHERE id = :id;

-- @place_merge_scope_merge
-- Частоты подсказок «по приходу» привязаны к ключу прихода, в котором есть
-- село: ключ сменился — частоты переходят вместе с ним. Значение, уже
-- запомненное под новым ключом, получает сумму (ревьюер 03.11.2026)…
UPDATE usage_stat
   SET count = count + (SELECT u2.count FROM usage_stat u2
                         WHERE u2.kind = usage_stat.kind AND u2.scope = 'parish'
                           AND u2.scope_key = :old_key AND u2.value = usage_stat.value)
 WHERE scope = 'parish' AND scope_key = :new_key
   AND EXISTS (SELECT 1 FROM usage_stat u2
                WHERE u2.kind = usage_stat.kind AND u2.scope = 'parish'
                  AND u2.scope_key = :old_key AND u2.value = usage_stat.value);

-- @place_merge_scope_drop
-- …и строка со старым ключом уходит.
DELETE FROM usage_stat
 WHERE scope = 'parish' AND scope_key = :old_key
   AND EXISTS (SELECT 1 FROM usage_stat u2
                WHERE u2.kind = usage_stat.kind AND u2.scope = 'parish'
                  AND u2.scope_key = :new_key AND u2.value = usage_stat.value);

-- @place_merge_scope
UPDATE usage_stat SET scope_key = :new_key WHERE scope = 'parish' AND scope_key = :old_key;

-- @place_merge_drop
DELETE FROM place WHERE name_norm = :old_norm;

-- @place_merged_remember
INSERT OR REPLACE INTO place_merged (old_norm, into_norm, merged_at)
VALUES (:old_norm, :into_norm, strftime('%Y-%m-%d %H:%M:%f', 'now'));

-- @place_merged_chain
-- Пункт, в который раньше объединяли другие, сам ушёл — те идут дальше, к
-- оставшемуся: «Б → В» после «А → Б» даёт «А → В».
UPDATE place_merged SET into_norm = :into_norm WHERE into_norm = :old_norm;

-- @place_merged_alive
-- Оставшийся пункт — живой: если когда-то его самого объединяли в другой,
-- та память больше не верна.
DELETE FROM place_merged WHERE old_norm = :into_norm;

-- @place_merged_into
-- Куда объединён пункт (п. 44: село текущих реквизитов идёт за объединением).
SELECT into_norm FROM place_merged WHERE old_norm = :old_norm;

-- @place_merged_pending
-- Все объединения: переводить ли записи и сёла дел прихода, решает
-- apply_merges — есть ли строка пункта или село дела с этим названием
-- (село сравнивается нормализацией в Rust; ревьюер 03.11.2026: село без
-- строки пункта иначе оставалось ушедшим названием).
SELECT old_norm, into_norm FROM place_merged;

-- @place_merged_target
-- Набрали название ушедшего пункта — первым в похожих идёт оставшийся.
SELECT p.name FROM place_merged m JOIN place p ON p.name_norm = m.into_norm
 WHERE m.old_norm = :name_norm
 ORDER BY (p.full_location IS NULL OR trim(p.full_location) = ''), p.id LIMIT 1;

-- @place_import_fill
-- Импорт из Excel-индексатора: подробности пункта с листа «НП» — пункту без
-- единой подробности. С 08.10.2026 пунктов в поставке нет, и без этого шага
-- пункты импортированного прихода оставались бы одними названиями: в
-- выгрузке Familio не было бы ни типа, ни уезда, ни ссылки. Заполненное или
-- поправленное человеком не трогается (то же условие, что было у
-- дозаполнения из поставки в migrate.sql).
UPDATE place
   SET np_type = :np_type, guberniya = :guberniya, uyezd = :uyezd, volost = :volost,
       short_location = coalesce(:short_location, short_location),
       full_location = coalesce(:full_location, full_location), familio_url = :familio_url
 WHERE id = :id
   AND trim(coalesce(np_type, '')) = '' AND trim(coalesce(guberniya, '')) = ''
   AND trim(coalesce(uyezd, '')) = '' AND trim(coalesce(volost, '')) = ''
   AND trim(coalesce(familio_url, '')) = ''
   AND (trim(coalesce(short_location, '')) = '' OR short_location = name)
   AND (trim(coalesce(full_location, '')) = '' OR full_location = name);

-- @place_import_kept
-- Пункт листа «НП» уже известен и со своими подробностями (пришёл из общего
-- файла приходов — одноимённая деревня другого прихода): подробности файла
-- его не меняют, но молчать об этом нельзя — строка идёт в отчёт импорта.
-- Здесь — что у пункта стоит сейчас, для сравнения с файлом.
SELECT coalesce(np_type, ''), coalesce(guberniya, ''), coalesce(uyezd, ''), coalesce(volost, '')
  FROM place WHERE id = :id;

-- @place_without_card
-- Пункты записей прихода без карточки: ни типа, ни уезда, ни губернии
-- (импорт Familio — пункта нет на листе location, долг п. 80, 21.10.2026).
-- Первая запись с ним — чтобы «Открыть запись» из списка на сверку.
SELECT p.name, min(m.entry_id), count(*)
  FROM person_mention m JOIN place p ON p.id = m.place_id
 WHERE trim(coalesce(p.np_type, '')) = '' AND trim(coalesce(p.uyezd, '')) = ''
   AND trim(coalesce(p.guberniya, '')) = ''
 GROUP BY p.name_norm
 ORDER BY p.name;

-- @place_import_insert
-- …и пункт листа «НП», которого в записях нет: справочник индексатора
-- переносится целиком — это деревни того же прихода, они понадобятся.
INSERT INTO place (name, name_norm, np_type, guberniya, uyezd, volost,
                   short_location, full_location, familio_url, origin)
VALUES (:name, :name_norm, :np_type, :guberniya, :uyezd, :volost,
        :short_location, :full_location, :familio_url, 'user');

-- @place_commented
-- Пункты с комментарием — деревни-тёзки: набрали «Хмельничное», а в
-- справочнике «Хмельничное (Столпино)» и «Хмельничное (Нежитино)» — карточка
-- нового пункта покажет их первыми среди похожих.
SELECT name, comment FROM place WHERE trim(coalesce(comment, '')) <> '';

-- @place_names
-- Все названия для поиска похожих («Букарина» → «Бухарино»): расстояние
-- считает приложение, здесь только перечень.
SELECT name, name_norm FROM place;

-- @alias_find
-- book = 1 — «как в книге» (п. 140): слово в записи остаётся, target — словарное.
SELECT target, gender, book FROM name_alias WHERE kind = :kind AND form_norm = :form_norm;

-- @alias_save
-- «Запомнить» в окне сверки: одно соответствие на написание, повторное
-- решение заменяет прежнее. Время — с долями секунды: «Удалить» и снова
-- «Запомнить» в одну секунду сверка иначе сочла бы удалённым (п. 34а).
INSERT OR REPLACE INTO name_alias (kind, form, form_norm, target, gender, created_at, book)
VALUES (:kind, :form, :form_norm, :target, :gender, strftime('%Y-%m-%d %H:%M:%f', 'now'), :book);

-- @alias_book_spelling
-- Написание из книги, связанное со словарём («Галофтифонова» →
-- «Галактионова»), — для подсказки персон (Бэклог р. 3 п. 115, Евгения: «если
-- я в следующий раз пишу Агафью Галофтифонову, то программа ее не видит»).
-- Слово целиком — точно; недописанное (последнее) — по началу, до трёх.
-- «Как в книге» (book = 1) и без цели — не замена: память хранит их как есть.
SELECT form, target FROM name_alias
 WHERE kind = :kind AND nullif(trim(target), '') IS NOT NULL AND coalesce(book, 0) = 0 AND target <> form
   AND (form_norm = :word OR (:typing = 1 AND form_norm LIKE :like ESCAPE '\'))
 ORDER BY form_norm = :word DESC, length(form), form
 LIMIT 3;

-- @alias_book_words
-- Слова «как в книге» — серая пометка в подсказке полей ИОФ (п. 140).
-- Прежние строки «как в книге» — цель равна написанию, без book.
SELECT kind, form FROM name_alias WHERE book = 1 OR target = form;

-- @alias_list
-- Блок «Запомненные написания» (задача 15): все соответствия прихода.
SELECT kind, form, form_norm, target, gender, book FROM name_alias ORDER BY form_norm, kind;

-- @alias_remove
-- «Удалить»: при следующем наборе написания окно сверки откроется снова.
DELETE FROM name_alias WHERE kind = :kind AND form_norm = :form_norm;

-- @alias_removed_mark
-- Отметка удаления в общем файле: сверка не вернёт соответствие из общего
-- файла и других приходов (parish_sync.sql, шаг 4). Время — с долями
-- секунды, как у alias_save (п. 34а); старое время без долей короче и при
-- сравнении строк — раньше любого времени той же секунды с долями.
INSERT INTO common.name_alias_removed (kind, form_norm, removed_at)
VALUES (:kind, :form_norm, strftime('%Y-%m-%d %H:%M:%f', 'now'))
    ON CONFLICT (kind, form_norm) DO UPDATE SET removed_at = excluded.removed_at;

-- @name_headwords
-- Имена-основы словаря для поиска похожих. Разговорные формы с base_name
-- («Марья» → «Мария») сюда не входят: соответствие ведёт к основе.
SELECT DISTINCT name, name_norm, gender FROM name_dict WHERE coalesce(base_name, '') = '';

-- @dict_name_prefix
-- Поиск в окне сверки — только по словарю (основы, без разговорных форм):
-- подсказка suggest_first_name смешивает словарь с набранным и с архивом
-- Excel, а цель соответствия обязана быть словарным именем, иначе оно так
-- и останется «не сверенным» (проверяющий 23.09.2026).
-- Старая форма («Иулиания», «Иоанн») цели не даёт, но по ней находится её
-- основа с пометкой: у Марии по «Иул» была только «Иулитта» (Бэклог р. 3
-- п. 116, 14.12.2026).
SELECT form, gender, max(note) AS note FROM (
  SELECT name AS form, gender, NULL AS note FROM name_dict
   WHERE coalesce(base_name, '') = '' AND name_norm LIKE :prefix ESCAPE '\'
     AND (:gender IS NULL OR gender = :gender)
  UNION ALL
  SELECT d.base_name, d.gender, d.name || ' — старая форма' FROM name_dict d
   WHERE coalesce(d.base_name, '') <> '' AND d.usage_note LIKE 'Стар%'
     AND d.name_norm LIKE :prefix ESCAPE '\'
     AND (:gender IS NULL OR d.gender = :gender)
     AND EXISTS (SELECT 1 FROM name_dict b WHERE b.name = d.base_name AND coalesce(b.base_name, '') = '')
) GROUP BY form, gender
 ORDER BY form LIMIT :limit;

-- @dict_patr_prefix
SELECT DISTINCT form, gender, NULL AS note FROM name_form
 WHERE kind IN ('patr_old_m', 'patr_old_f', 'patr_m', 'patr_f')
   AND form_norm LIKE :prefix ESCAPE '\'
   AND (:gender IS NULL OR gender = :gender)
 ORDER BY form LIMIT :limit;

-- @patr_forms
-- Формы отчеств для поиска похожих: старые («Иванов») и современные
-- («Иванович»), по полу.
SELECT DISTINCT form, form_norm, gender FROM name_form
 WHERE kind IN ('patr_old_m', 'patr_old_f', 'patr_m', 'patr_f');

-- @lookup_by_norm
-- Значение перечня по ключу — для званий в старой орфографии (main.rs remember).
SELECT value FROM lookup WHERE kind = :kind AND value_norm = :value_norm
 ORDER BY origin = 'user', id LIMIT 1;

-- @lookup_extend
-- Автопополнение справочников: значение, которого нет в перечне, добавляется
-- при сохранении записи. Пункт 3 отчёта Романа о тестировании.
-- Пополняются только перечни, помеченные autoextend в lookup_kind.
INSERT OR IGNORE INTO lookup (kind, value, value_norm, sort_order, origin)
SELECT :kind, :value, :value_norm,
       (SELECT coalesce(max(sort_order), 0) + 10 FROM lookup WHERE kind = :kind),
       'user'
 WHERE EXISTS (SELECT 1 FROM lookup_kind WHERE kind = :kind AND autoextend = 1);

-- @usage_bump
-- Частота использования: на ней держится порядок подсказок.
-- Считается в трёх охватах сразу — дело, приход и вся база, — потому что
-- выдача идёт именно в таком порядке (требование А-1).
-- Закрытый перечень (autoextend = 0: каким браком; родство открыто с 11.11.2026, п. 135) копит частоту
-- только своим значениям (Роман 16.10.2026: опечатка «29» «намертво
-- прописалась в выпадающем списке»). Перечни вне lookup_kind (имена,
-- фамилии, пункты) — как раньше.
INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count, last_used_at)
SELECT :kind, :scope, :scope_key, :value, :value_norm, 1, datetime('now')
 WHERE NOT EXISTS (SELECT 1 FROM lookup_kind k WHERE k.kind = :kind AND k.autoextend = 0)
    OR EXISTS (SELECT 1 FROM lookup l WHERE l.kind = :kind AND l.value_norm = :value_norm)
ON CONFLICT(kind, scope, scope_key, value) DO UPDATE SET
    count = count + 1, last_used_at = datetime('now');

-- @surname_counts
-- Фамилии записей прихода с числом упоминаний — чтобы подсказка фамилий
-- (третье слово ИОФ) знала и то, что набрано или импортировано до неё.
SELECT trim(surname) AS surname, count(*) AS n
  FROM person_mention
 WHERE trim(coalesce(surname, '')) <> ''
   AND role_code NOT LIKE 'clergy%' AND role_code <> 'confessor'   -- причт повторяется в каждой записи
 GROUP BY trim(surname);

-- @usage_set
-- Частота, посчитанная разом (первое заполнение), а не наращиваемая.
INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count, last_used_at)
VALUES (:kind, :scope, :scope_key, :value, :value_norm, :count, datetime('now'))
ON CONFLICT(kind, scope, scope_key, value) DO UPDATE SET count = excluded.count;

-- @confession_counts
-- Вероисповедания записей прихода с числом упоминаний: частоты по ним до
-- 06.10.2026 не велись, и подсказка шла по алфавиту, а не «самое частое —
-- первым» (Роман 06.10.2026: «абсолютно во всех полях»).
SELECT trim(confession) AS value, count(*) AS n
  FROM person_mention
 WHERE trim(coalesce(confession, '')) <> ''
 GROUP BY trim(confession);

-- @place_field_counts
-- То же для полей карточки пункта: тип, губерния, уезд, волость — по пунктам,
-- на которые ссылаются записи, и по пунктам, заведённым человеком.
-- Без четырёх значений из строк шаблона Excel («Петровская», «Лодзинский»,
-- «Галический», «Котельская»): Роман просил их убрать (06.10.2026), а у него
-- самого они заняты записями и остаются — подсчёт частот поднял бы их в
-- верхний ярус подсказки (ревьюер 06.10.2026).
WITH used AS (
    SELECT np_type, guberniya, uyezd, volost FROM place
     WHERE origin = 'user' OR EXISTS (SELECT 1 FROM person_mention m WHERE m.place_id = place.id)
), flat AS (
    SELECT 'np_type' AS kind, trim(np_type) AS value FROM used
    UNION ALL SELECT 'guberniya', trim(guberniya) FROM used
    UNION ALL SELECT 'uyezd', trim(uyezd) FROM used
    UNION ALL SELECT 'volost', trim(volost) FROM used
)
SELECT kind, value, count(*) AS n FROM flat
 WHERE coalesce(value, '') <> ''
   AND NOT (kind = 'guberniya' AND value = 'Петровская')
   AND NOT (kind = 'uyezd' AND value IN ('Лодзинский', 'Галический'))
   AND NOT (kind = 'volost' AND value = 'Котельская')
 GROUP BY kind, value;

-- @usage_raise
-- Первое заполнение частот поверх уже имеющихся: у уезда и губернии частоты
-- есть от «Сохранить дело», и подсчёт по пунктам их не должен ни пропустить,
-- ни занизить — берётся большее.
INSERT INTO usage_stat (kind, scope, scope_key, value, value_norm, count, last_used_at)
VALUES (:kind, :scope, :scope_key, :value, :value_norm, :count, datetime('now'))
ON CONFLICT(kind, scope, scope_key, value) DO UPDATE SET count = max(count, excluded.count);

-- @setting_get
SELECT value FROM setting WHERE key = :key;

-- @setting_put
INSERT INTO setting (key, value) VALUES (:key, :value)
ON CONFLICT(key) DO UPDATE SET value = excluded.value;

-- @place_last_volost
-- Тип, губерния, уезд и волость последнего пункта, заведённого или
-- исправленного человеком, — в карточку следующего (Роман 06.10.2026 —
-- волость; 20.10.2026 — и остальное: «Чаще всего пункты идут из одной
-- волости/уезда»).
SELECT coalesce(volost, ''), coalesce(np_type, ''), coalesce(guberniya, ''), coalesce(uyezd, '')
  FROM place WHERE origin = 'user'
   -- Пункт без подробностей (заведён без карточки) ничего не подскажет (п. 225).
   AND coalesce(volost, '') || coalesce(np_type, '') || coalesce(guberniya, '') || coalesce(uyezd, '') <> ''
 ORDER BY max(created_at, coalesce(updated_at, '')) DESC, id DESC LIMIT 1;

-- @rank_default
-- Самое частое звание роли и пола в приходе — в пустое поле звания (Роман
-- 06.10.2026, вариант А). По упоминаниям роли, а не по общим частотам
-- перечня: иначе восприемнице досталось бы «законная жена его» — матерей в
-- приходе больше всех. :role — шаблон LIKE («godparent%», «father»).
-- Родственники жениха и невесты (Роман 09.10.2026) — шаблон «%_relative»;
-- родственник умершего под него тоже подходит, а звание у него другое
-- («отец», «муж» живых против родителей брачующихся) — исключён явно; его
-- собственное звание — шаблоном 'deceased_relative' (п. 48, Олег 30.11.2026).
SELECT trim(rank) FROM person_mention
 WHERE role_code LIKE :role AND (role_code <> 'deceased_relative' OR :role = 'deceased_relative')
   AND trim(coalesce(rank, '')) <> ''
   AND (:gender IS NULL OR gender = :gender)
 GROUP BY trim(rank)
 ORDER BY count(*) DESC, max(id) DESC
 LIMIT 1;

-- @rank_default_years
-- То же, но по записям дел ± 1 год от года формы (задача 12, Роман
-- 27.11.2026: вариант А — без настройки; окно ± 1 год — по замеру на копиях
-- его баз: Горелое 77 % → 82 %, Жары 69 % → 72 %). Нет таких записей —
-- приходское rank_default.
-- Записи лет — через индексы (дела → записи → упоминания), а не перебором
-- всех упоминаний: на Жарах 6,6 → 0,8 мс (ревьюер 27.11.2026).
SELECT trim(m.rank) FROM person_mention m
 WHERE m.entry_id IN (SELECT e.id FROM mk_case k JOIN entry e ON e.case_id = k.id
                       WHERE k.year BETWEEN :year - 1 AND :year + 1)
   AND m.role_code LIKE :role AND (m.role_code <> 'deceased_relative' OR :role = 'deceased_relative')
   AND trim(coalesce(m.rank, '')) <> ''
   AND (:gender IS NULL OR m.gender = :gender)
 GROUP BY trim(m.rank)
 ORDER BY count(*) DESC, max(m.id) DESC
 LIMIT 1;

-- @burial_default
-- «Где погребён» сам (п. 113, Роман 23.12.2026: «самым популярным значением
-- из ближайших записей») — самое частое место погребения у смертей того же
-- архивного дела за год формы и соседние; поровну — набранное последним.
SELECT trim(e.burial_place) FROM mk_case k JOIN entry e ON e.case_id = k.id
 WHERE k.arch_id = :arch AND k.year BETWEEN :year - 1 AND :year + 1
   AND e.section = 3 AND trim(coalesce(e.burial_place, '')) <> ''
 GROUP BY trim(e.burial_place)
 ORDER BY count(*) DESC, max(e.id) DESC
 LIMIT 1;

-- @closed_list_order
-- Порядок закрытого перечня («Каким браком» — первым, вторым, третьим; Роман
-- 01.12.2026, Бэклог р. 3 п. 64): по sort_order перечня, не по частоте.
-- Открытые перечни (autoextend = 1) порядка не получают — для них частота.
SELECT l.value_norm, l.sort_order FROM lookup l
  JOIN lookup_kind k ON k.kind = l.kind AND k.autoextend = 0
 WHERE l.kind = :kind;

-- @rank_role_counts
-- Сколько раз у роли стоят звания: дела ± 1 год от :year, без года — весь
-- приход. Для выбранного жениха: «крестьянин» или «крестьянский сын» —
-- как чаще пишут в этом приходе (Надежда, Роман 30.12.2026, п. 275).
SELECT trim(m.rank), count(*) FROM person_mention m
 WHERE m.role_code = :role AND trim(coalesce(m.rank, '')) <> ''
   AND (:year IS NULL OR m.entry_id IN (SELECT e.id FROM mk_case k JOIN entry e ON e.case_id = k.id
                                         WHERE k.year BETWEEN :year - 1 AND :year + 1))
 GROUP BY trim(m.rank)
 ORDER BY count(*) DESC, max(m.id) DESC;

-- @rank_years
-- Звания пола в записях дел ± 1 год — в подсказке званий они идут первыми,
-- по частоте в эти годы (задача 12). Причт — свой перечень, не здесь.
-- Родственник умершего («отец», «муж») — не звание: исключён, как в
-- rank_default (ревьюер 27.11.2026).
SELECT trim(m.rank), count(*) FROM person_mention m
 WHERE m.entry_id IN (SELECT e.id FROM mk_case k JOIN entry e ON e.case_id = k.id
                       WHERE k.year BETWEEN :year - 1 AND :year + 1)
   AND trim(coalesce(m.rank, '')) <> '' AND m.gender = :gender
   AND m.role_code NOT LIKE 'clergy%' AND m.role_code NOT IN ('deceased_relative', 'confessor')
 GROUP BY trim(m.rank);

-- @place_by_surname
-- Задача 6 (Роман 26.10.2026): «При вводе персоны с фамилией программа должна
-- автоматически подставлять в поле „НП“ тот населенный пункт, где эта фамилия
-- вбивалась чаще всего… только когда персону набирают с нуля». :forms —
-- JSON-массив написаний фамилии (мужская, женская, с «ъ»), нормализованных.
-- Фамилия — последнее слово ИОФ из трёх и больше слов или из двух у
-- сохранённого «именем и фамилией»: иначе «Иван Петров» (отчество в старой
-- форме) считался бы фамилией «Петров».
SELECT place FROM person_index
 WHERE trim(coalesce(place, '')) <> ''
   AND EXISTS (SELECT 1 FROM json_each(:forms) j
                WHERE iof_norm LIKE '% % ' || j.value
                   OR (name_surname = 1 AND iof_norm LIKE '% ' || j.value))
 GROUP BY place
 ORDER BY sum(uses) DESC, max(last_used_at) DESC
 LIMIT 1;

-- @surname_known
-- Была ли такая фамилия в приходе — для отметки «такой фамилии ещё не было»
-- (Роман 06.10.2026). Спрашивают сразу обе формы, мужскую и женскую: :a, :b.
-- И с дореформенным «ъ» на конце: в частотах фамилия лежит как набрана.
-- :c — вторая возможная мужская форма («Толстая» — «Толстый» или «Толстой»).
SELECT EXISTS (SELECT 1 FROM lookup WHERE kind = 'surname' AND value_norm IN (:a, :b, :c, :a || 'ъ'))
    OR EXISTS (SELECT 1 FROM usage_stat WHERE kind = 'surname' AND scope = 'global' AND scope_key = ''
                                          AND value_norm IN (:a, :b, :c, :a || 'ъ'));

-- @list_surname_counts
-- Фамилии строк списков с полом и числом строк — в подсказку фамилий метрик
-- (п. 205, 21.12.2026). Начало набранного сверяет Rust (кириллица).
SELECT trim(surname), gender, count(*) FROM list_row
 WHERE trim(coalesce(surname, '')) <> ''
 GROUP BY trim(surname), gender;

-- @list_surnames
-- Фамилии строк списков на ту же первую букву (`:firsts`, как у
-- list_people_suggest) — для отметки «такой фамилии ещё не было» (Роман
-- 18.12.2026, п. 194: подсказка предлагала Лапина из списка, а отметка
-- говорила, что фамилии не было). Сверка — в Rust: кириллицу SQL без учёта
-- регистра не сравнивает.
SELECT DISTINCT surname
  FROM list_row
 WHERE trim(coalesce(surname, '')) <> ''
   AND instr(:firsts, substr(ltrim(surname), 1, 1)) > 0;

-- @usage_has
SELECT EXISTS (SELECT 1 FROM usage_stat WHERE kind = :kind);

-- @entry_list
-- Список набранных записей дела: номер, дата, имя ребёнка — чтобы вернуться
-- и поправить.
SELECT e.id, e.page, e.no_male, e.no_female,
       e.event_day, e.event_month, e.event_year, e.rite_month,
       (SELECT trim(coalesce(m.first_name, '') || ' ' || coalesce(m.patronymic, '')
                    || ' ' || coalesce(m.surname, ''))
          FROM person_mention m
         WHERE m.entry_id = e.id AND m.role_code = 'child') AS child,
       -- Отец в строке: правка отца иначе в списке не видна (Роман 23.09.2026).
       (SELECT trim(coalesce(m.first_name, '') || ' ' || coalesce(m.patronymic, '')
                    || ' ' || coalesce(m.surname, ''))
          FROM person_mention m
         WHERE m.entry_id = e.id AND m.role_code = 'father') AS father,
       -- Причт без имени (сборки 21–22.09) — пометить в списке, чтобы найти и поправить.
       EXISTS (SELECT 1 FROM person_mention c
                WHERE c.entry_id = e.id AND c.role_code IN ('clergy1','clergy2','clergy3')
                  AND c.first_name IS NULL AND c.surname IS NULL AND c.rank IS NOT NULL) AS clergy_noname,
       -- Браки (25.09.2026): жених и невеста в строке списка.
       (SELECT trim(coalesce(m.first_name, '') || ' ' || coalesce(m.patronymic, '')
                    || ' ' || coalesce(m.surname, ''))
          FROM person_mention m
         WHERE m.entry_id = e.id AND m.role_code = 'groom') AS groom,
       (SELECT trim(coalesce(m.first_name, '') || ' ' || coalesce(m.patronymic, '')
                    || ' ' || coalesce(m.surname, ''))
          FROM person_mention m
         WHERE m.entry_id = e.id AND m.role_code = 'bride') AS bride,
       -- Смерти (27.09.2026): умерший в строке списка.
       (SELECT trim(coalesce(m.first_name, '') || ' ' || coalesce(m.patronymic, '')
                    || ' ' || coalesce(m.surname, ''))
          FROM person_mention m
         WHERE m.entry_id = e.id AND m.role_code = 'deceased') AS deceased,
       -- Год книги для «продолжить с места»: у записи «событие в предыдущем
       -- году» он равен году обряда (сборка #38).
       e.rite_year,
       -- Файл скана разворота — значок в строке списка (10.10.2026).
       e.scan_file,
       -- День обряда: по нему считается месяц следующей записи (12.10.2026).
       e.rite_day,
       -- Смерти: пол умершего — цвет строки; родитель младенца — «отец …»,
       -- без отца «мать …», как отец в «Рождениях» (Роман 30.11.2026; прежде,
       -- с 20.10.2026, — полное ИОФ младенца по отцу: «7 записей смертей
       -- подряд … просто имя „Мария“»). Младенец ли — решает окно (одно слово).
       (SELECT m.gender FROM person_mention m WHERE m.entry_id = e.id AND m.role_code = 'deceased') AS deceased_gender,
       (SELECT CASE WHEN substr(m.kinship, 1, 1) IN ('о', 'О') THEN 'отец ' ELSE 'мать ' END
               || trim(coalesce(m.first_name, '') || ' ' || coalesce(m.patronymic, '') || ' ' || coalesce(m.surname, ''))
          FROM person_mention m
         WHERE m.entry_id = e.id AND m.role_code LIKE 'deceased\_%' ESCAPE '\'
           -- Младенец — умерший без отчества (и с дописанной фамилией матери, п. 58).
           AND NOT EXISTS (SELECT 1 FROM person_mention d WHERE d.entry_id = e.id AND d.role_code = 'deceased'
                              AND trim(coalesce(d.patronymic, '')) <> '')
           AND (m.kinship LIKE 'отец%' OR m.kinship LIKE 'Отец%' OR m.kinship LIKE 'мать%' OR m.kinship LIKE 'Мать%')
           AND trim(coalesce(m.first_name, '') || coalesce(m.surname, '')) <> ''
         ORDER BY CASE WHEN substr(m.kinship, 1, 1) IN ('о', 'О') THEN 0 ELSE 1 END, m.sort_order LIMIT 1) AS deceased_parent
  FROM entry e
 -- Записи года книги (:year), а не всего прихода: после импорта из Excel в
 -- списке иначе была бы тысяча строк. :last = 1 — одна последняя запись
 -- раздела любого года, для «продолжить с места».
 WHERE e.section = :section
   -- :last = 1 с годом — последняя запись этого года (год из списка «Дело:»,
   -- п. 118, 14.12.2026).
   -- Год дела бывает годом события, а не обряда (крещение «в следующем
   -- году», ревьюер 14.12.2026): строки списка «Дело:» — годы дел, поэтому
   -- последняя запись года ищется и по году её дела.
   AND ((:last = 1 AND :year IS NULL) OR coalesce(e.rite_year, e.event_year) IS :year
        OR (:last = 1 AND e.case_id IN (SELECT c.id FROM mk_case c WHERE c.year = :year)))
   -- Записи дела вкладки (схема 15); :arch пуст — всего прихода.
   AND (:arch IS NULL OR e.case_id IN (SELECT c.id FROM mk_case c WHERE c.arch_id = :arch))
 ORDER BY e.id DESC
 LIMIT CASE WHEN :last = 1 THEN 1 ELSE -1 END;

-- @entry_get
-- Запись целиком — для правки уже сохранённого (заказчик 22.09.2026).
-- arch — архивное дело записи (схема 15): скан записи другого дела окно
-- показывает из папки её дела.
SELECT id, page, no_male, no_female, event_day, event_month, event_year,
       rite_day, rite_month, rite_year, note, scan_file,
       (SELECT arch_id FROM mk_case WHERE mk_case.id = entry.case_id) AS arch, burial_place
  FROM entry
 WHERE id = :id;

-- @mention_note
-- Примечание упоминания — пометки написания из книги для памяти персон
-- («Фамилии жён по мужьям», п. 115).
SELECT note FROM person_mention WHERE id = :id;

-- @mention_notes_before_edit
-- Примечания людей записи до правки — стёрта ли пометка написания из книги
-- (п. 115). ИОФ — как `records::person_iof`.
SELECT trim(coalesce(nullif(trim(first_name), ''), '') || coalesce(' ' || nullif(trim(patronymic), ''), '')
            || coalesce(' ' || nullif(trim(surname), ''), '')) AS iof,
       note
  FROM person_mention WHERE entry_id = :entry_id;

-- @mentions_of_entry
-- Персоны записи для формы: НП — названием, как его набирают, а не id.
SELECT m.role_code, m.sort_order, m.surname, m.first_name, m.patronymic,
       m.surname_modern, m.first_name_modern, m.patronymic_modern, m.maiden_surname,
       m.gender, m.rank, m.confession,
       (SELECT p.name FROM place p WHERE p.id = m.place_id) AS place,
       m.note, m.uncertain, m.age_years, m.marriage_order, m.kinship,
       m.age_text, m.death_cause, m.age_months, m.kin_of
  FROM person_mention m
 WHERE m.entry_id = :entry_id
 ORDER BY m.sort_order;

-- @last_clergy
-- Причт последней записи дела — чтобы после перезапуска форма продолжала
-- с ним, как со страницей и счётом (заказчик 21.09.2026: «надо сделать,
-- чтобы церковнослужители также сохранялись»).
-- :section = 0 — последняя запись дела в любом разделе: причт с 27.09.2026
-- общий для рождений, браков и смертей.
SELECT m.role_code,
       -- Без отчества между именем и фамилией остался бы двойной пробел.
       trim(coalesce(m.first_name, '')
            || CASE WHEN m.patronymic IS NULL THEN '' ELSE ' ' || m.patronymic END
            || CASE WHEN m.surname IS NULL THEN '' ELSE ' ' || m.surname END) AS iof,
       m.rank, m.note,
       -- Отметка «ИФ» — по сохранённому, как у записи на правке (Роман
       -- 15.10.2026: «то же самое касается и записей причта после перезапуска»).
       (nullif(trim(m.first_name), '') IS NOT NULL AND nullif(trim(m.patronymic), '') IS NULL
        AND nullif(trim(m.surname), '') IS NOT NULL AND instr(trim(substr(m.surname, 1, instr(m.surname || '(', '(') - 1)), ' ') = 0) AS name_surname
  FROM person_mention m
 WHERE m.entry_id = (SELECT max(e.id) FROM entry e WHERE (:section = 0 OR e.section = :section))
   AND m.role_code IN ('clergy1', 'clergy2', 'clergy3')
 ORDER BY m.sort_order;

-- @suggest_ranked
-- ПОДСКАЗКИ. Раньше эти запросы жили прямо в коде на Rust — и именно там
-- спрятался пункт 1 отчёта от 24.08.2026: поле НП искало населённые пункты
-- в перечнях lookup, где их нет и быть не может. Проверка это ловит только
-- если запрос лежит здесь, поэтому он лежит здесь.
--
-- Устроено из двух частей: эта обёртка и один из источников словаря ниже.
-- Источник подставляется на место фигурных скобок в теле запроса — одинаково
-- приложением и db/test_suggest.py. Писать это место здесь, в комментарии,
-- нельзя: подстановка заменит и его, и запрос развалится.
--
-- Порядок выдачи: самое частое в приходе, затем во всей базе, затем словарь;
-- внутри группы — по убыванию частоты. Роман 05.10.2026: «на самом верху
-- списка должно предлагаться самое часто встречающееся в базе значение».
-- Яруса «текущее дело» больше нет (требование А-1 его вводило): дело теперь
-- на год книги, и каждый новый год этот ярус начинался бы с нуля. Строки
-- охвата «дело» считаются приходскими — у них счёт не больше приходского.
WITH ranked AS (
    SELECT value,
           CASE scope WHEN 'global' THEN 2 ELSE 1 END AS tier,
           count
      FROM usage_stat
     WHERE kind = :kind AND value_norm LIKE :prefix ESCAPE '\'
     {usage_gender}
    UNION ALL
    {dict}
)
-- При равной частоте короче — раньше: «Мари» в пустом приходе давала шесть
-- строк по алфавиту (Мариав … Марианна), и «Мария» за них не помещалась
-- (Роман 20.10.2026). Слово, ближе всего к набранному, — первым.
SELECT value, min(ranked.tier) AS tier, max(count) AS cnt
  FROM ranked GROUP BY value
 -- Ярус 5 — слово, добавленное человеком (п. 221): стоит вместе со словарными.
 ORDER BY min(min(ranked.tier), 4), cnt DESC, length(value), value LIMIT :limit;

-- @usage_gender_filter
-- Подставляется в suggest_ranked (место в фигурных скобках) для имён и отчеств.
-- Писать имя места здесь нельзя — блок попадает в SQL целиком. Частоты (usage_stat)
-- пола не знают, а архив из Excel принёс сотни имён обоих полов — и матери
-- снова предлагались все имена (заказчик 15.09.2026), хотя словарная ветка
-- уже фильтровалась. Сверяем со словарём; имя, которого в словаре нет,
-- показываем обоим — лучше лишнее, чем спрятать настоящее.
-- Слово не из словаря, но связанное в окне сверки, — по полу соответствия,
-- а без него — по полу словарной цели (п. 137, 15.12.2026: «Иульяния» →
-- «Юлиания» шла отцу первой, по частоте).
AND (:gender IS NULL
     OR EXISTS (SELECT 1 FROM name_form f
                 WHERE f.form_norm = usage_stat.value_norm AND f.gender = :gender)
     OR (NOT EXISTS (SELECT 1 FROM name_form f WHERE f.form_norm = usage_stat.value_norm)
         -- Соответствия «другого пола» — один раз на запрос (не на каждую
         -- строку частот: ревьюер 15.12.2026 — перебор словаря по каждому
         -- соответствию стоил 100+ мс на нажатие): пол записан и другой, либо
         -- не записан, а у словарной цели есть пол и он другой.
         AND usage_stat.value_norm NOT IN (
               SELECT form_norm FROM name_alias
                WHERE kind = CASE :kind WHEN 'patronymic' THEN 'patr' ELSE 'name' END AND gender <> :gender
               UNION ALL
               SELECT a.form_norm FROM name_alias a
                 JOIN name_form h ON h.form = a.target AND (h.kind = 'name') = (a.kind = 'name')
                WHERE a.kind = CASE :kind WHEN 'patronymic' THEN 'patr' ELSE 'name' END
                  AND a.gender IS NULL AND h.gender IS NOT NULL
                GROUP BY a.form_norm HAVING sum(h.gender = :gender) = 0)
         -- Пола нет ни в словаре, ни у соответствия: по памяти персон —
         -- имя, которое носили только люди другого пола, не показывается
         -- (Олег 16.12.2026, Бэклог р. 3 п. 141: матери «Кирей» — 6 мужчин,
         -- ни одной женщины). Ни разу не встречалось — обоим, как раньше.
         -- Один проход по памяти на запрос, только имена с набранного начала.
         AND (:kind <> 'first_name' OR usage_stat.value_norm NOT IN (
               SELECT substr(p.iof_norm, 1, instr(p.iof_norm || ' ', ' ') - 1) FROM person_index p
                WHERE substr(p.iof_norm, 1, instr(p.iof_norm || ' ', ' ') - 1) IN (
                        SELECT u.value_norm FROM usage_stat u WHERE u.kind = :kind AND u.value_norm LIKE :prefix ESCAPE '\')
                GROUP BY 1 HAVING sum(p.gender = :gender) = 0 AND sum(p.gender IS NOT NULL) > 0))))

-- @surname_gender_filter
-- Фамилии по полу персоны (06.10.2026): женщине не предлагать «Томилин»,
-- мужчине — «Томилина». Словаря фамилий нет, поэтому фамилия другого рода
-- прячется, только когда в приходе известна её пара: «Томилин» у женщины —
-- если есть «Томилина». Без пары фамилия остаётся: «Сова» и «Калина» —
-- мужские фамилии, «Палий» — женская, а если набран один «Томилин», женщине
-- его лучше показать, чем промолчать (ревьюер 06.10.2026). Дореформенный «ъ»
-- на конце учтён.
-- Подставляется и в ветку частот (место usage_gender в suggest_ranked), и в
-- словарную ветку suggest_surname. Слово outer в фигурных скобках сборка
-- запроса заменяет именем таблицы внешней строки (usage_stat или lookup):
-- во вложенном запросе та же таблица названа pair, и без имени value_norm
-- означал бы её колонку. Пара ищется по индексам (kind, value_norm) —
-- первый вариант с объединением таблиц без индекса на 12 000 фамилий думал
-- 25 секунд на букву (проверяющий 06.10.2026).
AND (:gender IS NULL OR :gender NOT IN ('М', 'Ж')
     OR (:gender = 'Ж' AND NOT (
            ((rtrim({outer}.value_norm, 'ъ') LIKE '%ов' OR rtrim({outer}.value_norm, 'ъ') LIKE '%ев' OR rtrim({outer}.value_norm, 'ъ') LIKE '%ин' OR rtrim({outer}.value_norm, 'ъ') LIKE '%ын')
             AND (EXISTS (SELECT 1 FROM lookup pair WHERE pair.kind = 'surname' AND pair.value_norm IN (rtrim({outer}.value_norm, 'ъ') || 'а'))
                      OR EXISTS (SELECT 1 FROM usage_stat pair WHERE pair.kind = 'surname' AND pair.scope = 'global'
                                  AND pair.scope_key = '' AND pair.value_norm IN (rtrim({outer}.value_norm, 'ъ') || 'а'))))
         OR (({outer}.value_norm LIKE '%ий' OR {outer}.value_norm LIKE '%ой' OR {outer}.value_norm LIKE '%ый')
             AND (EXISTS (SELECT 1 FROM lookup pair WHERE pair.kind = 'surname' AND pair.value_norm IN (substr({outer}.value_norm, 1, length({outer}.value_norm) - 2) || 'ая'))
                      OR EXISTS (SELECT 1 FROM usage_stat pair WHERE pair.kind = 'surname' AND pair.scope = 'global'
                                  AND pair.scope_key = '' AND pair.value_norm IN (substr({outer}.value_norm, 1, length({outer}.value_norm) - 2) || 'ая'))))))
     OR (:gender = 'М' AND NOT (
            (({outer}.value_norm LIKE '%ова' OR {outer}.value_norm LIKE '%ева' OR {outer}.value_norm LIKE '%ина' OR {outer}.value_norm LIKE '%ына')
             AND (EXISTS (SELECT 1 FROM lookup pair WHERE pair.kind = 'surname' AND pair.value_norm IN (substr({outer}.value_norm, 1, length({outer}.value_norm) - 1), substr({outer}.value_norm, 1, length({outer}.value_norm) - 1) || 'ъ'))
                      OR EXISTS (SELECT 1 FROM usage_stat pair WHERE pair.kind = 'surname' AND pair.scope = 'global'
                                  AND pair.scope_key = '' AND pair.value_norm IN (substr({outer}.value_norm, 1, length({outer}.value_norm) - 1), substr({outer}.value_norm, 1, length({outer}.value_norm) - 1) || 'ъ'))))
         OR ({outer}.value_norm LIKE '%ая'
             AND (EXISTS (SELECT 1 FROM lookup pair WHERE pair.kind = 'surname' AND pair.value_norm IN (substr({outer}.value_norm, 1, length({outer}.value_norm) - 2) || 'ий', substr({outer}.value_norm, 1, length({outer}.value_norm) - 2) || 'ой', substr({outer}.value_norm, 1, length({outer}.value_norm) - 2) || 'ый'))
                      OR EXISTS (SELECT 1 FROM usage_stat pair WHERE pair.kind = 'surname' AND pair.scope = 'global'
                                  AND pair.scope_key = '' AND pair.value_norm IN (substr({outer}.value_norm, 1, length({outer}.value_norm) - 2) || 'ий', substr({outer}.value_norm, 1, length({outer}.value_norm) - 2) || 'ой', substr({outer}.value_norm, 1, length({outer}.value_norm) - 2) || 'ый')))))))

-- @suggest_surname
-- Словарная ветка для фамилий — перечень lookup (его пополняет сохранение
-- записи). К запросу дописывается surname_gender_filter.
SELECT value, CASE origin WHEN 'user' THEN 5 ELSE 4 END, 0 FROM lookup
 WHERE kind = :kind AND value_norm LIKE :prefix ESCAPE '\'

-- @suggest_first_name
-- Имя по полу роли: матери — женские, отцу — мужские. Заказчик 13.09.2026:
-- «при вводе ИОФ матери подставляет мужские имена». Пол неизвестен — обе.
SELECT form, 4, 0 FROM name_form
 WHERE kind IN ('name','variant') AND form_norm LIKE :prefix ESCAPE '\'
   AND (:gender IS NULL OR gender = :gender)
   -- Нынешние разговорные формы, которых в метрических книгах нет, — не в
   -- подсказку (Роман 30.11.2026, Бэклог р. 3 п. 61: «не должно предлагаться
   -- имя Макс, только Максим!»). Остальные «Разг.» словаря — Аким, Ульяна,
   -- Флор — в книгах есть и остаются. Набранное руками принимается как было.
   AND form_norm NOT IN ('макс')
-- Написания, которые человек связал со словарём в окне сверки («Пескарь» →
-- «Кесарь»): Роман 05.10.2026 — «пополнять локальный список автокомплита …
-- теми оригинальными написаниями, которые пользователь уже вводил и
-- связывал». И «новые имена» (без цели) — тоже.
UNION ALL
SELECT a.form, 3, 0 FROM name_alias a
 WHERE a.kind = 'name' AND a.form_norm LIKE :prefix ESCAPE '\'
   -- Пол соответствия, а без него — пол документального имени словаря
   -- (Роман 14.12.2026, Бэклог р. 3 п. 137: отцу на «Иул» первой шла
   -- «Иульяния» → «Юлиания»: пола у соответствия нет почти ни у одного).
   -- Без пола и без словарного имени («как в книге» до п. 120, «новое
   -- имя») — обоим, как раньше.
   AND (:gender IS NULL
        OR a.form_norm NOT IN (
             SELECT form_norm FROM name_alias WHERE kind = 'name' AND gender <> :gender
             UNION ALL
             SELECT x.form_norm FROM name_alias x
               -- «+»: не индекс по виду (перебор 3 000 имён на каждое
               -- соответствие, 40 мс), а временный индекс по написанию — 5 мс.
               JOIN name_form h ON h.form = x.target AND +h.kind = 'name'
              WHERE x.kind = 'name' AND x.gender IS NULL AND h.gender IS NOT NULL
              GROUP BY x.form_norm HAVING sum(h.gender = :gender) = 0
             -- «Новое имя» без пола и без цели — по памяти персон, как
             -- частоты (п. 141, `usage_gender_filter`).
             UNION ALL
             SELECT substr(p.iof_norm, 1, instr(p.iof_norm || ' ', ' ') - 1) FROM person_index p
              WHERE substr(p.iof_norm, 1, instr(p.iof_norm || ' ', ' ') - 1) IN (
                      SELECT y.form_norm FROM name_alias y
                       WHERE y.kind = 'name' AND y.gender IS NULL AND coalesce(y.target, '') = ''
                         AND y.form_norm LIKE :prefix ESCAPE '\')
              GROUP BY 1 HAVING sum(p.gender = :gender) = 0 AND sum(p.gender IS NOT NULL) > 0))

-- @name_known
-- Есть ли в словаре имя (или его вариант), начинающееся с набранного:
-- тогда окно сверки сравнивает формы базы без аканья «о» = «а» (docnames,
-- спека 2026-12-03-dokumentalnye-imena: иначе «Иван» через «Ивон» дал бы
-- «Иону»). С полом: мужчине женская «Фетинья» не мешает.
SELECT EXISTS (SELECT 1 FROM name_form WHERE kind IN ('name','variant') AND form_norm LIKE :prefix ESCAPE '\'
                 AND (:gender IS NULL OR gender = :gender));

-- @name_headword
-- Документальное имя окна сверки должно быть заголовочным именем словаря
-- (ревьюер 03.12.2026: «Насон → Наассон», а «Наассона» в словаре нет — цель
-- соответствия обязана быть словарным именем, Роман 24.09.2026).
SELECT EXISTS (SELECT 1 FROM name_form WHERE kind = 'name' AND form_norm = :norm
                 AND (:gender IS NULL OR gender = :gender));

-- @patr_of_name
-- Отчества одного вида (:kind — patr_old_m, patr_old_f, patr_m, patr_f) у
-- заголовочного мужского имени словаря — окну сверки отчества
-- («Фетисов» → «Феоктистов», спека 2026-12-04-otchestva-po-dokumentalnomu-imeni).
SELECT DISTINCT f.form FROM name_form f
  JOIN name_form h ON h.name_id = f.name_id AND h.kind = 'name'
 WHERE h.form_norm = :norm AND h.gender = 'М' AND f.kind = :kind
 ORDER BY f.id;

-- @suggest_patronymic
-- Отчество мужчины и отчество женщины — разные формы одного имени. Пол берётся
-- из роли персоны: отец всегда мужчина, мать всегда женщина. Если пол
-- неизвестен (ребёнок, восприемник), показываются обе формы.
SELECT form, 4, 0 FROM name_form
 WHERE kind LIKE 'patr%' AND form_norm LIKE :prefix ESCAPE '\'
   AND (:gender IS NULL OR gender = :gender)
-- Связанные человеком отчества; «это не отчество» (цель пуста) не предлагаем.
-- По полу — как словарные: у невесты предлагались и мужские (Роман
-- 06.10.2026). Пола у соответствия отчества нет — он виден по окончанию
-- написания: женское отчество кончается на «а» («Иванова», «Ивановна»).
UNION ALL
SELECT form, 3, 0 FROM name_alias
 WHERE kind = 'patr' AND target IS NOT NULL AND form_norm LIKE :prefix ESCAPE '\'
   AND (:gender IS NULL OR :gender NOT IN ('М', 'Ж')
        OR (:gender = 'Ж') = (rtrim(form_norm, 'ъ') LIKE '%а'))

-- @suggest_place
-- Населённые пункты живут в своей таблице, а не в плоских перечнях: у них
-- губерния, уезд, волость и ссылка на Familio.
SELECT name, CASE origin WHEN 'user' THEN 5 ELSE 4 END, 0 FROM place WHERE name_norm LIKE :prefix ESCAPE '\'

-- @place_where
-- Тип, волость, уезд и губерния пункта — второй строкой подсказки НП (Роман
-- 11.11.2026 — волость; 16.11.2026, П1 — всё) — у лучшей строки названия
-- (правило place_find).
SELECT np_type, volost, uyezd, guberniya FROM place WHERE name_norm = :name_norm
 ORDER BY (full_location IS NULL OR trim(full_location) = ''),
          (np_type IS NULL OR trim(np_type) = ''), (origin = 'archive'), id LIMIT 1;

-- @suggest_lookup
SELECT value, CASE origin WHEN 'user' THEN 5 ELSE 4 END, 0 FROM lookup
 WHERE kind = :kind AND value_norm LIKE :prefix ESCAPE '\'

-- @person_remember
-- Запоминает персону целиком: ИОФ вместе с населённым пунктом и званием.
-- Ради этого всё и делается — выбор строки заполняет три поля разом.
-- Пустые место и звание — пустой строкой, не NULL: в UNIQUE у SQLite NULL
-- не равен NULL, и персона без места задваивалась при каждом сохранении
-- (техдолг В6, 27.09.2026). Наружу пустое отдаётся снова как NULL.
-- Отметка «ИФ» (:name_surname) — последняя сохранённая: выбор из подсказки
-- ставит её сам (Роман 15.10.2026).
-- Вероисповедание — последнее набранное непустое (Бэклог р. 3 п. 69).
-- Пометки написания из книги (:doc_note, п. 115): есть в сохраняемом
-- примечании — память их берёт; нет — память прежняя, кроме случая, когда
-- пометку стёрли в этой же записи (:doc_clear = 1, Роман: «пока пользователь
-- не удалит или не исправит примечание руками»). Пересохранения записей без
-- пометки — замена, слияние, правка другого поля — память не стирают (ревьюер
-- 16.12.2026).
INSERT INTO person_index (iof, iof_norm, place, rank, gender, uses, last_used_at, name_surname, confession, doc_note)
VALUES (:iof, :iof_norm, coalesce(:place, ''), coalesce(:rank, ''), :gender, 1, datetime('now'), :name_surname, :confession, :doc_note)
ON CONFLICT(iof, place, rank) DO UPDATE SET
    uses = uses + 1, last_used_at = datetime('now'),
    gender = coalesce(excluded.gender, gender), name_surname = excluded.name_surname,
    confession = coalesce(excluded.confession, confession),
    doc_note = CASE WHEN :doc_clear = 1 THEN NULL ELSE coalesce(excluded.doc_note, doc_note) END;

-- @person_suggest
-- Подсказка персонами. Сначала те, кого вводили чаще: заказчик работает
-- приходами, и одни и те же люди возвращаются в записях год за годом.
-- Персоны — тоже по полу роли. Пол у персоны может быть не записан (старые
-- записи), такие показываются всем: лучше лишняя строка, чем потерянный человек.
-- Одна персона — одна строка (Роман 06.10.2026): «при совпадении ИОФ и НП
-- программа должна сохранять последнее введенное звание и предлагать… только
-- одну актуальную запись». Память не переписывается: строки с разными
-- званиями сворачиваются здесь, звание — последнее набранное (непустое, если
-- такое есть), частота — сумма. Оконными функциями, без коррелированного
-- подзапроса: он на большой памяти персон стоил бы секунд на букву.
-- Строка без НП прячется, когда у того же ИОФ есть строка с НП (Роман
-- 09.10.2026: «показывается дважды: одна запись с заполненным НП, вторая —
-- без. По логике они должны были слиться»). Без НП человек попадает в память
-- причтом — у причта НП нет. Частота спрятанной строки прибавляется строке
-- с НП (их несколько — той, что чаще). Память и здесь не переписывается.
SELECT iof, nullif(place, '') AS place, nullif(rank, '') AS rank, gender,
       -- Частота спрятанной строки без НП — одному пункту, где человека
       -- набирали чаще (п. 238).
       own + CASE WHEN row_number() OVER (PARTITION BY iof ORDER BY own DESC, place) = 1 THEN extra ELSE 0 END AS uses,
       coalesce(name_surname, 0) AS name_surname, confession, doc_note
  FROM (SELECT p.iof, p.place, p.rank,
               -- При равной частоте — кого набирали последним, а не по алфавиту (п. 273).
               max(coalesce(p.last_used_at, '')) OVER (PARTITION BY p.iof, p.place) AS last_used,
               max(p.gender) OVER (PARTITION BY p.iof, p.place) AS gender,
               -- «ИФ» — как сохранили последний раз, при любом звании; строка
               -- из архива Excel (отметки нет, NULL) — после известных (e2e 15.10.2026).
               first_value(p.name_surname) OVER (PARTITION BY p.iof, p.place
                                                 ORDER BY (p.name_surname IS NULL), coalesce(p.last_used_at, '') DESC, p.id DESC) AS name_surname,
               -- Вероисповедание — последнее набранное непустое (Олег, Роман
               -- 02.12.2026, Бэклог р. 3 п. 69: католичка снова становилась «православного»).
               first_value(nullif(p.confession, '')) OVER (PARTITION BY p.iof, p.place
                                                 ORDER BY (nullif(p.confession, '') IS NULL), coalesce(p.last_used_at, '') DESC, p.id DESC) AS confession,
               -- Пометки написания из книги — как сохранили последний раз (п. 115).
               first_value(p.doc_note) OVER (PARTITION BY p.iof, p.place
                                             ORDER BY coalesce(p.last_used_at, '') DESC, p.id DESC) AS doc_note,
               sum(max(p.uses - coalesce(c.uses, 0), 0)) OVER (PARTITION BY p.iof, p.place) AS own,
               CASE WHEN p.place <> ''
                    THEN sum(CASE WHEN p.place = '' THEN max(p.uses - coalesce(c.uses, 0), 0) ELSE 0 END) OVER (PARTITION BY p.iof)
                    ELSE 0 END AS extra,
               max(p.place <> '') OVER (PARTITION BY p.iof) AS has_place,
               row_number() OVER (PARTITION BY p.iof, p.place
                                  ORDER BY (p.rank = ''), coalesce(p.last_used_at, '') DESC, p.id DESC) AS rn
          FROM person_index p
          -- Причт — не в счёт (Роман 25.12.2026, п. 238): его помнит clergy_index,
          -- строка на то же ИОФ и звание, и у людей он лежит без НП.
          LEFT JOIN clergy_index c ON p.place = '' AND c.iof = p.iof AND c.rank = p.rank
         WHERE p.iof_norm LIKE :prefix ESCAPE '\'
           AND (:gender IS NULL OR p.gender IS NULL OR p.gender = :gender))
 WHERE rn = 1 AND (place <> '' OR has_place = 0)
 -- Пункт, уже стоящий в поле НП, — первым (Роман 30.11.2026, Бэклог р. 3
 -- п. 60: человек из того же пункта не попадал в шестёрку самых частых).
 ORDER BY (:place IS NOT NULL AND place = :place) DESC, uses DESC, last_used DESC, iof
 LIMIT :limit;

-- @person_near_years
-- Кого сколько раз набирали в делах ± 3 года от года формы (Роман
-- 29.12.2026, п. 273): в старых книгах люди без фамилий, и общая частота
-- ставила их выше людей набираемых лет. Причт — не в счёт, как и в общей
-- частоте. Через индексы дел и записей, как rank_default_years. Ответ держит
-- Rust (records::near_people) — на каждую букву не считается.
SELECT trim(coalesce(nullif(trim(m.first_name), ''), '') || coalesce(' ' || nullif(trim(m.patronymic), ''), '')
            || coalesce(' ' || nullif(trim(m.surname), ''), '')) AS iof,
       coalesce(p.name, '') AS place, count(*) AS uses
  FROM person_mention m LEFT JOIN place p ON p.id = m.place_id
 WHERE m.entry_id IN (SELECT e.id FROM mk_case k JOIN entry e ON e.case_id = k.id
                       WHERE k.year BETWEEN :year - 3 AND :year + 3)
   AND m.role_code NOT LIKE 'clergy%' AND m.role_code <> 'confessor'
 GROUP BY 1, 2;

-- @person_suggest_fio
-- Подсказка поля ФИО списка — фамилией вперёд (Роман 16.12.2026: «Всех людей
-- прихода», спека 2026-12-16-fio-v-spiske). Память хранит «имя отчество
-- фамилия»: фамилия — последнее слово iof_norm (rtrim по всем буквам строки
-- оставляет её начало до последнего пробела). Отбор по фамилии и имени — здесь,
-- до LIMIT: отбор по вхождению первого слова терял людей с частой фамилией за
-- сотнями Иванов и Ивановичей (ревьюер 16.12.2026, копии баз). Одно слово —
-- имя, не фамилия; два слова — только с отметкой «ИФ». Отчество и точное
-- начало сверяет Rust (`records::fio_prefix_matches`). Свёртка — как в
-- person_suggest.
SELECT iof, nullif(place, '') AS place, nullif(rank, '') AS rank, gender,
       -- Частота спрятанной строки без НП — одному пункту, где человека
       -- набирали чаще (п. 238).
       own + CASE WHEN row_number() OVER (PARTITION BY iof ORDER BY own DESC, place) = 1 THEN extra ELSE 0 END AS uses,
       coalesce(name_surname, 0) AS name_surname, confession, doc_note
  FROM (SELECT p.iof, p.place, p.rank,
               -- При равной частоте — кого набирали последним, а не по алфавиту (п. 273).
               max(coalesce(p.last_used_at, '')) OVER (PARTITION BY p.iof, p.place) AS last_used,
               max(p.gender) OVER (PARTITION BY p.iof, p.place) AS gender,
               -- «ИФ» — как сохранили последний раз, при любом звании; строка
               -- из архива Excel (отметки нет, NULL) — после известных (e2e 15.10.2026).
               first_value(p.name_surname) OVER (PARTITION BY p.iof, p.place
                                                 ORDER BY (p.name_surname IS NULL), coalesce(p.last_used_at, '') DESC, p.id DESC) AS name_surname,
               -- Вероисповедание — последнее набранное непустое (Олег, Роман
               -- 02.12.2026, Бэклог р. 3 п. 69: католичка снова становилась «православного»).
               first_value(nullif(p.confession, '')) OVER (PARTITION BY p.iof, p.place
                                                 ORDER BY (nullif(p.confession, '') IS NULL), coalesce(p.last_used_at, '') DESC, p.id DESC) AS confession,
               -- Пометки написания из книги — как сохранили последний раз (п. 115).
               first_value(p.doc_note) OVER (PARTITION BY p.iof, p.place
                                             ORDER BY coalesce(p.last_used_at, '') DESC, p.id DESC) AS doc_note,
               sum(max(p.uses - coalesce(c.uses, 0), 0)) OVER (PARTITION BY p.iof, p.place) AS own,
               CASE WHEN p.place <> ''
                    THEN sum(CASE WHEN p.place = '' THEN max(p.uses - coalesce(c.uses, 0), 0) ELSE 0 END) OVER (PARTITION BY p.iof)
                    ELSE 0 END AS extra,
               max(p.place <> '') OVER (PARTITION BY p.iof) AS has_place,
               row_number() OVER (PARTITION BY p.iof, p.place
                                  ORDER BY (p.rank = ''), coalesce(p.last_used_at, '') DESC, p.id DESC) AS rn
          FROM person_index p
          -- Причт — не в счёт (Роман 25.12.2026, п. 238): его помнит clergy_index,
          -- строка на то же ИОФ и звание, и у людей он лежит без НП.
          LEFT JOIN clergy_index c ON p.place = '' AND c.iof = p.iof AND c.rank = p.rank
         WHERE substr(p.iof_norm, length(rtrim(p.iof_norm, replace(p.iof_norm, ' ', ''))) + 1) LIKE :sur ESCAPE '\'
           AND (:name IS NULL OR p.iof_norm LIKE :name ESCAPE '\')
           AND (length(p.iof_norm) - length(replace(p.iof_norm, ' ', '')) >= 2
                OR (instr(p.iof_norm, ' ') > 0 AND p.name_surname = 1))
           AND (:gender IS NULL OR p.gender IS NULL OR p.gender = :gender))
 WHERE rn = 1 AND (place <> '' OR has_place = 0)
 -- Пункт, уже стоящий в поле НП, — первым (Роман 30.11.2026, Бэклог р. 3
 -- п. 60: человек из того же пункта не попадал в шестёрку самых частых).
 ORDER BY (:place IS NOT NULL AND place = :place) DESC, uses DESC, last_used DESC, iof
 LIMIT :limit;

-- @person_suggest_mask
-- Подсказка по маске (Роман 15.10.2026): «*** Иванов Кулаев» — все Ивановичи
-- Кулаевы прихода; «Ф*** Иванов Кулаев» — только имена на «Ф». Образцы
-- собирает records::person_mask: :name — для первого слова (имени), :rest —
-- для остального; «*** Кулаев» находит фамилию и сразу после имени, и после
-- отчества. Первое слово отрезается до пробела — «%» маски через него не
-- перескочит. Индекс по началу строки здесь не помогает: память персон
-- прихода — тысячи строк, полный проход — миллисекунды. Свёртка строк — как
-- в person_suggest.
SELECT iof, nullif(place, '') AS place, nullif(rank, '') AS rank, gender,
       -- Частота спрятанной строки без НП — одному пункту, где человека
       -- набирали чаще (п. 238).
       own + CASE WHEN row_number() OVER (PARTITION BY iof ORDER BY own DESC, place) = 1 THEN extra ELSE 0 END AS uses,
       coalesce(name_surname, 0) AS name_surname, confession, doc_note
  FROM (SELECT p.iof, p.place, p.rank,
               -- При равной частоте — кого набирали последним, а не по алфавиту (п. 273).
               max(coalesce(p.last_used_at, '')) OVER (PARTITION BY p.iof, p.place) AS last_used,
               max(p.gender) OVER (PARTITION BY p.iof, p.place) AS gender,
               first_value(p.name_surname) OVER (PARTITION BY p.iof, p.place
                                                 ORDER BY (p.name_surname IS NULL), coalesce(p.last_used_at, '') DESC, p.id DESC) AS name_surname,
               -- Вероисповедание — последнее набранное непустое (Олег, Роман
               -- 02.12.2026, Бэклог р. 3 п. 69: католичка снова становилась «православного»).
               first_value(nullif(p.confession, '')) OVER (PARTITION BY p.iof, p.place
                                                 ORDER BY (nullif(p.confession, '') IS NULL), coalesce(p.last_used_at, '') DESC, p.id DESC) AS confession,
               -- Пометки написания из книги — как сохранили последний раз (п. 115).
               first_value(p.doc_note) OVER (PARTITION BY p.iof, p.place
                                             ORDER BY coalesce(p.last_used_at, '') DESC, p.id DESC) AS doc_note,
               sum(max(p.uses - coalesce(c.uses, 0), 0)) OVER (PARTITION BY p.iof, p.place) AS own,
               CASE WHEN p.place <> ''
                    THEN sum(CASE WHEN p.place = '' THEN max(p.uses - coalesce(c.uses, 0), 0) ELSE 0 END) OVER (PARTITION BY p.iof)
                    ELSE 0 END AS extra,
               max(p.place <> '') OVER (PARTITION BY p.iof) AS has_place,
               row_number() OVER (PARTITION BY p.iof, p.place
                                  ORDER BY (p.rank = ''), coalesce(p.last_used_at, '') DESC, p.id DESC) AS rn
          FROM person_index p
          -- Причт — не в счёт (Роман 25.12.2026, п. 238): его помнит clergy_index,
          -- строка на то же ИОФ и звание, и у людей он лежит без НП.
          LEFT JOIN clergy_index c ON p.place = '' AND c.iof = p.iof AND c.rank = p.rank
         WHERE instr(p.iof_norm, ' ') > 0
           AND substr(p.iof_norm, 1, instr(p.iof_norm, ' ') - 1) LIKE :name ESCAPE '\'
           AND (substr(p.iof_norm, instr(p.iof_norm, ' ') + 1) LIKE :rest ESCAPE '\'
                OR substr(p.iof_norm, instr(p.iof_norm, ' ') + 1) LIKE '% ' || :rest ESCAPE '\')
           AND (:gender IS NULL OR p.gender IS NULL OR p.gender = :gender))
 WHERE rn = 1 AND (place <> '' OR has_place = 0)
 -- Пункт, уже стоящий в поле НП, — первым (Роман 30.11.2026, Бэклог р. 3
 -- п. 60: человек из того же пункта не попадал в шестёрку самых частых).
 ORDER BY (:place IS NOT NULL AND place = :place) DESC, uses DESC, last_used DESC, iof
 LIMIT :limit;

-- @person_suggest_infant
-- Подсказка ИОФ умершего (Роман 28.09.2026): «в записях о смерти огромную
-- долю составляют младенцы (которые фигурировали только в записях о
-- рождении)». Первыми — те, кто есть ребёнком в записи о рождении, потом
-- остальные по частоте. ИОФ собирается так же, как person_iof в main.rs.
-- Некоррелированный IN: SQLite считает множество один раз (ревьюер #38:
-- коррелированный EXISTS давал 14–30 с на букву при 80 тыс. упоминаний).
-- Одна персона — одна строка (Роман 06.10.2026): «при совпадении ИОФ и НП
-- программа должна сохранять последнее введенное звание и предлагать… только
-- одну актуальную запись». Память не переписывается: строки с разными
-- званиями сворачиваются здесь, звание — последнее набранное (непустое, если
-- такое есть), частота — сумма. Оконными функциями, без коррелированного
-- подзапроса: он на большой памяти персон стоил бы секунд на букву.
-- Строка без НП прячется, когда у того же ИОФ есть строка с НП (Роман
-- 09.10.2026: «показывается дважды: одна запись с заполненным НП, вторая —
-- без. По логике они должны были слиться»). Без НП человек попадает в память
-- причтом — у причта НП нет. Частота спрятанной строки прибавляется строке
-- с НП (их несколько — той, что чаще). Память и здесь не переписывается.
SELECT iof, nullif(place, '') AS place, nullif(rank, '') AS rank, gender,
       -- Частота спрятанной строки без НП — одному пункту, где человека
       -- набирали чаще (п. 238).
       own + CASE WHEN row_number() OVER (PARTITION BY iof ORDER BY own DESC, place) = 1 THEN extra ELSE 0 END AS uses,
       coalesce(name_surname, 0) AS name_surname, confession, doc_note
  FROM (SELECT p.iof, p.place, p.rank,
               -- При равной частоте — кого набирали последним, а не по алфавиту (п. 273).
               max(coalesce(p.last_used_at, '')) OVER (PARTITION BY p.iof, p.place) AS last_used,
               max(p.gender) OVER (PARTITION BY p.iof, p.place) AS gender,
               -- «ИФ» — как сохранили последний раз, при любом звании; строка
               -- из архива Excel (отметки нет, NULL) — после известных (e2e 15.10.2026).
               first_value(p.name_surname) OVER (PARTITION BY p.iof, p.place
                                                 ORDER BY (p.name_surname IS NULL), coalesce(p.last_used_at, '') DESC, p.id DESC) AS name_surname,
               -- Вероисповедание — последнее набранное непустое (Олег, Роман
               -- 02.12.2026, Бэклог р. 3 п. 69: католичка снова становилась «православного»).
               first_value(nullif(p.confession, '')) OVER (PARTITION BY p.iof, p.place
                                                 ORDER BY (nullif(p.confession, '') IS NULL), coalesce(p.last_used_at, '') DESC, p.id DESC) AS confession,
               -- Пометки написания из книги — как сохранили последний раз (п. 115).
               first_value(p.doc_note) OVER (PARTITION BY p.iof, p.place
                                             ORDER BY coalesce(p.last_used_at, '') DESC, p.id DESC) AS doc_note,
               sum(max(p.uses - coalesce(c.uses, 0), 0)) OVER (PARTITION BY p.iof, p.place) AS own,
               CASE WHEN p.place <> ''
                    THEN sum(CASE WHEN p.place = '' THEN max(p.uses - coalesce(c.uses, 0), 0) ELSE 0 END) OVER (PARTITION BY p.iof)
                    ELSE 0 END AS extra,
               max(p.place <> '') OVER (PARTITION BY p.iof) AS has_place,
               row_number() OVER (PARTITION BY p.iof, p.place
                                  ORDER BY (p.rank = ''), coalesce(p.last_used_at, '') DESC, p.id DESC) AS rn
          FROM person_index p
          -- Причт — не в счёт (Роман 25.12.2026, п. 238): его помнит clergy_index,
          -- строка на то же ИОФ и звание, и у людей он лежит без НП.
          LEFT JOIN clergy_index c ON p.place = '' AND c.iof = p.iof AND c.rank = p.rank
         WHERE p.iof_norm LIKE :prefix ESCAPE '\'
           AND (:gender IS NULL OR p.gender IS NULL OR p.gender = :gender))
 WHERE rn = 1 AND (place <> '' OR has_place = 0)
 ORDER BY iof IN (SELECT trim(coalesce(nullif(trim(m.first_name), ''), '') || coalesce(' ' || nullif(trim(m.patronymic), ''), '') || coalesce(' ' || nullif(trim(m.surname), ''), '')) FROM person_mention m
                   WHERE m.role_code = 'child') DESC,
          (:place IS NOT NULL AND place = :place) DESC, uses DESC, last_used DESC, iof
 LIMIT :limit;

-- @infant_suggest
-- Подсказка ИОФ умершего: каждый ребёнок из записей о рождении прихода (всех
-- лет: умерший в январе родился в прошлом году, а дело теперь на год) —
-- отдельной строкой со своим родителем, местом и датой рождения. Роман
-- 30.09.2026 на вопрос о детях с одним именем: «вариант с именем отца —
-- хорошая идея». Раньше «Мария» была одной строкой на всех Марий, а при
-- нескольких рождениях отец не подставлялся вовсе (birth_father ниже).
-- Родитель — отец, а если его в записи нет (незаконнорождённые) — мать.
-- Поиск по началу имени — через person_index (у него есть ключ iof_norm;
-- некоррелированный IN, как в person_suggest_infant). Недавно родившиеся —
-- первыми: умирают чаще всего в первые месяцы.
--
-- Роман 03.10.2026: на «Евдокия» 19 строк — искать дольше, чем набрать отца.
-- По его файлу до двух лет умирают 93 % детей, но одно окно список не
-- сокращает (медиана 6 строк), сокращает деревня (1 строка у 63 %, до трёх —
-- у 97 %). Поэтому: :year — год формы смертей, дети за 4 года до него (до
-- 14.10.2026 — за 2; Роман: «этого диапазона не хватает… текущий год на
-- форме смертей плюс 4 предыдущих года»);
-- :place — НП умершего, если уже набран: только дети этой деревни (по НП
-- отца, нет отца — матери); :name и :parent — второе слово в поле отбирает по
-- началу имени родителя («Евдокия Ив»), :fathers — отца по отчеству
-- («Евдокия Иванова», п. 172).
--
-- Олег 28.12.2026 (п. 255): в рождениях «Иоанн», в смертях «Иван» — ребёнка
-- не было в списке. :names — JSON-массив других написаний набранного имени
-- (iof_norm; search::name_variants), пусто — как раньше. Последняя колонка
-- other_name — имя записано иначе, чем набрано: такие строки ниже.
WITH variant AS (
    SELECT p.iof FROM json_each(:names) j, person_index p
     WHERE p.iof_norm = j.value
        OR (p.iof_norm > j.value || ' ' AND p.iof_norm < j.value || '!')
),
kid AS (
    SELECT c.entry_id, c.gender, e.id AS eid, e.event_day, e.event_month, e.event_year,
           trim(coalesce(nullif(trim(c.first_name), ''), '') || coalesce(' ' || nullif(trim(c.patronymic), ''), '') || coalesce(' ' || nullif(trim(c.surname), ''), '')) AS iof,
           -- Второе слово — фамилия, а не отчество (Олег 29.12.2026, п. 269).
           (nullif(trim(c.patronymic), '') IS NULL AND nullif(trim(c.surname), '') IS NOT NULL) AS name_surname
      FROM person_mention c
      JOIN entry e ON e.id = c.entry_id AND e.section = 1
     WHERE c.role_code = 'child'
),
parent AS (
    SELECT p.entry_id, p.role_code, p.rank, nullif(trim(p.surname), '') AS surname,
           (SELECT pl.name FROM place pl WHERE pl.id = p.place_id) AS place,
           (SELECT pl.name_norm FROM place pl WHERE pl.id = p.place_id) AS place_norm,
           trim(coalesce(nullif(trim(p.first_name), ''), '') || coalesce(' ' || nullif(trim(p.patronymic), ''), '') || coalesce(' ' || nullif(trim(p.surname), ''), '')) AS iof,
           -- Родитель сохранён именем и фамилией — «ИФ», как в birth_father.
           (nullif(trim(p.first_name), '') IS NOT NULL AND nullif(trim(p.patronymic), '') IS NULL
            AND nullif(trim(p.surname), '') IS NOT NULL AND instr(trim(substr(p.surname, 1, instr(p.surname || '(', '(') - 1)), ' ') = 0) AS name_surname
      FROM person_mention p WHERE p.role_code IN ('father', 'mother')
)
SELECT k.iof, k.gender,
       CASE WHEN f.iof <> '' THEN 'отец' WHEN m.iof <> '' THEN 'мать' END AS kin,
       CASE WHEN f.iof <> '' THEN f.iof WHEN m.iof <> '' THEN m.iof END AS parent,
       CASE WHEN f.iof <> '' THEN f.place ELSE m.place END AS place,
       CASE WHEN f.iof <> '' THEN f.rank ELSE m.rank END AS rank,
       k.event_day, k.event_month, k.event_year,
       -- Фамилия родителя — для отбора по набранной фамилии (infant_fits, п. 7):
       -- нет её в записи — ребёнок не отсеивается.
       CASE WHEN f.iof <> '' THEN f.surname ELSE m.surname END AS parent_surname,
       k.iof NOT IN (SELECT iof FROM person_index WHERE iof_norm LIKE coalesce(:name, :prefix) ESCAPE '\') AS other_name,
       k.name_surname,
       coalesce(CASE WHEN f.iof <> '' THEN f.name_surname ELSE m.name_surname END, 0) AS parent_name_surname
  FROM kid k
  LEFT JOIN parent f ON f.entry_id = k.entry_id AND f.role_code = 'father'
  LEFT JOIN parent m ON m.entry_id = k.entry_id AND m.role_code = 'mother'
 WHERE k.iof <> ''
   AND (k.iof IN (SELECT iof FROM person_index WHERE iof_norm LIKE :prefix ESCAPE '\')
        OR (:name IS NULL AND k.iof IN (SELECT iof FROM variant))
        OR (:parent IS NOT NULL
            AND (k.iof IN (SELECT iof FROM person_index WHERE iof_norm LIKE :name ESCAPE '\')
                 OR k.iof IN (SELECT iof FROM variant))
            AND CASE WHEN f.iof <> '' THEN f.iof ELSE m.iof END
                IN (SELECT iof FROM person_index WHERE iof_norm LIKE :parent ESCAPE '\'))
        -- Второе слово — отчество: «Александр Васильев» — отец Василий (Роман
        -- 18.11.2026, п. 172). :fathers — JSON-массив имён (name_norm), от
        -- которых образовано набранное отчество (main.rs, patronymic_forms).
        -- Имя отца — первое слово его ИОФ: iof_norm «василий» или «василий …»
        -- («!» — следующий за пробелом знак, так сравнение идёт по индексу).
        OR (:fathers IS NOT NULL
            AND (k.iof IN (SELECT iof FROM person_index WHERE iof_norm LIKE :name ESCAPE '\')
                 OR k.iof IN (SELECT iof FROM variant))
            AND f.iof IN (SELECT p.iof FROM person_index p, json_each(:fathers) j
                           WHERE p.iof_norm = j.value
                              OR (p.iof_norm > j.value || ' ' AND p.iof_norm < j.value || '!'))))
   AND (:gender IS NULL OR k.gender IS NULL OR k.gender = :gender)
   AND (:year IS NULL OR k.event_year IS NULL OR k.event_year BETWEEN :year - 4 AND :year)
   AND (:place IS NULL OR CASE WHEN f.iof <> '' THEN f.place_norm ELSE m.place_norm END = :place)
 ORDER BY other_name, k.event_year DESC, k.event_month DESC, k.event_day DESC, k.eid DESC
 LIMIT :limit;

-- @patronymic_forms
-- Отчества по именам словаря — для подсказки младенца по отчеству (п. 172):
-- набранное сверяется в Rust (кириллица, см. грабли про lower()).
SELECT DISTINCT name_norm, patr_old_m, patr_old_f, patr_m, patr_f FROM name_dict
 WHERE coalesce(patr_old_m, patr_old_f, patr_m, patr_f, '') <> '';

-- @birth_father
-- Отец из записи о рождении ребёнка с этим ИОФ (Роман 28.09.2026: выбрали
-- умершего младенца — родственник заполняется его отцом). Только отец с
-- именем и только рождения не позже года формы и не раньше чем за 2 года до
-- него (:year), а если НП умершего набран — только в этой деревне (:place):
-- то же окно, что у infant_suggest. Вторая колонка —
-- сколько таких записей: если их больше одной (десятки «Марий»), отец не
-- угадывается (проверяющий #38).
SELECT trim(coalesce(nullif(trim(f.first_name), ''), '') || coalesce(' ' || nullif(trim(f.patronymic), ''), '') || coalesce(' ' || nullif(trim(f.surname), ''), '')) AS iof,
       (SELECT p.name FROM place p WHERE p.id = f.place_id) AS place,
       f.rank,
       count(*) OVER () AS births,
       -- Отец сохранён именем и фамилией — «ИФ» (Роман 15.10.2026).
       (nullif(trim(f.first_name), '') IS NOT NULL AND nullif(trim(f.patronymic), '') IS NULL
        AND nullif(trim(f.surname), '') IS NOT NULL AND instr(trim(substr(f.surname, 1, instr(f.surname || '(', '(') - 1)), ' ') = 0) AS name_surname
  FROM person_mention c
  JOIN entry e ON e.id = c.entry_id AND e.section = 1
  JOIN person_mention f ON f.entry_id = c.entry_id AND f.role_code = 'father'
 WHERE c.role_code = 'child'
   AND trim(coalesce(nullif(trim(c.first_name), ''), '') || coalesce(' ' || nullif(trim(c.patronymic), ''), '') || coalesce(' ' || nullif(trim(c.surname), ''), '')) = :iof
   AND trim(coalesce(nullif(trim(f.first_name), ''), '') || coalesce(' ' || nullif(trim(f.patronymic), ''), '') || coalesce(' ' || nullif(trim(f.surname), ''), '')) <> ''
   AND (:year IS NULL OR e.event_year IS NULL OR e.event_year BETWEEN :year - 4 AND :year)
   AND (:place IS NULL OR (SELECT p.name_norm FROM place p WHERE p.id = f.place_id) = :place)
 ORDER BY e.id DESC
 LIMIT 1;

-- @entry_delete
-- Удаление записи (11.11.2026): упоминания уходят каскадом (ON DELETE CASCADE).
DELETE FROM entry WHERE id = :id;

-- @entry_delete_origin
-- Память слияния о записи остаётся без номера: «у вас удалено, у помощника есть».
-- Ждавшая решения правка помощника снимается: иначе следующее слияние сочло бы
-- запись «уже спрошенной» и промолчало (ревьюер 11.11.2026).
UPDATE merge_origin SET entry_id = NULL, pending = NULL, pending_fp = NULL WHERE entry_id = :id;

-- @entry_delete_review
-- Строки списка на сверку об удалённой записи — сделаны: открыть её нельзя.
UPDATE review_item SET done = 1, entry_id = NULL WHERE entry_id = :id;

-- @review_add
-- Список на сверку после импорта (схема 9).
INSERT INTO review_item (kind, text, sheet, row, entry_id)
VALUES (:kind, :text, :sheet, :row, :entry_id);

-- @merge_uid_ensure
-- Слияние приходов (схема 13): метка прихода — случайная, заводится один раз
-- при открытии файла программой. По ней слияние узнаёт файл помощника при
-- повторном слиянии, как бы он ни назывался. В поставке метки нет.
INSERT OR IGNORE INTO setting (key, value) VALUES ('parish_uid', lower(hex(randomblob(16))));

-- @merge_uid
SELECT value FROM setting WHERE key = 'parish_uid';

-- @merge_cases
-- Дела прихода с числом записей — и наши, и файла помощника.
SELECT c.id, c.archive, c.fond, c.opis, c.delo, c.church, c.village, c.uyezd, c.guberniya, c.year, c.indexer,
       (SELECT count(*) FROM entry e WHERE e.case_id = c.id)
  FROM mk_case c ORDER BY c.id;

-- @merge_entries
-- Записи целиком: все (:id пуст) или одна.
SELECT id, case_id, section, page, no_male, no_female, event_day, event_month, event_year,
       rite_day, rite_month, rite_year, note, uncertain, scan_file, burial_place
  FROM entry
 WHERE id BETWEEN coalesce(:id, -9223372036854775808) AND coalesce(:id, 9223372036854775807)
 ORDER BY id;

-- @merge_mentions
-- Упоминания записей: пункт — названием (номера пунктов у каждого файла свои).
SELECT m.entry_id, m.role_code, m.sort_order, m.surname, m.first_name, m.patronymic,
       m.surname_modern, m.first_name_modern, m.patronymic_modern, m.maiden_surname,
       m.gender, m.rank, m.confession,
       (SELECT p.name FROM place p WHERE p.id = m.place_id),
       m.note, m.uncertain, m.age_years, m.marriage_order, m.kinship,
       m.age_months, m.age_weeks, m.age_days, m.age_text, m.death_cause, m.kin_of
  FROM person_mention m
 -- Диапазоном, а не «:id IS NULL OR …»: с OR SQLite не берёт индекс, и
 -- окно сверки (запись за записью, 17.11.2026) перебирало бы все упоминания.
 WHERE m.entry_id BETWEEN coalesce(:id, -9223372036854775808) AND coalesce(:id, 9223372036854775807)
 ORDER BY m.entry_id, m.sort_order, m.id;

-- @merge_places
-- Карточки пунктов файла помощника; у названия с несколькими строками первой
-- идёт лучшая (правило place_find).
SELECT name, name_norm, coalesce(np_type, ''), coalesce(guberniya, ''), coalesce(uyezd, ''),
       coalesce(volost, ''), coalesce(familio_url, ''), coalesce(comment, '')
  FROM place
 ORDER BY name_norm, (full_location IS NULL OR trim(full_location) = ''),
          (np_type IS NULL OR trim(np_type) = ''), (origin = 'archive'), id;

-- @merge_place_norms
SELECT name_norm FROM place;

-- @merge_aliases
-- Написания имён, которые помощник связал со словарём в окне сверки.
-- Файл помощника прежней схемы — без колонки book (merge_aliases_old).
SELECT kind, form, form_norm, target, gender, book FROM name_alias;

-- @merge_aliases_old
SELECT kind, form, form_norm, target, gender, NULL FROM name_alias;

-- @merge_alias_add
INSERT OR IGNORE INTO name_alias (kind, form, form_norm, target, gender, book)
VALUES (:kind, :form, :form_norm, :target, :gender, :book);

-- @merge_origin_get
SELECT id, entry_id, fingerprint, pending_fp FROM merge_origin
 WHERE source_uid = :uid AND source_entry = :source_entry;

-- @merge_origin_by_id
SELECT id, entry_id, pending, pending_fp FROM merge_origin WHERE id = :id;

-- @merge_origin_add
INSERT INTO merge_origin (source_uid, source_entry, entry_id, fingerprint)
VALUES (:uid, :source_entry, :entry_id, :fingerprint);

-- @merge_origin_pending
-- Правка помощника или его запись, удалённая у нас, — ждёт решения в списке
-- на сверку. Пустые :pending и :pending_fp — ждать больше нечего.
UPDATE merge_origin SET pending = :pending, pending_fp = :pending_fp WHERE id = :id;

-- @merge_origin_accept
-- Запись помощника взята такой: её отпечаток — новая точка отсчёта.
UPDATE merge_origin
   SET entry_id = :entry_id, fingerprint = :fingerprint, pending = NULL, pending_fp = NULL,
       merged_at = datetime('now')
 WHERE id = :id;

-- @merge_origin_sources
-- Какие записи этого файла мы уже знаем — чтобы сказать, скольких у
-- помощника больше нет.
SELECT source_entry FROM merge_origin WHERE source_uid = :uid;

-- @merge_entry_exists
SELECT 1 FROM entry WHERE id = :id;

-- @merge_entry_case
SELECT case_id FROM entry WHERE id = :id;

-- @merge_case_exists
SELECT 1 FROM mk_case WHERE id = :id;

-- @merge_our_entries
-- Место наших записей в книге — для поиска дублей.
SELECT id, section, coalesce(rite_year, event_year), page, no_male, no_female, event_day, event_month
  FROM entry;

-- @merge_our_main
-- Главные лица наших записей: ребёнок и отец, жених и невеста, умерший.
SELECT entry_id, role_code, first_name, patronymic, surname
  FROM person_mention
 WHERE role_code IN ('child', 'father', 'groom', 'bride', 'deceased')
 ORDER BY entry_id, sort_order, id;

-- @merge_review_add
INSERT INTO review_item (kind, text, sheet, row, entry_id, origin_id)
VALUES (:kind, :text, NULL, NULL, :entry_id, :origin_id);

-- @merge_review_drop_open
-- Новая правка той же записи заменяет прежнюю строку списка.
DELETE FROM review_item WHERE origin_id = :origin_id AND done = 0;

-- @merge_review_close
UPDATE review_item SET done = 1 WHERE origin_id = :origin_id AND done = 0;

-- @merge_review_origin
SELECT kind, origin_id, list_origin_id FROM review_item WHERE id = :id;

-- @merge_list_origins
-- Память слияния строк списков (схема 21): всё, что уже пришло из прихода :uid.
SELECT source_row, id, row_id, fingerprint, pending_fp FROM merge_list_origin WHERE source_uid = :uid;

-- @merge_list_origin_by_id
SELECT row_id, pending, pending_fp FROM merge_list_origin WHERE id = :id;

-- @merge_list_origin_add
INSERT INTO merge_list_origin (source_uid, source_row, row_id, fingerprint)
VALUES (:uid, :source_row, :row_id, :fingerprint);

-- @merge_list_origin_pending
UPDATE merge_list_origin SET pending = :pending, pending_fp = :pending_fp WHERE id = :id;

-- @merge_list_origin_accept
UPDATE merge_list_origin
   SET row_id = :row_id, fingerprint = :fingerprint, pending = NULL, pending_fp = NULL,
       merged_at = datetime('now')
 WHERE id = :id;

-- @merge_list_review_add
INSERT INTO review_item (kind, text, sheet, row, list_row_id, list_origin_id)
VALUES (:kind, :text, NULL, NULL, :row_id, :origin_id);

-- @merge_list_review_drop_open
DELETE FROM review_item WHERE list_origin_id = :origin_id AND done = 0;

-- @merge_list_review_close
UPDATE review_item SET done = 1 WHERE list_origin_id = :origin_id AND done = 0;

-- @merge_note_add
-- Расхождение реквизитов дела или карточки пункта — в список на сверку, но
-- один раз: сливают регулярно, и то же расхождение не должно копиться.
INSERT INTO review_item (kind, text, sheet, row, entry_id)
SELECT 'note', :text, NULL, NULL, NULL
 WHERE NOT EXISTS (SELECT 1 FROM review_item r WHERE r.kind = 'note' AND r.text = :text);

-- @merge_case_drop
-- Дело, заведённое слиянием по файлу помощника, осталось без записей (все его
-- записи у нас уже были — в деле другого года): убрать, иначе новые записи
-- этого года легли бы в пустое дело с чужими реквизитами (ревьюер 11.11.2026).
DELETE FROM mk_case
 WHERE id = :id
   AND NOT EXISTS (SELECT 1 FROM entry e WHERE e.case_id = mk_case.id)
   AND (SELECT count(*) FROM mk_case) > 1;

-- @merge_roles
SELECT code, title FROM role;

-- @merge_year_null_cases
SELECT id FROM mk_case WHERE year IS NULL;

-- @merge_case_max
SELECT coalesce(max(id), 0) FROM mk_case;

-- @review_list
-- :done = 0 — только несделанное; 1 — всё. Раздел, год и счёт записи — чтобы
-- человек понял, о какой записи речь, не открывая её. Строка списка (схема
-- 21) — раздел 4, вместо номера записи — номер строки и её дело (arch).
SELECT r.id, r.kind, r.text, r.sheet, r.row, coalesce(r.entry_id, l.id) AS entry_id, r.done,
       CASE WHEN l.id IS NOT NULL THEN 4 ELSE e.section END AS section,
       coalesce(e.rite_year, e.event_year, a.list_year) AS year, coalesce(e.page, l.page) AS page,
       coalesce(e.no_male, e.no_female, l.no) AS no, l.arch_id AS arch
  FROM review_item r
       LEFT JOIN entry e ON e.id = r.entry_id
       LEFT JOIN list_row l ON l.id = r.list_row_id
       LEFT JOIN arch_case a ON a.id = l.arch_id
 WHERE (:done = 1 OR r.done = 0)
 ORDER BY r.done, (r.kind = 'skipped') DESC, section, r.row, r.id;

-- @review_open_words
-- Список на сверку снимает исправленное (п. 200, 21.12.2026, `review::prune_fixed`):
-- открытые строки имён и отчеств после импорта, у которых есть запись.
SELECT id, kind, text, entry_id FROM review_item
 WHERE done = 0 AND kind IN ('name', 'patronymic') AND entry_id IS NOT NULL;

-- @review_entry_words
SELECT first_name, patronymic, surname FROM person_mention WHERE entry_id = :entry;

-- @review_word_known
-- Слово известно: словарь (отчество — и во втором написании «ьев»/«иев») или
-- соответствие окна сверки — любое, и «Это не отчество» / «новое имя».
SELECT EXISTS (SELECT 1 FROM name_form
                WHERE (CASE WHEN :kind = 'name' THEN kind IN ('name', 'variant') ELSE kind LIKE 'patr%' END)
                  AND form_norm IN (:w, :o))
    OR EXISTS (SELECT 1 FROM name_alias
                WHERE kind = CASE WHEN :kind = 'name' THEN 'name' ELSE 'patr' END AND form_norm IN (:w, :o));

-- @review_count
SELECT count(*) FROM review_item WHERE done = 0;

-- @review_kept
SELECT kept FROM review_item WHERE id = :id;

-- @review_kept_set
UPDATE review_item SET kept = :kept WHERE id = :id;

-- @review_done
-- «Вернуть в список» — и правки, оставленные своими по одной, снова на сверке
-- (ревьюер 17.11.2026: иначе строка возвращалась пустой).
UPDATE review_item SET done = :done, kept = CASE WHEN :done = 0 THEN NULL ELSE kept END WHERE id = :id;

-- @clergy_remember
-- Причт запоминается, чтобы его можно было выбирать, а не набирать. Заказчик
-- 27.08.2026: «если в списке его нет, то после ввода его руками он добавляется
-- в базу и появляется в списке».
-- Пустое звание — пустой строкой: NULL в UNIQUE задваивал причт на каждой
-- записи (ревьюер 27.09.2026, то же, что В6 у персон).
INSERT INTO clergy_index (iof, iof_norm, rank, uses, last_used_at, name_surname)
VALUES (:iof, :iof_norm, coalesce(:rank, ''), 1, datetime('now'), :name_surname)
ON CONFLICT(iof, rank) DO UPDATE SET
    uses = uses + 1, last_used_at = datetime('now'), name_surname = excluded.name_surname;

-- @clergy_list
-- Весь список целиком, без ввода первых букв: причт в приходе меняется редко,
-- за год-два это те же три человека.
-- «ИФ»: строка из архива Excel отметки не знает (NULL) — берёт её у строки того
-- же человека с другим званием (e2e 15.10.2026).
SELECT iof, nullif(rank, '') AS rank, uses,
       coalesce(name_surname, max(name_surname) OVER (PARTITION BY iof), 0) AS name_surname FROM clergy_index
 ORDER BY uses DESC, last_used_at DESC, iof
 LIMIT :limit;

-- @spouse_extend
-- Жена пришла из памяти без фамилии («Олимпиада Иванова»), форма дописала ей
-- фамилию отца — это та же жена, а не вторая: прежняя строка дополняется,
-- иначе у мужа в памяти оказывались две жены (техдолг 06.10.2026). Только
-- если строки с полным ИОФ ещё нет. Исполняется перед spouse_remember.
-- И только строка того же пункта (или без пункта): у тёзки мужа из другой
-- деревни может быть жена с тем же именем и отчеством — её строку трогать
-- нельзя (ревьюер 09.10.2026).
UPDATE spouse_index SET wife_iof = :wife_iof
 WHERE husband_norm = :husband_norm
   AND substr(:wife_iof, 1, length(wife_iof) + 1) = wife_iof || ' '
   AND instr(wife_iof, ' ') > 0
   AND coalesce(wife_place, '') IN ('', coalesce(:wife_place, ''))
   AND NOT EXISTS (SELECT 1 FROM spouse_index x
                    WHERE x.husband_norm = :husband_norm AND x.wife_iof = :wife_iof)
   AND id = (SELECT min(y.id) FROM spouse_index y
              WHERE y.husband_norm = :husband_norm
                AND substr(:wife_iof, 1, length(y.wife_iof) + 1) = y.wife_iof || ' '
                AND instr(y.wife_iof, ' ') > 0
                AND coalesce(y.wife_place, '') IN ('', coalesce(:wife_place, '')));

-- @spouse_remember
-- Кто чья жена. Заполняется, когда в записи о рождении есть и отец, и мать.
INSERT INTO spouse_index (husband_norm, wife_iof, wife_place, wife_rank, uses, last_used_at)
VALUES (:husband_norm, :wife_iof, :wife_place, :wife_rank, 1, datetime('now'))
ON CONFLICT(husband_norm, wife_iof) DO UPDATE SET
    uses = uses + 1, last_used_at = datetime('now'),
    wife_place = coalesce(excluded.wife_place, wife_place),
    wife_rank = coalesce(excluded.wife_rank, wife_rank);

-- @spouse_lookup
-- Жена по мужу. Заказчик: «как только ты выбираешь существующую персону,
-- то и НП, и его звание, и все данные его жены тут же должны быть заполнены».
-- С учётом НП мужа (Роман 09.10.2026: «к отцу может подтянуться жена его
-- полного тёзки из другой деревни»). НП мужа в памяти пар нет, но есть НП
-- жены, а он тот же: мать получает НП отца, жене после венчания записан НП
-- жениха. Жена из того же пункта — первой; жена без пункта годится; жена
-- из другого пункта — нет. НП мужа неизвестен, а жёны у этого ИОФ из разных
-- пунктов — не угадываем, не подставляем никого.
SELECT wife_iof, wife_place, wife_rank, uses
  FROM spouse_index
 WHERE husband_norm = :husband_norm
   AND (CASE WHEN :place IS NULL
             THEN (SELECT count(DISTINCT nullif(coalesce(x.wife_place, ''), '')) FROM spouse_index x
                    WHERE x.husband_norm = :husband_norm) <= 1
             ELSE coalesce(wife_place, '') IN ('', :place) END)
 ORDER BY (coalesce(wife_place, '') = coalesce(:place, '')) DESC,
          -- Последняя набранная жена, а не самая частая: второй брак идёт
          -- после первого (Роман 06.11.2026, п. 126: «Георгий Кузьмин»
          -- получал первую жену Антониду вместо второй Анфисы). Время у
          -- памяти архива — время его сборки; пересохранение старой записи
          -- делает её жену «последней» — так устроено правило.
          last_used_at DESC, uses DESC, id DESC
 LIMIT 1;

-- @spouse_wives
-- Все жёны мужа — для строк подсказки отца (задача 5, Роман 25.11.2026:
-- «полные тезки с разными женами… необходимо дополнительно выводить имя его
-- жены»). Отбор и порядок — как у spouse_lookup, без LIMIT: первая строка —
-- та, что подставила бы spouse_lookup. Одну жену в разных написаниях
-- сворачивает records::wives_of; он же сводит жён нескольких написаний
-- мужа — по колонкам порядка (same_place, last_used_at, uses, id). LIMIT —
-- предел работы на нажатие (ревьюер 25.11.2026: муж без фамилии в большом
-- селе — десятки жён разных людей).
SELECT wife_iof, wife_place, wife_rank, uses,
       coalesce(wife_place, '') = coalesce(:place, '') AS same_place, coalesce(last_used_at, '') AS at, id
  FROM spouse_index
 WHERE husband_norm = :husband_norm
   AND (CASE WHEN :place IS NULL
             THEN (SELECT count(DISTINCT nullif(coalesce(x.wife_place, ''), '')) FROM spouse_index x
                    WHERE x.husband_norm = :husband_norm) <= 1
             ELSE coalesce(wife_place, '') IN ('', :place) END)
 ORDER BY (coalesce(wife_place, '') = coalesce(:place, '')) DESC,
          last_used_at DESC, uses DESC, id DESC
 LIMIT 30;

-- @spouse_husbands_like
-- Мужья в памяти пар по образцу (records::spouse_husband_alias): той же
-- фамилии — «% дудин»; самые частые первыми.
SELECT husband_norm FROM spouse_index
 WHERE husband_norm LIKE :pattern
 GROUP BY husband_norm
 ORDER BY sum(uses) DESC, husband_norm
 LIMIT 50;

-- @person_name_surname
-- Отметка «ИФ» человека из памяти персон — как сохранили последний раз, свой
-- пункт первым (жена по мужу; Роман 15.10.2026: держать отметку в голове
-- «неприемлемо»). Отдельным запросом: подзапрос с ORDER BY, ссылающийся на
-- внешнюю таблицу, rusqlite не собирает (грабля 08.10.2026).
SELECT coalesce(name_surname, 0) FROM person_index
 WHERE iof = :iof
 ORDER BY (name_surname IS NULL), (place = coalesce(:place, '')) DESC, coalesce(last_used_at, '') DESC, id DESC
 LIMIT 1;

-- @person_confession
-- Вероисповедание человека из памяти персон — последнее набранное непустое,
-- свой пункт первым (жена по мужу; Олег, Роман 02.12.2026, Бэклог р. 3 п. 69).
SELECT confession FROM person_index
 WHERE iof = :iof AND nullif(confession, '') IS NOT NULL
 ORDER BY (place = coalesce(:place, '')) DESC, coalesce(last_used_at, '') DESC, id DESC
 LIMIT 1;

-- @wife_husband_rank
-- Звание мужа персоны, запомненной женой («законная жена его»), — чтобы в
-- подсказке показать её звание по мужу (Роман 06.10.2026: «крестьянская
-- жена… мещанская и солдатская»). Муж — из памяти «муж — жена», его звание —
-- последнее набранное.
-- У жён-тёзок первым идёт муж той, чей НП совпал с НП строки подсказки.
SELECT p.rank
  FROM spouse_index s JOIN person_index p ON p.iof_norm = s.husband_norm
 WHERE s.wife_iof = :iof AND trim(coalesce(p.rank, '')) <> ''
 ORDER BY (coalesce(s.wife_place, '') IS NOT coalesce(:place, '')), s.uses DESC,
          coalesce(p.last_used_at, '') DESC, p.id DESC
 LIMIT 1;

-- ============================================================================
--  ВЫГРУЗКА В FAMILIO И В EXCEL (сборка #39, Роман 30.09.2026)
--
--  Сначала export_prepare собирает временные таблицы (x_*): персоны записи
--  с нормализованными и книжными формами имён, раскладку причта и
--  поручителей, пометки и авторский комментарий. Временные — потому что их
--  нужно посчитать один раз на выгрузку: примечания режутся на части
--  рекурсией, и считать её для каждой строки листа было бы долго. Таблицы
--  живут до следующей выгрузки и в базу пользователя не попадают.
--
--  Дальше блоки familio_* и excel_* отдают строки листов: колонки строго в
--  порядке колонок листа образца. Разбор эталона — spec/2026-09-30-sborka-39.md.
-- ============================================================================

-- @export_prepare
DROP TABLE IF EXISTS temp.x_part;
DROP TABLE IF EXISTS temp.x_person0;
DROP TABLE IF EXISTS temp.x_person;
DROP TABLE IF EXISTS temp.x_entry;
DROP TABLE IF EXISTS temp.x_clergy;
DROP TABLE IF EXISTS temp.x_witness;
DROP TABLE IF EXISTS temp.x_text;
DROP TABLE IF EXISTS temp.x_row;
DROP TABLE IF EXISTS temp.x_place;
DROP TABLE IF EXISTS temp.x_place0;
DROP TABLE IF EXISTS temp.x_place_best;
DROP TABLE IF EXISTS temp.x_village;
-- Порядок «по книге» (задача 19, 26.11.2026): место записи — x_order,
-- его заполняет Rust (book_order::fill_x_order) перед этим блоком. Пустая
-- (порядок «по вводу») — записи идут по id, как раньше.
CREATE TEMP TABLE IF NOT EXISTS x_order (entry_id INTEGER PRIMARY KEY, pos INTEGER NOT NULL);

-- Пункт → самая полная строка с тем же названием. У Романа 01.10.2026 в
-- выгрузке были пусты полные места: записи ссылались на строку пункта без
-- подробностей, хотя рядом могла лежать полная («двойник»: набран руками
-- или пришёл архивом, а пункт поставки встал рядом). Выгрузка берёт
-- подробности у лучшей строки и показывает пункт на листе location один раз.
-- clean — название для выгрузки: без комментария деревни-тёзки (Роман
-- 06.10.2026) и без приставки типа, набранной в название («д. Горелое»,
-- «с.Керша», «с-цо Керша» → «Горелое», «Керша»; Роман 19.10.2026). Копия
-- правила — text::strip_place_type: правишь одно — правь другое.
CREATE TEMP TABLE x_place0 AS
SELECT id, n,
       CASE WHEN substr(n, 1, 5) IN ('с-цо ', 'С-цо ') AND trim(substr(n, 6)) <> '' THEN trim(substr(n, 6))
            WHEN substr(n, 1, 4) IN ('дер.', 'пос.', 'сел.', 'Дер.', 'Пос.', 'Сел.', 'с-цо', 'С-цо') AND trim(substr(n, 5)) <> '' THEN trim(substr(n, 5))
            WHEN substr(n, 1, 3) IN ('сл.', 'Сл.') AND trim(substr(n, 4)) <> '' THEN trim(substr(n, 4))
            WHEN substr(n, 1, 2) IN ('д.', 'с.', 'г.', 'п.', 'Д.', 'С.', 'Г.', 'П.') AND trim(substr(n, 3)) <> '' THEN trim(substr(n, 3))
            ELSE n END AS clean
  FROM (SELECT p.id,
               trim(CASE WHEN trim(coalesce(p.comment, '')) <> ''
                              AND substr(p.name, -length(trim(p.comment)) - 3) = ' (' || trim(p.comment) || ')'
                         THEN substr(p.name, 1, length(p.name) - length(trim(p.comment)) - 3) ELSE p.name END) AS n
          FROM place p);
CREATE INDEX ix_x_place0 ON x_place0 (clean);
-- Самая полная строка пункта — по названию или по чистому названию: «д.
-- Горелое» и «Горелое» — одна строка листа location (долг п. 75). Краткое
-- и полное место — без приставки внутри: карточка, заведённая до 20.10.2026,
-- собрала их из названия с приставкой, и в колонках сборки Familio выходило
-- «д. д. Керша» (Роман 20.10.2026).
-- Кандидаты — двумя поисками по индексам (название, чистое название), а не
-- одним «ИЛИ»: с «ИЛИ» индекс не работал, и сборка шла квадратично — 3 тыс.
-- пунктов за секунду (ревьюер 20.10.2026, долг 21.10).
CREATE TEMP TABLE x_place_best AS
WITH cand AS (
    SELECT p.id AS aid, b.id AS bid FROM place p JOIN place b ON b.name_norm = p.name_norm
    UNION
    -- По чистому названию — только пункты без комментария: «Старово
    -- (Нерехтский)» и «Старово» — разные деревни (ревьюер 20.10.2026).
    SELECT a.id, bc.id
      FROM x_place0 a JOIN place p ON p.id = a.id
      JOIN x_place0 bc ON bc.clean = a.clean JOIN place b ON b.id = bc.id
     WHERE trim(coalesce(p.comment, '')) = '' AND trim(coalesce(b.comment, '')) = ''
)
SELECT aid, bid FROM (
    SELECT c.aid, c.bid,
           row_number() OVER (PARTITION BY c.aid
                              ORDER BY (b.full_location IS NULL OR trim(b.full_location) = ''),
                                       (b.np_type IS NULL OR trim(b.np_type) = ''), (b.origin = 'archive'), b.id) AS rn
      FROM cand c JOIN place b ON b.id = c.bid)
 WHERE rn = 1;
CREATE INDEX ix_x_place_best ON x_place_best (aid);
CREATE TEMP TABLE x_place AS
SELECT a.id, a.clean,
       (SELECT xb.bid FROM x_place_best xb WHERE xb.aid = a.id) AS best_id,
       CASE WHEN a.clean <> a.n AND substr(p.short_location, 1, length(trim(coalesce(p.np_type, '') || ' ' || a.n))) = trim(coalesce(p.np_type, '') || ' ' || a.n)
            THEN trim(coalesce(p.np_type, '') || ' ' || a.clean) || substr(p.short_location, length(trim(coalesce(p.np_type, '') || ' ' || a.n)) + 1)
            ELSE p.short_location END AS short_loc,
       CASE WHEN a.clean <> a.n AND substr(p.full_location, 1, length(trim(coalesce(p.np_type, '') || ' ' || a.n))) = trim(coalesce(p.np_type, '') || ' ' || a.n)
            THEN trim(coalesce(p.np_type, '') || ' ' || a.clean) || substr(p.full_location, length(trim(coalesce(p.np_type, '') || ' ' || a.n)) + 1)
            ELSE p.full_location END AS full_loc
  FROM x_place0 a JOIN place p ON p.id = a.id;
CREATE INDEX ix_x_place ON x_place (id);

-- Примечания по частям («Имя в документе: Пискарь; того же дому»). У ребёнка
-- примечание — в записи (entry.note): туда его пишет форма рождений.
CREATE TEMP TABLE x_part AS
WITH RECURSIVE src(mention_id, note) AS (
    SELECT m.id, CASE WHEN m.role_code = 'child' THEN e.note ELSE m.note END
      FROM person_mention m JOIN entry e ON e.id = m.entry_id
),
s(mention_id, idx, part, rest) AS (
    SELECT mention_id, 0, NULL, note || ';' FROM src WHERE trim(coalesce(note, '')) <> ''
    UNION ALL
    SELECT mention_id, idx + 1, trim(substr(rest, 1, instr(rest, ';') - 1)), substr(rest, instr(rest, ';') + 1)
      FROM s WHERE rest <> ''
)
SELECT mention_id, idx, part FROM s WHERE idx > 0 AND part <> '';
CREATE INDEX ix_x_part ON x_part (mention_id, idx);

-- Персоны. _b — как набрано; doc_* — как в книге, если при сверке имя
-- заменено словарным («Имя в документе: Пискарь»); _m — современное: имя-основа
-- и отчество «Алексеевич» из словаря (их кладёт разбор ИОФ при сохранении).
CREATE TEMP TABLE x_person0 AS
SELECT m.id, m.entry_id, m.role_code, m.sort_order, m.gender,
       nullif(trim(m.rank), '') AS rank, nullif(trim(m.confession), '') AS confession,
       nullif(trim(m.kinship), '') AS kinship, nullif(trim(m.kin_of), '') AS kin_of,
       m.age_years, m.age_months, m.age_weeks, m.age_days, nullif(trim(m.age_text), '') AS age_text,
       nullif(trim(m.death_cause), '') AS death_cause, nullif(trim(m.marriage_order), '') AS marriage_order,
       nullif(trim(m.maiden_surname), '') AS maiden_f,
       nullif(trim(m.first_name), '') AS first_b,
       nullif(trim(m.patronymic), '') AS patr_b,
       nullif(trim(m.surname), '') AS surname_b,
       -- «***» — имя в книге не указано (системное слово, 05.10.2026): в
       -- основных полях Familio имени нет.
       nullif(coalesce(nullif(trim(m.first_name_modern), ''), nullif(trim(m.first_name), '')), '***') AS first_m,
       coalesce(nullif(trim(m.patronymic_modern), ''), nullif(trim(m.patronymic), '')) AS patr_m,
       (SELECT nullif(trim(substr(x.part, length('Имя в документе:') + 1)), '') FROM x_part x
         WHERE x.mention_id = m.id AND x.part LIKE 'Имя в документе:%' LIMIT 1) AS doc_first,
       (SELECT nullif(trim(substr(x.part, length('Отчество в документе:') + 1)), '') FROM x_part x
         WHERE x.mention_id = m.id AND x.part LIKE 'Отчество в документе:%' LIMIT 1) AS doc_patr,
       -- Сторона поручителя — первая часть примечания (MarriageForm).
       CASE WHEN m.role_code LIKE 'witness%' THEN
            (SELECT x.part FROM x_part x WHERE x.mention_id = m.id AND x.idx = 1
                AND x.part IN ('по жениху', 'по невесте')) END AS side,
       -- Примечание без пометок сверки (они уходят в авторский комментарий)
       -- и без стороны поручителя (она задаёт колонку).
       (SELECT group_concat(part, '; ') FROM (
            SELECT x.part FROM x_part x WHERE x.mention_id = m.id
               AND x.part NOT LIKE 'Имя в документе:%' AND x.part NOT LIKE 'Отчество в документе:%'
               AND NOT (m.role_code LIKE 'witness%' AND x.idx = 1 AND x.part IN ('по жениху', 'по невесте'))
             ORDER BY x.idx)) AS note_clean,
       -- Полное место; у пункта без подробностей — хотя бы название (Роман
       -- 01.10.2026: person_location заполнялся «лишь частично»).
       -- Название — чистое: комментарий деревни-тёзки («Хмельничное (Столпино)»)
       -- в выгрузки не идёт (Роман 06.10.2026).
       (SELECT xc.clean FROM x_place xc WHERE xc.id = p.id) AS place,
       coalesce((SELECT nullif(trim(xc.full_loc), '') FROM x_place xc WHERE xc.id = p.id),
                (SELECT nullif(trim(xc.short_loc), '') FROM x_place xc WHERE xc.id = p.id),
                (SELECT xc.clean FROM x_place xc WHERE xc.id = p.id)) AS place_full,
       -- Причт — по званию, а не по номеру: у Романа во втором причте 733
       -- псаломщика, и по номеру они легли бы в колонки дьякона (разбор эталона).
       -- Сравнение без первой буквы — LIKE не знает регистра кириллицы.
       CASE WHEN m.role_code NOT LIKE 'clergy%' THEN NULL
            WHEN m.rank LIKE '%вящен%' OR m.rank LIKE '%ерей%' OR m.rank LIKE '%ротопоп%'
              OR m.rank LIKE '%гумен%' OR m.rank LIKE '%еромонах%' OR m.rank LIKE '%рхимандрит%' THEN 1
            WHEN m.rank LIKE '%иакон%' OR m.rank LIKE '%ьякон%' THEN 2
            ELSE 3 END AS clergy_cat
  FROM person_mention m
  LEFT JOIN x_place xp ON xp.id = m.place_id
  LEFT JOIN place p ON p.id = xp.best_id;

CREATE TEMP TABLE x_person AS
SELECT q.*,
       trim(coalesce(q.first_b || ' ', '') || coalesce(q.patr_b || ' ', '') || coalesce(q.surname_b, '')) AS iof_b,
       -- Как в книге: «Никита Алексеев».
       trim(coalesce(coalesce(q.doc_first, q.first_b) || ' ', '') || coalesce(coalesce(q.doc_patr, q.patr_b) || ' ', '')
            || coalesce(q.surname_b, '')) AS iof_doc,
       -- Как в книге, но фамилией вперёд, если есть и отчество (так причт и
       -- метки пометок у индексатора): «Промтов Василий Васильев».
       CASE WHEN q.patr_b IS NOT NULL AND q.surname_b IS NOT NULL
            THEN q.surname_b || ' ' || coalesce(q.doc_first, q.first_b, '') || ' ' || coalesce(q.doc_patr, q.patr_b)
            ELSE trim(coalesce(coalesce(q.doc_first, q.first_b) || ' ', '') || coalesce(coalesce(q.doc_patr, q.patr_b) || ' ', '')
                      || coalesce(q.surname_b, '')) END AS fio_book,
       -- Фамилия без девичьей в скобках: «Иванова (Петрова)» → «Иванова».
       -- Пометка сомнения «(?)» из шаблона Familio («Кудряков(?)») — не
       -- скобки второй фамилии: на время разбора она «‹?›» (импорт Familio, 21.10.2026).
       replace(nullif(trim(CASE WHEN instr(replace(q.surname_b, '(?)', '‹?›'), '(') > 0 THEN substr(replace(q.surname_b, '(?)', '‹?›'), 1, instr(replace(q.surname_b, '(?)', '‹?›'), '(') - 1)
                        ELSE replace(q.surname_b, '(?)', '‹?›') END), ''), '‹?›', '(?)') AS surname_base,
       coalesce(q.maiden_f, replace(nullif(trim(replace(CASE WHEN instr(replace(q.surname_b, '(?)', '‹?›'), '(') > 0
                                                     THEN substr(replace(q.surname_b, '(?)', '‹?›'), instr(replace(q.surname_b, '(?)', '‹?›'), '(') + 1) END, ')', '')), ''), '‹?›', '(?)')) AS maiden,
       -- Человек одной строкой для примечания (задача 7): «крестьянин Иван
       -- Петров Сидоров (Малово)».
       nullif(trim(coalesce(q.rank || ' ', '') || trim(coalesce(coalesce(q.doc_first, q.first_b) || ' ', '')
            || coalesce(coalesce(q.doc_patr, q.patr_b) || ' ', '') || coalesce(q.surname_b, ''))
            || coalesce(' (' || q.place || ')', '')), '') AS line
  FROM x_person0 q;
CREATE INDEX ix_x_person ON x_person (entry_id, role_code);

-- Умерший без фамилии и отчества (младенец) с родственником «отец» или
-- «мать» — в выгрузку с фамилией родственника в форме своего пола (Роман
-- 30.11.2026, Бэклог р. 3 п. 48: «Хотелось бы чтобы уходил с фамилией»).
-- С 30.11.2026 (п. 58) фамилию матери пишет уже сохранение записи; здесь —
-- фамилия отца и записи, сохранённые до этого. Окончания — как `records::surname_pair`, по шагам;
-- меняются, только когда пол родственника и умершего разный (ревьюер
-- 30.11.2026: отец «Калина» — сын «Калина», не «Калин»). Пометка сомнения
-- «(?)» отрезается (surname_base уже без девичьей в скобках).
DROP TABLE IF EXISTS temp.x_kin_surname;
CREATE TEMP TABLE x_kin_surname AS
SELECT id, CASE
         WHEN fem = src THEN s
         WHEN fem = 0 AND (s LIKE '%ова' OR s LIKE '%ева' OR s LIKE '%ина' OR s LIKE '%ына') THEN substr(s, 1, length(s) - 1)
         WHEN fem = 1 AND (s LIKE '%ов' OR s LIKE '%ев' OR s LIKE '%ин' OR s LIKE '%ын') THEN s || 'а'
         WHEN fem = 0 AND (s LIKE '%ская' OR s LIKE '%цкая') THEN substr(s, 1, length(s) - 2) || 'ий'
         WHEN fem = 0 AND s LIKE '%ая' THEN substr(s, 1, length(s) - 2) || 'ый'
         WHEN fem = 1 AND (s LIKE '%ский' OR s LIKE '%цкий' OR s LIKE '%ой' OR s LIKE '%ый') THEN substr(s, 1, length(s) - 2) || 'ая'
         ELSE s END AS surname
  FROM (SELECT u.id, CASE WHEN u.gender = 'Ж' THEN 1 ELSE 0 END AS fem,
               CASE WHEN substr(r.kinship, 1, 1) IN ('м', 'М') THEN 1 ELSE 0 END AS src,
               CASE WHEN t.s0 LIKE '%ъ' THEN substr(t.s0, 1, length(t.s0) - 1) ELSE t.s0 END AS s
          FROM x_person u
          JOIN x_person r ON r.entry_id = u.entry_id AND r.role_code LIKE 'deceased\_%' ESCAPE '\' AND r.role_code <> 'deceased'
                         AND substr(r.kinship, 2, 3) IN ('тец', 'ать') AND substr(r.kinship, 1, 1) IN ('о', 'О', 'м', 'М')
          JOIN (SELECT id, trim(replace(surname_base, '(?)', '')) AS s0 FROM x_person) t ON t.id = r.id
         WHERE u.role_code = 'deceased' AND u.surname_b IS NULL AND u.patr_b IS NULL AND u.first_m IS NOT NULL
           AND coalesce(t.s0, '') <> '' AND u.gender IN ('М', 'Ж')
         -- Отец — первым, если записаны оба.
         AND r.id = (SELECT r2.id FROM x_person r2
                      WHERE r2.entry_id = u.entry_id AND r2.role_code LIKE 'deceased\_%' ESCAPE '\' AND r2.role_code <> 'deceased'
                        AND substr(r2.kinship, 2, 3) IN ('тец', 'ать') AND substr(r2.kinship, 1, 1) IN ('о', 'О', 'м', 'М')
                        AND coalesce(r2.surname_base, '') <> ''
                      ORDER BY CASE WHEN substr(r2.kinship, 1, 1) IN ('о', 'О') THEN 0 ELSE 1 END, r2.sort_order, r2.id LIMIT 1));
UPDATE x_person SET surname_b = (SELECT k.surname FROM x_kin_surname k WHERE k.id = x_person.id),
                    surname_base = (SELECT k.surname FROM x_kin_surname k WHERE k.id = x_person.id)
 WHERE id IN (SELECT id FROM x_kin_surname);

-- Село дела → его пункт и чистое название. В деле село может стоять и чистым
-- («Никольское»), и с комментарием деревни-тёзки («Никольское (Галичский
-- уезд)» — выбрано из подсказки), а пункт называется с комментарием: без
-- этой таблицы место события теряло бы полное место, а комментарий уходил
-- бы в выгрузку и в «Село:» листа Excel (ревьюер 08.10.2026). Сначала точное
-- совпадение названия, потом — чистого названия.
DROP TABLE IF EXISTS temp.x_village;
CREATE TEMP TABLE x_village AS
SELECT raw, clean, best_id
  FROM (SELECT v.raw AS raw, CASE WHEN substr(coalesce(pc.clean, v.raw), 1, 5) IN ('с-цо ', 'С-цо ') AND trim(substr(coalesce(pc.clean, v.raw), 6)) <> '' THEN trim(substr(coalesce(pc.clean, v.raw), 6))
            WHEN substr(coalesce(pc.clean, v.raw), 1, 4) IN ('дер.', 'пос.', 'сел.', 'Дер.', 'Пос.', 'Сел.', 'с-цо', 'С-цо') AND trim(substr(coalesce(pc.clean, v.raw), 5)) <> '' THEN trim(substr(coalesce(pc.clean, v.raw), 5))
            WHEN substr(coalesce(pc.clean, v.raw), 1, 3) IN ('сл.', 'Сл.') AND trim(substr(coalesce(pc.clean, v.raw), 4)) <> '' THEN trim(substr(coalesce(pc.clean, v.raw), 4))
            WHEN substr(coalesce(pc.clean, v.raw), 1, 2) IN ('д.', 'с.', 'г.', 'п.', 'Д.', 'С.', 'Г.', 'П.') AND trim(substr(coalesce(pc.clean, v.raw), 3)) <> '' THEN trim(substr(coalesce(pc.clean, v.raw), 3))
            ELSE coalesce(pc.clean, v.raw) END AS clean, xp.best_id AS best_id,
               row_number() OVER (PARTITION BY v.raw
                                  ORDER BY (pc.id IS NULL), (pc.name IS NOT v.raw), pc.id) AS rn
          FROM (SELECT DISTINCT trim(village) AS raw FROM mk_case WHERE trim(coalesce(village, '')) <> '') v
          LEFT JOIN (SELECT p.id, p.name,
                            CASE WHEN trim(coalesce(p.comment, '')) <> ''
                         AND substr(p.name, -length(trim(p.comment)) - 3) = ' (' || trim(p.comment) || ')'
                    THEN substr(p.name, 1, length(p.name) - length(trim(p.comment)) - 3) ELSE p.name END AS clean
                       FROM place p) pc ON pc.name = v.raw OR pc.clean = v.raw
          LEFT JOIN x_place xp ON xp.id = pc.id)
 WHERE rn = 1;

-- Записи с делом и местом события. НП события — село дела, его карточка —
-- по названию (как place_get: не из архива, самая ранняя).
CREATE TEMP TABLE x_entry AS
SELECT e.id, e.section, e.page, e.no_male, e.no_female,
       e.event_day, e.event_month, e.event_year, e.rite_day, e.rite_month, e.rite_year,
       coalesce(e.rite_year, e.event_year) AS book_year,
       (SELECT o.pos FROM x_order o WHERE o.entry_id = e.id) AS pos,
       coalesce(e.updated_at, e.created_at) AS changed_at,
       nullif(trim(c.archive), '') AS archive, nullif(trim(c.fond), '') AS fond,
       nullif(trim(c.opis), '') AS opis, nullif(trim(c.delo), '') AS delo,
       nullif(trim(c.church), '') AS church,
       (SELECT xv.clean FROM x_village xv WHERE xv.raw = trim(c.village)) AS village,
       (SELECT xv.best_id FROM x_village xv WHERE xv.raw = trim(c.village)) AS village_place,
       nullif(trim(c.uyezd), '') AS uyezd, nullif(trim(c.guberniya), '') AS guberniya,
       -- Самая полная строка пункта с этим названием; нет карточки или
       -- подробностей — название (Роман 01.10.2026: full_location был пуст).
       coalesce((SELECT nullif(trim(xb.full_loc), '') FROM x_village xv JOIN x_place xb ON xb.id = xv.best_id
                  WHERE xv.raw = trim(c.village)),
                (SELECT xv.clean FROM x_village xv WHERE xv.raw = trim(c.village))) AS village_full
  FROM entry e JOIN mk_case c ON c.id = e.case_id;

-- Причт по колонкам: 1 — священник, 2 — дьякон, 3 — псаломщик (и дьячок,
-- пономарь). Второй с тем же званием — в свободную колонку. Исповедовавший
-- (пометка «исповедовал»), если есть и другой с тем же званием, — колонка 0:
-- он идёт только в колонку «исповедовал» листа СМЕРТЬ, а не в свободную
-- колонку дьякона (долг п. 78, ревьюер 21.10.2026: настоящий дьячок
-- сдвигался в колонку псаломщика).
CREATE TEMP TABLE x_clergy AS
WITH c0 AS (
    -- Исповедь — только у смертей (ревьюер 21.10.2026: у рождений и браков
    -- колонки «исповедовал» нет, и такой человек пропал бы из выгрузки).
    SELECT x.entry_id, x.id, x.sort_order, x.clergy_cat AS cat, x.rank, x.fio_book AS fio, x.note_clean,
           -- Заполнен свой блок «Кто исповедовал» (п. 113) — пометка причта не в счёт.
           e.section = 3 AND coalesce(x.note_clean, '') LIKE '%сповед%'
           AND NOT EXISTS (SELECT 1 FROM x_person b WHERE b.entry_id = e.id AND b.role_code = 'confessor' AND b.iof_b <> '') AS confessor
      FROM x_person x JOIN entry e ON e.id = x.entry_id
     WHERE x.role_code LIKE 'clergy%' AND x.iof_b <> ''
),
c AS (
    SELECT c0.*,
           row_number() OVER (PARTITION BY entry_id, cat ORDER BY confessor, sort_order, id) AS rn,
           -- Колонка 0 — у одного исповедовавшего записи: двое дали бы две
           -- строки смерти (ревьюер 21.10.2026).
           row_number() OVER (PARTITION BY entry_id, confessor ORDER BY sort_order, id) AS cn
      FROM c0
),
firsts AS (SELECT entry_id, cat AS slot FROM c WHERE rn = 1),
extra AS (SELECT c.*, row_number() OVER (PARTITION BY entry_id ORDER BY sort_order, id) AS xn
            FROM c WHERE rn > 1 AND NOT (confessor AND cn = 1)),
free AS (
    SELECT e.entry_id, s.slot, row_number() OVER (PARTITION BY e.entry_id ORDER BY s.slot) AS fn
      FROM (SELECT DISTINCT entry_id FROM extra) e
     CROSS JOIN (SELECT 1 AS slot UNION ALL SELECT 2 UNION ALL SELECT 3) s
     WHERE NOT EXISTS (SELECT 1 FROM firsts f WHERE f.entry_id = e.entry_id AND f.slot = s.slot)
)
SELECT entry_id, cat AS slot, rank, fio, note_clean FROM c WHERE rn = 1
UNION ALL
SELECT x.entry_id, f.slot, x.rank, x.fio, x.note_clean
  FROM extra x JOIN free f ON f.entry_id = x.entry_id AND f.fn = x.xn
UNION ALL
SELECT entry_id, 0, rank, fio, note_clean FROM c WHERE rn > 1 AND confessor AND cn = 1;
CREATE INDEX ix_x_clergy ON x_clergy (entry_id, slot);

-- Поручители по сторонам: блоки 1–3 — по жениху, 4–6 — по невесте (как в
-- образце Familio). У индексатора — по номеру, и поручитель по невесте
-- попадал под «№3 по жениху» (разбор эталона). Четвёртый с одной стороны —
-- в свободный блок другой.
CREATE TEMP TABLE x_witness AS
WITH w AS (
    SELECT entry_id, id, sort_order, CASE WHEN side = 'по невесте' THEN 2 ELSE 1 END AS s,
           row_number() OVER (PARTITION BY entry_id, CASE WHEN side = 'по невесте' THEN 2 ELSE 1 END
                              ORDER BY sort_order, id) AS rn
      FROM x_person WHERE role_code LIKE 'witness%' AND iof_b <> ''
),
placed AS (SELECT entry_id, id, (s - 1) * 3 + rn AS block FROM w WHERE rn <= 3),
extra AS (SELECT entry_id, id, row_number() OVER (PARTITION BY entry_id ORDER BY sort_order, id) AS xn FROM w WHERE rn > 3),
free AS (
    SELECT e.entry_id, b.block, row_number() OVER (PARTITION BY e.entry_id ORDER BY b.block) AS fn
      FROM (SELECT DISTINCT entry_id FROM extra) e
     CROSS JOIN (SELECT 1 AS block UNION ALL SELECT 2 UNION ALL SELECT 3
                 UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6) b
     WHERE NOT EXISTS (SELECT 1 FROM placed p WHERE p.entry_id = e.entry_id AND p.block = b.block)
)
SELECT entry_id, id, block FROM placed
UNION ALL
SELECT x.entry_id, x.id, f.block FROM extra x JOIN free f ON f.entry_id = x.entry_id AND f.fn = x.xn;
CREATE INDEX ix_x_witness ON x_witness (entry_id, block);

-- Отчество ребёнка по имени отца (лист «МК» и авторский комментарий): поиск по name_dict.name шёл
-- полным проходом словаря на каждого ребёнка — 5 с на 20 000 записей
-- (проверяющий #39). Своя маленькая таблица с индексом.
DROP TABLE IF EXISTS temp.x_patr;
CREATE TEMP TABLE x_patr AS
SELECT name, min(patr_m) AS patr_m, min(patr_f) AS patr_f
  FROM name_dict WHERE coalesce(base_name, '') = '' GROUP BY name;
CREATE INDEX ix_x_patr ON x_patr (name);

-- Пометки и авторский комментарий записи.
-- Комментарий — как в индексаторе (Роман 01.10.2026: «Делаем как в
-- индексаторе»): «Имена в МК: ИОФ; ИОФ…» — написание из книги тех персон, у
-- кого оно отличается от нормализованного «Имя Отчество Фамилия»; причт не
-- входит; отличий нет — пусто. У ребёнка нормализованное — с отчеством по
-- имени отца и отцовской фамилией, поэтому он попадает почти всегда.
-- Порядок его: в браке родственник жениха — сразу за женихом.
-- Пометки — «ИОФ: примечание; …», как у индексатора, но без полей, у
-- которых в образце своя колонка (каким браком, сторона, причина смерти).
CREATE TEMP TABLE x_text AS
SELECT e.id AS entry_id,
       (SELECT 'Имена в МК: ' || group_concat(iof_doc, '; ') FROM (
            SELECT p.iof_doc
              FROM x_person p
              LEFT JOIN x_person f ON p.role_code = 'child' AND f.entry_id = p.entry_id AND f.role_code = 'father'
              LEFT JOIN x_patr d ON d.name = f.first_m
             WHERE p.entry_id = e.id AND p.iof_doc <> '' AND p.role_code NOT LIKE 'clergy%' AND p.role_code <> 'confessor'
               AND p.iof_doc <> trim(coalesce(p.first_m || ' ', '')
                     || coalesce(CASE WHEN p.role_code = 'child'
                                      THEN CASE WHEN p.gender = 'Ж' THEN d.patr_f ELSE d.patr_m END
                                      ELSE p.patr_m END || ' ', '')
                     -- Ребёнок без отца — со своей фамилией (по матери, п. 93): иначе
                     -- она давала ложное «Имена в МК» (ревьюер 07.12.2026).
                     || coalesce(CASE WHEN p.role_code = 'child' THEN coalesce(f.surname_base, p.surname_b) ELSE p.surname_b END, ''))
             ORDER BY CASE p.role_code WHEN 'groom' THEN 1 WHEN 'groom_relative' THEN 2 WHEN 'bride' THEN 3
                                       WHEN 'bride_relative' THEN 4 WHEN 'bride_parent' THEN 4
                                       ELSE 10 + p.sort_order END, p.id)) AS author,
       -- Пометка «исповедовал» у причта «Смертей» — метка колонки
       -- «исповедовал» (x_clergy), в «Пометку» не идёт: она там дублировалась
       -- (Бэклог р. 3 п. 164, Николай Воронков 16.12.2026). Остальной текст
       -- примечания остаётся.
       (SELECT group_concat(lbl || ': ' || note, '; ') FROM (
            SELECT lbl, CASE WHEN confessor
                             THEN nullif(trim(replace(replace(replace(replace(replace(replace(note_clean,
                                      'Исповедовала', ''), 'исповедовала', ''), 'Исповедовал', ''), 'исповедовал', ''),
                                      'Исповедывал', ''), 'исповедывал', ''), ' ;,.'), '')
                             ELSE note_clean END AS note
              FROM (SELECT coalesce(nullif(p.fio_book, ''), r.title) AS lbl, p.note_clean, p.sort_order, p.id,
                           -- Только тот, кто стоит в колонке «исповедовал» (x_clergy: с
                           -- ИОФ, первый по порядку): пометка второго иначе пропала бы
                           -- из выгрузки (ревьюер 16.12.2026).
                           e.section = 3 AND p.role_code LIKE 'clergy%' AND p.note_clean LIKE '%сповед%' AND p.iof_b <> ''
                           -- Заполнен блок «Кто исповедовал» (п. 113) — в колонке он:
                           -- пометка уходит у того же человека, у другого остаётся.
                           AND CASE WHEN EXISTS (SELECT 1 FROM x_person b WHERE b.entry_id = p.entry_id AND b.role_code = 'confessor' AND b.iof_b <> '')
                                    THEN EXISTS (SELECT 1 FROM x_person b WHERE b.entry_id = p.entry_id AND b.role_code = 'confessor'
                                                    AND b.iof_b <> '' AND b.fio_book = p.fio_book)
                                    ELSE NOT EXISTS (SELECT 1 FROM x_person q
                                            WHERE q.entry_id = p.entry_id AND q.role_code LIKE 'clergy%' AND q.iof_b <> ''
                                              AND q.note_clean LIKE '%сповед%'
                                              AND (q.sort_order < p.sort_order OR (q.sort_order = p.sort_order AND q.id < p.id))) END AS confessor
                      FROM x_person p LEFT JOIN role r ON r.code = p.role_code
                     WHERE p.entry_id = e.id AND p.note_clean IS NOT NULL)
             ORDER BY sort_order, id)
         WHERE note IS NOT NULL) AS notes,
       -- Свидетели смерти (с 06.11.2026): своих колонок у Familio и у
       -- индексатора нет — Роман: «должны автоматически переноситься в поле
       -- „Комментарий“». «Свидетели: Иван Петров Сидоров (крестьянин, Малово); …»
       (SELECT 'Свидетели: ' || group_concat(txt, '; ') FROM (
            SELECT p.iof_doc || coalesce(' (' || nullif(trim(coalesce(p.rank, '') || coalesce(', ' || p.place, ''), ', '), '') || ')', '') AS txt
              FROM x_person p
             WHERE p.entry_id = e.id AND p.role_code LIKE 'death_witness%' AND p.iof_doc <> ''
             ORDER BY p.sort_order, p.id)) AS witnesses,
       -- Кто исповедовал и где погребён (п. 113): у Familio свои колонки, у
       -- индексатора нет — в «Прим.» умершего.
       nullif(coalesce((SELECT 'Исповедовал: ' || group_concat(txt, '; ') FROM (
            SELECT coalesce(p.rank || ' ', '') || p.iof_doc || coalesce(' (' || p.note_clean || ')', '') AS txt
              FROM x_person p WHERE p.entry_id = e.id AND p.role_code = 'confessor' AND p.iof_doc <> ''
             ORDER BY p.sort_order, p.id)), '')
              || CASE WHEN trim(coalesce(e.burial_place, '')) = '' THEN ''
                      ELSE CASE WHEN EXISTS (SELECT 1 FROM x_person p WHERE p.entry_id = e.id AND p.role_code = 'confessor' AND p.iof_doc <> '')
                                THEN '; ' ELSE '' END || 'Погребён: ' || trim(e.burial_place) END, '') AS rites,
       -- Родственники восприемника, родителя, поручителя (задача 7): у
       -- индексатора колонок нет — в «Прим.» отца (рождения) и жениха (браки).
       -- «Родственники: восприемника №2, муж — крестьянин Иван Петров (Малово)».
       (SELECT 'Родственники: ' || group_concat(txt, '; ') FROM (
            SELECT nullif(trim(coalesce(p.kin_of, '') || coalesce(', ' || p.kinship, ''), ', ') || ' — ', ' — ') || p.line AS txt
              FROM x_person p
             WHERE p.entry_id = e.id AND p.role_code IN ('kin_godparent1', 'kin_godparent2', 'kin_witness1', 'kin_witness2')
               AND p.iof_b <> ''
             ORDER BY p.sort_order, p.id)) AS kin
  FROM entry e;
CREATE INDEX ix_x_text ON x_text (entry_id);


-- Строки листов «1», «2», «3» индексатора (выгрузка в Excel и лист «МК»):
-- 55 колонок A…BC как у него, у браков ещё 8 — поручители 5 и 6, которых
-- у индексатора нет (Роман 27.09.2026 просил до шести).
-- ИОФ — как в книге, даты — текстом «05.01.1886».
CREATE TEMP TABLE x_row AS
WITH d AS (
    SELECT e.*,
           row_number() OVER (PARTITION BY e.section ORDER BY e.book_year, e.pos, e.id) AS n,
           nullif(trim(coalesce('Ф.' || e.fond, '') || coalesce(' Оп.' || e.opis, '') || coalesce(' Д.' || e.delo, '')), '') AS fod,
           'Церковь: ' || coalesce(e.church, '') || ' Село: ' || coalesce(e.village, '')
             || ' Уезд: ' || coalesce(e.uyezd, '') || ' Губерния: ' || coalesce(e.guberniya, '') AS mk,
           CASE WHEN e.event_day IS NULL AND e.event_month IS NULL AND e.event_year IS NULL THEN NULL
                ELSE CASE WHEN e.event_day IS NULL THEN '??' ELSE printf('%02d', e.event_day) END || '.'
                  || CASE WHEN e.event_month IS NULL THEN '??' ELSE printf('%02d', e.event_month) END || '.'
                  || coalesce(e.event_year, '????') END AS event_date,
           CASE WHEN e.rite_day IS NULL AND e.rite_month IS NULL AND e.rite_year IS NULL THEN NULL
                ELSE CASE WHEN e.rite_day IS NULL THEN '??' ELSE printf('%02d', e.rite_day) END || '.'
                  || CASE WHEN e.rite_month IS NULL THEN '??' ELSE printf('%02d', e.rite_month) END || '.'
                  || coalesce(e.rite_year, '????') END AS rite_date
      FROM x_entry e
)
SELECT d.id AS entry_id, d.section,
       d.n AS c1, d.archive AS c2, d.fod AS c3, d.mk AS c4, d.book_year AS c5, 1 AS c6, d.page AS c7,
       d.no_male AS c8, d.no_female AS c9, d.event_date AS c10, d.rite_date AS c11,
       ch.iof_doc AS c12,
       f.place AS c13, f.rank AS c14, nullif(f.iof_doc, '') AS c15, f.confession AS c16,
       -- Родственников нет — «Прим.» как было, без обрезки (ревьюер 25.11.2026).
       CASE WHEN tk.kin IS NULL THEN f.note_clean
            ELSE nullif(trim(coalesce(f.note_clean, '') || '; ' || tk.kin, '; '), '') END AS c17, NULL AS c18,
       m.place AS c19, m.rank AS c20, nullif(m.iof_doc, '') AS c21, m.confession AS c22, m.note_clean AS c23, NULL AS c24,
       NULL AS c25, NULL AS c26, NULL AS c27, NULL AS c28, NULL AS c29, NULL AS c30,
       nullif(g1.iof_doc, '') AS c31, g1.place AS c32, g1.rank AS c33, g1.note_clean AS c34,
       nullif(g2.iof_doc, '') AS c35, g2.place AS c36, g2.rank AS c37, g2.note_clean AS c38,
       nullif(g3.iof_doc, '') AS c39, g3.place AS c40, g3.rank AS c41, g3.note_clean AS c42,
       nullif(g4.iof_doc, '') AS c43, g4.place AS c44, g4.rank AS c45, g4.note_clean AS c46,
       nullif(k1.iof_doc, '') AS c47, k1.rank AS c48, k1.note_clean AS c49,
       nullif(k2.iof_doc, '') AS c50, k2.rank AS c51, k2.note_clean AS c52,
       nullif(k3.iof_doc, '') AS c53, k3.rank AS c54, k3.note_clean AS c55,
       NULL AS c56, NULL AS c57, NULL AS c58, NULL AS c59, NULL AS c60, NULL AS c61, NULL AS c62, NULL AS c63
  FROM d
  LEFT JOIN x_person ch ON ch.entry_id = d.id AND ch.role_code = 'child'
  LEFT JOIN x_person f ON f.entry_id = d.id AND f.role_code = 'father'
  LEFT JOIN x_person m ON m.entry_id = d.id AND m.role_code = 'mother'
  LEFT JOIN x_person g1 ON g1.entry_id = d.id AND g1.role_code = 'godparent1'
  LEFT JOIN x_person g2 ON g2.entry_id = d.id AND g2.role_code = 'godparent2'
  LEFT JOIN x_person g3 ON g3.entry_id = d.id AND g3.role_code = 'godparent3'
  LEFT JOIN x_person g4 ON g4.entry_id = d.id AND g4.role_code = 'godparent4'
  LEFT JOIN x_person k1 ON k1.entry_id = d.id AND k1.role_code = 'clergy1'
  LEFT JOIN x_person k2 ON k2.entry_id = d.id AND k2.role_code = 'clergy2'
  LEFT JOIN x_person k3 ON k3.entry_id = d.id AND k3.role_code = 'clergy3'
  LEFT JOIN x_text tk ON tk.entry_id = d.id
 WHERE d.section = 1
UNION ALL
SELECT d.id, d.section,
       d.n, d.archive, d.fod, d.mk, d.book_year, 2, d.page,
       d.no_male, NULL, d.event_date, NULL,
       NULL,
       g.place, g.rank, nullif(g.iof_doc, ''), g.confession,
       -- «Прим.» жениха у индексатора — «каким браком»; своё примечание — следом.
       -- Возраст — как в книге: «17,5» (Роман 02.11.2026), целые — числом.
       nullif(trim(coalesce(g.marriage_order, '') || coalesce('; ' || g.note_clean, '') || coalesce('; ' || tk.kin, ''), '; '), ''), coalesce(g.age_text, g.age_years),
       b.place, b.rank, nullif(b.iof_doc, ''), b.confession,
       nullif(trim(coalesce(b.marriage_order, '') || coalesce('; ' || b.note_clean, ''), '; '), ''), coalesce(b.age_text, b.age_years),
       gr.kinship, nullif(gr.iof_doc, ''), gr.rank, br.kinship, nullif(br.iof_doc, ''), br.rank,
       nullif(w1.iof_doc, ''), w1.place, w1.rank, nullif(trim(coalesce(w1.side, '') || coalesce('; ' || w1.note_clean, ''), '; '), ''),
       nullif(w2.iof_doc, ''), w2.place, w2.rank, nullif(trim(coalesce(w2.side, '') || coalesce('; ' || w2.note_clean, ''), '; '), ''),
       nullif(w3.iof_doc, ''), w3.place, w3.rank, nullif(trim(coalesce(w3.side, '') || coalesce('; ' || w3.note_clean, ''), '; '), ''),
       nullif(w4.iof_doc, ''), w4.place, w4.rank, nullif(trim(coalesce(w4.side, '') || coalesce('; ' || w4.note_clean, ''), '; '), ''),
       nullif(k1.iof_doc, ''), k1.rank, k1.note_clean,
       nullif(k2.iof_doc, ''), k2.rank, k2.note_clean,
       nullif(k3.iof_doc, ''), k3.rank, k3.note_clean,
       nullif(w5.iof_doc, ''), w5.place, w5.rank, nullif(trim(coalesce(w5.side, '') || coalesce('; ' || w5.note_clean, ''), '; '), ''),
       nullif(w6.iof_doc, ''), w6.place, w6.rank, nullif(trim(coalesce(w6.side, '') || coalesce('; ' || w6.note_clean, ''), '; '), '')
  FROM d
  LEFT JOIN x_person g ON g.entry_id = d.id AND g.role_code = 'groom'
  LEFT JOIN x_person b ON b.entry_id = d.id AND b.role_code = 'bride'
  LEFT JOIN x_person gr ON gr.entry_id = d.id AND gr.role_code = 'groom_relative'
  LEFT JOIN x_person br ON br.entry_id = d.id AND br.role_code IN ('bride_relative', 'bride_parent')
  LEFT JOIN x_person w1 ON w1.entry_id = d.id AND w1.role_code = 'witness1'
  LEFT JOIN x_person w2 ON w2.entry_id = d.id AND w2.role_code = 'witness2'
  LEFT JOIN x_person w3 ON w3.entry_id = d.id AND w3.role_code = 'witness3'
  LEFT JOIN x_person w4 ON w4.entry_id = d.id AND w4.role_code = 'witness4'
  LEFT JOIN x_person w5 ON w5.entry_id = d.id AND w5.role_code = 'witness5'
  LEFT JOIN x_person w6 ON w6.entry_id = d.id AND w6.role_code = 'witness6'
  LEFT JOIN x_person k1 ON k1.entry_id = d.id AND k1.role_code = 'clergy1'
  LEFT JOIN x_person k2 ON k2.entry_id = d.id AND k2.role_code = 'clergy2'
  LEFT JOIN x_person k3 ON k3.entry_id = d.id AND k3.role_code = 'clergy3'
  LEFT JOIN x_text tk ON tk.entry_id = d.id
 WHERE d.section = 2
UNION ALL
SELECT d.id, d.section,
       d.n, d.archive, d.fod, d.mk, d.book_year, 3, d.page,
       d.no_male, d.no_female, d.event_date, d.rite_date,
       NULL,
       u.place, u.rank, nullif(u.iof_doc, ''), u.confession,
       -- «Прим.» умершего у индексатора — «от чего умер». Свидетели смерти
       -- (с 06.11.2026) — туда же: своих колонок у индексатора нет.
       nullif(trim(coalesce(u.death_cause, '') || coalesce('; ' || u.note_clean, '') || coalesce('; ' || tw.witnesses, '') || coalesce('; ' || tw.rites, ''), '; '), ''),
       coalesce(u.age_text, u.age_years),
       -- «Прим.» родственника в строке 2 шапки — «отец, супруг»: родство.
       r.place, r.rank, nullif(r.iof_doc, ''), r.confession,
       nullif(trim(coalesce(r.kinship, '') || coalesce('; ' || r.note_clean, ''), '; '), ''), NULL,
       NULL, NULL, NULL, NULL, NULL, NULL,
       NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
       nullif(k1.iof_doc, ''), k1.rank, k1.note_clean,
       nullif(k2.iof_doc, ''), k2.rank, k2.note_clean,
       nullif(k3.iof_doc, ''), k3.rank, k3.note_clean,
       NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL
  FROM d
  LEFT JOIN x_person u ON u.entry_id = d.id AND u.role_code = 'deceased'
  LEFT JOIN x_person r ON r.entry_id = d.id AND r.role_code IN ('deceased_relative', 'deceased_parent', 'deceased_spouse')
  LEFT JOIN x_person k1 ON k1.entry_id = d.id AND k1.role_code = 'clergy1'
  LEFT JOIN x_person k2 ON k2.entry_id = d.id AND k2.role_code = 'clergy2'
  LEFT JOIN x_person k3 ON k3.entry_id = d.id AND k3.role_code = 'clergy3'
  LEFT JOIN x_text tw ON tw.entry_id = d.id
 WHERE d.section = 3;
CREATE INDEX ix_x_row ON x_row (entry_id);

-- @export_years
-- Годы книги, по которым есть записи, — для окна выгрузки в Familio.
-- Год книги — год обряда (крещения, погребения), у браков — год венчания.
-- Строка с year = NULL — записи без года (до 22.09 год не был обязателен):
-- они выгружаются только со всем приходом (:years = '[]'), окно об этом
-- говорит (проверяющий #39: иначе пропадали молча).
SELECT coalesce(rite_year, event_year) AS year,
       sum(section = 1) AS births, sum(section = 2) AS marriages, sum(section = 3) AS deaths
  FROM entry
 GROUP BY 1 ORDER BY year IS NULL, 1;

-- @familio_birth
-- Лист РОЖДЕНИЕ образца Familio: 69 колонок A…BQ. :years — годы книги
-- JSON-массивом, «[]» — весь приход. Отчества — современные (Роман
-- 30.09.2026), Н.П. — название без типа, как в колонке A листа location:
-- по нему образец ищет полное место (ВПР). День и месяц — числами, как в
-- образце (у индексатора — текстом «05»). «Фамилия-2» — вторая фамилия в
-- скобках («Глухов (Логунков)»): так её кладёт импорт Familio (21.10.2026).
-- В «ФИО» одной колонкой (восприемники) фамилия — со скобками, как набрана.
SELECT row_number() OVER (ORDER BY e.book_year, e.pos, e.id),
       e.archive, e.fond, e.opis, e.delo, e.page,
       e.village, e.village_full, e.church,
       CASE WHEN e.rite_year > e.event_year + 3 THEN 'присоединение' ELSE 'рождение' END,
       coalesce(e.no_male, e.no_female),
       CASE coalesce(ch.gender, CASE WHEN e.no_female IS NOT NULL THEN 'Ж' WHEN e.no_male IS NOT NULL THEN 'М' END)
            WHEN 'Ж' THEN 'жен' WHEN 'М' THEN 'муж' END,
       e.event_day, e.event_month, e.event_year, e.rite_day, e.rite_month, e.rite_year,
       ch.first_m,
       -- Н.П. приписки родителей — отца, а без отца — матери (незаконнорождённые).
       coalesce(f.place, m.place), coalesce(f.place_full, m.place_full), f.rank, f.surname_base, f.maiden, f.first_m, f.patr_m,
       m.rank, m.surname_base, m.maiden, m.first_m, m.patr_m,
       g1.rank, g1.place, g1.place_full, nullif(trim(coalesce(g1.surname_b || ' ', '') || coalesce(g1.first_m || ' ', '') || coalesce(g1.patr_m, '')), ''),
       g2.rank, g2.place, g2.place_full, nullif(trim(coalesce(g2.surname_b || ' ', '') || coalesce(g2.first_m || ' ', '') || coalesce(g2.patr_m, '')), ''),
       g3.rank, g3.place, g3.place_full, nullif(trim(coalesce(g3.surname_b || ' ', '') || coalesce(g3.first_m || ' ', '') || coalesce(g3.patr_m, '')), ''),
       g4.rank, g4.place, g4.place_full, nullif(trim(coalesce(g4.surname_b || ' ', '') || coalesce(g4.first_m || ' ', '') || coalesce(g4.patr_m, '')), ''),
       -- Родственник восприемника или родителя № * и № ** (задача 7): чей,
       -- родство, статус, Н.П., полное место, ФИО.
       r1.kin_of, r1.kinship, r1.rank, r1.place, r1.place_full, nullif(trim(coalesce(r1.surname_b || ' ', '') || coalesce(r1.first_m || ' ', '') || coalesce(r1.patr_m, '')), ''),
       r2.kin_of, r2.kinship, r2.rank, r2.place, r2.place_full, nullif(trim(coalesce(r2.surname_b || ' ', '') || coalesce(r2.first_m || ' ', '') || coalesce(r2.patr_m, '')), ''),
       k1.rank, k1.fio, NULL, NULL, k2.rank, k2.fio, k3.rank, k3.fio,
       t.notes, t.author
  FROM x_entry e
  LEFT JOIN x_person r1 ON r1.entry_id = e.id AND r1.role_code = 'kin_godparent1' AND r1.iof_b <> ''
  LEFT JOIN x_person r2 ON r2.entry_id = e.id AND r2.role_code = 'kin_godparent2' AND r2.iof_b <> ''
  LEFT JOIN x_person ch ON ch.entry_id = e.id AND ch.role_code = 'child'
  LEFT JOIN x_person f ON f.entry_id = e.id AND f.role_code = 'father'
  LEFT JOIN x_person m ON m.entry_id = e.id AND m.role_code = 'mother'
  LEFT JOIN x_person g1 ON g1.entry_id = e.id AND g1.role_code = 'godparent1'
  LEFT JOIN x_person g2 ON g2.entry_id = e.id AND g2.role_code = 'godparent2'
  LEFT JOIN x_person g3 ON g3.entry_id = e.id AND g3.role_code = 'godparent3'
  LEFT JOIN x_person g4 ON g4.entry_id = e.id AND g4.role_code = 'godparent4'
  LEFT JOIN x_clergy k1 ON k1.entry_id = e.id AND k1.slot = 1
  LEFT JOIN x_clergy k2 ON k2.entry_id = e.id AND k2.slot = 2
  LEFT JOIN x_clergy k3 ON k3.entry_id = e.id AND k3.slot = 3
  LEFT JOIN x_text t ON t.entry_id = e.id
 WHERE e.section = 1
   AND (:years = '[]' OR e.book_year IN (SELECT value FROM json_each(:years)))
 ORDER BY e.book_year, e.pos, e.id;

-- @familio_marriage
-- Лист БРАК: 97 колонок A…CS. «Отец жениха» и «Отец невесты» — родственник
-- с родством «отец» (или без родства) со своим званием; другой родственник —
-- в блок «Родственник … жениха/невесты» с родством. Поручители — по сторонам
-- (x_witness): блоки 1–3 по жениху, 4–6 по невесте.
SELECT row_number() OVER (ORDER BY e.book_year, e.pos, e.id),
       e.archive, e.fond, e.opis, e.delo, e.page,
       e.village, e.village_full, e.church, 'брак', e.no_male,
       e.event_day, e.event_month, e.event_year,
       g.place, g.place_full, g.rank, g.surname_base, g.maiden, g.first_m, g.patr_m,
       CASE WHEN g.marriage_order LIKE 'перв%' OR g.marriage_order LIKE 'Перв%' THEN 1
            WHEN g.marriage_order LIKE 'втор%' OR g.marriage_order LIKE 'Втор%' THEN 2
            WHEN g.marriage_order LIKE 'трет%' OR g.marriage_order LIKE 'Трет%' THEN 3
            WHEN g.marriage_order LIKE 'четв%' OR g.marriage_order LIKE 'Четв%' THEN 4
            ELSE g.marriage_order END,
       -- «17,5» — 17 лет 6 месяцев: колонки возраста Familio, как у смерти.
       g.age_years, g.age_months, NULL, NULL,
       gf.place, gf.place_full, gf.rank, gf.surname_base, gf.maiden, gf.first_m, gf.patr_m,
       b.place, b.place_full, b.rank, b.surname_b, b.first_m, b.patr_m,
       CASE WHEN b.marriage_order LIKE 'перв%' OR b.marriage_order LIKE 'Перв%' THEN 1
            WHEN b.marriage_order LIKE 'втор%' OR b.marriage_order LIKE 'Втор%' THEN 2
            WHEN b.marriage_order LIKE 'трет%' OR b.marriage_order LIKE 'Трет%' THEN 3
            WHEN b.marriage_order LIKE 'четв%' OR b.marriage_order LIKE 'Четв%' THEN 4
            ELSE b.marriage_order END,
       b.age_years, b.age_months, NULL, NULL,
       bf.place, bf.place_full, bf.rank, bf.surname_base, bf.maiden, bf.first_m, bf.patr_m,
       w1.rank, w1.place, w1.place_full, nullif(trim(coalesce(w1.surname_b || ' ', '') || coalesce(w1.first_m || ' ', '') || coalesce(w1.patr_m, '')), ''),
       w2.rank, w2.place, w2.place_full, nullif(trim(coalesce(w2.surname_b || ' ', '') || coalesce(w2.first_m || ' ', '') || coalesce(w2.patr_m, '')), ''),
       w3.rank, w3.place, w3.place_full, nullif(trim(coalesce(w3.surname_b || ' ', '') || coalesce(w3.first_m || ' ', '') || coalesce(w3.patr_m, '')), ''),
       w4.rank, w4.place, w4.place_full, nullif(trim(coalesce(w4.surname_b || ' ', '') || coalesce(w4.first_m || ' ', '') || coalesce(w4.patr_m, '')), ''),
       w5.rank, w5.place, w5.place_full, nullif(trim(coalesce(w5.surname_b || ' ', '') || coalesce(w5.first_m || ' ', '') || coalesce(w5.patr_m, '')), ''),
       w6.rank, w6.place, w6.place_full, nullif(trim(coalesce(w6.surname_b || ' ', '') || coalesce(w6.first_m || ' ', '') || coalesce(w6.patr_m, '')), ''),
       -- Блок «Родственник поручителя или жениха № *» (задача 7): свой блок
       -- формы (kin_witness1), а без него — родственник жениха не «отец», как
       -- до 25.11.2026. Заняты оба — родственник жениха уходит в «Комментарий».
       -- Занят «свой» блок, а соседний свободен — родственник жениха или
       -- невесты встаёт туда со своим «чей» (п. 23, ревьюер 25.11.2026: файл
       -- Familio «поручителя» в 76 и «жениха» в 82 возвращался не тем же).
       CASE WHEN r1.id IS NOT NULL THEN r1.kin_of WHEN gx.id IS NOT NULL THEN 'жениха' WHEN r2.id IS NOT NULL AND bx.id IS NOT NULL THEN 'невесты' END,
       CASE WHEN r1.id IS NOT NULL THEN r1.kinship WHEN gx.id IS NOT NULL THEN gx.kinship WHEN r2.id IS NOT NULL AND bx.id IS NOT NULL THEN bx.kinship END,
       CASE WHEN r1.id IS NOT NULL THEN r1.rank WHEN gx.id IS NOT NULL THEN gx.rank WHEN r2.id IS NOT NULL AND bx.id IS NOT NULL THEN bx.rank END,
       CASE WHEN r1.id IS NOT NULL THEN r1.place WHEN gx.id IS NOT NULL THEN gx.place WHEN r2.id IS NOT NULL AND bx.id IS NOT NULL THEN bx.place END,
       CASE WHEN r1.id IS NOT NULL THEN r1.place_full WHEN gx.id IS NOT NULL THEN gx.place_full WHEN r2.id IS NOT NULL AND bx.id IS NOT NULL THEN bx.place_full END,
       CASE WHEN r1.id IS NOT NULL THEN nullif(trim(coalesce(r1.surname_b || ' ', '') || coalesce(r1.first_m || ' ', '') || coalesce(r1.patr_m, '')), '') WHEN gx.id IS NOT NULL THEN nullif(trim(coalesce(gx.surname_b || ' ', '') || coalesce(gx.first_m || ' ', '') || coalesce(gx.patr_m, '')), '') WHEN r2.id IS NOT NULL AND bx.id IS NOT NULL THEN nullif(trim(coalesce(bx.surname_b || ' ', '') || coalesce(bx.first_m || ' ', '') || coalesce(bx.patr_m, '')), '') END,
       CASE WHEN r2.id IS NOT NULL THEN r2.kin_of WHEN bx.id IS NOT NULL THEN 'невесты' WHEN r1.id IS NOT NULL AND gx.id IS NOT NULL THEN 'жениха' END,
       CASE WHEN r2.id IS NOT NULL THEN r2.kinship WHEN bx.id IS NOT NULL THEN bx.kinship WHEN r1.id IS NOT NULL AND gx.id IS NOT NULL THEN gx.kinship END,
       CASE WHEN r2.id IS NOT NULL THEN r2.rank WHEN bx.id IS NOT NULL THEN bx.rank WHEN r1.id IS NOT NULL AND gx.id IS NOT NULL THEN gx.rank END,
       CASE WHEN r2.id IS NOT NULL THEN r2.place WHEN bx.id IS NOT NULL THEN bx.place WHEN r1.id IS NOT NULL AND gx.id IS NOT NULL THEN gx.place END,
       CASE WHEN r2.id IS NOT NULL THEN r2.place_full WHEN bx.id IS NOT NULL THEN bx.place_full WHEN r1.id IS NOT NULL AND gx.id IS NOT NULL THEN gx.place_full END,
       CASE WHEN r2.id IS NOT NULL THEN nullif(trim(coalesce(r2.surname_b || ' ', '') || coalesce(r2.first_m || ' ', '') || coalesce(r2.patr_m, '')), '') WHEN bx.id IS NOT NULL THEN nullif(trim(coalesce(bx.surname_b || ' ', '') || coalesce(bx.first_m || ' ', '') || coalesce(bx.patr_m, '')), '') WHEN r1.id IS NOT NULL AND gx.id IS NOT NULL THEN nullif(trim(coalesce(gx.surname_b || ' ', '') || coalesce(gx.first_m || ' ', '') || coalesce(gx.patr_m, '')), '') END,
       k1.rank, k1.fio, NULL, NULL, k2.rank, k2.fio, k3.rank, k3.fio,
       CASE WHEN NOT ((r1.id IS NOT NULL AND gx.id IS NOT NULL AND (r2.id IS NOT NULL OR bx.id IS NOT NULL)) OR (r2.id IS NOT NULL AND bx.id IS NOT NULL AND (r1.id IS NOT NULL OR gx.id IS NOT NULL))) THEN t.notes
       ELSE nullif(trim(coalesce(t.notes, '')
            || CASE WHEN (r1.id IS NOT NULL AND gx.id IS NOT NULL AND (r2.id IS NOT NULL OR bx.id IS NOT NULL))
                    THEN '; родственник жениха' || coalesce(' (' || gx.kinship || ')', '') || ': ' || gx.line ELSE '' END
            || CASE WHEN (r2.id IS NOT NULL AND bx.id IS NOT NULL AND (r1.id IS NOT NULL OR gx.id IS NOT NULL))
                    THEN '; родственник невесты' || coalesce(' (' || bx.kinship || ')', '') || ': ' || bx.line ELSE '' END, '; '), '') END,
       t.author
  FROM x_entry e
  LEFT JOIN x_person g ON g.entry_id = e.id AND g.role_code = 'groom'
  LEFT JOIN x_person b ON b.entry_id = e.id AND b.role_code = 'bride'
  LEFT JOIN x_person gf ON gf.entry_id = e.id AND gf.role_code = 'groom_relative'
        AND coalesce(gf.kinship, 'отец') = 'отец' AND gf.iof_b <> ''
  LEFT JOIN x_person gx ON gx.entry_id = e.id AND gx.role_code = 'groom_relative'
        AND coalesce(gx.kinship, 'отец') <> 'отец' AND gx.iof_b <> ''
  LEFT JOIN x_person bf ON bf.entry_id = e.id AND bf.role_code IN ('bride_relative', 'bride_parent')
        AND coalesce(bf.kinship, 'отец') = 'отец' AND bf.iof_b <> ''
  LEFT JOIN x_person bx ON bx.entry_id = e.id AND bx.role_code IN ('bride_relative', 'bride_parent')
        AND coalesce(bx.kinship, 'отец') <> 'отец' AND bx.iof_b <> ''
  LEFT JOIN x_person r1 ON r1.entry_id = e.id AND r1.role_code = 'kin_witness1' AND r1.iof_b <> ''
  LEFT JOIN x_person r2 ON r2.entry_id = e.id AND r2.role_code = 'kin_witness2' AND r2.iof_b <> ''
  LEFT JOIN x_witness xw1 ON xw1.entry_id = e.id AND xw1.block = 1 LEFT JOIN x_person w1 ON w1.id = xw1.id
  LEFT JOIN x_witness xw2 ON xw2.entry_id = e.id AND xw2.block = 2 LEFT JOIN x_person w2 ON w2.id = xw2.id
  LEFT JOIN x_witness xw3 ON xw3.entry_id = e.id AND xw3.block = 3 LEFT JOIN x_person w3 ON w3.id = xw3.id
  LEFT JOIN x_witness xw4 ON xw4.entry_id = e.id AND xw4.block = 4 LEFT JOIN x_person w4 ON w4.id = xw4.id
  LEFT JOIN x_witness xw5 ON xw5.entry_id = e.id AND xw5.block = 5 LEFT JOIN x_person w5 ON w5.id = xw5.id
  LEFT JOIN x_witness xw6 ON xw6.entry_id = e.id AND xw6.block = 6 LEFT JOIN x_person w6 ON w6.id = xw6.id
  LEFT JOIN x_clergy k1 ON k1.entry_id = e.id AND k1.slot = 1
  LEFT JOIN x_clergy k2 ON k2.entry_id = e.id AND k2.slot = 2
  LEFT JOIN x_clergy k3 ON k3.entry_id = e.id AND k3.slot = 3
  LEFT JOIN x_text t ON t.entry_id = e.id
 WHERE e.section = 2
   AND (:years = '[]' OR e.book_year IN (SELECT value FROM json_each(:years)))
 ORDER BY e.book_year, e.pos, e.id;

-- @familio_death
-- Лист СМЕРТЬ: 53 колонки A…BA. Родство — из родства родственника (у
-- индексатора сюда попадало его примечание). Погребение совершал — священник;
-- исповедовал — свой блок формы (п. 113), без него — тот из причта, у кого в
-- примечании «исповед». Где погребён — AY. Умерший без
-- имени («личность не установлена») выгружается без ИОФ, со званием.
SELECT row_number() OVER (ORDER BY e.book_year, e.pos, e.id),
       e.archive, e.fond, e.opis, e.delo, e.page,
       e.village, e.village_full, e.church, 'смерть', coalesce(e.no_male, e.no_female),
       CASE coalesce(u.gender, CASE WHEN e.no_female IS NOT NULL THEN 'Ж' WHEN e.no_male IS NOT NULL THEN 'М' END)
            WHEN 'Ж' THEN 'жен' WHEN 'М' THEN 'муж' END,
       e.event_day, e.event_month, e.event_year, e.rite_day, e.rite_month, e.rite_year,
       u.place, u.place_full, u.rank, u.surname_base, u.maiden, u.first_m, u.patr_m,
       u.age_years, u.age_months, u.age_weeks, u.age_days,
       r.kinship, r.place, r.place_full, r.rank, r.surname_base, r.maiden, r.first_m, r.patr_m,
       u.death_cause,
       CASE WHEN kb.id IS NULL THEN kc.rank ELSE kb.rank END, CASE WHEN kb.id IS NULL THEN kc.fio ELSE kb.fio_book END, NULL, NULL,
       k1.rank, k1.fio, NULL, NULL,
       k2.rank, k2.fio, k3.rank, k3.fio,
       (SELECT nullif(trim(b.burial_place), '') FROM entry b WHERE b.id = e.id),
       nullif(trim(coalesce(t.notes, '') || coalesce('; ' || t.witnesses, ''), '; '), ''), t.author
  FROM x_entry e
  LEFT JOIN x_person u ON u.entry_id = e.id AND u.role_code = 'deceased'
  LEFT JOIN x_person r ON r.entry_id = e.id AND r.role_code IN ('deceased_relative', 'deceased_parent', 'deceased_spouse')
  LEFT JOIN x_clergy k1 ON k1.entry_id = e.id AND k1.slot = 1
  LEFT JOIN x_clergy k2 ON k2.entry_id = e.id AND k2.slot = 2
  LEFT JOIN x_clergy k3 ON k3.entry_id = e.id AND k3.slot = 3
  LEFT JOIN (SELECT entry_id, min(slot) AS slot FROM x_clergy WHERE note_clean LIKE '%сповед%' GROUP BY entry_id) kcs
         ON kcs.entry_id = e.id
  LEFT JOIN x_clergy kc ON kc.entry_id = e.id AND kc.slot = kcs.slot
  -- Блок «Кто исповедовал» (п. 113) главнее прежней пометки в причте.
  LEFT JOIN x_person kb ON kb.entry_id = e.id AND kb.role_code = 'confessor' AND kb.iof_b <> ''
  LEFT JOIN x_text t ON t.entry_id = e.id
 WHERE e.section = 3
   AND (:years = '[]' OR e.book_year IN (SELECT value FROM json_each(:years)))
 ORDER BY e.book_year, e.pos, e.id;

-- @familio_location
-- Лист location: населённые пункты выгружаемых записей — село дела и места
-- всех персон. 9 колонок A…I. Губерния, уезд, волость — со словом, если его
-- нет в значении («Костромская» → «Костромская губерния»), как в НП!G
-- индексатора. I — код пункта из ссылки Familio.
WITH chosen AS (
    SELECT id FROM x_entry
     WHERE :years = '[]' OR book_year IN (SELECT value FROM json_each(:years))
),
used AS (
    SELECT DISTINCT xp.best_id AS id
      FROM person_mention m JOIN chosen c ON c.id = m.entry_id JOIN x_place xp ON xp.id = m.place_id
    UNION
    SELECT e.village_place FROM x_entry e JOIN chosen c ON c.id = e.id
)
SELECT (SELECT xc.clean FROM x_place xc WHERE xc.id = p.id), p.np_type,
       CASE WHEN p.guberniya IS NULL OR trim(p.guberniya) = '' THEN NULL
            WHEN instr(trim(p.guberniya), ' ') > 0 THEN trim(p.guberniya) ELSE trim(p.guberniya) || ' губерния' END,
       CASE WHEN p.uyezd IS NULL OR trim(p.uyezd) = '' THEN NULL
            WHEN instr(trim(p.uyezd), ' ') > 0 THEN trim(p.uyezd) ELSE trim(p.uyezd) || ' уезд' END,
       CASE WHEN p.volost IS NULL OR trim(p.volost) = '' THEN NULL
            WHEN instr(trim(p.volost), ' ') > 0 THEN trim(p.volost) ELSE trim(p.volost) || ' волость' END,
       coalesce((SELECT xc.short_loc FROM x_place xc WHERE xc.id = p.id), (SELECT xc.clean FROM x_place xc WHERE xc.id = p.id)),
       coalesce((SELECT xc.full_loc FROM x_place xc WHERE xc.id = p.id), (SELECT xc.clean FROM x_place xc WHERE xc.id = p.id)),
       nullif(trim(p.familio_url), ''),
       CASE WHEN instr(p.familio_url, '/settlements/') > 0
            THEN nullif(trim(substr(p.familio_url, instr(p.familio_url, '/settlements/') + length('/settlements/')), '/ '), '') END
  FROM place p JOIN used u ON u.id = p.id
UNION ALL
-- Село дела без карточки пункта — одной строкой с названием: по нему образец
-- ищет место, и без строки колонка «Н.П. события» осталась бы без пары.
SELECT DISTINCT e.village, NULL, NULL, NULL, NULL, e.village, e.village, NULL, NULL
  FROM x_entry e JOIN chosen c ON c.id = e.id
 WHERE e.village IS NOT NULL AND e.village_place IS NULL
 ORDER BY 1, 7;

-- @excel_births
-- Лист «Рождения» (у индексатора «1»): 55 колонок A…BC, как у него, и две
-- наши — скан записи (BD, BE).
SELECT c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11, c12, c13, c14, c15, c16, c17, c18, c19, c20,
       c21, c22, c23, c24, c25, c26, c27, c28, c29, c30, c31, c32, c33, c34, c35, c36, c37, c38, c39, c40,
       c41, c42, c43, c44, c45, c46, c47, c48, c49, c50, c51, c52, c53, c54, c55,
       -- Скан записи (12.10.2026): имя файла и полный путь. Путь — папка
       -- сканов дела на этом компьютере (настройка scan_dir_<год книги>);
       -- папка не указана — путь пуст. Разделитель — какой стоит в папке.
       -- Год книги — прямо из записи: x_entry без индекса по id давал бы
       -- просмотр всей таблицы на каждую строку (ревьюер 13.10.2026).
       -- Лист PDF «имя.pdf#12» (03.11.2026) — «имя.pdf, стр. 12», путь — к файлу PDF.
       (SELECT CASE WHEN instr(lower(e.scan_file), '.pdf#') > 0 AND substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5) GLOB '[1-9]*' AND substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5) NOT GLOB '*[^0-9]*'
                    THEN substr(e.scan_file, 1, instr(lower(e.scan_file), '.pdf#') + 3) || ', стр. ' || substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5)
                    ELSE e.scan_file END
          FROM entry e WHERE e.id = x_row.entry_id),
       (SELECT rtrim(s.value, '/' || char(92))
               || CASE WHEN instr(s.value, char(92)) > 0 THEN char(92) ELSE '/' END
               -- Вложенная папка дела («Рождения/0012.jpg») — разделителем этой системы.
               || replace(CASE WHEN instr(lower(e.scan_file), '.pdf#') > 0 AND substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5) GLOB '[1-9]*' AND substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5) NOT GLOB '*[^0-9]*' THEN substr(e.scan_file, 1, instr(lower(e.scan_file), '.pdf#') + 3) ELSE e.scan_file END,
                          '/', CASE WHEN instr(s.value, char(92)) > 0 THEN char(92) ELSE '/' END)
          FROM entry e
          -- Папка дела (схема 15), её нет — папка года (переход оставил папки лет).
          JOIN setting s ON s.key = coalesce((SELECT 'scan_dir_case_' || c.arch_id FROM mk_case c
                                               WHERE c.id = e.case_id AND EXISTS (SELECT 1 FROM setting t
                                                 WHERE t.key = 'scan_dir_case_' || c.arch_id AND trim(t.value) <> '')),
                                              'scan_dir_' || coalesce(e.rite_year, e.event_year, ''))
         WHERE e.id = x_row.entry_id AND e.scan_file IS NOT NULL AND trim(coalesce(s.value, '')) <> '')
  FROM x_row WHERE section = 1 ORDER BY c1;

-- @excel_marriages
-- Лист «Браки» («2»): 55 колонок A…BC, ещё 8 — поручители 5 и 6 (BD…BK) — и
-- скан записи (BL, BM).
SELECT c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11, c12, c13, c14, c15, c16, c17, c18, c19, c20,
       c21, c22, c23, c24, c25, c26, c27, c28, c29, c30, c31, c32, c33, c34, c35, c36, c37, c38, c39, c40,
       c41, c42, c43, c44, c45, c46, c47, c48, c49, c50, c51, c52, c53, c54, c55,
       c56, c57, c58, c59, c60, c61, c62, c63,
       -- Скан записи (12.10.2026): имя файла и полный путь. Путь — папка
       -- сканов дела на этом компьютере (настройка scan_dir_<год книги>);
       -- папка не указана — путь пуст. Разделитель — какой стоит в папке.
       -- Год книги — прямо из записи: x_entry без индекса по id давал бы
       -- просмотр всей таблицы на каждую строку (ревьюер 13.10.2026).
       -- Лист PDF «имя.pdf#12» (03.11.2026) — «имя.pdf, стр. 12», путь — к файлу PDF.
       (SELECT CASE WHEN instr(lower(e.scan_file), '.pdf#') > 0 AND substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5) GLOB '[1-9]*' AND substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5) NOT GLOB '*[^0-9]*'
                    THEN substr(e.scan_file, 1, instr(lower(e.scan_file), '.pdf#') + 3) || ', стр. ' || substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5)
                    ELSE e.scan_file END
          FROM entry e WHERE e.id = x_row.entry_id),
       (SELECT rtrim(s.value, '/' || char(92))
               || CASE WHEN instr(s.value, char(92)) > 0 THEN char(92) ELSE '/' END
               -- Вложенная папка дела («Рождения/0012.jpg») — разделителем этой системы.
               || replace(CASE WHEN instr(lower(e.scan_file), '.pdf#') > 0 AND substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5) GLOB '[1-9]*' AND substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5) NOT GLOB '*[^0-9]*' THEN substr(e.scan_file, 1, instr(lower(e.scan_file), '.pdf#') + 3) ELSE e.scan_file END,
                          '/', CASE WHEN instr(s.value, char(92)) > 0 THEN char(92) ELSE '/' END)
          FROM entry e
          -- Папка дела (схема 15), её нет — папка года (переход оставил папки лет).
          JOIN setting s ON s.key = coalesce((SELECT 'scan_dir_case_' || c.arch_id FROM mk_case c
                                               WHERE c.id = e.case_id AND EXISTS (SELECT 1 FROM setting t
                                                 WHERE t.key = 'scan_dir_case_' || c.arch_id AND trim(t.value) <> '')),
                                              'scan_dir_' || coalesce(e.rite_year, e.event_year, ''))
         WHERE e.id = x_row.entry_id AND e.scan_file IS NOT NULL AND trim(coalesce(s.value, '')) <> '')
  FROM x_row WHERE section = 2 ORDER BY c1;

-- @excel_deaths
-- Лист «Смерти» («3»): 55 колонок A…BC и скан записи (BD, BE).
SELECT c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11, c12, c13, c14, c15, c16, c17, c18, c19, c20,
       c21, c22, c23, c24, c25, c26, c27, c28, c29, c30, c31, c32, c33, c34, c35, c36, c37, c38, c39, c40,
       c41, c42, c43, c44, c45, c46, c47, c48, c49, c50, c51, c52, c53, c54, c55,
       -- Скан записи (12.10.2026): имя файла и полный путь. Путь — папка
       -- сканов дела на этом компьютере (настройка scan_dir_<год книги>);
       -- папка не указана — путь пуст. Разделитель — какой стоит в папке.
       -- Год книги — прямо из записи: x_entry без индекса по id давал бы
       -- просмотр всей таблицы на каждую строку (ревьюер 13.10.2026).
       -- Лист PDF «имя.pdf#12» (03.11.2026) — «имя.pdf, стр. 12», путь — к файлу PDF.
       (SELECT CASE WHEN instr(lower(e.scan_file), '.pdf#') > 0 AND substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5) GLOB '[1-9]*' AND substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5) NOT GLOB '*[^0-9]*'
                    THEN substr(e.scan_file, 1, instr(lower(e.scan_file), '.pdf#') + 3) || ', стр. ' || substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5)
                    ELSE e.scan_file END
          FROM entry e WHERE e.id = x_row.entry_id),
       (SELECT rtrim(s.value, '/' || char(92))
               || CASE WHEN instr(s.value, char(92)) > 0 THEN char(92) ELSE '/' END
               -- Вложенная папка дела («Рождения/0012.jpg») — разделителем этой системы.
               || replace(CASE WHEN instr(lower(e.scan_file), '.pdf#') > 0 AND substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5) GLOB '[1-9]*' AND substr(e.scan_file, instr(lower(e.scan_file), '.pdf#') + 5) NOT GLOB '*[^0-9]*' THEN substr(e.scan_file, 1, instr(lower(e.scan_file), '.pdf#') + 3) ELSE e.scan_file END,
                          '/', CASE WHEN instr(s.value, char(92)) > 0 THEN char(92) ELSE '/' END)
          FROM entry e
          -- Папка дела (схема 15), её нет — папка года (переход оставил папки лет).
          JOIN setting s ON s.key = coalesce((SELECT 'scan_dir_case_' || c.arch_id FROM mk_case c
                                               WHERE c.id = e.case_id AND EXISTS (SELECT 1 FROM setting t
                                                 WHERE t.key = 'scan_dir_case_' || c.arch_id AND trim(t.value) <> '')),
                                              'scan_dir_' || coalesce(e.rite_year, e.event_year, ''))
         WHERE e.id = x_row.entry_id AND e.scan_file IS NOT NULL AND trim(coalesce(s.value, '')) <> '')
  FROM x_row WHERE section = 3 ORDER BY c1;

-- @excel_mk
-- Лист «МК»: строка — одна персона одной записи (причт не персона, как у
-- индексатора). 78 колонок A…BZ: A–M — персона (Ф И О нормализованные,
-- отчество современное; у ребёнка отчество по имени отца), N…BP — строка
-- листа записи, BS…BZ — служебные.
WITH p AS (
    SELECT x.*, e.book_year, e.pos, e.section, e.event_year, e.no_female, e.changed_at, e.church, e.village,
           CASE x.role_code
                WHEN 'child' THEN 1 WHEN 'father' THEN 2 WHEN 'mother' THEN 3
                WHEN 'godparent1' THEN 4 WHEN 'godparent2' THEN 5 WHEN 'godparent3' THEN 5 WHEN 'godparent4' THEN 5
                WHEN 'groom' THEN 6 WHEN 'bride' THEN 7
                WHEN 'witness1' THEN 8 WHEN 'witness2' THEN 9 WHEN 'witness3' THEN 10
                WHEN 'witness4' THEN 11 WHEN 'witness5' THEN 11 WHEN 'witness6' THEN 11
                WHEN 'deceased' THEN 12
                WHEN 'deceased_parent' THEN 13 WHEN 'deceased_spouse' THEN 14
                WHEN 'deceased_relative' THEN
                     CASE WHEN x.kinship IN ('отец', 'мать') THEN 13
                          WHEN x.kinship IN ('муж', 'жена', 'супруг', 'супруга') THEN 14 ELSE 15 END
                WHEN 'groom_relative' THEN 16
                WHEN 'bride_parent' THEN 17
                WHEN 'bride_relative' THEN CASE WHEN coalesce(x.kinship, 'отец') IN ('отец', 'мать') THEN 17 ELSE 18 END
           END AS code,
           (SELECT age_min FROM role r WHERE r.code = x.role_code) AS age_min,
           (SELECT age_max FROM role r WHERE r.code = x.role_code) AS age_max,
           (SELECT title FROM role r WHERE r.code = x.role_code) AS title,
           f.first_m AS father_first, f.surname_base AS father_surname, f.place AS father_place
      FROM x_person x
      JOIN x_entry e ON e.id = x.entry_id
      LEFT JOIN x_person f ON f.entry_id = x.entry_id AND f.role_code = 'father'
     WHERE x.role_code NOT LIKE 'clergy%' AND x.role_code <> 'confessor'
       -- Свидетели смерти (06.11.2026) — только в «Прим.» умершего: кода
       -- роли у индексатора для них нет (ревьюер 06.11.2026).
       AND x.role_code NOT LIKE 'death_witness%'
       -- Родственники восприемника и поручителя (задача 7) — тоже только в
       -- «Прим.» (отца, жениха): кода у индексатора нет.
       AND x.role_code NOT IN ('kin_godparent1', 'kin_godparent2', 'kin_witness1', 'kin_witness2')
       AND (x.iof_b <> '' OR x.role_code = 'deceased')
),
q AS (
    SELECT p.*,
           -- Ребёнок без отца — своя фамилия (по матери, п. 93, ревьюер 07.12.2026).
           CASE WHEN p.role_code = 'child' THEN coalesce(nullif(p.father_surname, ''), nullif(p.surname_base, ''))
                ELSE p.surname_base END AS fam0,
           CASE WHEN p.role_code = 'child' THEN
                (SELECT CASE WHEN coalesce(p.gender, CASE WHEN p.no_female IS NOT NULL THEN 'Ж' END) = 'Ж'
                             THEN d.patr_f ELSE d.patr_m END
                   FROM x_patr d WHERE d.name = p.father_first)
                ELSE p.patr_m END AS otch
      FROM p
),
r AS (
    SELECT q.*,
           -- Фамилия ребёнка — отцовская, у девочки по окончанию (Справочник!Q:R
           -- индексатора: ов → ова, ий → ая …).
           CASE WHEN q.role_code = 'child' AND coalesce(q.gender, CASE WHEN q.no_female IS NOT NULL THEN 'Ж' END) = 'Ж'
                     AND q.fam0 IS NOT NULL THEN
                CASE WHEN q.fam0 LIKE '%ий' OR q.fam0 LIKE '%ой' THEN substr(q.fam0, 1, length(q.fam0) - 2) || 'ая'
                     WHEN q.fam0 LIKE '%ов' OR q.fam0 LIKE '%ев' OR q.fam0 LIKE '%ин' OR q.fam0 LIKE '%ын' THEN q.fam0 || 'а'
                     ELSE q.fam0 END
                ELSE q.fam0 END AS fam
      FROM q
),
s AS (
    SELECT r.*, nullif(trim(coalesce(r.fam || ' ', '') || coalesce(r.first_m || ' ', '') || coalesce(r.otch, '')), '') AS fio
      FROM r
)
SELECT row_number() OVER (ORDER BY s.book_year, s.section, s.pos, s.entry_id, s.sort_order, s.id),
       s.book_year, s.code,
       CASE WHEN s.role_code = 'deceased_relative' THEN 'умершего ' || coalesce(s.kinship, 'родственник')
            WHEN s.role_code = 'groom_relative' THEN 'родственник жениха ' || coalesce(s.kinship, '')
            WHEN s.role_code IN ('bride_relative', 'bride_parent') AND s.code = 17 THEN 'родитель невесты ' || coalesce(s.kinship, 'отец')
            WHEN s.role_code IN ('bride_relative', 'bride_parent') THEN 'родственник невесты ' || coalesce(s.kinship, '')
            ELSE s.title END,
       -- Рождение: у ребёнка — дата; у умершего, жениха, невесты — год по
       -- возрасту; у остальных — коридор по роли (отец 17–55 лет).
       CASE WHEN s.role_code = 'child' THEN xr.c10
            WHEN s.role_code = 'deceased' THEN
                 CASE WHEN s.age_years IS NOT NULL THEN s.event_year - s.age_years
                      WHEN coalesce(s.age_months, s.age_weeks, s.age_days) IS NOT NULL THEN s.event_year END
            WHEN s.role_code IN ('groom', 'bride') AND s.age_years IS NOT NULL THEN s.book_year - s.age_years
            WHEN s.age_min IS NOT NULL AND s.age_max IS NOT NULL
                 THEN (s.book_year - s.age_max) || '-' || (s.book_year - s.age_min) END,
       CASE WHEN s.role_code = 'deceased' THEN xr.c10 END,
       s.fio,
       CASE WHEN s.fio IS NOT NULL THEN count(*) OVER (PARTITION BY s.fio) END,
       s.fam, s.first_m, s.otch,
       CASE WHEN s.role_code = 'child' THEN
            CASE coalesce(s.gender, CASE WHEN s.no_female IS NOT NULL THEN 'Ж' ELSE 'М' END) WHEN 'Ж' THEN 'дочь' ELSE 'сын' END
            ELSE s.rank END,
       CASE WHEN s.role_code = 'child' THEN s.father_place ELSE s.place END,
       xr.c1, xr.c2, xr.c3, xr.c4, xr.c5, xr.c6, xr.c7, xr.c8, xr.c9, xr.c10,
       xr.c11, xr.c12, xr.c13, xr.c14, xr.c15, xr.c16, xr.c17, xr.c18, xr.c19, xr.c20,
       xr.c21, xr.c22, xr.c23, xr.c24, xr.c25, xr.c26, xr.c27, xr.c28, xr.c29, xr.c30,
       xr.c31, xr.c32, xr.c33, xr.c34, xr.c35, xr.c36, xr.c37, xr.c38, xr.c39, xr.c40,
       xr.c41, xr.c42, xr.c43, xr.c44, xr.c45, xr.c46, xr.c47, xr.c48, xr.c49, xr.c50,
       xr.c51, xr.c52, xr.c53, xr.c54, xr.c55,
       NULL, NULL,
       'GM-' || s.entry_id, s.sort_order, s.church, s.village,
       CASE WHEN s.role_code = 'mother' THEN s.maiden END,
       1, 1, s.changed_at
  FROM s JOIN x_row xr ON xr.entry_id = s.entry_id
 ORDER BY s.book_year, s.section, s.pos, s.entry_id, s.sort_order, s.id;

-- @export_parish
-- Село — для имени файла выгрузки: :village — из текущих реквизитов
-- (задача 16, Бэклог р. 3 п. 14), пусто — село дела, обновлённого последним.
-- Чистое название: комментарий деревни-тёзки в имя файла не идёт.
WITH v AS (SELECT coalesce(nullif(trim(:village), ''),
                           (SELECT c.village FROM mk_case c ORDER BY c.updated_at DESC, c.id DESC LIMIT 1)) AS village)
SELECT coalesce((SELECT CASE WHEN trim(coalesce(p.comment, '')) <> ''
                 AND substr(p.name, -length(trim(p.comment)) - 3) = ' (' || trim(p.comment) || ')'
            THEN substr(p.name, 1, length(p.name) - length(trim(p.comment)) - 3) ELSE p.name END
                   FROM place p WHERE p.name = trim(v.village) LIMIT 1), v.village, '')
  FROM v;

-- @search_mentions
-- Поиск персоны и её досье (Роман 03.10 и 09.10.2026: «вбить интересующего
-- человека и мгновенно увидеть всё о нем»). Запрос отдаёт упоминания прихода
-- со всем, что нужно строке досье; отбор по словам ИОФ делает программа
-- (search.rs): lower() и LIKE в SQLite кириллицу не понимают, а
-- нормализованных колонок у упоминаний нет. Только чтение.
-- Год — год события (у записи «событие в предыдущем году» он на единицу
-- меньше года книги): по нему и отбор «от — до», и строка досье — иначе
-- строка 1899 года пряталась бы отбором «до 1899» (проверяющий 09.10.2026).
SELECT m.id, m.entry_id, m.role_code, m.sort_order,
       m.first_name, m.patronymic, m.surname, m.first_name_modern, m.patronymic_modern,
       m.gender, m.rank, coalesce(p.name, '') AS place,
       m.age_years, m.age_months, m.age_weeks, m.age_days, m.age_text,
       m.death_cause, m.marriage_order, m.kinship, m.note,
       -- Присоединение взрослого (п. 262): ребёнок и родители — по году
       -- рождения, а восприемники и причт были на обряде — по году книги.
       e.section, CASE WHEN x.at_rite THEN e.rite_year ELSE coalesce(e.event_year, e.rite_year) END AS year,
       CASE WHEN x.at_rite THEN e.rite_day ELSE e.event_day END AS event_day,
       CASE WHEN x.at_rite THEN e.rite_month ELSE e.event_month END AS event_month, e.page, e.note AS entry_note, e.scan_file,
       -- Год книги (дело записи): по нему ищут папку её скана.
       coalesce(e.rite_year, e.event_year) AS book_year,
       -- Девичья фамилия — поиск женщины и по ней; село «Дела» — НП причта
       -- при чтении (спека 2026-10-15-semya-celikom, п. 2.3 и 2.5).
       m.maiden_surname, c.village AS case_village,
       -- Чей родственник (схема 14, задача 7): «восприемника №2».
       m.kin_of,
       -- Архивное дело записи (схема 15): папка её скана — у дела.
       c.arch_id AS book_arch
  FROM (SELECT q.id AS mid, coalesce(w.section = 1 AND w.rite_year > w.event_year + 1
                    AND q.role_code NOT IN ('child', 'father', 'mother'), 0) AS at_rite
          FROM person_mention q JOIN entry w ON w.id = q.entry_id) x
  JOIN person_mention m ON m.id = x.mid
  JOIN entry e ON e.id = m.entry_id
  LEFT JOIN mk_case c ON c.id = e.case_id
  LEFT JOIN place p ON p.id = m.place_id
 ORDER BY m.entry_id, m.sort_order, m.id;

-- @search_list_rows
-- Люди из документов-списков (этап 2а, спека 2026-12-16-spiski-v-poiske-i-pravki):
-- строка с разобранным именем — упоминание с ролью «в списке». Год — год
-- списка; значения колонок (vals) и колонки дела — строке досье. Только чтение.
SELECT l.id, l.first_name, l.patronymic, l.surname, l.first_name_modern, l.patronymic_modern,
       l.gender, coalesce(l.place, '') AS place, l.age_years, l.age_months,
       l.page, l.note, l.scan_file, l.vals, a.list_columns, a.list_title, a.list_year, a.id AS arch
  FROM list_row l
  JOIN arch_case a ON a.id = l.arch_id
 WHERE trim(coalesce(l.first_name, '')) <> ''
 ORDER BY a.id, l.id;

-- @search_patronymics
-- Отчество ребёнка по имени отца — для полного ИОФ ребёнка в памяти поиска
-- (спека 2026-10-15-semya-celikom, п. 1.1). Тот же выбор, что у выгрузки
-- (x_patr): основные имена словаря, у каждого — одно мужское и одно женское.
SELECT name, min(patr_m) AS patr_m, min(patr_f) AS patr_f
  FROM name_dict WHERE coalesce(base_name, '') = '' GROUP BY name;

-- @search_name_links
-- Варианты одного имени («Васса» — «Васена» — «Василиса», «Андреян» —
-- «Андриан» — «Адриан»): память поиска сводит имя супруга к общему корню,
-- чтобы одна жена, записанная разными вариантами, не делила мужа на два
-- досье (ревьюер 17.10.2026, спека 2026-10-15-semya-celikom, п. 2.1).
SELECT name, base_name, variant FROM name_dict;

-- @replace_values
-- «Найти в записях» (Роман 12.11.2026: «головая боль» в подсказке помечена
-- «введено», а найти запись нельзя): написания поля и в скольких записях.
-- Поле — одно из семи (где погребён — с 23.12.2026, п. 113; имя и отчество — с 17.11.2026, П3); отбор по набранному без регистра и «ё» — в Rust
-- (кириллица, см. грабли про lower()).
SELECT v, count(DISTINCT entry_id) AS n
  FROM (SELECT entry_id,
               CASE :field WHEN 'rank' THEN rank WHEN 'death_cause' THEN death_cause
                           WHEN 'kinship' THEN kinship WHEN 'surname' THEN surname
                           WHEN 'first_name' THEN first_name WHEN 'patronymic' THEN patronymic
                           WHEN 'burial_place' THEN CASE WHEN role_code = 'deceased' THEN
                                (SELECT e.burial_place FROM entry e WHERE e.id = person_mention.entry_id) END END AS v
          FROM person_mention)
 WHERE v IS NOT NULL AND trim(v) <> ''
 GROUP BY v;

-- @replace_hits
-- Записи, где поле написано именно так (без учёта пробелов по краям), — с
-- местом в книге для списка и «Открыть».
SELECT m.entry_id, e.section, coalesce(e.rite_year, e.event_year, c.year) AS year, e.page,
       coalesce(e.no_male, e.no_female) AS no, m.role_code,
       trim(coalesce(m.first_name, '') || ' ' || coalesce(m.patronymic, '') || ' ' || coalesce(m.surname, '')) AS who
  FROM person_mention m
  JOIN entry e ON e.id = m.entry_id
  LEFT JOIN mk_case c ON c.id = e.case_id
 WHERE trim(CASE :field WHEN 'rank' THEN m.rank WHEN 'death_cause' THEN m.death_cause
                        WHEN 'kinship' THEN m.kinship WHEN 'surname' THEN m.surname
                        WHEN 'first_name' THEN m.first_name WHEN 'patronymic' THEN m.patronymic
                        WHEN 'burial_place' THEN CASE WHEN m.role_code = 'deceased' THEN e.burial_place END END) = trim(:value)
 ORDER BY year, e.section, e.id, m.sort_order;

-- ============================================================================
--  Документы-списки (схема 18, спека 2026-12-09-dokumenty-spiski)
-- ============================================================================

-- @perepis_places
-- Выгрузка списка в Familio (спринт К): карточки пунктов списка по ключу
-- названия (:norms — JSON), лучшая строка — как у метрик (полное место,
-- тип, не из архива, раньше заведённая).
SELECT name_norm, name, comment, np_type, guberniya, uyezd, volost, short_location, full_location, familio_url, id
  FROM (SELECT p.*, row_number() OVER (PARTITION BY p.name_norm
                                       ORDER BY (p.full_location IS NULL OR trim(p.full_location) = ''),
                                                (p.np_type IS NULL OR trim(p.np_type) = ''), (p.origin = 'archive'), p.id) AS rn
          FROM place p WHERE p.name_norm IN (SELECT value FROM json_each(:norms))
           -- Пункт без подробностей (заведён без карточки, п. 225) — как голое
           -- название: «д. Горелое» не встаёт второй строкой к «Горелое».
           AND trim(coalesce(p.np_type, '') || coalesce(p.uyezd, '') || coalesce(p.guberniya, '') || coalesce(p.volost, '')
                    || coalesce(p.full_location, '') || coalesce(p.familio_url, '') || coalesce(p.comment, '')) <> '')
 WHERE rn = 1;

-- @list_case_get
-- village — НП первой строки списка (Роман 18.12.2026, п. 196).
SELECT doc_kind, list_title, list_year, list_columns, village, guberniya, uyezd FROM arch_case WHERE id = :arch;

-- @list_columns_set
UPDATE arch_case SET list_columns = :columns, updated_at = datetime('now') WHERE id = :arch AND doc_kind = 'list';

-- @list_counts
-- Строк в каждом деле-списке — для списка «Дела».
SELECT arch_id, count(*) FROM list_row GROUP BY arch_id;

-- @list_rows
SELECT id, place, block, no, page, note, scan_file, vals, surname, first_name, patronymic,
       first_name_modern, patronymic_modern, gender, age_years, age_months, birth_year
  FROM list_row WHERE arch_id = :arch ORDER BY id;

-- @list_row_get
SELECT id, place, block, no, page, note, scan_file, vals, surname, first_name, patronymic,
       first_name_modern, patronymic_modern, gender, age_years, age_months, birth_year
  FROM list_row WHERE id = :id;

-- @list_case_made
-- Время создания дела-списка: по нему слияние узнаёт дело — номер удалённого
-- достаётся следующему.
SELECT created_at FROM arch_case WHERE id = :arch AND doc_kind = 'list';

-- @list_row_arch
SELECT arch_id FROM list_row WHERE id = :id;

-- @list_row_insert
INSERT INTO list_row (arch_id, place, block, no, page, note, scan_file, vals, surname, first_name, patronymic,
                      first_name_modern, patronymic_modern, gender, age_years, age_months, birth_year)
VALUES (:arch, :place, :block, :no, :page, :note, :scan_file, :vals, :surname, :first_name, :patronymic,
        :first_name_modern, :patronymic_modern, :gender, :age_years, :age_months, :birth_year);

-- @list_row_update
-- Файл скана: :keep_scan = 1 — прежний остаётся (как scan_file у записи).
UPDATE list_row
   SET place = :place, block = coalesce(:block, block), no = :no, page = :page, note = :note,
       scan_file = CASE WHEN :keep_scan = 1 THEN scan_file ELSE :scan_file END,
       vals = :vals, surname = :surname, first_name = :first_name, patronymic = :patronymic,
       first_name_modern = :first_name_modern, patronymic_modern = :patronymic_modern, gender = :gender,
       age_years = :age_years, age_months = :age_months, birth_year = :birth_year, updated_at = datetime('now')
 WHERE id = :id;

-- @list_row_delete
DELETE FROM list_row WHERE id = :id;

-- @list_row_delete_origin
-- Как entry_delete_origin: память слияния о строке остаётся без номера.
UPDATE merge_list_origin SET row_id = NULL, pending = NULL, pending_fp = NULL WHERE row_id = :id;

-- @list_row_delete_review
UPDATE review_item SET done = 1, list_row_id = NULL WHERE list_row_id = :id;

-- @list_next_no
-- Номер новой строки — номер последней набранной строки дела + 1 (Олег и
-- Роман 14.12.2026, Бэклог р. 3 п. 133: «если ввели номер не по порядку…
-- заново с этого номера прибавлялся», «Блок» убран). Последняя — по порядку
-- ввода: правка старой строки номер новой не двигает.
SELECT coalesce((SELECT no FROM list_row WHERE arch_id = :arch AND no IS NOT NULL ORDER BY id DESC LIMIT 1), 0) + 1;

-- @list_birth_years
-- Год списка сменили — расчётный год рождения строк пересчитывается.
UPDATE list_row SET birth_year = CASE WHEN :year IS NULL OR age_years IS NULL THEN NULL ELSE :year - age_years END
 WHERE arch_id = :arch;

-- @list_people_suggest
-- Люди из строк списков — для подсказки поля ФИО списка (спека
-- 2026-12-16-fio-v-spiske, Роман: «Всех людей прихода»). Написания — как в
-- строке; отбор по началу ФИО — в Rust (`records::list_people`): кириллицу
-- SQL без учёта регистра не сравнивает. Здесь — грубый отбор по первой
-- букве фамилии (п. 165, ревьюер 16.12.2026: перепись в тысячи строк не
-- читать целиком на каждую букву): `:firsts` — её написания (заглавная,
-- строчная, «ё» к «е», «и» к «й»); NULL — без отбора.
SELECT surname, first_name, patronymic, nullif(trim(coalesce(place, '')), '') AS place, max(gender) AS gender, count(*) AS uses
  FROM list_row
 WHERE trim(coalesce(surname, '')) <> ''
   AND (:firsts IS NULL OR instr(:firsts, substr(ltrim(surname), 1, 1)) > 0)
 GROUP BY surname, first_name, patronymic, place;
