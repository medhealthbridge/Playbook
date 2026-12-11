import { NextResponse } from "next/server";
import { purgeOldFreeCourts } from "@/lib/server/freecourt";

export const dynamic = "force-dynamic";

// Runs just after midnight, Manila time (vercel.json): deletes yesterday's free-court names and games.
// Pages also skip and delete old days on their own, so a missed run never shows yesterday's list.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return NextResponse.json({ freeCourtsCleared: await purgeOldFreeCourts() });
}
