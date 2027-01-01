import { FeatureList } from "@/components/FeatureList";
import { PageContainer } from "@/components/PageContainer";
import { PageHeader } from "@/components/PageHeader";

/** Nachschlagewerk von A bis Z: was die Software kann und wo es steckt. */
export default function FunktionenPage() {
  return (
    <PageContainer width="wide">
      <PageHeader title="Alle Funktionen" subtitle="Von A bis Z. Such nach dem Wort, das du kennst, auch aus Lexware oder sevDesk." />
      <FeatureList />
    </PageContainer>
  );
}
