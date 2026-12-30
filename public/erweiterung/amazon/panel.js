import { readInvoices, readOrders, readPdf, slug } from "./page.js";

const PATH = "/api/public/plugin/amazon-browser/beleg";
// Abstand zwischen zwei Abrufen bei Amazon.
const PAUSE_MS = 2500;
const TEXTS = {
  SIGN_IN: "Amazon verlangt eine Anmeldung. Bitte im Amazon-Tab anmelden und die Liste neu lesen.",
  BLOCKED: "Amazon hat die Anfrage nicht beantwortet. Bitte den Amazon-Tab ansehen und später erneut versuchen.",
  NOT_A_PDF: "Amazon hat keine PDF-Datei geliefert.",
  TOO_LARGE: "Die Datei ist zu groß.",
  UNAUTHORIZED: "Der Schlüssel ist ungültig. Bitte in OpenInvoice einen neuen erzeugen.",
  DISABLED: "Das Plugin ist in OpenInvoice ausgeschaltet.",
  RATE_LIMITED: "Zu viele Anfragen. Bitte in einer Minute erneut versuchen.",
  BUSY: "OpenInvoice ist gerade ausgelastet. Bitte gleich erneut versuchen.",
  FILE_REJECTED: "OpenInvoice hat die Datei nicht angenommen.",
  NETWORK: "OpenInvoice ist nicht erreichbar.",
};
// Diese Fehler betreffen alle Bestellungen: die Übertragung endet.
const STOP = new Set(["SIGN_IN", "BLOCKED", "UNAUTHORIZED", "DISABLED", "RATE_LIMITED", "BUSY", "NETWORK"]);

const $ = (id) => document.getElementById(id);
const tabId = Number(new URLSearchParams(location.search).get("tab"));
let orders = [];
let done = {};
let running = false;
const pause = () => new Promise((r) => setTimeout(r, PAUSE_MS));

class Failure extends Error {}
const textOf = (code) => TEXTS[code] ?? "Die Übertragung ist fehlgeschlagen.";

function say(text, error = false) {
  $("message").textContent = text;
  $("message").className = error ? "error" : "";
}

async function inTab(func, ...args) {
  let results;
  try {
    results = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  } catch {
    throw new Failure("NO_TAB");
  }
  const value = results[0]?.result;
  if (!value) throw new Failure("BLOCKED");
  if (value.error) throw new Failure(value.error);
  return value;
}

