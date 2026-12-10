import { NextResponse } from "next/server";
import { applyPrepaidRule, generateDueStatements } from "@/lib/server/billing";
import { purgeOldReceiptImages } from "@/lib/server/receipts";
import { purgeOldAsks } from "@/lib/server/chat";

export const dynamic = "force-dynamic";

// Runs every day (vercel.json). Bills every weekly or monthly period that has ended (catching up after a missed run),
// moves venues that keep paying late to pay-first credit, clears receipt screenshots older than 60 days,
// and deletes questions asked to venue chat bots after 90 days.
// Vercel Cron sends "Authorization: Bearer $CRON_SECRET".
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const statements = await generateDueStatements(null);
  const prepaid = await applyPrepaidRule();
  const receiptsCleared = await purgeOldReceiptImages();
  const asksCleared = await purgeOldAsks();
  return NextResponse.json({ ...statements, prepaid, receiptsCleared, asksCleared });
}
