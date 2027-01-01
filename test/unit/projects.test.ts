/** Projekte und Zeiten, reine Regeln: Dauer lesen, Uhrzeiten, Wochen, Positionen zusammenfassen, Budgetampel, Auswahl, Filter. */
import { describe, expect, it } from "vitest";
import { budgetUse, fittingProjects, proposedRate, selectableProjects, worstLevel } from "@/domain/project/label";
import { addMinutes, clockDuration, isoWeek, minutesBetween, mondayOf, parseDuration } from "@/domain/time/calc";
import { billLines } from "@/domain/time/lines";
import { timeFilterOf, timeFilterParams } from "@/domain/time/query";
import { projectInputSchema } from "@/schemas/project";
import { timeBillSchema, timeEntrySchema, timerStartSchema } from "@/schemas/time";

describe("Dauer und Uhrzeit", () => {
  it.each([["1:30", 90], ["1,5", 90], ["1.5", 90], ["2", 120], [",5", 30], ["0,25", 15], ["90 min", 90], ["1h30", 90], ["1 h 30", 90], ["7:45", 465], ["0:05", 5], ["", 0], [" 1:30 ", 90], ["1,333", 80]])("„%s“ sind %i Minuten", (text, minutes) => {
    expect(parseDuration(text)).toBe(minutes);
  });
  it.each(["abc", "1:5", "1:75", "-1", "1:30:00", ",", "1,2,3", "1e3"])("„%s“ ist unverständlich", (text) => {
    expect(parseDuration(text)).toBeNull();
  });
  it("die Anzeige lässt sich wieder eingeben", () => {
    for (const m of [1, 59, 60, 61, 600, 1439]) expect(parseDuration(clockDuration(m))).toBe(m);
  });
  it("Start und Ende, auch über Mitternacht", () => {
    expect([minutesBetween("08:00", "09:30"), minutesBetween("22:30", "01:00"), minutesBetween("08:00", "08:00")]).toEqual([90, 150, 1440]);
    expect([addMinutes("08:30", 95), addMinutes("23:30", 60)]).toEqual(["10:05", "00:30"]);
  });
  it("Woche beginnt am Montag und zählt nach ISO", () => {
    expect([mondayOf("2027-01-01"), mondayOf("2027-01-04"), mondayOf("2027-01-10")]).toEqual(["2026-12-28", "2027-01-04", "2027-01-04"]);
    expect([isoWeek("2027-01-01"), isoWeek("2027-01-04"), isoWeek("2026-06-15")]).toEqual([53, 1, 25]);
  });
});

describe("Positionen der Rechnung", () => {
  const t = (day: string, minutes: number, activity: string, rateCents = 6000) => ({ day, minutes, activity, rateCents });
  const times = [t("2027-01-04", 60, "Fliesen"), t("2027-01-04", 30, "Abdichten"), t("2027-01-05", 90, "fliesen"), t("2027-01-06", 60, "Fliesen", 8000)];
  const short = (g: Parameters<typeof billLines>[1]) => billLines(times, g).map((l) => [l.description, l.minutes, l.rateCents, l.cents]);
  it("je Tätigkeit: gleicher Name ohne Groß und Klein, aber nie über zwei Stundensätze", () => {
    expect(short("ACTIVITY")).toEqual([["Fliesen", 150, 6000, 15000], ["Abdichten", 30, 6000, 3000], ["Fliesen", 60, 8000, 8000]]);
  });
  it("je Tag mit den Tätigkeiten, eine Summe mit Zeitraum, einzeln mit Datum", () => {
    expect(short("DAY")).toEqual([["04.01.2027: Fliesen, Abdichten", 90, 6000, 9000], ["05.01.2027: fliesen", 90, 6000, 9000], ["06.01.2027: Fliesen", 60, 8000, 8000]]);
    expect(short("TOTAL")).toEqual([["Arbeitszeit vom 04.01.2027 bis 05.01.2027", 180, 6000, 18000], ["Arbeitszeit am 06.01.2027", 60, 8000, 8000]]);
    expect(short("ENTRY")).toHaveLength(4);
  });
  it("addiert erst und rundet dann einmal", () => {
    const three = [1, 2, 3].map((d) => t(`2027-01-0${d}`, 20, "Anruf", 9000));
    expect(billLines(three, "ENTRY").reduce((s, l) => s + l.cents, 0)).toBe(8991);
    expect(billLines(three, "TOTAL")).toMatchObject([{ minutes: 60, quantityMilli: 1000, cents: 9000 }]);
  });
});

