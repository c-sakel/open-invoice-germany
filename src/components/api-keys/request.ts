import type { ConfirmMeans } from "@/domain/auth/confirm-error";

/** Aufruf einer eigenen Route fuer `useAction`: Ergebnis mit `ok`, Fehlertext der Route in `error`. */
export type Reply<T> = { ok: true; error?: undefined; data: T; confirm?: undefined } | { ok: false; error: string; data?: undefined; confirm?: ConfirmMeans | undefined };

export async function request<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: unknown): Promise<Reply<T>> {
  const res = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; confirm?: ConfirmMeans };
  return res.ok ? { ok: true, data: json } : { ok: false, error: json.error ?? "Das hat nicht geklappt.", confirm: json.confirm };
}
