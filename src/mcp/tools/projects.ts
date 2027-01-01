// ── Projekte und Zeiten ──────────────────────────────────────────────────────────
/**
 * MCP-Werkzeuge für Projekte, Zeiten und die Uhr: dieselben Domain-Funktionen und Zod-Schemas wie Oberfläche und REST
 * (/api/v1/Project, /api/v1/TimeEntry). Projekte sind per Id, Nummer oder Name ansprechbar. Beträge in Euro (netto), Dauern in
 * Minuten oder wie getippt („1:30“, „1,5“).
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { serializeProject } from "@/api/serializers/project";
import { serializeTimeEntry, serializeTimer } from "@/api/serializers/time-entry";
import { InvalidOperationError, NotFoundError, ValidationError } from "@/domain/errors";
import { setInvoiceProject, setQuoteProject } from "@/domain/project/assign";
import { projectFigures } from "@/domain/project/figures";
import { projectLabel } from "@/domain/project/label";
import { deleteProject, getProject, listProjects, saveProject, type ProjectRow } from "@/domain/project/manage";
import { updateIncomingInvoice } from "@/domain/incoming/update";
import { billOpenTimes } from "@/domain/time/bill";
import { durationLabel, parseDuration } from "@/domain/time/calc";
import { deleteTimeEntry, discardTimer, getTimeEntry, listTimes, patchTimeEntry, runningTimer, saveTimeEntry, startTimer, stopTimer } from "@/domain/time/entries";
import { personForApi } from "@/domain/time/people";
import { berlinDateKey } from "@/lib/berlin-time";
import { dbInternal } from "@/lib/db";
import { PROJECT_COLORS, PROJECT_STATUSES, WITHOUT_PROJECT } from "@/schemas/project";
import { TIME_GROUPINGS, TIME_STATES, timeEntryPatchSchema, timeFilterSchema } from "@/schemas/time";
import { toolRights } from "../access";
import { MCP_ACTOR } from "../actor";
import { ToolError, type McpToolsContext, type Result } from "./context";

/** Id, Nummer, Name, Teil des Namens; mehrere Treffer sind ein Fehler. Aktive Projekte gehen bei gleichem Namen vor. */
async function resolveProject(orgId: string, ref: string): Promise<{ id: string; label: string }> {
  const all = (await dbInternal.project.findMany({ where: { orgId }, select: { id: true, number: true, name: true, status: true } })).map((p) => ({ ...p, label: projectLabel(p) }));
  const byId = all.find((p) => p.id === ref);
  if (byId) return byId;
  const want = ref.trim().toLocaleLowerCase("de");
  const lower = (s: string | null): string => (s ?? "").toLocaleLowerCase("de");
  for (const hit of [
    (p: (typeof all)[number]) => lower(p.number) === want || lower(p.name) === want || lower(p.label) === want,
    (p: (typeof all)[number]) => lower(p.label).includes(want),
  ]) {
    const found = all.filter(hit);
    const active = found.filter((p) => p.status === "ACTIVE");
    const pick = active.length === 1 ? active : found;
    if (pick.length === 1) return pick[0]!;
    if (pick.length > 1) throw new ToolError(`Mehrere Projekte passen zu "${ref}": ${pick.map((p) => p.label).join(", ")}. Bitte präzisieren.`);
  }
  throw new ToolError(`Kein Projekt "${ref}" gefunden. Mit list_projects die vorhandenen anzeigen.`);
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("JJJJ-MM-TT");
const clock = z.string().describe("Uhrzeit, z. B. 08:30");
const euro = z.number().min(0);
const projectRef = z.string().min(1).describe("Name, Nummer oder ID des Projekts");
const customerRef = z.string().min(1).describe("Name, Kundennummer oder ID des Kunden");
const person = z.string().optional().describe("E-Mail-Adresse oder ID des Benutzers; nur bei mehreren Benutzern nötig");
const duration = z.union([z.number().positive(), z.string()]).describe('Dauer: Zahl = Stunden (1.5), Text wie "1:30", "1,5" oder "90 min"');

function minutesOf(d: number | string): number {
  const minutes = typeof d === "number" ? Math.round(d * 60) : parseDuration(d);
  if (minutes === null) throw new ToolError(`Die Dauer "${d}" ist nicht lesbar. Zum Beispiel 1:30 oder 1,5.`);
  return minutes;
}

const json = (v: unknown): string => JSON.stringify(v, null, 2);
const view = async (orgId: string, rows: ProjectRow[]) => {
  const figures = await projectFigures(orgId, rows.map((r) => r.id));
  return rows.map((r) => serializeProject(r, figures.get(r.id)!, toolRights()));
};

const projectFields = {
  number: z.string().nullable().optional().describe("Nummer oder Kürzel, je Firma nur einmal"),
  customer: customerRef.nullable().optional(),
  color: z.enum(PROJECT_COLORS).optional(),
  status: z.enum(PROJECT_STATUSES).optional().describe("ACTIVE = aktiv, PAUSED = pausiert, DONE = abgeschlossen"),
  startOn: day.nullable().optional(),
  endOn: day.nullable().optional(),
  budgetHours: z.number().positive().nullable().optional(),
  budgetEuro: z.number().positive().nullable().optional().describe("netto"),
  rateEuro: euro.nullable().optional().describe("Stundensatz netto; 0 = Stunden werden nicht berechnet"),
  note: z.string().nullable().optional(),
};

export function registerProjectTools(server: McpServer, ctx: McpToolsContext): void {
  /** Fehler der Fachlogik gehen mit ihrem Text an den Assistenten, alles andere nur ins Serverlog. */
  async function attempt(run: (orgId: string) => Promise<Result>): Promise<Result> {
    try {
      return await run((await ctx.requireOrg()).id);
    } catch (e) {
      if (e instanceof z.ZodError) return ctx.fail(`Ungültige Eingabe: ${e.issues.map((i) => i.message).join("; ")}`);
      if (e instanceof ToolError || e instanceof ValidationError || e instanceof NotFoundError || e instanceof InvalidOperationError) return ctx.fail(e.message);
      return ctx.failUnknown(e);
    }
  }
  interface ProjectArgs { customer?: string | null; budgetHours?: number | null; budgetEuro?: number | null; rateEuro?: number | null; [k: string]: unknown }
  /** Angaben des Assistenten in die Felder des Projekts; Weggelassenes bleibt weg, null leert. */
  async function projectInput(orgId: string, { customer, budgetHours, budgetEuro, rateEuro, ...rest }: ProjectArgs): Promise<Record<string, unknown>> {
    const cents = (v: number | null): number | null => (v === null ? null : ctx.euroToCents(v));
    return {
      ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)),
      ...(customer === undefined ? {} : { customerId: customer === null ? null : (await ctx.resolveCustomer(orgId, customer)).id }),
      ...(budgetHours === undefined ? {} : { budgetMinutes: budgetHours === null ? null : Math.round(budgetHours * 60) }),
      ...(budgetEuro === undefined ? {} : { budgetCents: cents(budgetEuro) }),
      ...(rateEuro === undefined ? {} : { rateCents: cents(rateEuro) }),
    };
  }
  /** Kunde und Projekt per Name auflösen. */
  async function target(orgId: string, a: { project?: string | null; customer?: string }): Promise<{ projectId?: string | null; customerId?: string }> {
    return {
      ...(a.project === undefined ? {} : { projectId: a.project === null ? null : (await resolveProject(orgId, a.project)).id }),
      ...(a.customer === undefined ? {} : { customerId: (await ctx.resolveCustomer(orgId, a.customer)).id }),
    };
  }

  server.registerTool(
    "list_projects",
    {
      title: "Projekte auflisten",
      description: "Listet Projekte mit Stunden, Umsatz, Kosten, Ergebnis und Budgetverbrauch auf (Beträge netto in Cent, Dauern in Minuten), aktive zuerst.",
      inputSchema: { q: z.string().optional().describe("Suche in Name, Nummer, Kunde und Notiz"), status: z.enum([...PROJECT_STATUSES, "ALL"]).default("ACTIVE"), customer: customerRef.optional() },
    },
    async ({ q, status, customer }): Promise<Result> =>
      attempt(async (orgId) => {
        const { rows, total } = await listProjects(orgId, { q, status, limit: 200, ...(customer === undefined ? {} : { customerId: (await ctx.resolveCustomer(orgId, customer)).id }) });
        return ctx.ok(rows.length === 0 ? "Keine Projekte." : json({ total, projects: await view(orgId, rows) }));
      }),
  );

  server.registerTool(
    "get_project",
    { title: "Projekt ansehen", description: "Ein Projekt (Name, Nummer oder ID) mit Stunden, offenen Zeiten, Umsatz, Kosten, Ergebnis und Budget.", inputSchema: { project: projectRef } },
    async ({ project }): Promise<Result> =>
      attempt(async (orgId) => {
        return ctx.ok(json((await view(orgId, [await getProject(orgId, (await resolveProject(orgId, project)).id)]))[0]));
      }),
  );

  server.registerTool(
    "create_project",
    { title: "Projekt anlegen", description: "Legt ein Projekt an: ein Auftrag mit Anfang und Ende, auf Wunsch mit Kunde, Budget und Stundensatz. Das Projekt steht nur intern am Beleg.", inputSchema: { name: z.string().min(1), ...projectFields } },
    async (args): Promise<Result> =>
      attempt(async (orgId) => {
        const row = await saveProject(orgId, await projectInput(orgId, args), MCP_ACTOR);
        return ctx.ok(`Projekt „${projectLabel(row)}“ angelegt (${row.id}).`);
      }),
  );

  server.registerTool(
    "update_project",
    { title: "Projekt ändern", description: "Ändert ein Projekt (Name, Nummer oder ID). Weggelassene Felder bleiben, null leert ein Feld. Mit status PAUSED pausieren, mit DONE abschließen.", inputSchema: { project: projectRef, name: z.string().min(1).optional(), ...projectFields } },
    async ({ project, ...args }): Promise<Result> =>
      attempt(async (orgId) => {
        const row = await saveProject(orgId, await projectInput(orgId, args), MCP_ACTOR, (await resolveProject(orgId, project)).id);
        return ctx.ok(json((await view(orgId, [row]))[0]));
      }),
  );

  server.registerTool(
    "delete_project",
    { title: "Projekt löschen", description: "Löscht ein unbenutztes Projekt. Hängen schon Zeiten oder Belege daran, stattdessen mit update_project abschließen.", inputSchema: { project: projectRef } },
    async ({ project }): Promise<Result> =>
      attempt(async (orgId) => {
        const p = await resolveProject(orgId, project);
        await deleteProject(orgId, p.id, MCP_ACTOR);
        return ctx.ok(`Projekt „${p.label}“ gelöscht.`);
      }),
  );

  server.registerTool(
    "assign_project",
    {
      title: "Beleg einem Projekt zuordnen",
      description: "Ordnet eine Rechnung, ein Angebot, eine Auftragsbestätigung (Nummer oder ID) oder eine Eingangsrechnung (ID) einem Projekt zu; project null nimmt die Zuordnung weg. Rein intern, geht auch nach dem Festschreiben.",
      inputSchema: { docType: z.enum(["INVOICE", "QUOTE", "INCOMING"]).describe("QUOTE = Angebot oder Auftragsbestätigung, INCOMING = Eingangsrechnung"), ref: z.string().min(1), project: projectRef.nullable() },
    },
    async ({ docType, ref, project }): Promise<Result> =>
      attempt(async (orgId) => {
        const p = project === null ? null : await resolveProject(orgId, project);
        const next = p?.id ?? null;
        if (docType === "INVOICE") await setInvoiceProject(orgId, (await ctx.resolveInvoice(orgId, ref)).id, next, MCP_ACTOR);
        else if (docType === "QUOTE") await setQuoteProject(orgId, (await ctx.resolveDocument(orgId, ref)).id, next, MCP_ACTOR);
        else await updateIncomingInvoice(orgId, ref, { projectId: next }, MCP_ACTOR);
        return ctx.ok(p === null ? "Zuordnung entfernt." : `Zugeordnet zu „${p.label}“.`);
      }),
  );

  // ── Zeiten ───────────────────────────────────────────────────────────────────
  server.registerTool(
    "list_time_entries",
    {
      title: "Zeiten auflisten",
      description: "Listet erfasste Zeiten (neueste zuerst) mit Summe auf, gefiltert nach Projekt, Kunde, Zeitraum und Stand.",
      inputSchema: {
        project: z.string().optional().describe(`Name, Nummer oder ID des Projekts; "${WITHOUT_PROJECT}" = ohne Projekt`),
        customer: customerRef.optional(),
        state: z.enum(TIME_STATES).optional().describe("open = noch nicht berechnet, draft = auf einem Rechnungsentwurf, billed = berechnet, free = wird nicht berechnet"),
        from: day.optional(),
        to: day.optional(),
        limit: z.number().int().min(1).max(200).default(50),
      },
    },
    async ({ project, customer, limit, ...rest }): Promise<Result> =>
      attempt(async (orgId) => {
        const t = project === WITHOUT_PROJECT ? { ...(await target(orgId, { customer })), projectId: WITHOUT_PROJECT } : await target(orgId, { project, customer });
        const r = await listTimes(orgId, timeFilterSchema.parse({ ...rest, ...t }), { take: limit });
        return ctx.ok(r.total === 0 ? "Keine Zeiten." : json({ total: r.total, minutes: r.minutes, duration: durationLabel(r.minutes), amountCents: r.amountCents, entries: r.rows.map((e) => ({ ...serializeTimeEntry(e), personName: e.personName })) }));
      }),
  );

  const entryFields = { startTime: clock.nullable().optional(), endTime: clock.nullable().optional(), billable: z.boolean().optional().describe("dem Kunden berechnen"), rateEuro: euro.optional().describe("Stundensatz netto; ohne Angabe der des Projekts, sonst der zuletzt beim Kunden benutzte") };

  server.registerTool(
    "create_time_entry",
    {
      title: "Zeit eintragen",
      description: "Trägt eine Zeit für ein Projekt oder einen Kunden ein: entweder die Dauer oder Start und Ende. Ohne Tag gilt heute.",
      inputSchema: { project: projectRef.optional(), customer: customerRef.optional(), activity: z.string().min(1).describe("Was wurde gemacht"), day: day.optional(), duration: duration.optional(), ...entryFields, person },
    },
    async ({ project, customer, duration: d, rateEuro, person: who, day: on, ...rest }): Promise<Result> =>
      attempt(async (orgId) => {
        const input = { ...rest, ...(await target(orgId, { project, customer })), day: on ?? berlinDateKey(new Date()), ...(d === undefined ? {} : { minutes: minutesOf(d) }), ...(rateEuro === undefined ? {} : { rateCents: ctx.euroToCents(rateEuro) }) };
        const id = await saveTimeEntry(orgId, input, await personForApi(orgId, who));
        return ctx.ok(json(serializeTimeEntry((await getTimeEntry(orgId, id))!)));
      }),
  );

  server.registerTool(
    "update_time_entry",
    {
      title: "Zeit ändern",
      description: "Ändert eine Zeit (ID), solange sie auf keiner Rechnung steht. Weggelassene Felder bleiben; project null nimmt das Projekt weg.",
      inputSchema: { id: z.string(), project: projectRef.nullable().optional(), customer: customerRef.optional(), activity: z.string().min(1).optional(), day: day.optional(), duration: duration.optional(), ...entryFields },
    },
    async ({ id, project, customer, duration: d, rateEuro, ...rest }): Promise<Result> =>
      attempt(async (orgId) => {
        const patch = timeEntryPatchSchema.parse({ ...rest, ...(await target(orgId, { project, customer })), ...(d === undefined ? {} : { minutes: minutesOf(d) }), ...(rateEuro === undefined ? {} : { rateCents: ctx.euroToCents(rateEuro) }) });
        await patchTimeEntry(orgId, id, patch, MCP_ACTOR);
        return ctx.ok(json(serializeTimeEntry((await getTimeEntry(orgId, id))!)));
      }),
  );

  server.registerTool(
    "delete_time_entry",
    { title: "Zeit löschen", description: "Löscht eine Zeit (ID), solange sie auf keiner Rechnung steht.", inputSchema: { id: z.string() } },
    async ({ id }): Promise<Result> =>
      attempt(async (orgId) => {
        await deleteTimeEntry(orgId, id, MCP_ACTOR);
        return ctx.ok("Zeit gelöscht.");
      }),
  );

  // ── Uhr ──────────────────────────────────────────────────────────────────────
  server.registerTool(
    "start_timer",
    {
      title: "Uhr starten",
      description: "Startet die Uhr für ein Projekt oder einen Kunden. Sie läuft auf dem Server weiter und ist im Programm oben zu sehen; je Person läuft höchstens eine.",
      inputSchema: { project: projectRef.optional(), customer: customerRef.optional(), activity: z.string().min(1).optional().describe("Was wird gemacht; ohne Angabe der Name des Projekts"), rateEuro: euro.optional().describe("Stundensatz netto"), person },
    },
    async ({ project, customer, activity, rateEuro, person: who }): Promise<Result> =>
      attempt(async (orgId) => {
        const actor = await personForApi(orgId, who);
        const t = await target(orgId, { project, customer });
        const text = activity ?? (t.projectId ? (await getProject(orgId, t.projectId)).name : undefined);
        if (text === undefined) return ctx.fail("Bitte sagen, was gemacht wird (activity), oder ein Projekt nennen.");
        await startTimer(orgId, { ...t, activity: text, ...(rateEuro === undefined ? {} : { rateCents: ctx.euroToCents(rateEuro) }) }, actor);
        const running = (await runningTimer(orgId, actor))!;
        return ctx.ok(`Die Uhr läuft: ${running.activity} (${running.projectName ?? running.customerName}).`);
      }),
  );

  server.registerTool(
    "get_timer",
    { title: "Laufende Uhr ansehen", description: "Zeigt, ob gerade eine Uhr läuft und wofür.", inputSchema: { person } },
    async ({ person: who }): Promise<Result> =>
      attempt(async (orgId) => {
        const actor = await personForApi(orgId, who);
        const running = await runningTimer(orgId, actor);
        return ctx.ok(running === null ? "Es läuft keine Uhr." : json(serializeTimer(running, actor)));
      }),
  );

  server.registerTool(
    "stop_timer",
    { title: "Uhr anhalten", description: "Hält die laufende Uhr an und trägt die Zeit ein. Mit discard wird sie ohne Eintrag verworfen.", inputSchema: { person, discard: z.boolean().default(false) } },
    async ({ person: who, discard }): Promise<Result> =>
      attempt(async (orgId) => {
        const actor = await personForApi(orgId, who);
        if (discard) {
          await discardTimer(orgId, actor);
          return ctx.ok("Uhr verworfen, es wurde keine Zeit eingetragen.");
        }
        const { id, minutes } = await stopTimer(orgId, actor);
        return ctx.ok(`Angehalten, ${durationLabel(minutes)} eingetragen.\n${json(serializeTimeEntry((await getTimeEntry(orgId, id))!))}`);
      }),
  );

  server.registerTool(
    "bill_time_entries",
    {
      title: "Zeiten abrechnen",
      description: "Setzt die offenen Zeiten eines Projekts oder Kunden auf einen Rechnungsentwurf. Der Entwurf wird nicht festgeschrieben und nicht versendet.",
      inputSchema: {
        project: projectRef.optional(),
        customer: customerRef.optional().describe("nur nötig, wenn das Projekt keinen Kunden hat oder kein Projekt genannt ist"),
        grouping: z.enum(TIME_GROUPINGS).default("ACTIVITY").describe("ACTIVITY = eine Position je Tätigkeit, DAY = je Tag, TOTAL = eine Summe, ENTRY = jede Zeit einzeln"),
        to: day.optional().describe("nur Zeiten bis zu diesem Tag (JJJJ-MM-TT)"),
        attachReport: z.boolean().default(false).describe("Stundennachweis als PDF an die Rechnung hängen"),
      },
    },
    async ({ project, customer, ...rest }): Promise<Result> =>
      attempt(async (orgId) => {
        const t = await target(orgId, { project, customer });
        const customerId = t.customerId ?? (t.projectId ? (await getProject(orgId, t.projectId)).customerId : null);
        if (!customerId) return ctx.fail("Bitte einen Kunden oder ein Projekt mit Kunden nennen.");
        const r = await billOpenTimes(orgId, { ...rest, customerId, ...(t.projectId ? { projectId: t.projectId } : {}) }, MCP_ACTOR);
        return ctx.ok(`Rechnungsentwurf ${r.invoiceId} mit ${r.count} ${r.count === 1 ? "Zeit" : "Zeiten"} angelegt.${rest.attachReport ? (r.reportAttached ? " Der Stundennachweis hängt daran." : " Der Stundennachweis konnte nicht angehängt werden.") : ""}`);
      }),
  );
}
