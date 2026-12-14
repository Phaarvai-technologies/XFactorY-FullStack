import { PilotPortal, pilotPortalMetadata } from "@/components/roles/PilotPortal";

export const metadata = pilotPortalMetadata("labour_supplier");

export default function LabourSupplierPortalPage() {
  return <PilotPortal role="labour_supplier" />;
}
