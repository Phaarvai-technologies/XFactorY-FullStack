import { PilotPortal, pilotPortalMetadata } from "@/components/roles/PilotPortal";

export const metadata = pilotPortalMetadata("vendor");

export default function VendorExplorePage() {
  return <PilotPortal role="vendor" />;
}
