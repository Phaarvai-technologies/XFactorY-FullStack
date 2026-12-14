import { PilotPortal, pilotPortalMetadata } from "@/components/roles/PilotPortal";

export const metadata = pilotPortalMetadata("legal_writer");

export default function LegalServicesPortalPage() {
  return <PilotPortal role="legal_writer" />;
}
