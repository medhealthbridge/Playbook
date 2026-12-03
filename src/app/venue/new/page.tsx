import type { Metadata } from "next";
import { PortalHeader } from "@/components/portal/Portal";
import { VenueForm } from "@/components/portal/VenueForm";
import { requireUser } from "@/lib/server/session";

export const metadata: Metadata = { title: "Register your venue — Playbook", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function NewVenuePage() {
  await requireUser("/venue/new");
  return (
    <main id="main" className="app-shell">
      <PortalHeader eyebrow="Venue onboarding" title="Register your venue" />
      <div className="app-body">
        <div className="container" style={{ maxWidth: 860 }}>
          <VenueForm />
        </div>
      </div>
    </main>
  );
}
