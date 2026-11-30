/**
 * Eigenschaftstest der Invariante D2 (g): Für jede Geldbuchung ist die Summe aller EÜR-Wirkungen (inkl. neutraler und
 * Klärposten, Haben-positiv) gleich ihrem Geldfluss. Zufällige Teilzahlungsfolgen über Jahreswechsel, Skonto, Gutschriften,
 * Ist-Umbuchungen, Storno von Zahlungen und der ausgeglichenen Buchung (mit und ohne Ersatz), Überzahlung, Jahreszuordnung.
 * Dazu Zeitbezug (Rulings P3/P5): ein Jahr ändert sich durch spätere geldlose Ausgleichsbuchungen, Stornos, Ersatzbuchungen
 * und Zahlungen nie; die ausgeglichene Buchung selbst gehört immer zur Basis (Vorkasse). Fester Seed: reproduzierbar.
 */
import { describe, expect, it } from "vitest";
import { berlinParts } from "@/lib/berlin-time";
import {
  computeEuer,
  invariantViolations,
  moneyFlowCents,
  summarizeEuerYear,
  type EuerJournalEntry,
} from "@/domain/accounting/report/euer/compute";
import { A, entry, reverse, type Acct, type LineSpec } from "../helpers/euer-fixtures";

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const OUT_POOL: readonly Acct[] = [A.rev19, A.rev7, A.revFree, A.vat19, A.vat7, A.notDue19, A.downpayment19, A.noKey];
const IN_POOL: readonly Acct[] = [A.ware, A.fremd, A.miete, A.bewirtungAbz, A.bewirtungNichtAbz, A.gwg, A.noKey, A.reise, A.inputVat19, A.asset, A.sonstigeNichtAbz];
const DATES = ["2025-12-30", "2026-01-05", "2026-06-15", "2026-12-22", "2026-12-31", "2027-01-02", "2027-01-10", "2027-07-01", "2028-01-03"];

interface Rng {
  int(lo: number, hi: number): number;
  pick<T>(xs: readonly T[]): T;
  chance(p: number): boolean;
}

function rng(seed: number): Rng {
  const next = mulberry32(seed);
  return {
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: (xs) => xs[Math.floor(next() * xs.length)],
    chance: (p) => next() < p,
  };
}

