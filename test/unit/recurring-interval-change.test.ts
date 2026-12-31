/** Intervallwechsel im laufenden Abo: Leistungszeitraeume bleiben lueckenlos und ueberlappungsfrei (Property-Test). */
import { describe, it, expect } from "vitest";
import { addDays, billingPeriod, firstStichtag, nextStichtag, rescheduleInterval, type BillingTiming, type RecurInterval } from "@/lib/recurring";

const INTERVALS: RecurInterval[] = ["DAY", "WEEKLY", "MONTHLY", "QUARTERLY", "YEARLY"];
const day = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const at = (y: number, m: number, d: number): Date => new Date(y, m - 1, d, 12, 0, 0, 0);

/** Kleiner deterministischer Zufallsgenerator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function simulate(seed: number, timing: BillingTiming, legacy: boolean): void {
  const r = rng(seed);
  const pick = (n: number): number => Math.floor(r() * n);
  let interval = INTERVALS[pick(5)];
  let count = 1 + pick(3);
  const start = at(2020 + pick(5), 1 + pick(12), 1 + pick(timing === "ARREARS" ? 28 : 31));
  // Bestandsabo ohne Ankertag: beliebiger Starttag, Stichtag = Start.
  const first = legacy ? { stichtag: at(start.getFullYear(), start.getMonth() + 1, 28 + pick(4)), anchorDay: null } : firstStichtag(timing, start, interval, count);
  let s = first.stichtag;
  let anchor = first.anchorDay;
  let previousEnd: Date | null = null;
  for (let i = 0; i < 40; i++) {
    const p = billingPeriod(timing, s, interval, count, anchor, null, previousEnd);
    const trace = `seed ${seed} ${timing} Schritt ${i}: ${interval}x${count} Anker ${anchor} ${day(p.start)}..${day(p.end)}`;
    expect(p.end.getTime(), trace).toBeGreaterThanOrEqual(p.start.getTime());
    if (previousEnd) expect(day(p.start), trace).toBe(day(addDays(previousEnd, 1)));
    else if (!legacy) expect(day(p.start), trace).toBe(day(start));
    previousEnd = p.end;
    s = nextStichtag(s, interval, count, anchor);
    if (pick(3) === 0) {
      const next = { interval: INTERVALS[pick(5)], intervalCount: 1 + pick(3) };
      const cont = rescheduleInterval({ timing, nextRunDate: s, interval, intervalCount: count, anchorDay: anchor, previousEnd: anchor === null ? previousEnd : null }, next);
      interval = next.interval;
      count = next.intervalCount;
      s = cont.nextRunDate;
      anchor = cont.anchorDay;
    }
  }
}

describe("rescheduleInterval", () => {
  it.each([
    ["ADVANCE", false],
    ["ARREARS", false],
    ["ARREARS", true],
  ] as const)("%s (Bestand %s): 400 Folgen mit zufaelligen Wechseln ohne Luecke und Ueberlappung", (timing, legacy) => {
    for (let seed = 1; seed <= 400; seed++) simulate(seed, timing, legacy);
  });

  it("nachtraeglich monatlich -> vierteljaehrlich: April bis Juni statt Februar bis April", () => {
    const cont = rescheduleInterval({ timing: "ARREARS", nextRunDate: at(2026, 4, 30), interval: "MONTHLY", intervalCount: 1, anchorDay: 31 }, { interval: "QUARTERLY", intervalCount: 1 });
    expect([day(cont.nextRunDate), cont.anchorDay]).toEqual(["2026-06-30", 31]);
  });

  it("nachtraeglich vierteljaehrlich -> monatlich: April zuerst", () => {
    const cont = rescheduleInterval({ timing: "ARREARS", nextRunDate: at(2026, 6, 30), interval: "QUARTERLY", intervalCount: 1, anchorDay: 31 }, { interval: "MONTHLY", intervalCount: 1 });
    expect(day(cont.nextRunDate)).toBe("2026-04-30");
  });

  it("alter Ankertag wirkt nach einem Umweg ueber woechentlich nicht nach", () => {
    const weekly = rescheduleInterval({ timing: "ARREARS", nextRunDate: at(2026, 2, 28), interval: "MONTHLY", intervalCount: 1, anchorDay: 31 }, { interval: "WEEKLY", intervalCount: 1 });
    expect([day(weekly.nextRunDate), weekly.anchorDay]).toEqual(["2026-02-07", null]);
    const monthly = rescheduleInterval({ timing: "ARREARS", ...weekly, interval: "WEEKLY", intervalCount: 1 }, { interval: "MONTHLY", intervalCount: 1 });
    expect([day(monthly.nextRunDate), monthly.anchorDay]).toEqual(["2026-02-28", 31]);
  });
});
