// src/components/shell/UpdateBadge.tsx
import type { UpdateNotice } from "@/domain/system/update-check";

/** Hinweis auf eine neuere Version neben der Versionsnummer; in der schmalen Leiste nur ein Punkt mit Text fuer Screenreader. */
export function UpdateBadge({ notice, collapsed }: { notice: UpdateNotice; collapsed: boolean }) {
  const short = notice.kind === "release" ? `Neu: ${notice.version}` : "Neuerer Stand verfügbar";
  const long = notice.kind === "release" ? `Neue Version ${notice.version} verfügbar` : short;
  return (
    <a
      href={notice.url}
      target="_blank"
      rel="noopener noreferrer"
      title={long}
      className={
        collapsed
          ? "grid h-6 w-6 place-items-center rounded-md hover:bg-well focus-visible:outline focus-visible:outline-2 focus-visible:outline-pen"
          : "rounded-full bg-pen-wash px-2 py-0.5 font-medium text-pen hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-pen"
      }
    >
      {collapsed ? (
        <>
          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-pen-fill" />
          <span className="sr-only">{long}</span>
        </>
      ) : (
        short
      )}
    </a>
  );
}
