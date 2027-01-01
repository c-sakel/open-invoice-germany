import { formatBytes, isDiskLow } from "@/domain/system/disk";
import { loadDisks } from "@/domain/system/storage-status";
import { plural } from "../dates";
import type { ControlDef } from "../types";

export const disk: ControlDef = {
  key: "DISK",
  group: "DATEN",
  title: "Es ist genug Platz für neue Belege",
  why: "Ist der Speicher voll, kann das Programm keine Belege mehr ablegen und keine Sicherung schreiben.",
  rz: "GoBD Rz. 103 bis 106",
  href: "#sicherung",
  action: "Ansehen",
  ownAlarm: true,
  run: async () => {
    const disks = await loadDisks("low");
    if (disks.length === 0) return { state: "UNKNOWN", count: 0, text: "Der freie Platz lässt sich hier nicht feststellen." };
    const low = disks.filter((d) => isDiskLow(d));
    const least = Math.min(...disks.map((d) => d.freeBytes));
    if (low.length === 0) return { state: "OK", count: 0, text: `Noch ${formatBytes(least)} frei.` };
    return { state: "ACTION", count: low.length, text: `${plural(low.length, "Datenträger ist", "Datenträger sind")} fast voll, noch ${formatBytes(least)} frei.` };
  },
};
