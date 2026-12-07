import { PilotPortal, pilotPortalMetadata } from "@/components/roles/PilotPortal";

export const metadata = pilotPortalMetadata("logistics_provider");

export default function LogisticsProviderExplorePage() {
  return <PilotPortal role="logistics_provider" />;
}