/** Ein Geschäftsvorfall: ausgeglichene Buchung (Forderung oder Verbindlichkeit) mit zufälligen Folgebuchungen. */
function scenario(r: Rng, n: number): { entries: EuerJournalEntry[]; decisions: Map<string, number> } {
  const entries: EuerJournalEntry[] = [];
  const decisions = new Map<string, number>();
  const outgoing = r.chance(0.5);
  const op = outgoing ? A.debtor : A.creditor;
  const baseSide: "D" | "C" = outgoing ? "C" : "D";
  const opSide: "D" | "C" = outgoing ? "D" : "C";
  const paySide: "D" | "C" = opSide === "D" ? "C" : "D";
  const pool = outgoing ? OUT_POOL : IN_POOL;
  const sId = `S${n}`;

  const mkBase = (id: string, date: string): EuerJournalEntry => {
    const specs: LineSpec[] = [];
    let total = 0;
    const k = r.int(1, 4);
    for (let i = 0; i < k; i++) {
      const cents = r.int(1, 250000);
      // Abzüge (Gegenseite) gelegentlich, solange die Summe positiv bleibt.
      if (i > 0 && r.chance(0.2) && cents < total) {
        specs.push([r.pick(pool), opSide, cents]);
        total -= cents;
      } else {
        specs.push([r.pick(pool), baseSide, cents]);
        total += cents;
      }
    }
    specs.unshift([op, opSide, total]);
    return entry(id, date, specs, { origin: "MANUAL", originId: `M${n}` });
  };

  let s = mkBase(sId, r.pick(DATES.slice(0, 4)));
  const opTotal = s.lines[0].amountCents;
  entries.push(s);

  // Gutschrift (geldlos, gleicht S aus) auf eine Basiszeile.
  if (r.chance(0.3)) {
    const bl = s.lines[1];
    const part = r.int(1, Math.min(bl.amountCents, opTotal));
    const acct = pool.find((a) => a.euerKey === bl.euerKey && a.taxCode === bl.taxCode && a.accountKind === bl.accountKind) ?? pool[0];
    const flip = (x: "D" | "C"): "D" | "C" => (x === "D" ? "C" : "D");
    entries.push(entry(`G${n}`, r.pick(DATES.slice(1, 5)), [[acct, flip(bl.side), part, { settles: sId }], [op, flip(opSide), part, { settles: sId }]], { origin: "INVOICE" }));
  }
  // Ist-Umbuchung (geldlos, gleicht S aus, netto 0 in Zeile 17).
  if (outgoing && r.chance(0.3)) {
    const t = r.int(1, 5000);
    entries.push(entry(`T${n}`, r.pick(DATES.slice(2)), [[A.notDue19, "D", t, { settles: sId }], [A.vat19, "C", t, { settles: sId }]], { origin: "TAX_TRANSFER" }));
  }

  // Teilzahlungsfolge, zusammen T ± Abweichung (Überzahlung möglich).
  const payments = r.int(1, 5);
  let rest = opTotal + (r.chance(0.2) ? r.int(1, 3000) : 0);
  for (let j = 0; j < payments && rest > 0; j++) {
    const cents = j === payments - 1 ? rest : r.int(1, rest);
    rest -= cents;
    const pId = `P${n}_${j}`;
    const money = r.pick([A.bank, A.cash]);
    const specs: LineSpec[] = [[money, paySide === "C" ? "D" : "C", cents], [op, paySide, cents, { settles: sId }]];
    if (r.chance(0.25)) {
      // Skonto: direkte Zeile + OP-Zeile.
      const sk = r.int(1, 500);
      specs.push([outgoing ? A.skonto19 : A.ware, outgoing ? "D" : "C", sk, { settles: sId }], [op, paySide, sk, { settles: sId }]);
    }
    if (r.chance(0.1)) {
      // Zusatzzeile ohne Ausgleich auf dem OP-Konto (Klärposten) + Gebühr direkt.
      const x = r.int(1, 900);
      specs.push([op, paySide, x], [money, paySide === "C" ? "D" : "C", x]);
      specs.push([A.bankFee, "D", 50], [money, "C", 50]);
    }
    let p = entry(pId, r.pick(DATES), specs, { origin: "PAYMENT" });
    if (r.chance(0.2)) decisions.set(pId, p.fiscalYear + r.pick([-1, 1]));
    if (r.chance(0.15)) {
      const [orig, rev] = reverse(p, `${pId}R`, r.pick(DATES.slice(4)));
      p = orig;
      entries.push(rev);
    }
    entries.push(p);
  }

  // Storno der ausgeglichenen Buchung, mit oder ohne Ersatz.
  if (r.chance(0.2)) {
    const [orig, rev] = reverse(s, `${sId}R`, r.pick(DATES.slice(4)));
    s = orig;
    entries[0] = s;
    entries.push(rev);
    if (r.chance(0.5)) entries.push(mkBase(`${sId}E`, r.pick(DATES.slice(4))));
  }
  // Fehlende ausgeglichene Buchung.
  if (r.chance(0.05)) {
    entries.push(entry(`X${n}`, r.pick(DATES), [[A.bank, "D", 777], [A.debtor, "C", 777, { settles: `FEHLT${n}` }]], { origin: "PAYMENT" }));
  }
  return { entries, decisions };
}

