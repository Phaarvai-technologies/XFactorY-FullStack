import type { Metadata } from "next";
import { Footer } from "@/components/layout/Footer";
import { Header } from "@/components/layout/Header";
import { PilotStrip } from "@/components/layout/PilotStrip";
import { WorkspaceHub } from "@/components/roles/WorkspaceHub";

export const metadata: Metadata = {
  title: "Your workspaces — XfactorY",
};

export default function AppHomePage() {
  return (
    <>
      <PilotStrip />
      <Header />
      <main className="app-shell">
        <WorkspaceHub />
      </main>
      <Footer />
    </>
  );
}
