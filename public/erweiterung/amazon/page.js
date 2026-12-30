// Funktionen, die im geöffneten Amazon-Tab laufen. Jede ist in sich geschlossen, weil Chrome nur ihren Quelltext überträgt.

/** Liest die Bestellungen, die auf der Seite gerade zu sehen sind. */
export function readOrders() {
  const ID = /\b(?:\d{3}|[A-Z]\d{2})-\d{7}-\d{7}\b/;
  // Deutsche und englische Kontosprache.
  const MONTHS = ["januar|january", "februar|february", "märz|march", "april", "mai|may", "juni|june", "juli|july", "august", "september", "oktober|october", "november", "dezember|december"];
  const clean = (s) => (s ?? "").replace(/\s+/g, " ").trim();
  const idOf = (el) => {
    const text = ID.exec(el.textContent ?? "");
    if (text) return text[0];
    for (const a of el.querySelectorAll("a[href*='orderI' i]")) {
      const m = ID.exec(a.getAttribute("href") ?? "");
      if (m) return m[0];
    }
    return null;
  };
  const orders = new Map();
  for (const card of document.querySelectorAll(".order-card, .js-order-card")) {
    const id = idOf(card);
    if (id === null || orders.has(id)) continue;
    const text = clean(card.textContent);
    const d = /(\d{1,2})\.?\s+([A-Za-zä]+)\s+(\d{4})/.exec(text);
    const month = d ? MONTHS.findIndex((m) => m.split("|").includes(d[2].toLowerCase())) + 1 : 0;
    const total = /(\d{1,3}(?:\.\d{3})*,\d{2}|\d{1,3}(?:,\d{3})*\.\d{2})(?!\d)/.exec(text);
    const titles = [...card.querySelectorAll("a[href*='/dp/'], a[href*='/gp/product/']")].map((a) => clean(a.textContent)).filter((t) => t.length > 3);
    orders.set(id, {
      id,
      date: month > 0 ? `${d[3]}-${String(month).padStart(2, "0")}-${d[1].padStart(2, "0")}` : null,
      total: total ? `${total[1]} €` : null,
      title: [...new Set(titles)].slice(0, 3).join(", ").slice(0, 200) || null,
    });
  }
  return { host: location.host, signIn: location.pathname.includes("/ap/"), orders: [...orders.values()] };
}

/** Rechnungen und Gutschriften einer Bestellung. Bestellübersicht und „Rechnung anfordern“ sind keine Rechnungen. */
export async function readInvoices(orderId) {
  const res = await fetch(`/your-orders/invoice/popover?orderId=${encodeURIComponent(orderId)}`, { credentials: "same-origin" });
  if (new URL(res.url).pathname.includes("/ap/")) return { error: "SIGN_IN" };
  if (!res.ok) return { error: "BLOCKED" };
  const doc = new DOMParser().parseFromString(await res.text(), "text/html");
  if (doc.querySelector("form[action*='validateCaptcha']")) return { error: "BLOCKED" };
  const seen = new Map();
  const invoices = [];
  for (const a of doc.querySelectorAll("a[href*='/documents/download/']")) {
    const url = new URL(a.getAttribute("href"), location.origin);
    if (url.origin !== location.origin) continue;
    const label = (a.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80) || "Rechnung";
    const count = (seen.get(label) ?? 0) + 1;
    seen.set(label, count);
    invoices.push({ url: url.href, label: count > 1 ? `${label} (${count})` : label, credit: /gutschrift|storno|credit/i.test(label) });
  }
  return { invoices };
}

/** Lädt eine Datei im Tab und gibt sie als Base64 zurück; alles außer PDF ist ein Fehler. */
export async function readPdf(url) {
  try {
    const res = await fetch(url, { credentials: "same-origin" });
    if (new URL(res.url).pathname.includes("/ap/")) return { error: "SIGN_IN" };
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!res.ok || String.fromCharCode(...bytes.subarray(0, 5)) !== "%PDF-") return { error: "NOT_A_PDF" };
    if (bytes.length > 15 * 1024 * 1024) return { error: "TOO_LARGE" };
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { base64: btoa(text) };
  } catch {
    return { error: "NOT_A_PDF" };
  }
}

/** Teil der Belegkennung, z. B. „Rechnung 1“ → „rechnung-1“. */
export function slug(label) {
  const s = label.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return s || "rechnung";
}