describe("EÜR: Invariante D2 (g) je Geldbuchung (Eigenschaftstest)", () => {
  it("200 Zufallsfälle mit festem Seed: Σ Wirkungen = Geldfluss, ganze Cent, Jahre vollständig", () => {
    const r = rng(240_1130);
    let moneyEntries = 0;
    let clarified = 0;
    for (let n = 0; n < 200; n++) {
      const { entries, decisions } = scenario(r, n);
      const comp = computeEuer({ entries, yearDecisions: decisions, formYear: 2026, smallBusiness: r.chance(0.2) });
      expect(invariantViolations(entries, comp.effects), `Fall ${n}`).toEqual([]);
      for (const e of comp.effects) {
        expect(Number.isSafeInteger(e.amountCents)).toBe(true);
        expect(e.amountCents).not.toBe(0);
      }
      // Je Geldbuchung liegen alle Wirkungen in genau einem Jahr (Buchungsjahr oder Zieljahr).
      for (const e of entries) {
        if (!e.lines.some((l) => l.accountKind === "MONEY")) continue;
        moneyEntries += 1;
        const years = new Set(comp.effects.filter((x) => x.entryId === e.id).map((x) => x.year));
        expect(years.size).toBeLessThanOrEqual(1);
        const flow = moneyFlowCents(e);
        const yearSum = [...years].reduce(
          (a, y) => a + comp.effects.filter((x) => x.entryId === e.id && x.year === y).reduce((s, x) => s + x.amountCents, 0),
          0,
        );
        expect(yearSum).toBe(flow);
      }
      // Jahressummen über alle Jahre = Summe aller Wirkungen.
      const all = comp.effects.reduce((a, x) => a + x.amountCents, 0);
      const byYear = [2024, 2025, 2026, 2027, 2028, 2029]
        .map((y) => summarizeEuerYear(comp, y).totals.reduce((a, t) => a + t.amountCents, 0))
        .reduce((a, b) => a + b, 0);
      expect(byYear).toBe(all);
      if (comp.effects.some((x) => x.target.kind === "CLARIFY")) clarified += 1;
    }
    expect(moneyEntries).toBeGreaterThan(400);
    expect(clarified).toBeGreaterThan(10);
  });

  it("200 Zufallsfälle: Jahr Y bleibt durch spätere Buchungen unverändert, außer der ausgeglichenen Buchung selbst (P3/P5)", () => {
    const r = rng(2026_1201);
    let checked = 0;
    for (let n = 0; n < 200; n++) {
      // Mehrere Vorfälle je Fall, damit spätere Gutschriften, Stornos, Ersatz- und Ausgleichsbuchungen frühere Jahre treffen könnten.
      const entries = [0, 1, 2].flatMap((k) => scenario(r, n * 10 + k).entries);
      const smallBusiness = r.chance(0.2);
      const full = computeEuer({ entries, yearDecisions: new Map(), formYear: 2026, smallBusiness });
      for (const y of [2025, 2026, 2027]) {
        // Eingabe bis Ende Y plus die von Zahlungen bis Y ausgeglichenen Buchungen selbst (Vorkasse, Ruling P5): spätere geldlose
        // Ausgleichsbuchungen, Stornos, Ersatzbuchungen und Zahlungen ändern Y nicht.
        const kept = entries.filter((e) => berlinParts(e.bookingDate).year <= y);
        const referenced = new Set(
          kept.filter((e) => e.lines.some((l) => l.accountKind === "MONEY")).flatMap((e) => e.lines.map((l) => l.settlesEntryId)),
        );
        const cut = entries.filter((e) => berlinParts(e.bookingDate).year <= y || referenced.has(e.id));
        const part = computeEuer({ entries: cut, yearDecisions: new Map(), formYear: 2026, smallBusiness });
        const a = summarizeEuerYear(full, y);
        const b = summarizeEuerYear(part, y);
        expect(b.totals, `Fall ${n}, Jahr ${y}`).toEqual(a.totals);
        expect(b.clarifications, `Fall ${n}, Jahr ${y}`).toEqual(a.clarifications);
        if (a.totals.length > 0 && cut.length < entries.length) checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(200);
  });

  it("200 Zufallsfälle: gestückelte Vollzahlung über Jahre ergibt exakt die Basis wie eine Einmalzahlung", () => {
    const r = rng(77_2026);
    for (let n = 0; n < 200; n++) {
      const total = r.int(2, 2_000_000);
      const k = r.int(1, 5);
      const specs: LineSpec[] = [[A.debtor, "D", total]];
      let left = total;
      for (let i = 0; i < k; i++) {
        const c = i === k - 1 ? left : r.int(0, left);
        left -= c;
        if (c > 0) specs.push([r.pick([A.rev19, A.rev7, A.revFree, A.vat19, A.vat7]), "C", c]);
      }
      const s = entry(`S${n}`, "2026-11-01", specs, { origin: "INVOICE" });
      const one = computeEuer({
        entries: [s, entry(`Q${n}`, "2026-12-01", [[A.bank, "D", total], [A.debtor, "C", total, { settles: s.id }]], { origin: "PAYMENT" })],
        yearDecisions: new Map(),
        formYear: 2026,
        smallBusiness: false,
      });
      const parts: EuerJournalEntry[] = [s];
      let rest = total;
      let j = 0;
      while (rest > 0) {
        const c = r.chance(0.3) ? rest : r.int(1, rest);
        rest -= c;
        // Auch Vorkasse vor dem Rechnungsdatum (Ruling P5: S gehört immer zur Basis).
        parts.push(entry(`P${n}_${j}`, r.pick(DATES), [[A.bank, "D", c], [A.debtor, "C", c, { settles: s.id }]], { origin: "PAYMENT" }));
        j += 1;
      }
      const split = computeEuer({ entries: parts, yearDecisions: new Map(), formYear: 2026, smallBusiness: false });
      const sumBy = (effects: typeof one.effects) => {
        const m = new Map<string, number>();
        for (const e of effects) m.set(e.lineKey, (m.get(e.lineKey) ?? 0) + e.amountCents);
        return Object.fromEntries([...m].filter(([, v]) => v !== 0).sort());
      };
      expect(sumBy(split.effects), `Fall ${n}`).toEqual(sumBy(one.effects));
    }
  });
});
