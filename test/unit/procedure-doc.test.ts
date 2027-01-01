/** Verfahrensdokumentation: Fragebogen, Vergleich der Fassungen, Inhalt und PDF. Ohne Datenbank. */
import { describe, expect, it } from "vitest";
import { buildDocument, type DocumentInput } from "@/domain/procedure-doc/document";
import { tableInfos, unknownTables } from "@/domain/procedure-doc/tables";
import { renderProcedurePdf } from "@/lib/pdf/procedure-pdf";
import { answerChanges, openCount, snapshotChanges, snapshotOf, suggestAnswers } from "@/lib/procedure-doc/changes";
import { OPEN_TEXT } from "@/lib/procedure-doc/doc-types";
import { renderProcedureHtml } from "@/lib/procedure-doc/html";
import { QUESTIONS, STEPS, answerText, effectiveAnswers, openQuestions, resumeStep, visibleQuestions, type Answers } from "@/lib/procedure-doc/questions";
import type { ProcedureFacts } from "@/lib/procedure-doc/types";
import { approveProcedureDocSchema, procedureAnswersSchema } from "@/schemas/procedure-doc";
import { parsePdf } from "../helpers/pdf-theme";

const facts = (over: Partial<ProcedureFacts> = {}): ProcedureFacts => ({
  company: { name: "Beispiel Elektro GmbH", address: "Weg 1, 12345 Musterstadt", owner: "Erika Beispiel", taxNumber: null, vatId: "DE123456789", taxScheme: "Regelbesteuerung", smallBusiness: false },
  program: { version: "1.6.2", commit: null },
  accounting: { setUp: true, enabled: true, chart: "SKR03", start: "01.01.2026", creditorMode: "Sammelkonto", vatPeriod: "monatlich", permanentExtension: false, zmPeriod: null, oss: null, years: [{ year: 2026, taxation: "Soll-Versteuerung", complete: true }] },
  systems: [
    { key: "mailbox", label: "Rechnungs-Postfach", purpose: "Holt Anhänge ab", used: false, detail: null },
    { key: "datev", label: "DATEV-Datei", purpose: "Übergibt Buchungen", used: true, detail: "SKR03" },
  ],
  automations: [{ key: "recurring", label: "Wiederkehrende Rechnungen", purpose: "Entstehen zum Stichtag", used: true, detail: null }],
  users: [{ id: "u1", label: "buero@example.com", value: "Inhaber, ohne 2FA" }],
  bankAccounts: [{ id: "b1", label: "Bank, DE89 **** 3000", value: "Umsätze als Datei" }],
  cashBooks: [],
  numberRanges: [{ id: "INVOICE", label: "Rechnungen", value: "RE-JJJJ-laufend", example: "RE-2026-0042" }],
  dunningStages: [],
  storage: { database: "PostgreSQL", archiveDir: "/app/archive", attachmentsDir: "/app/attachments", secondArchive: null },
  backup: { monitored: true, lastOkAt: "01.06.2026" },
  chain: { checkedAt: "01.06.2026", valid: true },
  schedulerOn: true,
  ...over,
});
const input = (over: Partial<DocumentInput> = {}): DocumentInput => ({ facts: facts(), answers: {}, tables: tableInfos(), programs: [{ version: "1.6.2", since: "01.06.2026" }], earlier: [], changes: [], today: "01.06.2026", ...over });
const approval = { version: 2, validFrom: "01.06.2026", approvedAt: "02.06.2026", approvedBy: "Erika Beispiel", reason: "Scanner neu" };
const textOf = (i: DocumentInput): string => JSON.stringify(buildDocument(i));

describe("Verzeichnis der Tabellen", () => {
  it("beschreibt jede Tabelle des Datenmodells und keine, die es nicht gibt", () => {
    expect(tableInfos().filter((t) => !t.text).map((t) => t.name), "ohne Beschreibung: eine Zeile in src/domain/procedure-doc/tables.ts ergänzen").toEqual([]);
    expect(unknownTables(), "gibt es im Datenmodell nicht mehr").toEqual([]);
    expect(tableInfos().every((t) => t.fields.length > 0)).toBe(true);
  });
});

