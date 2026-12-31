import { describe, it, expect, vi } from "vitest";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }) }));

import { InvoiceMoreMenu } from "@/app/rechnungen/[id]/_parts/InvoiceMoreMenu";
import { AttachmentPanel } from "@/components/AttachmentPanel";
import { IfAllowed, IfReadOnly, RoleProvider } from "@/components/auth/RoleProvider";
import { NotesCard } from "@/components/customers/NotesCard";
import { DocumentActions } from "@/components/DocumentActions";
import { IncomingWorkflow } from "@/components/incoming/IncomingWorkflow";
import { RowActionsMenu } from "@/components/list/RowActionsMenu";
import { SendEmailDialog } from "@/components/SendEmailDialog";
import { deniedText, FORBIDDEN_MESSAGE, TOTP_MESSAGE } from "@/lib/auth/messages";
import type { Role } from "@/lib/auth/roles";

const html = (role: Role, node: ReactNode) => renderToStaticMarkup(<RoleProvider role={role}>{node}</RoleProvider>);

const menu = (isDraft: boolean) => <InvoiceMoreMenu invoiceId="r1" isDraft={isDraft} isCancelled={false} isInvoiceType canCancelOrCredit={!isDraft} canDuplicate canSaveTemplate />;

describe("Rolle Steuerbüro (nur lesen)", () => {
  it("blendet reine Aktionen aus, Mitarbeit sieht sie", () => {
    const node = (
      <>
        <SendEmailDialog docType="INVOICE" docId="r1" label="Per E-Mail senden" />
        <DocumentActions type="QUOTE" id="d1" status="DRAFT" archived={false} editHref="/dokumente/d1/bearbeiten" />
      </>
    );
    expect(html("STEUERBUERO", node)).toBe("");
    expect(html("MITARBEIT", node)).toContain("Per E-Mail senden");
    expect(html("MITARBEIT", node)).toContain("Bearbeiten");
  });

  it("lässt im Mehr-Menü der Rechnung nur die Downloads, beim Entwurf kein leeres Menü", () => {
    const read = html("STEUERBUERO", menu(false));
    expect(read).toContain("/api/invoices/r1/xrechnung");
    expect(read).toContain("/api/invoices/r1/zugferd");
    for (const t of ["Stornieren", "Teilgutschrift", "Duplizieren", "Lieferschein", "Vorlage", "Post"]) expect(read).not.toContain(t);
    expect(html("STEUERBUERO", menu(true))).toBe("");
    expect(html("INHABER", menu(false))).toContain("Stornieren");
  });

  it("lässt in der Zeile PDF stehen, aber nicht Zahlung", () => {
    const node = <RowActionsMenu kind="INVOICE" id="r1" actions={["OPEN", "PDF", "PAYMENT"]} openHref="/rechnungen/r1" pdfHref="/api/invoices/r1/pdf" payment={{ openCents: 100, methods: [], defaultMethod: "TRANSFER" }} />;
    expect(html("STEUERBUERO", node)).toContain("PDF");
    expect(html("STEUERBUERO", node)).not.toContain("Zahlung");
    expect(html("INHABER", node)).toContain("Zahlung");
  });

  it("zeigt Anhänge und Notizen ohne Knöpfe zum Ändern", () => {
    const node = (
      <>
        <AttachmentPanel docType="INVOICE" docId="r1" initial={[{ id: "a1", filename: "plan.pdf", mime: "application/pdf", sizeBytes: 10 }]} />
        <NotesCard customerId="k1" today="2187-03-10" notes={[{ id: "n1", day: "2187-03-01", text: "Ruft montags an", remindOn: null } as Parameters<typeof NotesCard>[0]["notes"][number]]} />
      </>
    );
    const read = html("STEUERBUERO", node);
    expect(read).toContain("plan.pdf");
    expect(read).toContain("Ruft montags an");
    for (const t of ["Datei hochladen", "Notiz schreiben", "Ändern"]) {
      expect(read).not.toContain(t);
      expect(html("INHABER", node)).toContain(t);
    }
  });

  it("zeigt am Beleg den Stand, aber keine Schritte", () => {
    const workflow = { status: "NEW", dueAt: null, checkedAt: null, checkedBy: null, approvedAt: null, approvedBy: null, rejectedAt: null, rejectedBy: null, rejectReason: null, paidMarkedAt: null } as unknown as Parameters<typeof IncomingWorkflow>[0]["workflow"];
    const node = <IncomingWorkflow id="b1" workflow={workflow} allowedActions={["REJECT"]} today="2187-03-10" />;
    expect(html("STEUERBUERO", node)).toContain("Status:");
    expect(html("STEUERBUERO", node)).not.toContain("Ablehnen");
    expect(html("INHABER", node)).toContain("Ablehnen");
  });

  it("zeigt je Rolle genau einen Zweig", () => {
    const node = (
      <>
        <IfAllowed>Formular</IfAllowed>
        <IfReadOnly>Angaben</IfReadOnly>
      </>
    );
    expect(html("STEUERBUERO", node)).toBe("Angaben");
    expect(html("MITARBEIT", node)).toBe("Formular");
  });
});

describe("deniedText", () => {
  it("erkennt nur die eigenen festen Texte", () => {
    expect(FORBIDDEN_MESSAGE).toContain("Dafür fehlt dir die Berechtigung.");
    expect(deniedText(new Error(FORBIDDEN_MESSAGE))).toBe(FORBIDDEN_MESSAGE);
    expect(deniedText(new Error(TOTP_MESSAGE))).toBe(TOTP_MESSAGE);
    expect(deniedText(new TypeError("Failed to fetch"))).toBeNull();
    expect(deniedText(FORBIDDEN_MESSAGE)).toBeNull();
    expect(deniedText(undefined)).toBeNull();
  });
});
