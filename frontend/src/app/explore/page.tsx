import type { Metadata } from "next";
import { ExploreDiscovery } from "@/components/explore/ExploreDiscovery";

export const metadata: Metadata = {
  title: "Explore — XfactorY",
  description: "Discover manufacturers, machines, and opportunities on XfactorY.",
};

export default function ExplorePage() {
  return <ExploreDiscovery />;
}