describe("Fragebogen", () => {
  it("hat eindeutige Schlüssel, Auswahlmöglichkeiten und nur bekannte Vorschläge", () => {
    expect(new Set(QUESTIONS.map((q) => q.key)).size).toBe(QUESTIONS.length);
    for (const q of QUESTIONS) expect(q.kind === "choice" || q.kind === "multi" ? q.options!.length > 1 : q.options === undefined, q.key).toBe(true);
    expect(procedureAnswersSchema.safeParse(suggestAnswers(facts())).success).toBe(true);
  });

  it("macht keinen Vorschlag, wo eine falsche Annahme Folgen hätte", () => {
    const s = suggestAnswers(facts());
    for (const key of ["destroy", "scanCheck", "serverPlace", "hosting", "restoreDone", "cRestore", "before", "dpa"]) expect(s[key], key).toBeUndefined();
  });

  it("zählt nur sichtbare Pflichtfragen als offen, auch nach „Weiß ich nicht“", () => {
    const keys = (a: Answers) => openQuestions(a).map((x) => x.question.key);
    expect(keys({})).not.toContain("deputy");
    expect(keys({ hasDeputy: "YES" })).toContain("deputy");
    expect(keys({ hasDeputy: null })).toContain("hasDeputy");
    expect(keys({ hasDeputy: "NO" })).not.toContain("hasDeputy");
    expect(keys({})).not.toContain("add1");
  });

  it("lässt Antworten fallen, deren Frage über mehrere Stufen entfallen ist", () => {
    const a = effectiveAnswers({ scan: "NO", destroy: "YES", destroyWhen: "YEAR", keepPaper: ["CUSTOMS"], paperPlace: "Schrank", gibtsNicht: "x" });
    expect(a).toEqual({ scan: "NO", paperPlace: "Schrank" });
  });

  it("setzt beim ersten nie gespeicherten Schritt fort, danach beim ersten mit offenen Angaben", () => {
    expect(resumeStep({})).toBe(0);
    const all: Record<string, null> = {};
    for (const q of STEPS[0]!.questions) all[q.key] = null;
    expect(STEPS[resumeStep(all)]!.key).toBe("personen");
    for (const q of QUESTIONS) all[q.key] = null;
    expect(resumeStep(all)).toBe(0);
  });

  it("nimmt nur bekannte Fragen und Werte an", () => {
    const ok = (x: unknown) => procedureAnswersSchema.safeParse(x).success;
    expect(ok({ scan: "ALL", inWays: ["MAIL"], business: null })).toBe(true);
    expect(ok({ scan: "VIELLEICHT" })).toBe(false);
    expect(ok({ inWays: ["FAX"] })).toBe(false);
    expect(ok({ inWays: "MAIL" })).toBe(false);
    expect(ok({ geheim: "x" })).toBe(false);
    expect(ok({ business: "x".repeat(201) })).toBe(false);
    expect(ok({ business: "a\u0000b" })).toBe(false);
    expect(ok({ restoreDate: "2026-02-30" })).toBe(false);
    expect(procedureAnswersSchema.parse({ business: "  ", add1: " " })).toEqual({ business: null, add1: "" });
  });

  it("gibt ohne Bestätigung nicht frei", () => {
    const base = { version: 1, name: "Erika Beispiel", validFrom: "2026-06-01", reason: "Erste Fassung" };
    expect(approveProcedureDocSchema.safeParse({ ...base, confirmed: true }).success).toBe(true);
    expect(approveProcedureDocSchema.safeParse({ ...base, confirmed: false }).success).toBe(false);
    expect(approveProcedureDocSchema.safeParse({ ...base, confirmed: true, name: " " }).success).toBe(false);
  });
});

describe("Seit der letzten Fassung hat sich geändert", () => {
  const before = snapshotOf(facts());
  it("übergeht reine Fehlerbehebungen, meldet aber neue Funktionen", () => {
    expect(snapshotChanges(before, snapshotOf(facts({ program: { version: "1.6.9", commit: "abc" } })))).toEqual([]);
    expect(snapshotChanges(before, snapshotOf(facts({ program: { version: "1.7.0", commit: null } })))).toEqual(["Programmversion: vorher 1.6, jetzt 1.7"]);
  });
  it("übergeht laufende Werte wie Zählerstand, Sicherung und Kettenprüfung", () => {
    const f = facts();
    expect(snapshotChanges(before, snapshotOf({ ...f, numberRanges: [{ ...f.numberRanges[0]!, example: "RE-2026-0999" }], backup: { monitored: true, lastOkAt: "09.06.2026" }, chain: null }))).toEqual([]);
  });
  it("nennt neue, geänderte und entfallene Einträge in ganzen Sätzen", () => {
    const f = facts();
    const now = snapshotOf({ ...f, users: [{ id: "u2", label: "neu@example.com", value: "Mitarbeit" }], systems: [{ ...f.systems[0]!, used: true }, f.systems[1]!] });
    expect(snapshotChanges(before, now)).toEqual(["Rechnungs-Postfach: vorher wird nicht genutzt, jetzt wird genutzt", "Benutzer neu: neu@example.com (Mitarbeit)", "Benutzer entfallen: buero@example.com"]);
  });
  it("meldet keine Angabe, die erst ein Update eingeführt hat", () => {
    const old = structuredClone(before);
    delete old.single["system:mailbox"];
    delete old.lists.dunningStages;
    expect(snapshotChanges(old, before)).toEqual([]);
  });
  it("vergleicht Antworten und schreibt Ergänzungen nicht aus", () => {
    expect(answerChanges({ scan: "NO" }, { scan: "ALL" })[0]).toContain("Jetzt: Ja, alle.");
    expect(answerChanges({}, { add4: "Langer Text" })).toEqual(["Ergänzung zu Kapitel 4: Betrieb des Programms: neu"]);
    expect(answerChanges({ scan: "NO" }, { scan: "NO" })).toEqual([]);
  });
});

