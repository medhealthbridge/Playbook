import { NextResponse } from "next/server";
import { q1 } from "@/lib/server/db";
import { getSession, isPlatformAdmin, venueRole } from "@/lib/server/session";

export const dynamic = "force-dynamic";

// The venue's own payment QR. Public while the venue is live and has QR payments on; its staff can always preview it.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const v = await q1<{ status: string; qr_pay_enabled: boolean; qr_pay_image: Buffer | null; qr_pay_mime: string | null }>(
    "SELECT status, qr_pay_enabled, qr_pay_image, qr_pay_mime FROM venue WHERE id=$1",
    [id],
  );
  if (!v?.qr_pay_image) return new NextResponse("Not found", { status: 404 });
  let open = v.status === "active" && v.qr_pay_enabled;
  if (!open) {
    const s = await getSession();
    open = !!s && (isPlatformAdmin(s.user) || !!(await venueRole(s.user.id, id)));
  }
  if (!open) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(v.qr_pay_image), {
    headers: { "Content-Type": v.qr_pay_mime ?? "image/png", "Cache-Control": "private, max-age=60", "X-Content-Type-Options": "nosniff" },
  });
}