async function call(method, body) {
  const { origin, key } = await chrome.storage.local.get(["origin", "key"]);
  let res;
  try {
    res = await fetch(`${origin}${PATH}`, { method, credentials: "omit", redirect: "error", headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  } catch {
    throw new Failure("NETWORK");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Failure(typeof data.error === "string" ? data.error : "NETWORK");
  return data;
}

const boxes = () => [...document.querySelectorAll("#orders input:checked")];
function updateSend() {
  const n = boxes().length;
  $("send").disabled = running || n === 0;
  $("send").textContent = n === 0 ? "Übertragen" : n === 1 ? "1 Bestellung übertragen" : `${n} Bestellungen übertragen`;
}

function show(id, text, kind = "") {
  const el = document.querySelector(`li[data-id="${id}"] .result`);
  if (el) {
    el.textContent = text;
    el.className = `result ${kind}`;
  }
}

function render() {
  const list = $("orders");
  list.replaceChildren();
  for (const o of orders) {
    const li = document.createElement("li");
    li.dataset.id = o.id;
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.value = o.id;
    box.addEventListener("change", updateSend);
    const span = (cls, text) => {
      const s = document.createElement("span");
      s.className = cls;
      s.textContent = text;
      return s;
    };
    label.append(box, span("title", o.title ?? `Bestellung ${o.id}`), span("total", o.total ?? ""), span("meta", [o.date?.split("-").reverse().join("."), o.id].filter(Boolean).join(" · ")), span("result", ""));
    li.append(label);
    list.append(li);
    if (done[o.id]) show(o.id, "Schon übertragen.", "done");
  }
  updateSend();
}

async function reload() {
  say("");
  orders = [];
  try {
    const page = await inTab(readOrders);
    if (page.signIn) throw new Failure("SIGN_IN");
    orders = page.orders;
    if (orders.length === 0) say("Auf dieser Seite sind keine Bestellungen zu sehen. Bitte bei Amazon „Meine Bestellungen“ öffnen und die Liste neu lesen.");
  } catch (e) {
    say(e instanceof Failure && e.message !== "NO_TAB" ? textOf(e.message) : "Bitte zuerst bei amazon.de „Meine Bestellungen“ öffnen und dort auf das Symbol der Erweiterung klicken.", true);
  }
  render();
}

async function transfer(order) {
  const { invoices } = await inTab(readInvoices, order.id);
  if (invoices.length === 0) return { text: "Keine Rechnung hinterlegt. Bitte beim Händler anfordern.", kind: "error" };
  let sent = 0;
  for (const [i, inv] of invoices.entries()) {
    if (i > 0) await pause();
    const { base64 } = await inTab(readPdf, inv.url);
    const r = await call("POST", { externalId: `${order.id}:${slug(inv.label)}`, label: [order.title, inv.label].filter(Boolean).join(", ").slice(0, 200), documentDate: order.date, kind: inv.credit ? "CREDIT_NOTE" : "INVOICE", contentBase64: base64 });
    if (r.status === "RECEIVED") sent += 1;
  }
  done[order.id] = true;
  await chrome.storage.local.set({ done });
  return { text: sent === 0 ? "Schon in OpenInvoice vorhanden." : sent === 1 ? "1 Beleg übertragen." : `${sent} Belege übertragen.`, kind: "done" };
}

async function send() {
  const ids = boxes().map((b) => b.value);
  running = true;
  updateSend();
  say("Übertragung läuft. Dieses Fenster und den Amazon-Tab offen lassen.");
  let stopped = null;
  for (const [i, id] of ids.entries()) {
    if (i > 0) await pause();
    show(id, "Wird übertragen …");
    try {
      const r = await transfer(orders.find((o) => o.id === id));
      show(id, r.text, r.kind);
      document.querySelector(`li[data-id="${id}"] input`).checked = false;
    } catch (e) {
      const code = e instanceof Failure ? e.message : "";
      show(id, code === "NO_TAB" ? "Der Amazon-Tab ist nicht mehr offen." : textOf(code), "error");
      if (STOP.has(code) || code === "NO_TAB") {
        stopped = true;
        break;
      }
    }
  }
  running = false;
  updateSend();
  say(stopped ? "Die Übertragung wurde angehalten." : "Fertig. Die Belege liegen in OpenInvoice unter „Belege“.", stopped === true);
}

$("setup-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  let origin;
  try {
    origin = new URL($("origin").value).origin;
  } catch {
    return say("Die Adresse ist ungültig.", true);
  }
  if (!origin.startsWith("https://")) return say("Die Adresse muss mit https:// beginnen.", true);
  // Muss die erste Aktion nach dem Klick sein, sonst zeigt Chrome die Frage nicht an.
  if (!(await chrome.permissions.request({ origins: [`${origin}/*`] }))) return say("Ohne diese Freigabe kann die Erweiterung nichts übertragen.", true);
  const key = $("key").value.trim();
  await chrome.storage.local.set({ origin, ...(key ? { key } : {}) });
  $("key").value = "";
  try {
    await call("GET");
    $("setup").open = false;
    say("Die Verbindung steht.");
  } catch (e) {
    say(textOf(e.message), true);
  }
});
$("send").addEventListener("click", send);
$("reload").addEventListener("click", reload);

const stored = await chrome.storage.local.get(["origin", "key", "done"]);
done = stored.done ?? {};
$("origin").value = stored.origin ?? "";
if (stored.key) $("key").placeholder = "unverändert lassen";
$("setup").open = !stored.origin || !stored.key;
await reload();
