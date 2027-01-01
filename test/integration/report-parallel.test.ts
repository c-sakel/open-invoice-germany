/** Viele Auswertungen zugleich (mehrere Benutzer oder die Startseite der Auswertungen): keine laeuft in die Zeitgrenze der Datenbank. */
import { describe, expect, it } from "vitest";
import { dbInternal } from "@/lib/db";
import { readTransaction } from "@/lib/db-read";

describe("Lese-Transaktionen", () => {
  it("vierundzwanzig zugleich gelingen zügig", async () => {
    const start = Date.now();
    const res = await Promise.all(
      Array.from({ length: 24 }, (_, i) =>
        readTransaction(async (tx) => {
          for (let n = 0; n < 5; n += 1) await tx.organization.count();
          return i;
        }),
      ),
    );
    expect(res).toEqual(Array.from({ length: 24 }, (_, i) => i));
    expect(Date.now() - start).toBeLessThan(4_000);
  });
  it("ein Fehler hält die nächsten nicht auf", async () => {
    await expect(readTransaction(async () => { throw new Error("kaputt"); })).rejects.toThrow("kaputt");
    expect(await readTransaction((tx) => tx.organization.count())).toBe(await dbInternal.organization.count());
  });
});
