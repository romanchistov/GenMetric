import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import PersonBlock, { type Person } from "./PersonBlock";
import { FoldLink } from "./Fold";
import { report } from "./errors";

/**
 * «Кто исповедовал» в «Смертях» (Бэклог р. 3 п. 113, 23.12.2026): своё место,
 * а люди те же, что в причте, — общий список (`clergy_index`), сохранение
 * пополняет его само. В следующую запись не переходит (решение Романа): у
 * большинства умерших — детей до семи лет — исповедовавшего нет.
 */
type Hint = { iof: string; rank: string | null; uses: number; name_surname?: boolean };

export const CONFESSOR_FOLD = "death_confessor";

export default function ConfessorBlock({ person, onChange, onPick, onTyped, clergy, reloadKey, hidden, onFold }: {
  person: Person;
  onChange: (p: Person) => void;
  /** Поставлен кнопкой или из списка — не запоздавшая правка блока. */
  onPick: (p: Person) => void;
  /** Человек сам набрал или вставил в поле — это не запоздавшая правка. */
  onTyped: () => void;
  /** Причт записи — для кнопки «тот же, что в причте»: первый из названных. */
  clergy: Person[];
  reloadKey: number;
  hidden: boolean;
  onFold: () => void;
}) {
  const [known, setKnown] = useState<Hint[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    invoke<Hint[]>("list_clergy", { limit: 100 })
      .then(setKnown)
      .catch((e) => report("Не удалось прочитать список церковнослужителей", e));
  }, [reloadKey]);

  /** Примечание принадлежало прежнему человеку; из причта переходят только
   *  пометки о написании в книге («Имя в документе: …»). */
  function put(iof: string, rank: string, nameSurname: boolean, note = "") {
    const doc = note.split(";").map((s) => s.trim()).filter((s) => /^(Имя|Отчество) в документе/.test(s)).join("; ");
    onPick({ ...person, iof, parsed: null, rank, note: doc, nameSurname });
    setOpen(false);
  }
  const first = clergy.find((p) => p.iof.trim());

  return (
    <section className="person" hidden={hidden} data-confessor onInputCapture={onTyped}>
      <div className="clergyline">
        <h2 className="inline">Кто исповедовал</h2>
        {first && (
          <button type="button" className="linkish" tabIndex={-1} data-confessor-same
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => put(first.iof.trim(), first.rank, !!first.nameSurname, first.note)}>
            тот же, что в причте
          </button>
        )}
        <FoldLink block={CONFESSOR_FOLD} onFold={onFold} />
      </div>
      <PersonBlock
        title=" "
        person={person}
        onChange={onChange}
        rankKind="rank_clergy"
        gender="М"
        compact
        titleAfter={
          <button type="button" className="linkish" tabIndex={-1} data-confessor-pick
                  onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(!open)}>
            {open ? "Закрыть список" : "Выбрать из списка"}
          </button>
        }
      />
      {open && (
        <ul className="suggest static">
          {known.length === 0 && (
            <li className="empty">пока никого — наберите руками, при сохранении запомнится</li>
          )}
          {known.map((h) => (
            <li key={`${h.iof}|${h.rank ?? ""}`}
                onMouseDown={(e) => { e.preventDefault(); put(h.iof, h.rank ?? "", !!h.name_surname); }}>
              <span className="val">{h.iof}{h.rank && <span className="sub">{h.rank}</span>}</span>
              <span className="tier">вводили {h.uses}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
