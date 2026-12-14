import { PilotPortal, pilotPortalMetadata } from "@/components/roles/PilotPortal";

export const metadata = pilotPortalMetadata("market_lead");

export default function MarketLeadPortalPage() {
  return <PilotPortal role="market_lead" />;
}
