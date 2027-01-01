// @vitest-environment jsdom
/** Aufgaben und Jahreswechsel in der Oberflaeche: schnell anlegen, abhaken, Rueckgaengig, aendern, loeschen, Checkliste; Regeln zur Faelligkeit. */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const actions = vi.hoisted(() => ({ saveTaskAction: vi.fn(), completeTaskAction: vi.fn(), reopenTaskAction: vi.fn(), deleteTaskAction: vi.fn() }));
vi.mock("@/app/actions/task", () => actions);
const yearEnd = vi.hoisted(() => ({ setYearEndCheckAction: vi.fn() }));
vi.mock("@/app/actions/year-end", () => yearEnd);
vi.mock("@/components/ui/customer-lookup", () => ({ searchCustomers: vi.fn(), loadCustomerById: vi.fn(), loadActiveCustomersByIds: vi.fn() }));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import { DoneTasks } from "@/components/task/DoneTasks";
import { TaskForm } from "@/components/task/TaskForm";
import { TaskGroups } from "@/components/task/TaskGroups";
import { TasksCard } from "@/components/task/TasksCard";
import { YearEndList } from "@/components/year-end/YearEndList";
import { dueLabel, nextDue, taskDue } from "@/domain/task/due";
import type { TaskRow } from "@/domain/task/tasks";

