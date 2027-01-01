/**
 * SSRF-Schutz fuer Webhook-Ziel-URLs (Phase 10, Task 5, task-5-facts.md "SSRF"): nur
 * https, Hostname wird per DNS aufgeloest (dns.lookup, ALLE Adressen — IPv4 und IPv6),
 * private/link-local/loopback-Netze sind verboten. Wird sowohl bei Anlage/Aenderung
 * eines Endpunkts (400, src/domain/webhook/endpoints.ts) als auch VOR jeder Zustellung
 * aufgerufen (Skip statt Fehler, src/domain/webhook/deliver.ts) — ein zum Anlagezeitpunkt
 * oeffentlicher Host koennte inzwischen (neuer DNS-Eintrag) auf ein privates Netz zeigen.
 *
 * Praezisierung (Fix-Welle, Should-fix 8 — korrigiert eine zuvor ungenaue Aussage): diese
 * erneute Pruefung vor jeder Zustellung ist eine Re-Validierung des AKTUELLEN DNS-
 * EINTRAGS, KEIN Schutz vor DNS-Rebinding WAEHREND der eigentlichen Verbindung. Sie loest
 * den Hostnamen HIER auf und prueft diese Adressen; der anschliessende `fetch()`-Aufruf in
 * deliver.ts loest denselben Hostnamen ERNEUT, unabhaengig auf. Bei sehr kurzem DNS-TTL
 * koennte ein Angreifer dieser Pruefung eine oeffentliche und dem `fetch()`-Aufruf eine
 * private Adresse liefern (klassisches TOCTOU). Eine vollstaendige Absicherung muesste die
 * hier validierte Adresse an die Verbindung "pinnen" (eigener `lookup`/Agent) — mit der
 * eingebauten `fetch`-API ist das nicht ohne Weiteres moeglich (Backlog, siehe
 * docs/WEBHOOKS.md "SSRF-Regeln"). `redirect: "manual"` in deliver.ts (Fix-Welle,
 * Blocking 2) schuetzt zusaetzlich gegen den naheliegendsten Angriffsweg (Redirect auf ein
 * privates Ziel), ohne dieses TOCTOU-Fenster zu schliessen.
 */
import dns from "node:dns/promises";
import { isBlockedAddress } from "@/lib/net/address-guard";

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

/**
 * Wirft `SsrfBlockedError`, wenn `urlStr` kein https ist, keine gueltige URL ist, oder
 * mindestens eine aufgeloeste Adresse in einem verbotenen Netz liegt. `lookupImpl` ist
 * fuer Tests injizierbar (kein echter DNS-Zugriff auf Literale wie "10.0.0.1" noetig,
 * aber Injektion erlaubt deterministische Tests fuer echte Hostnamen).
 */
export async function assertPublicHttpsUrl(
  urlStr: string,
  opts: { lookupImpl?: typeof dns.lookup } = {},
): Promise<void> {
  let url: URL;
  try {
    url = new URL(urlStr);
  } catch {
    throw new SsrfBlockedError("Ungültige URL.");
  }
  if (url.protocol !== "https:") {
    throw new SsrfBlockedError("Nur https:// ist als Webhook-Ziel erlaubt.");
  }

  const lookup = opts.lookupImpl ?? dns.lookup;
  let addresses: { address: string; family: number }[];
  try {
    addresses = await lookup(url.hostname, { all: true });
  } catch {
    throw new SsrfBlockedError(`Hostname "${url.hostname}" konnte nicht aufgelöst werden.`);
  }

  for (const a of addresses) {
    if (isBlockedAddress(a.address)) throw new SsrfBlockedError(`Ziel-IP ${a.address} liegt in einem privaten/lokalen Netz — nicht erlaubt.`);
  }
}
