"use client";

import { markOssReturnAction, reopenOssReturnAction } from "@/app/actions/oss";
import { useMayEdit } from "@/components/auth/RoleProvider";
import { ActionNote } from "@/components/ui/ActionNote";
import { Button } from "@/components/ui/Button";
import { useAction } from "@/components/ui/use-action";

interface Props {
  year: number;
  quarter: number;
  valuesSha256: string;
  submitted: boolean;
  /** Warum die Meldung noch nicht markiert werden kann; null = markierbar. */
  blockText: string | null;
}

/** „Als abgegeben markieren“ und der Rückweg. Gesendet wird nichts. */
export function OssSubmit({ year, quarter, valuesSha256, submitted, blockText }: Props) {
  const { run, pending, note } = useAction();
  const may = useMayEdit();
  return (
    <div className="space-y-2">
      {submitted ? (
        <Button variant="quiet" disabled={pending || !may} onClick={() => run(() => reopenOssReturnAction({ year, quarter }))}>
          Doch nicht abgegeben
        </Button>
      ) : (
        <Button variant="primary" className="min-h-11 w-full sm:w-auto" disabled={pending || !may || blockText !== null} onClick={() => run(() => markOssReturnAction({ year, quarter, valuesSha256 }))}>
          Als abgegeben markieren
        </Button>
      )}
      {!submitted && blockText !== null && <p className="text-sm text-ink-muted">{blockText}</p>}
      <ActionNote note={note} />
    </div>
  );
}
