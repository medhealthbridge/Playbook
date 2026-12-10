import Link from "next/link";
import type { Metadata } from "next";
import { Flash, PortalHeader, when } from "@/components/portal/Portal";
import { requireUser } from "@/lib/server/session";
import { playerInbox } from "@/lib/server/chat";

export const metadata: Metadata = { title: "Messages — Playbook", robots: { index: false } };
export const dynamic = "force-dynamic";

const STATUS: Record<string, string> = { open: "Waiting for the venue", answered: "Venue replied", done: "Done" };

export default async function MessagesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireUser("/messages");
  const threads = await playerInbox(user.id);
  return (
    <main id="main" className="app-shell">
      <PortalHeader eyebrow="Your account" title="Messages" actions={<Link href="/account" className="btn btn-xs btn-ghost">Account</Link>} />
      <div className="app-body">
        <div className="container app-stack" style={{ maxWidth: 760 }}>
          <Flash ok={sp.ok} error={sp.error} />
          <section className="app-card">
            <h2>Your conversations with venues</h2>
            {threads.length === 0 ? (
              <p className="hint">No messages yet. Use <strong>Ask</strong> on any venue page: you get an instant answer, or you can send your question to the venue. Questions about a booking go on that booking&apos;s page.</p>
            ) : (
              <ul className="plain-list inbox">
                {threads.map((t) => (
                  <li key={t.id} className={t.player_unread ? "unread" : ""}>
                    <Link href={`/messages/${t.id}`}><strong>{t.venue}</strong> · {t.subject}</Link>{" "}
                    {t.player_unread && <span className="badge badge-warn">new reply</span>}
                    <br /><span className="hint">{t.last_side === "venue" ? `${t.venue}: ` : "You: "}{(t.last_body ?? "").slice(0, 120)} · {STATUS[t.status]} · {when(t.last_message_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
