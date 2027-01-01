/** Dieselbe Verfahrensdokumentation als einfache HTML-Datei: laesst sich in Word oder LibreOffice oeffnen und dort anpassen. */
import { OPEN_TEXT, type DocBlock, type ProcedureDoc } from "./doc-types";

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const text = (s: string): string => {
  const t = esc(s).replace(/\n/g, "<br>");
  return s.includes(OPEN_TEXT) ? `<strong style="color:#9a3412">${t}</strong>` : t;
};

function block(b: DocBlock): string {
  if (b.t === "p" || b.t === "note") return `<p>${text(b.text)}</p>`;
  if (b.t === "list") return `<ul>${b.items.map((i) => `<li>${text(i)}</li>`).join("")}</ul>`;
  const rows = b.t === "kv" ? b.rows.map(([k, v]) => `<tr><th align="left">${esc(k)}</th><td>${text(v)}</td></tr>`) : b.rows.map((r) => `<tr>${r.map((c) => `<td>${text(c)}</td>`).join("")}</tr>`);
  const head = b.t === "table" ? `<tr>${b.columns.map((c) => `<th align="left">${esc(c.header)}</th>`).join("")}</tr>` : "";
  return `<table border="1" cellspacing="0" cellpadding="5">${head}${rows.join("")}</table>`;
}

export function renderProcedureHtml(doc: ProcedureDoc): string {
  const chapters = doc.chapters.map((c) => `<h1>${esc(`${c.no ? `${c.no} ` : ""}${c.title}`)}</h1>${c.sections.map((s) => (s.title ? `<h2>${esc(`${s.no ? `${s.no} ` : ""}${s.title}`)}</h2>` : "") + s.blocks.map(block).join("")).join("")}`);
  return `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><title>${esc(`${doc.title}, ${doc.company}`)}</title>
<style>body{font-family:Arial,sans-serif;font-size:11pt;max-width:900px;margin:2em auto;padding:0 1em}h1{font-size:18pt;margin-top:1.6em}h2{font-size:13pt}table{border-collapse:collapse;width:100%;font-size:10pt}td,th{vertical-align:top}</style>
</head><body><p style="font-size:24pt"><strong>${esc(doc.title)}</strong></p><p>${esc(doc.company)}<br>${esc(doc.address)}<br>${esc(doc.versionLabel)}</p>
${chapters.join("\n")}
</body></html>
`;
}
