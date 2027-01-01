/**
 * Stellbare Uhr fuer die Vorfuehrdaten: `new Date()` und `Date.now()` liefern den Tag, an dem der Vorgang stattgefunden haette.
 * Muss vor allen anderen Modulen geladen werden. Nur fuer scripts/demo.
 */
const RealDate = globalThis.Date;
let offsetMs = 0;

class DemoDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(RealDate.now() + offsetMs);
    else super(...(args as [number]));
  }
  static override now(): number {
    return RealDate.now() + offsetMs;
  }
}

globalThis.Date = DemoDate as DateConstructor;

export function setClock(at: Date): void {
  offsetMs = at.getTime() - RealDate.now();
}
