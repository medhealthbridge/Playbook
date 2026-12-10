import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { Metadata } from "next";
import { Flash, PortalHeader, when } from "@/components/portal/Portal";
import { getSession, isPlatformAdmin, venueRole } from "@/lib/server/session";
import { audit, q1 } from "@/lib/server/db";
import { inquiryById, inquiryMessages, isBlocked, markRead, viewerOf } from "@/lib/server/chat";
import { blockInquirySender, changeInquiryStatus, replyInquiry } from "../actions";

export const metadata: Metadata = { title: "Conversation — Playbook", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function ConversationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const auth = await getSession();
  if (!auth) redirect(`/login?next=${encodeURIComponent(`/messages/${id}`)}`);
  const inq = await inquiryById(id);
  const viewer = inq ? await viewerOf(inq, auth!.user) : null;
  // Same response for "doesn't exist" and "not yours", so ids can't be probed.
  if (!inq || !viewer) notFound();
  // Support access: a platform admin who isn't on the venue's team reading a private conversation is logged.
  if (viewer.side === "venue" && isPlatformAdmin(auth!.user) && !(await venueRole(auth!.user.id, inq.venue_id))) await audit(auth!.user.id, "inquiry.admin_view", "venue_inquiry", inq.id);
  const [messages, meta, blocked] = await Promise.all([
    inquiryMessages(inq.id),
    q1<{ venue: string; slug: string; player: string }>(`SELECT v.name AS venue, v.slug, u.name AS player FROM venue v, "user" u WHERE v.id=$1 AND u.id=$2`, [inq.venue_id, inq.user_id]),
    isBlocked(inq.venue_id, inq.user_id),
    markRead(inq, viewer.side),
  ]);
  const isVenue = viewer.side === "venue";
  const lastPlayerQuestion = [...messages].reverse().find((m) => m.side === "player")?.body ?? inq.subject;
  const back = isVenue ? `/venue/${inq.venue_id}?tab=messages` : "/messages";

  return (
    <main id="main" className="app-shell">
      <PortalHeader
        eyebrow={isVenue ? `${meta!.venue} · conversation with ${meta!.player}` : `Conversation with ${meta!.venue}`}
        title={inq.subject}
        actions={<Link href={back} className="btn btn-xs btn-ghost">{isVenue ? "Venue inbox" : "All messages"}</Link>}
      />
      <div className="app-body">
        <div className="container app-stack" style={{ maxWidth: 760 }}>
          <Flash ok={sp.ok} error={sp.error} />
          <section className="app-card" aria-labelledby="conv">
            <h2 id="conv" className="sr-only">Messages</h2>
            <ol className="thread">
              {messages.map((m) => (
                <li key={m.id} className={`msg msg-${m.side === (isVenue ? "venue" : "player") ? "mine" : "theirs"}`}>
                  <span className="hint">{m.side === "venue" ? meta!.venue : meta!.player}{isVenue && m.side === "venue" && m.author ? ` (${m.author})` : ""} · {when(m.created_at)}</span>
                  <p>{m.body}</p>
                </li>
              ))}
            </ol>
            {inq.status === "done" && <p className="hint">This conversation is marked done.{viewer.canReply ? " Writing again reopens it." : ""}</p>}
            {!isVenue && blocked ? (
              <p className="hint">{meta!.venue} isn&apos;t accepting messages from your account.</p>
            ) : viewer.canReply ? (
              <form action={replyInquiry} className="form-grid">
                <input type="hidden" name="inquiry_id" value={inq.id} />
                <label htmlFor="reply">{isVenue ? `Reply to ${meta!.player}` : `Message ${meta!.venue}`}</label>
                <textarea id="reply" name="body" className="input textarea" maxLength={1000} required />
                {isVenue && (
                  <>
                    <input type="hidden" name="faq_question" value={lastPlayerQuestion.slice(0, 200)} />
                    <label className="check"><input type="checkbox" name="save_faq" value="1" /> Also save as a quick answer, so the bot can answer “{lastPlayerQuestion.slice(0, 80)}{lastPlayerQuestion.length > 80 ? "…" : ""}” next time</label>
                  </>
                )}
                <button className="btn" type="submit">Send</button>
              </form>
            ) : (
              <p className="hint">Only the venue&apos;s owner or a manager can reply.</p>
            )}
          </section>
          {viewer.canReply && (
            <section className="app-card inline-form">
              <form action={changeInquiryStatus}>
                <input type="hidden" name="inquiry_id" value={inq.id} />
                <input type="hidden" name="status" value={inq.status === "done" ? "open" : "done"} />
                <button className="btn btn-xs btn-outline" type="submit">{inq.status === "done" ? "Reopen" : "Mark as done"}</button>
              </form>
              {viewer.canManage && !blocked && (
                <form action={blockInquirySender} className="inline-form">
                  <input type="hidden" name="inquiry_id" value={inq.id} />
                  <label htmlFor="block-reason" className="sr-only">Reason for blocking</label>
                  <input id="block-reason" name="reason" className="input" maxLength={200} placeholder="Reason (only your team sees this)" />
                  <button className="btn btn-xs btn-danger" type="submit">Block this player from messaging</button>
                </form>
              )}
              {viewer.canManage && blocked && <span className="hint">This player is blocked from messaging your venue.</span>}
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
