import { PilotPortal, pilotPortalMetadata } from "@/components/roles/PilotPortal";

export const metadata = pilotPortalMetadata("investor");

export default function InvestorExplorePage() {
  return <PilotPortal role="investor" />;
}