describe("Budget, Satz und Auswahl", () => {
  it("Ampel: ab 80 % gelb, erst über 100 % rot", () => {
    expect([budgetUse(79, 100), budgetUse(80, 100), budgetUse(100, 100), budgetUse(1005, 1000), budgetUse(-5, 100)]).toEqual([
      { percent: 79, level: "ok" }, { percent: 80, level: "warn" }, { percent: 100, level: "warn" }, { percent: 100, level: "over" }, { percent: 0, level: "ok" },
    ]);
    expect([worstLevel(["ok", "over"]), worstLevel(["warn", null]), worstLevel([null, null])]).toEqual(["over", "warn", null]);
  });
  it("Stundensatz: Projekt (auch 0) vor Kunde vor zuletzt überhaupt", () => {
    const rates = { k1: 7000, "": 5000 };
    expect([proposedRate({ rateCents: 9000 }, "k1", rates), proposedRate({ rateCents: 0 }, "k1", rates), proposedRate({ rateCents: null }, "k1", rates), proposedRate(null, "k2", rates), proposedRate(null, null, {})]).toEqual([9000, 0, 7000, 5000, undefined]);
  });
  it("zur Wahl stehen aktive Projekte des Kunden und das schon gewählte", () => {
    const o = [{ id: "a", status: "ACTIVE", customerId: "k1" }, { id: "b", status: "PAUSED", customerId: null }, { id: "c", status: "DONE", customerId: "k2" }];
    expect(selectableProjects(o).map((x) => x.id)).toEqual(["a"]);
    expect(selectableProjects(o, "c").map((x) => x.id)).toEqual(["a", "c"]);
    expect(fittingProjects(o, "k2").map((x) => x.id)).toEqual(["b", "c"]);
    expect(fittingProjects(o, "k2", "a").map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(fittingProjects(o, null)).toHaveLength(3);
  });
});

describe("Eingaben", () => {
  const entry = { customerId: "k", day: "2027-01-04", activity: "Montage", rateCents: 6000 };
  const ok = (v: object) => timeEntrySchema.safeParse(v).success;
  it("Zeit braucht Dauer oder Start und Ende, dazu Kunde oder Projekt", () => {
    expect([ok(entry), ok({ ...entry, minutes: 60 }), ok({ ...entry, startTime: "08:00", endTime: "09:00" }), ok({ ...entry, minutes: 60, startTime: "08:00" })]).toEqual([false, true, true, false]);
    // Pause: kürzer als Start bis Ende geht, länger nicht.
    expect([ok({ ...entry, minutes: 45, startTime: "08:00", endTime: "09:00" }), ok({ ...entry, minutes: 61, startTime: "08:00", endTime: "09:00" }), ok({ ...entry, minutes: 60, startTime: "8:00", endTime: "9:00" })]).toEqual([true, false, false]);
    expect([ok({ ...entry, customerId: null, minutes: 60 }), ok({ ...entry, customerId: null, projectId: "p", minutes: 60 })]).toEqual([false, true]);
    expect([timerStartSchema.safeParse({ activity: "x" }).success, timerStartSchema.safeParse({ activity: "x", projectId: "p" }).success]).toEqual([false, true]);
  });
  it("Projekt: Name Pflicht, Ende nicht vor Anfang, Budget über 0", () => {
    const p = (v: object) => projectInputSchema.safeParse(v).success;
    expect([p({}), p({ name: " " }), p({ name: "Bad" }), p({ name: "Bad", startOn: "2027-02-01", endOn: "2027-01-31" }), p({ name: "Bad", budgetMinutes: 0 }), p({ name: "Bad", rateCents: 0 })]).toEqual([false, false, true, false, false, true]);
  });
  it("ohne Angabe wird jede Zeit einzeln berechnet und kein Nachweis angehängt", () => {
    expect(timeBillSchema.parse({ customerId: "k" })).toEqual({ customerId: "k", grouping: "ENTRY", attachReport: false });
  });
  it("Filter aus der Adresse: Ungültiges fällt weg, Gültiges kommt unverändert zurück", () => {
    const f = timeFilterOf({ projekt: "p1", status: "quatsch", von: "2027-01-01", bis: "31.01.2027", kunde: "", fremd: "x" });
    expect(f).toEqual({ projectId: "p1", from: "2027-01-01" });
    expect(timeFilterOf(timeFilterParams(f))).toEqual(f);
  });
});
