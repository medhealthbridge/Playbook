"use client";
import Link from "next/link";
import { useActionState, useEffect, useRef } from "react";
import { createVenue } from "@/app/venue/actions";
import { CourtFields } from "@/components/portal/CourtFields";
import { LocationFields } from "@/components/portal/LocationFields";
import type { VenueFormState } from "@/lib/booking/types";

const START: VenueFormState = { n: 0 };

/**
 * The venue registration form. If the server finds something to fix, the form comes back with
 * everything already filled in, the message on top, and the field it is about outlined. Nothing is retyped.
 */
export function VenueForm() {
  const [state, action, pending] = useActionState(createVenue, START);
  const v = state.values;
  const bad = state.field;
  const alert = useRef<HTMLDivElement>(null);

  // After an error: bring the message into view and put the cursor on the field to fix.
  useEffect(() => {
    if (!state.error) return;
    alert.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    const el = bad ? document.querySelector<HTMLElement>(`[name="${bad}"]`) : null;
    el?.focus({ preventScroll: true });
  }, [state.n, state.error, bad]);

  const cls = (base: string, field: string) => `${base}${bad === field ? " is-invalid" : ""}`;
  const aria = (field: string) => (bad === field ? true : undefined);
  const text = (field: string) => v?.[field] ?? "";

  // `key` re-mounts the fields when a new answer comes back, so each one takes its refilled value.
  return (
    <form action={action} className="app-card form-grid" key={state.n}>
      <div ref={alert} tabIndex={-1} aria-live="assertive">
        {state.error && <div className="alert alert-error" role="alert">{state.error}</div>}
      </div>
      <p className="hint">We review every venue before it appears to players, usually within 1–2 business days. You can add more courts, staff and settings after approval.</p>

      <fieldset className="form-section">
        <legend><h2>Venue</h2></legend>
        <div className="field"><label htmlFor="name">Venue name</label><input id="name" name="name" className={cls("input", "name")} aria-invalid={aria("name")} required maxLength={80} defaultValue={text("name")} /></div>
        <LocationFields values={v} invalid={bad} />
        <div className="field"><label htmlFor="phone">Contact number</label><input id="phone" name="phone" className={cls("input", "phone")} aria-invalid={aria("phone")} inputMode="tel" placeholder="0917 123 4567" required defaultValue={text("phone")} /></div>
        <div className="field"><label htmlFor="address">Full address</label><input id="address" name="address" className={cls("input", "address")} aria-invalid={aria("address")} required maxLength={200} defaultValue={text("address")} /></div>
        <div className="field"><label htmlFor="description">About the venue (optional)</label><textarea id="description" name="description" className="input textarea" maxLength={600} defaultValue={text("description")} /></div>
      </fieldset>

      <fieldset className="form-section">
        <legend><h2>Business details</h2></legend>
        <p className="hint">Used to verify the venue. Not shown to players.</p>
        <div className="field-row">
          <div className="field"><label htmlFor="business_name">Registered business name</label><input id="business_name" name="business_name" className={cls("input", "business_name")} aria-invalid={aria("business_name")} required maxLength={120} defaultValue={text("business_name")} /></div>
          <div className="field"><label htmlFor="business_reg_no">DTI / SEC registration no.</label><input id="business_reg_no" name="business_reg_no" className={cls("input", "business_reg_no")} aria-invalid={aria("business_reg_no")} required maxLength={60} defaultValue={text("business_reg_no")} /></div>
        </div>
      </fieldset>

      <fieldset className="form-section">
        <legend><h2>Hours and policies</h2></legend>
        <div className="field-row">
          <div className="field"><label htmlFor="open_time">Opens</label><input id="open_time" name="open_time" type="time" className={cls("input", "open_time")} aria-invalid={aria("open_time")} defaultValue={text("open_time") || "07:00"} required /></div>
          <div className="field"><label htmlFor="close_time">Closes</label><input id="close_time" name="close_time" type="time" className="input" defaultValue={text("close_time") || "22:00"} required /></div>
        </div>
        <div className="field-row">
          <div className="field"><label htmlFor="deposit_percent">Deposit to confirm (%)</label><input id="deposit_percent" name="deposit_percent" type="number" min={0} max={100} className={cls("input", "deposit_percent")} aria-invalid={aria("deposit_percent")} defaultValue={text("deposit_percent") || 50} /></div>
          <div className="field"><label htmlFor="free_cancel_hours">Free cancellation up to (hours before)</label><input id="free_cancel_hours" name="free_cancel_hours" type="number" min={0} max={168} className="input" defaultValue={text("free_cancel_hours") || 24} /></div>
        </div>
      </fieldset>

      <fieldset className="form-section">
        <legend><h2>Courts, tables and pitches</h2></legend>
        <p className="hint">Add at least one. Leave a row empty to skip it. A row with a name needs a sport and an hourly rate, for example 500.</p>
        {[0, 1, 2, 3, 4, 5].map((i) => <CourtFields key={i} i={i} required={i === 0} values={v} invalid={bad} />)}
      </fieldset>

      <fieldset className="form-section">
        <label className="check">
          <input type="checkbox" name="agree" required defaultChecked={!!v?.agree} />
          <span>I&apos;m authorised to list this venue and agree to the <Link href="/terms#venues">Venue Agreement</Link>, including Playbook&apos;s cut per open-play player and per court booking, billed weekly. Listing is free.</span>
        </label>
        <label className="check">
          <input type="checkbox" name="agree_privacy" required defaultChecked={!!v?.agree_privacy} />
          <span>I have read the <Link href="/privacy">Privacy Policy</Link> and will handle my players&apos; personal data only to run their bookings.</span>
        </label>
        <button className="btn" type="submit" disabled={pending}>{pending ? "Submitting…" : "Submit for review"}</button>
      </fieldset>
    </form>
  );
}
