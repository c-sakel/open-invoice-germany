import { describe, it, expect } from "vitest";
import { diskLowMessage, formatBytes, GB, isDiskLow, minFreeBytes, type DiskState } from "@/domain/system/disk";

const MB = 1024 ** 2;
const disk = (over: Partial<DiskState> = {}): DiskState => ({ volumes: ["archive", "attachments"], freeBytes: 960 * MB, totalBytes: 8 * GB, ownBytes: 12 * MB, ownComplete: true, ...over });

describe("Schwelle fuer knappen Speicherplatz", () => {
  it.each([
    // Datentraeger, Schwelle
    [500 * GB, 5 * GB],
    [100 * GB, 5 * GB],
    [20 * GB, 3 * GB],
    [8 * GB, 1.2 * GB],
    [4 * GB, GB],
    [1 * GB, 0.5 * GB],
  ])("%d Byte gesamt -> warnt unter %d Byte", (total, min) => {
    expect(minFreeBytes(total)).toBeCloseTo(min, -3);
    expect(isDiskLow({ totalBytes: total, freeBytes: min - MB })).toBe(true);
    expect(isDiskLow({ totalBytes: total, freeBytes: min + MB })).toBe(false);
  });

  it("100 GB frei auf einer 1-TB-Platte (10 %) ist kein Engpass, unter 1 GB frei immer", () => {
    expect(isDiskLow({ totalBytes: 1000 * GB, freeBytes: 100 * GB })).toBe(false);
    for (const total of [2, 5, 8, 50, 1000]) expect(isDiskLow({ totalBytes: total * GB, freeBytes: GB - 1 })).toBe(true);
  });

  it("kleiner, fast leerer Datentraeger und unbekannte Groesse melden nichts", () => {
    expect(isDiskLow({ totalBytes: 512 * MB, freeBytes: 400 * MB })).toBe(false);
    expect(isDiskLow({ totalBytes: 0, freeBytes: 0 })).toBe(false);
  });
});

describe("Meldung", () => {
  it("formatiert Groessen", () => {
    expect([0, 1000, 960 * MB, 1000 * MB, 8 * GB, 1.24 * GB].map(formatBytes)).toEqual(["0 MB", "unter 1 MB", "960 MB", "1 GB", "8 GB", "1,2 GB"]);
  });

  it("kleiner Eigenanteil: nennt Platz, Datentraeger, Anteil und den Docker-Rat", () => {
    const m = diskLowMessage(disk());
    expect(m.title).toBe("Speicherplatz knapp: 960 MB von 8 GB frei");
    expect(m.body).toContain("Datenträger mit dem Belegarchiv und den Anhängen");
    expect(m.body).toContain("Belegt oder reserviert sind 7,1 GB, davon 12 MB durch die Dateien dieses Programms.");
    expect(m.body).toContain("docker image prune");
  });

  it("grosser oder unbekannter Eigenanteil: Speicher erweitern statt aufraeumen", () => {
    expect(diskLowMessage(disk({ ownBytes: 6 * GB })).body).toContain("Bitte den Speicher erweitern");
    expect(diskLowMessage(disk({ ownBytes: 6 * GB })).body).not.toContain("docker");
    const unknown = diskLowMessage(disk({ ownBytes: null, volumes: ["archive"] })).body;
    expect(unknown).toBe("Betroffen ist der Datenträger mit dem Belegarchiv. Bitte den Speicher erweitern, bevor Dokumente nicht mehr abgelegt werden können.");
    expect(diskLowMessage(disk({ ownComplete: false })).body).toContain("davon mindestens 12 MB");
  });
});