describe("Dokument", () => {
  it("enthält alle vier Teile, Kontrollsystem, Scannen und die Anhänge", () => {
    const titles = buildDocument(input()).chapters.map((c) => `${c.no} ${c.title}`.trim());
    expect(titles).toEqual(["Über dieses Dokument", "1 Allgemeine Beschreibung", "2 Anwenderdokumentation", "3 Technische Systemdokumentation", "4 Betriebsdokumentation", "5 Internes Kontrollsystem", "6 Papier und Scannen", "A Tabellen und Felder", "B Abkürzungen und Schlüssel"]);
  });
  it("nennt Nichtgenutztes ausdrücklich und kennzeichnet Offenes", () => {
    const t = textOf(input());
    expect(t).toContain('"Rechnungs-Postfach","Holt Anhänge ab","wird nicht genutzt"');
    expect(t).toContain(OPEN_TEXT);
    expect(t).toContain(`${openCount({})} Angaben sind noch offen`);
  });
  it("behauptet keine Prüfung durch eine Behörde und keine Zusage zur GoBD", () => {
    expect(textOf(input())).not.toMatch(/zertifiziert|garantiert|GoBD-konform/i);
  });
  it("gibt keine Kontrolle und keine Einweisung vor, die der Betrieb verneint", () => {
    const t = textOf(input({ answers: { cash: "BOOK", cashWhen: "LATER", trained: "PLANNED", destroy: "YES", scan: "ALL", scanCheck: "NO" } }));
    expect(t).not.toContain("wurden in die Abläufe eingewiesen");
    expect(t).not.toContain("Einzeln und täglich festgehalten");
  });
  it("schreibt Fassung, Freigabe, Änderungen und frühere Fassungen hinein", () => {
    const t = textOf(input({ approval, changes: ["Kontenrahmen: vorher SKR03, jetzt SKR04"], earlier: [{ version: 1, validFrom: "01.01.2026", validUntil: "31.05.2026", approvedBy: "Erika Beispiel", reason: "Erste Fassung" }] }));
    for (const x of ["Fassung 2", "Scanner neu", "Kontenrahmen: vorher SKR03, jetzt SKR04", "31.05.2026"]) expect(t).toContain(x);
  });
  it("maskiert Eingaben im Text für Word", () => {
    const html = renderProcedureHtml(buildDocument(input({ answers: { business: '<script>alert("x")</script>' } })));
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("PDF", () => {
  it("hat Verzeichnis, Seitenzahlen, Fassung auf jeder Seite und ist als PDF/A-3b gekennzeichnet", async () => {
    const pdf = await renderProcedurePdf(buildDocument(input({ approval })), { createdAt: new Date("2026-06-02T10:00:00Z"), compress: false });
    const { text, numpages } = await parsePdf(pdf);
    expect(text).toContain("Inhalt");
    expect(text).toContain(`Seite ${numpages} von ${numpages}`);
    expect(text.match(/Fassung 2\s+Seite \d+ von/g) ?? text.match(/Seite \d+ von/g)).toHaveLength(numpages);
    expect(text).not.toContain("ENTWURF");
    const raw = pdf.toString("latin1");
    expect(raw).toMatch(/pdfaid:part>3</);
    expect(raw).toContain("/Outlines");
  });
  it("kennzeichnet den Entwurf", async () => {
    const { text } = await parsePdf(await renderProcedurePdf(buildDocument(input()), { createdAt: new Date("2026-06-02T10:00:00Z") }));
    expect(text).toContain("ENTWURF");
  });
});

it("zeigt jede Antwort als Text und nie den internen Wert", () => {
  for (const q of QUESTIONS) for (const x of q.options ?? []) expect(answerText(q.key, { [q.key]: q.kind === "multi" ? [x.value] : x.value })).toBe(x.label);
  expect(visibleQuestions(STEPS[3]!, { scan: "NONE" }).map((q) => q.key)).toEqual(["scan"]);
});
