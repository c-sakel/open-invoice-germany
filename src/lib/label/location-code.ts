/**
 * Vorschlag fuer den Code eines Lagerorts aus seinem Namen: "Regal A, Fach 3" -> "RAF-3", "Werkstatt" -> "WERKSTATT". Rein, laeuft auch im Browser.
 */
export function suggestLocationCode(name: string): string {
  const plain = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss").toUpperCase();
  const words = plain.split(/[^A-Z0-9]+/).filter(Boolean);
  if (words.length === 1) return words[0].slice(0, 10);
  let out = "";
  for (const word of words) {
    if (/^\d/.test(word)) out += (out ? "-" : "") + word;
    else out += word.length <= 2 ? word : word[0];
  }
  return out.slice(0, 20);
}

/** Namen und Codes einer Reihe: Nummern im Code gleich lang, damit sie richtig sortieren. */
export function locationSeries(v: { name: string; codePrefix: string; from: number; to: number }): { name: string; code: string }[] {
  const width = Math.max(2, String(v.to).length);
  const prefix = (v.codePrefix.trim() || suggestLocationCode(v.name)).toUpperCase().replace(/-+$/, "");
  const out = [];
  for (let n = v.from; n <= v.to; n++) out.push({ name: `${v.name} ${n}`, code: `${prefix ? `${prefix}-` : ""}${String(n).padStart(width, "0")}` });
  return out;
}
