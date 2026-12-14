import { PilotPortal, pilotPortalMetadata } from "@/components/roles/PilotPortal";

export const metadata = pilotPortalMetadata("vendor");

export default function VendorPortalPage() {
  return <PilotPortal role="vendor" />;
}
