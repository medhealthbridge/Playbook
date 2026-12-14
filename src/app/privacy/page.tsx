import type { Metadata } from "next";

export const metadata: Metadata = { title: "Privacy — Playbook" };

export default function PrivacyPage() {
  return (
    <main id="main" className="app-shell">
      <div className="app-body">
        <div className="container prose" style={{ maxWidth: 760 }}>
          <p className="badge badge-warn">Draft — to be finalised with legal counsel before launch</p>
          <h1>Privacy Policy</h1>
          <p>Playbook processes personal data in line with the Philippine Data Privacy Act of 2012 (RA 10173).</p>
          <h2>What we collect</h2>
          <p>Account details (name, email, password stored as a secure hash), bookings, open-play sign-ups, game results and your level per sport, payments you make to venues (amount and method, never card or wallet details), venue business details, the date you agreed to these terms, and technical data needed to keep the service secure.</p>
          <h2>How we use it</h2>
          <p>To run bookings, let venues manage their schedule, send service emails, prevent fraud, and meet legal obligations. Venues receive the booking details they need to serve you, and can see the level and win and loss record of players who book or play with them. On a venue&apos;s open-play queue screen, players appear by first name and last initial only.</p>
          <h2>Questions and messages to venues</h2>
          <p>Questions you type into a venue&apos;s <strong>Ask</strong> box are answered automatically from that venue&apos;s published answers. We keep the question text for 90 days so the venue can see which questions it hasn&apos;t answered yet; the venue sees the question, not who asked it. To limit abuse we store a one-way hash of your internet address with it, never the address itself. Messages you send to a venue are seen by that venue&apos;s team and kept with your account; payment receipt screenshots are deleted after 60 days.</p>
          <h2>Tournaments</h2>
          <p>When a venue runs a tournament, its staff type in the names of the players or teams. Once the venue publishes the brackets, anyone with the link can see them, with each name shortened to first name and last initial, and the scores. The page is not listed in search engines. Ask the venue to correct or remove your name; it is deleted when the venue deletes the tournament.</p>
          <h2>Free courts</h2>
          <p>To join a venue&apos;s free court you give only a name, a level and how long you&apos;ll stay; no account. Others in the line see your first name and last initial. To know which names are yours, your phone keeps a random cookie; we store only a scrambled form of it, plus a one-way hash of your internet address to stop floods. If the host starts a quick cup, its bracket (first names and last initials) can be viewed by anyone with its link. The whole list, with any scores and cups, is deleted after midnight (Manila time).</p>
          <h2>Recordings</h2>
          <p>Game recordings exist only at venues that record and are shared only with authorised participants of the booking.</p>
          <h2>Your rights</h2>
          <p>You can request access to, correction of, or deletion of your data, and object to processing, by contacting Playbook support.</p>
        </div>
      </div>
    </main>
  );
}
