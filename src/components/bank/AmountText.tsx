import { Fragment } from "react";

const AMOUNT = /((?:[−-]\s?)?\d[\d.]*,\d{2}\s?(?:€|[A-Z]{3}\b))/;

/** Text, in dem Geldbetraege die Klasse `tabular` tragen (daran haengt „Beträge verbergen“). */
export function AmountText({ text }: { text: string }) {
  return text.split(AMOUNT).map((part, i) => (i % 2 === 1 ? <span key={i} className="tabular">{part}</span> : <Fragment key={i}>{part}</Fragment>));
}
