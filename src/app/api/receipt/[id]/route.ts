import { NextResponse } from "next/server";
import { q1 } from "@/lib/server/db";
import { getSession, isPlatformAdmin, venueRole } from "@/lib/server/session";

export const dynamic = "force-dynamic";

// A payment screenshot: only the player who uploaded it, the venue's staff and the platform admin may see it. Anyone else gets 404.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getSession();
  const none = () => new NextResponse("Not found", { status: 404 });
  if (!session || !/^[0-9a-f-]{36}$/.test(id)) return none();
  const r = await q1<{ venue_id: string; created_by: string | null; image: Buffer | null; mime: string | null }>("SELECT venue_id, created_by, image, mime FROM payment_receipt WHERE id=$1", [id]);
  if (!r || !r.image) return none();
  const allowed = r.created_by === session.user.id || isPlatformAdmin(session.user) || !!(await venueRole(session.user.id, r.venue_id));
  if (!allowed) return none();
  return new NextResponse(new Uint8Array(r.image), {
    headers: { "Content-Type": r.mime ?? "image/jpeg", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Disposition": "inline" },
  });
}
