/** Antwortschemata der Auswertungen "Offene Posten" und "Umsätze und Ausgaben" (gleiche Form wie die Domain-Funktionen). */
import { z } from "zod";
import { AGE_BUCKETS, OPEN_SIDES } from "@/domain/reporting/open-items";
import { BREAKDOWNS } from "@/domain/reporting/breakdown";
import { PERIOD_KINDS } from "@/domain/reporting/period";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const cents = z.number().int();
const count = z.number().int();

const openTotals = z.object({ currency: z.string(), openCents: cents, overdueCents: cents, count, buckets: z.object({ NOT_DUE: cents, D1_30: cents, D31_60: cents, D61_90: cents, D90_PLUS: cents }) });
const creditTotals = z.object({ currency: z.string(), cents, count });

export const openItemsReportSchema = z.object({
  side: z.enum(OPEN_SIDES),
  asOf: day,
  today: day,
  totals: z.array(openTotals),
  credits: z.array(creditTotals),
  groups: z.array(
    z.object({
      key: z.string(),
      contactId: z.string().nullable(),
      name: z.string(),
      totals: z.array(openTotals),
      credits: z.array(creditTotals),
      items: z.array(z.object({ id: z.string(), number: z.string().nullable(), issueDay: day.nullable(), dueDay: day.nullable(), overdueDays: count, bucket: z.enum(AGE_BUCKETS), currency: z.string(), totalCents: cents, openCents: cents })),
      creditItems: z.array(z.object({ id: z.string(), number: z.string().nullable(), issueDay: day.nullable(), currency: z.string(), cents })),
    }),
  ),
  groupCount: count,
  itemCount: count,
  withoutData: count,
});

const range = z.object({ fromDay: day, toDay: day });
export const breakdownReportSchema = z.object({
  by: z.enum(BREAKDOWNS),
  period: range.extend({ kind: z.enum(PERIOD_KINDS), label: z.string(), previous: range, previousLabel: z.string(), running: z.boolean(), prevStart: day.nullable(), nextStart: day.nullable() }),
  rows: z.array(z.object({ key: z.string(), name: z.string(), currency: z.string(), cents, previousCents: cents, count: count.nullable(), quantityMilli: z.number().int().nullable(), href: z.string().nullable() })),
  totals: z.array(z.object({ currency: z.string(), cents, previousCents: cents })),
  rowCount: count,
  withoutData: count,
  fromLedger: z.boolean(),
});
