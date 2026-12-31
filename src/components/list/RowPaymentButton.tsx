"use client";

import { useState } from "react";
import { PaymentForm } from "@/components/PaymentForm";
import { RowPaymentDialog } from "./RowPaymentDialog";

export interface RowPayment {
  openCents: number;
  currency?: string;
  methods: { code: string; name: string }[];
  defaultMethod: string;
}

/** Knopf "Zahlung erfassen" mit Dialog; das Formular entsteht erst beim ersten Oeffnen. */
export function RowPaymentButton({ invoiceId, payment, label, className }: { invoiceId: string; payment: RowPayment; label: string; className: string }) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setLoaded(true);
          setOpen(true);
        }}
        className={className}
      >
        {label}
      </button>
      {loaded && (
        <RowPaymentDialog open={open} onClose={() => setOpen(false)} title="Zahlung erfassen">
          <PaymentForm invoiceId={invoiceId} openCents={payment.openCents} currency={payment.currency} methods={payment.methods} defaultMethod={payment.defaultMethod} />
        </RowPaymentDialog>
      )}
    </>
  );
}
