import { PilotPortal, pilotPortalMetadata } from "@/components/roles/PilotPortal";

export const metadata = pilotPortalMetadata("investor");

export default function InvestorPortalPage() {
  return <PilotPortal role="investor" />;
}
