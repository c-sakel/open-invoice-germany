"use client";

/** Kostenstellen anlegen, aendern, archivieren; loeschen geht nur unbenutzt. */
import { useRef, useState, type FormEvent } from "react";
import { archiveCostCenterAction, deleteCostCenterAction, saveCostCenterAction } from "@/app/actions/cost-centers";
import { inputCls } from "@/components/forms/fields";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { ConfirmDialog, type ConfirmDialogHandle } from "@/components/ui/ConfirmDialog";
import { DataTable, nameCellCls, type DataColumn } from "@/components/ui/DataTable";
import { useAction } from "@/components/ui/use-action";
import type { CostCenterRow } from "@/domain/cost-center/manage";
import { COST_CENTER_NAME_MAX, COST_CENTER_NUMBER_MAX } from "@/schemas/cost-center";

const EMPTY = { number: "", name: "" };

export function CostCenterManager({ rows }: { rows: CostCenterRow[] }) {
  const { run, pending, note, setNote } = useAction();
  const [editing, setEditing] = useState<CostCenterRow | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [doomed, setDoomed] = useState<CostCenterRow | null>(null);
  const dialog = useRef<ConfirmDialogHandle>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  function edit(row: CostCenterRow | null) {
    setEditing(row);
    setForm(row ? { number: row.number ?? "", name: row.name } : EMPTY);
    setNote(null);
    if (row) nameRef.current?.focus();
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    run(
      () => saveCostCenterAction(editing?.id ?? null, form),
      (r) => {
        if (!r.ok) return;
        setEditing(null);
        setForm(EMPTY);
      },
    );
  }

  const columns: DataColumn<CostCenterRow>[] = [
    { key: "number", header: "Nummer", mobile: "meta", cell: (r) => <span className="tabular text-ink-soft">{r.number ?? "–"}</span>, mobileCell: (r) => (r.number ? `Nummer ${r.number}` : null) },
    {
      key: "name", header: "Name", mobile: "title",
      cell: (r) => (
        <span className={nameCellCls}>
          <span className="font-medium text-ink">{r.name}</span>
          {r.archived ? <span className="ml-2 text-xs text-ink-muted">archiviert</span> : null}
        </span>
      ),
    },
    { key: "uses", header: "Belege", align: "right", mobile: "meta", cell: (r) => <span className="tabular">{r.useCount}</span>, mobileCell: (r) => (r.useCount === 1 ? "1 Beleg" : `${r.useCount} Belege`) },
    {
      key: "actions", header: "Aktionen", align: "right", mobile: "meta",
      cell: (r) => (
        <span className="flex flex-wrap justify-end gap-1">
          <Button variant="quiet" size="sm" disabled={pending} onClick={() => edit(r)} aria-label={`${r.name} bearbeiten`}>
            Bearbeiten
          </Button>
          {r.useCount > 0 || r.archived ? (
            <Button variant="quiet" size="sm" disabled={pending} onClick={() => run(() => archiveCostCenterAction(r.id, !r.archived))} aria-label={r.archived ? `${r.name} wieder benutzen` : `${r.name} archivieren`}>
              {r.archived ? "Wieder benutzen" : "Archivieren"}
            </Button>
          ) : null}
          {r.useCount === 0 ? (
            <Button
              variant="danger-quiet" size="sm" disabled={pending} aria-label={`${r.name} löschen`}
              onClick={() => {
                setDoomed(r);
                dialog.current?.open();
              }}
            >
              Löschen
            </Button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <ActionNote note={note} />
      <Card title={editing ? `${editing.name} bearbeiten` : "Neue Kostenstelle"}>
        <form onSubmit={submit} className="grid items-end gap-3 text-sm sm:grid-cols-[10rem_minmax(0,1fr)_auto]">
          <label className="flex min-w-0 flex-col gap-1">
            <span className="font-medium text-ink-soft">Nummer (optional)</span>
            <input className={`${inputCls} w-full`} value={form.number} maxLength={COST_CENTER_NUMBER_MAX} placeholder="100" onChange={(e) => setForm({ ...form, number: e.target.value })} />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="font-medium text-ink-soft">Name</span>
            <input ref={nameRef} className={`${inputCls} w-full`} value={form.name} required maxLength={COST_CENTER_NAME_MAX} placeholder="Werkstatt" onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <span className="flex gap-2">
            <Button variant="primary" type="submit" disabled={pending || form.name.trim() === ""}>
              {editing ? "Speichern" : "Anlegen"}
            </Button>
            {editing ? (
              <Button variant="quiet" disabled={pending} onClick={() => edit(null)}>
                Abbrechen
              </Button>
            ) : null}
          </span>
        </form>
      </Card>
      <Card title="Deine Kostenstellen">
        <DataTable rows={rows} columns={columns} rowKey={(r) => r.id} caption="Kostenstellen" empty={{ text: "Noch keine Kostenstelle. Solange das so ist, siehst du das Feld nirgends." }} />
      </Card>
      <ConfirmDialog
        ref={dialog}
        title="Kostenstelle löschen"
        message={<>{doomed?.name} wird gelöscht. Sie ist an keinem Beleg eingetragen.</>}
        confirmLabel="Löschen"
        tone="danger"
        busy={pending}
        onConfirm={() => {
          const row = doomed;
          dialog.current?.close();
          if (row) run(() => deleteCostCenterAction(row.id), (r) => (r.ok && editing?.id === row.id ? edit(null) : undefined));
        }}
      />
    </div>
  );
}
