import Link from "next/link";

export function NeedOrgNotice() {
  return (
    <div className="rounded-lg bg-seal-tint/12 p-6 text-sm text-seal">
      Bitte zuerst dein{" "}
      <Link href="/einstellungen" className="font-medium underline">
        Unternehmen einrichten
      </Link>
      , bevor du Kunden oder Rechnungen anlegst.
    </div>
  );
}
