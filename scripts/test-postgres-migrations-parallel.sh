#!/usr/bin/env bash
# Fuehrt die Faelle aus test-postgres-migrations.sh auf mehrere Prozesse verteilt aus, jeder mit eigenem Container.
# Aufruf: ./scripts/test-postgres-migrations-parallel.sh [i/n]   (i/n = nur jeder n-te Block, fuer die CI-Matrix)
# MIGTEST_JOBS = Prozesse je Aufruf (Standard: Kerne). Ein Block beginnt bei jedem Fall, der die Datenbank leert.
set -euo pipefail
cd "$(dirname "$0")/.."

SRC=scripts/test-postgres-migrations.sh
PART=${1:-1/1}
[[ "$PART" =~ ^([0-9]+)/([0-9]+)$ ]] && I=${BASH_REMATCH[1]} N=${BASH_REMATCH[2]} || { echo "Teil ungueltig: $PART (erwartet i/n)" >&2; exit 2; }
[ "$I" -ge 1 ] && [ "$I" -le "$N" ] || { echo "Teil ungueltig: $PART" >&2; exit 2; }
JOBS=${MIGTEST_JOBS:-$(getconf _NPROCESSORS_ONLN)}
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# Kopf (Hilfsfunktionen, Containerstart) in jede Teildatei, Bloecke reihum auf alle Prozesse aller Teile.
awk -v tmp="$TMP" -v first="$(((I - 1) * JOBS))" -v jobs="$JOBS" -v slots="$((N * JOBS))" '
  function emit(   s, j) {
    if (cases == 0) { for (j = 0; j < jobs; j++) printf "%s", text > (tmp "/" j ".sh"); return }
    if (cases == 1 || text ~ /DROP SCHEMA public CASCADE/) block++
    s = (block - 1) % slots - first
    if (s >= 0 && s < jobs) { printf "%s", text > (tmp "/" s ".sh"); used[s] = 1 }
  }
  /^echo "==> Fall / { emit(); cases++; text = "" }
  { text = text $0 "\n" }
  END { emit(); for (j = 0; j < jobs; j++) if (!(j in used)) print j > (tmp "/leer") }
' "$SRC"
if [ -f "$TMP/leer" ]; then while read -r j; do rm "$TMP/$j.sh"; done < "$TMP/leer"; fi

pids=()
for f in "$TMP"/*.sh; do
  j=$(basename "$f" .sh)
  # Port unterhalb von 32768: darueber vergibt Linux selbst Ports fuer ausgehende Verbindungen (sonst zufaellig belegt).
  MIGTEST_ROOT=$PWD MIGTEST_CONTAINER="oig-migtest-$j" MIGTEST_PORT=$((25440 + j)) bash "$f" > "$TMP/$j.log" 2>&1 &
  pids+=("$j:$!")
done

rc=0
for p in "${pids[@]}"; do
  j=${p%%:*}
  ok=true
  wait "${p#*:}" || ok=false
  cat "$TMP/$j.log"
  # Jeder zugeteilte Fall muss gelaufen sein.
  [ "$(grep -c '^==> Fall ' "$TMP/$j.log" || true)" = "$(grep -c '^echo "==> Fall ' "$TMP/$j.sh")" ] || ok=false
  $ok || { echo "FEHLGESCHLAGEN: Prozess $j" >&2; rc=1; }
done
[ "$rc" = 0 ] && echo "TEIL $PART BESTANDEN"
exit "$rc"
