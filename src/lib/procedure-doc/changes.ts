/**
 * "Seit der letzten Fassung hat sich geaendert": Vergleich zweier Momentaufnahmen und der Antworten. Rein.
 *
 * Kennt die alte Momentaufnahme eine Angabe noch gar nicht (ein Programm-Update hat sie erst eingefuehrt), ist das keine
 * Aenderung im Betrieb und wird uebergangen. Vom Programm zaehlt nur ein Sprung der Haupt- oder Nebenversion.
 */
import type { FactSnapshot, ProcedureFacts } from "./types";
import { QUESTIONS, answerText, openQuestions, type Answers } from "./questions";

const majorMinor = (v: string): string => v.split(".").slice(0, 2).join(".");
const yesNo = (used: boolean): string => (used ? "wird genutzt" : "wird nicht genutzt");

export function snapshotOf(f: ProcedureFacts): FactSnapshot {
  const single: FactSnapshot["single"] = {};
  const put = (key: string, label: string, value: string | null): void => void (single[key] = { label, value: value ?? "keine Angabe" });
  put("name", "Name der Firma", f.company.name);
  put("address", "Anschrift", f.company.address);
  put("taxScheme", "Besteuerung", f.company.taxScheme);
  put("accounting", "Buchhaltung im Programm", yesNo(f.accounting.enabled));
  put("chart", "Kontenrahmen", f.accounting.chart);
  put("start", "Beginn der Buchführung", f.accounting.start);
  put("vatPeriod", "Umsatzsteuer-Voranmeldung", f.accounting.vatPeriod);
  put("oss", "One-Stop-Shop", f.accounting.oss ? `ab ${f.accounting.oss}` : "wird nicht genutzt");
  put("database", "Datenbank", f.storage.database);
  put("archiveDir", "Ablageort des Belegarchivs", f.storage.archiveDir);
  put("secondArchive", "Zweites Archiv", f.storage.secondArchive ?? "wird nicht genutzt");
  for (const s of f.systems) put(`system:${s.key}`, s.label, yesNo(s.used) + (s.used && s.detail ? ` (${s.detail})` : ""));
  for (const a of f.automations) put(`auto:${a.key}`, `Automatik „${a.label}“`, a.used ? "eingeschaltet" : "ausgeschaltet");

  const items = (rows: readonly { id: string; label: string; value: string }[]) => Object.fromEntries(rows.map((r) => [r.id, { label: r.label, value: r.value }]));
  return {
    program: majorMinor(f.program.version),
    single,
    lists: {
      users: { label: "Benutzer", items: items(f.users) },
      bankAccounts: { label: "Bankkonto", items: items(f.bankAccounts) },
      cashBooks: { label: "Kasse", items: items(f.cashBooks) },
      numberRanges: { label: "Nummernkreis", items: items(f.numberRanges) },
      dunningStages: { label: "Mahnstufe", items: items(f.dunningStages) },
      taxation: { label: "Versteuerung", items: items(f.accounting.years.map((y) => ({ id: String(y.year), label: String(y.year), value: y.taxation }))) },
    },
  };
}

export function snapshotChanges(before: FactSnapshot, now: FactSnapshot): string[] {
  const out: string[] = [];
  if (before.program !== now.program) out.push(`Programmversion: vorher ${before.program}, jetzt ${now.program}`);
  for (const [key, x] of Object.entries(now.single)) {
    const old = before.single[key];
    if (old && old.value !== x.value) out.push(`${x.label}: vorher ${old.value}, jetzt ${x.value}`);
  }
  for (const [key, l] of Object.entries(now.lists)) {
    const old = before.lists[key];
    if (!old) continue;
    for (const [id, x] of Object.entries(l.items)) {
      const was = old.items[id];
      if (!was) out.push(`${l.label} neu: ${x.label} (${x.value})`);
      else if (was.label !== x.label || was.value !== x.value) out.push(`${l.label} ${was.label}: vorher ${was.value}, jetzt ${x.label !== was.label ? `${x.label}, ` : ""}${x.value}`);
    }
    for (const [id, x] of Object.entries(old.items)) if (!l.items[id]) out.push(`${l.label} entfallen: ${x.label}`);
  }
  return out;
}

/** Nur Fragen, die bei den neuen Antworten sichtbar sind (oder es vorher waren und beantwortet wurden). */
export function answerChanges(before: Answers, now: Answers): string[] {
  const visible = (q: (typeof QUESTIONS)[number], a: Answers): boolean => !q.showIf || q.showIf(a);
  return QUESTIONS.flatMap((q) => {
    const was = visible(q, before) ? answerText(q.key, before) : null;
    const is = visible(q, now) ? answerText(q.key, now) : null;
    if (was === is) return [];
    if (q.kind === "long") return [`Ergänzung ${q.label.replace(/^Zu /, "zu ")}: ${is === null ? "entfernt" : was === null ? "neu" : "geändert"}`];
    return [`${q.label} Vorher: ${was ?? "offen"}. Jetzt: ${is ?? (visible(q, now) ? "offen" : "entfällt")}.`];
  });
}

/** Vorschlaege fuer noch nicht beantwortete Fragen aus dem, was das Programm weiss. Nur Vorbelegung im Formular. */
export function suggestAnswers(f: ProcedureFacts): Record<string, string | string[]> {
  const used = (key: string): boolean => f.systems.some((s) => s.key === key && s.used);
  const office = f.users.some((u) => u.value.startsWith("Steuerbüro"));
  const out: Record<string, string | string[]> = {
    staff: f.users.length > 1 ? "SMALL" : "ONE",
    sites: "ONE",
    whoBooks: "OWNER",
    whoChecks: "OWNER",
    whoPays: "OWNER",
    whoOpens: "OWNER",
    openRhythm: "DAILY",
    captureDelay: "WEEK",
    mailKeep: "KEEP",
    cBank: "WEEKLY",
    cReceipts: "MONTHLY",
    cOpen: "WEEKLY",
    cClarify: "WEEKLY",
    cClose: "MONTHLY",
    cAudit: "MONTHLY",
    cUsers: "QUARTERLY",
    onError: "FIX_NOTE",
    scanWho: "OWNER",
    scanWhen: "RECEIPT",
    scanColor: "COLOR",
    scanDevice: ["PHONE"],
    advisorRhythm: "MONTHLY",
  };
  if (f.company.owner) Object.assign(out, { responsible: f.company.owner, controlWho: f.company.owner });
  if (/\b(GmbH|UG|AG)\b/.test(f.company.name)) out.profit = "BALANCE";
  if (f.cashBooks.length > 0) out.cash = "BOOK";
  if (office || used("datev") || used("plugin:datev-upload-mail")) {
    out.advisor = "YES";
    out.advisorWay = [...(used("datev") ? ["DATEV"] : []), ...(office ? ["ACCESS"] : []), ...(used("plugin:datev-upload-mail") ? ["FORWARD"] : [])];
  }
  if (f.backup.monitored) out.backupRhythm = "DAILY";
  return out;
}

export const openCount = (a: Answers): number => openQuestions(a).length;
