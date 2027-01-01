/** Alle Tabellen des Pruefpakets, die nur mit Datensaetzen beiliegen; leere nennt das LIESMICH. */
import { COMMERCE_TABLES } from "./commerce";
import { CONTROL_TABLES } from "./controls";
import type { ExportTable } from "./define";
import { DOCUMENT_TABLES } from "./documents";
import { LOG_TABLES } from "./logs";
import { MASTER_TABLES } from "./master-data";
import { RECORD_TABLES } from "./records";

export const PACKAGE_TABLES: readonly ExportTable[] = [...MASTER_TABLES, ...DOCUMENT_TABLES, ...RECORD_TABLES, ...COMMERCE_TABLES, ...LOG_TABLES, ...CONTROL_TABLES];