const TODAY = "2027-03-10";
const task = (over: Partial<TaskRow> = {}): TaskRow => ({
  id: "t1", title: "Heizung warten", note: null, dueOn: "2027-03-01", repeat: null, doneAt: null, doneBy: null, link: { type: "CUSTOMER", id: "k1", label: "Muster GmbH", href: "/kunden/k1" }, project: null,
  createdAt: new Date(0), updatedAt: new Date(0), ...over,
});

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  Element.prototype.scrollIntoView ??= () => undefined;
});
beforeEach(() => {
  for (const fn of [...Object.values(actions), ...Object.values(yearEnd), ...Object.values(router)]) fn.mockReset();
  for (const fn of [...Object.values(actions), ...Object.values(yearEnd)]) fn.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

describe("Fälligkeit", () => {
  it("Gruppen, Beschriftung und nächster Termin", () => {
    expect([taskDue("2027-03-09", TODAY), taskDue(TODAY, TODAY), taskDue("2027-03-11", TODAY), taskDue(null, TODAY)]).toEqual(["OVERDUE", "TODAY", "LATER", "NONE"]);
    expect([dueLabel(TODAY, TODAY), dueLabel("2027-03-11", TODAY), dueLabel("2027-03-12", TODAY)]).toEqual(["Heute", "Morgen", "12.03.2027"]);
    expect(nextDue("2027-02-28", "MONTHLY", 30)).toBe("2027-03-30");
    expect(nextDue("2027-02-28", "MONTHLY", null)).toBe("2027-03-31");
    expect(nextDue("2027-11-30", "QUARTERLY", 30)).toBe("2028-02-29");
    expect(nextDue("2028-02-29", "YEARLY", 29)).toBe("2029-02-28");
  });
});

describe("TaskForm", () => {
  it("Titel und Datum genügen; danach ist das Feld wieder leer", async () => {
    render(<TaskForm />);
    fireEvent.change(screen.getByLabelText("Was ist zu tun?"), { target: { value: "Müll rausbringen" } });
    fireEvent.change(screen.getByLabelText("Bis wann? (freiwillig)"), { target: { value: "2027-03-12" } });
    fireEvent.click(screen.getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Was ist zu tun?").value).toBe(""));
    expect(actions.saveTaskAction).toHaveBeenCalledWith({ title: "Müll rausbringen", dueOn: "2027-03-12", note: null, repeat: null }, undefined);
    expect(router.refresh).toHaveBeenCalled();
  });
  it("Fehler bleibt stehen, die Eingabe auch; Wiederholung verlangt ein Datum", async () => {
    actions.saveTaskAction.mockResolvedValue({ ok: false, error: "Geht nicht." });
    render(<TaskForm />);
    fireEvent.change(screen.getByLabelText("Was ist zu tun?"), { target: { value: "A" } });
    fireEvent.click(screen.getByRole("button", { name: "Notiz, Wiederholung" }));
    fireEvent.change(screen.getByLabelText("Wiederholen"), { target: { value: "MONTHLY" } });
    expect(screen.getByLabelText<HTMLInputElement>("Bis wann?").required).toBe(true);
    fireEvent.submit(screen.getByRole("form", { name: "Aufgabe anlegen" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Geht nicht.");
    expect(screen.getByLabelText<HTMLInputElement>("Was ist zu tun?").value).toBe("A");
  });
});

describe("TaskGroups", () => {
  it("abhaken mit einem Klick, dann Rückgängig", async () => {
    actions.completeTaskAction.mockResolvedValue({ ok: true, message: "Erledigt." });
    actions.reopenTaskAction.mockResolvedValue({ ok: true, message: "Die Aufgabe ist wieder offen." });
    render(<TaskGroups groups={[{ key: "OVERDUE", title: "Überfällig", tasks: [task()] }, { key: "TODAY", title: "Heute", tasks: [] }]} today={TODAY} />);
    expect(screen.queryByText("Heute")).toBeNull();
    expect(screen.getByRole("link", { name: "Muster GmbH" }).getAttribute("href")).toBe("/kunden/k1");
    fireEvent.click(screen.getByRole("checkbox", { name: "„Heizung warten“ erledigt" }));
    expect((await screen.findByRole("status")).textContent).toContain("„Heizung warten“: Erledigt.");
    expect(actions.completeTaskAction).toHaveBeenCalledWith("t1");
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Rückgängig" }).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Rückgängig" })).toBeNull());
    expect(actions.reopenTaskAction).toHaveBeenCalledWith("t1");
  });
  it("ändern im Eintrag, löschen erst nach Rückfrage", async () => {
    render(<TaskGroups groups={[{ key: "OPEN", tasks: [task({ repeat: "YEARLY", note: "Anrufen" })] }]} today={TODAY} />);
    fireEvent.click(screen.getByRole("button", { name: "Ändern" }));
    fireEvent.change(screen.getByLabelText("Was ist zu tun?"), { target: { value: "Heizung prüfen" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(screen.queryByLabelText("Was ist zu tun?")).toBeNull());
    expect(actions.saveTaskAction).toHaveBeenCalledWith({ title: "Heizung prüfen", dueOn: "2027-03-01", note: "Anrufen", repeat: "YEARLY" }, "t1");
    fireEvent.click(screen.getByRole("button", { name: "Löschen" }));
    expect(actions.deleteTaskAction).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("kommt dann auch nicht wieder");
    fireEvent.click(within(dialog).getByRole("button", { name: "Löschen" }));
    await waitFor(() => expect(actions.deleteTaskAction).toHaveBeenCalledWith("t1"));
  });
});

describe("TasksCard und DoneTasks", () => {
  it("Karte legt mit Verknüpfung an und schließt das Formular", async () => {
    render(<TasksCard link={{ type: "INVOICE", id: "r1" }} tasks={[]} today={TODAY} />);
    fireEvent.click(screen.getByRole("button", { name: "Aufgabe anlegen" }));
    fireEvent.change(screen.getByLabelText("Was ist zu tun?"), { target: { value: "Nachfragen" } });
    fireEvent.click(screen.getByRole("button", { name: "Anlegen" }));
    await waitFor(() => expect(screen.queryByLabelText("Was ist zu tun?")).toBeNull());
    expect(actions.saveTaskAction).toHaveBeenCalledWith({ title: "Nachfragen", dueOn: null, note: null, repeat: null, linkType: "INVOICE", linkId: "r1" }, undefined);
  });
  it("erledigte sind eingeklappt", () => {
    const { container } = render(<DoneTasks limit={50} tasks={[{ id: "t1", title: "Alt", info: "Am 01.03.2027" }]} />);
    expect(container.querySelector("details")?.open).toBe(false);
    fireEvent.click(screen.getByText("Wieder öffnen"));
    expect(actions.reopenTaskAction).toHaveBeenCalledWith("t1");
  });
});

describe("YearEndList", () => {
  const item = { manual: false, count: 0, checkedOn: null };
  it("Knopf je Punkt, abhaken und zurücknehmen", async () => {
    render(
      <YearEndList
        list={{ year: 2026, accounting: true, accountingFrom: null, yearOver: true, done: 2, items: [
          { ...item, key: "DRAFTS", state: "OPEN", count: 2 },
          { ...item, key: "OVERDUE", state: "DONE" },
          { ...item, key: "PRICES", state: "DONE", manual: true, checkedOn: "2027-01-04" },
          { ...item, key: "CASH", state: "LATER", count: 1 },
        ] }}
      />,
    );
    const row = (k: string) => within(screen.getByTestId(`punkt-${k}`));
    expect(row("DRAFTS").getByRole("link").getAttribute("href")).toBe("/rechnungen?status=draft&to=2026-12-31");
    expect(row("OVERDUE").queryByRole("button")).toBeNull();
    expect(row("CASH").queryByRole("button")).toBeNull();
    expect(row("PRICES").getByText("Von dir abgehakt am 04.01.2027.")).toBeTruthy();
    fireEvent.click(row("DRAFTS").getByRole("button", { name: "Entwürfe fertig machen: abhaken" }));
    await waitFor(() => expect(yearEnd.setYearEndCheckAction).toHaveBeenCalledWith(2026, "DRAFTS", true));
    await waitFor(() => expect(row("PRICES").getByRole<HTMLButtonElement>("button", { name: "Rückgängig" }).disabled).toBe(false));
    fireEvent.click(row("PRICES").getByRole("button", { name: "Rückgängig" }));
    await waitFor(() => expect(yearEnd.setYearEndCheckAction).toHaveBeenLastCalledWith(2026, "PRICES", false));
  });
});
