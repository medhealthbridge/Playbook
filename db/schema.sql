-- Playbook application schema (Postgres / Neon).
-- Auth tables ("user", session, account, verification) are created by
-- Better Auth's migrator (scripts/migrate.ts). Everything here is idempotent.

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Platform-wide settings editable by the platform admin.
CREATE TABLE IF NOT EXISTS platform_setting (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text REFERENCES "user"(id) ON DELETE SET NULL
);
INSERT INTO platform_setting (key, value) VALUES
  ('booking_fee', '{"type":"percent","percent":3,"min_cents":1000,"max_cents":5000}'),
  ('trial_days', '30')
ON CONFLICT (key) DO NOTHING;

-- A venue (tenant). Players pay the venue directly; Playbook bills the venue
-- its subscription plus per-booking platform fees.
CREATE TABLE IF NOT EXISTS venue (
  id                text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  slug              text NOT NULL UNIQUE,
  name              text NOT NULL,
  area              text NOT NULL,
  address           text NOT NULL,
  city              text NOT NULL DEFAULT 'Metro Manila',
  phone             text,
  description       text,
  business_name     text,
  business_reg_no   text,
  status            text NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'active', 'suspended', 'rejected')),
  status_reason     text,
  open_time         time NOT NULL DEFAULT '07:00',
  close_time        time NOT NULL DEFAULT '22:00',
  deposit_percent   int  NOT NULL DEFAULT 50 CHECK (deposit_percent BETWEEN 0 AND 100),
  free_cancel_hours int  NOT NULL DEFAULT 24 CHECK (free_cancel_hours >= 0),
  plan              text NOT NULL DEFAULT 'trial'
                      CHECK (plan IN ('trial', 'manage', 'capture', 'club')),
  trial_ends_at     timestamptz,
  created_by        text REFERENCES "user"(id) ON DELETE SET NULL,
  approved_by       text REFERENCES "user"(id) ON DELETE SET NULL,
  approved_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS venue_status_idx ON venue (status);

-- Who can manage a venue, and how much.
CREATE TABLE IF NOT EXISTS venue_member (
  venue_id   text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  user_id    text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('owner', 'manager', 'staff')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (venue_id, user_id)
);
CREATE INDEX IF NOT EXISTS venue_member_user_idx ON venue_member (user_id);

-- Bookable courts, tables and pitches.
CREATE TABLE IF NOT EXISTS resource (
  id                text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  venue_id          text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  name              text NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('court', 'table', 'pitch')),
  sports            text[] NOT NULL,
  indoor            boolean NOT NULL DEFAULT true,
  surface           text,
  capacity          int NOT NULL DEFAULT 4 CHECK (capacity > 0),
  hourly_rate_cents int NOT NULL CHECK (hourly_rate_cents >= 0),
  increment_min     int NOT NULL DEFAULT 30 CHECK (increment_min IN (15, 30, 60)),
  min_duration_min  int NOT NULL DEFAULT 60,
  max_duration_min  int NOT NULL DEFAULT 180,
  buffer_min        int NOT NULL DEFAULT 0,
  recording_capable boolean NOT NULL DEFAULT false,
  active            boolean NOT NULL DEFAULT true,
  sort              int NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS resource_venue_idx ON resource (venue_id);

-- Bookings. The exclusion constraint makes double-booking impossible at the
-- database level for active (held / confirmed) bookings.
CREATE TABLE IF NOT EXISTS booking (
  id                 text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  ref                text NOT NULL UNIQUE,
  venue_id           text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  resource_id        text NOT NULL REFERENCES resource(id) ON DELETE RESTRICT,
  user_id            text REFERENCES "user"(id) ON DELETE SET NULL,
  customer_name      text NOT NULL,
  customer_email     text,
  customer_phone     text,
  sport              text NOT NULL,
  date               date NOT NULL,
  start_min          int  NOT NULL CHECK (start_min >= 0 AND start_min < 1440),
  end_min            int  NOT NULL CHECK (end_min > start_min AND end_min <= 1440),
  status             text NOT NULL DEFAULT 'held'
                       CHECK (status IN ('held', 'confirmed', 'cancelled', 'completed', 'no_show')),
  hold_expires_at    timestamptz,
  source             text NOT NULL DEFAULT 'online' CHECK (source IN ('online', 'walk_in', 'staff')),
  price_cents        int NOT NULL DEFAULT 0,
  deposit_cents      int NOT NULL DEFAULT 0,
  paid_cents         int NOT NULL DEFAULT 0,
  payment_status     text NOT NULL DEFAULT 'unpaid'
                       CHECK (payment_status IN ('unpaid', 'deposit_paid', 'paid', 'refunded', 'partially_refunded', 'failed')),
  platform_fee_cents int NOT NULL DEFAULT 0,
  notes              text,
  checked_in_at      timestamptz,
  cancelled_at       timestamptz,
  cancel_reason      text,
  created_by         text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS booking_venue_date_idx ON booking (venue_id, date);
CREATE INDEX IF NOT EXISTS booking_user_idx ON booking (user_id);
DO $$ BEGIN
  ALTER TABLE booking ADD CONSTRAINT booking_no_overlap
    EXCLUDE USING gist (resource_id WITH =, date WITH =, int4range(start_min, end_min) WITH &&)
    WHERE (status IN ('held', 'confirmed'));
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL;
END $$;

-- Maintenance and other blocks on a resource.
CREATE TABLE IF NOT EXISTS resource_block (
  id          text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  resource_id text NOT NULL REFERENCES resource(id) ON DELETE CASCADE,
  date        date NOT NULL,
  start_min   int  NOT NULL,
  end_min     int  NOT NULL CHECK (end_min > start_min),
  reason      text NOT NULL,
  created_by  text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS resource_block_idx ON resource_block (resource_id, date);

-- Every privileged action, for accountability.
CREATE TABLE IF NOT EXISTS audit_log (
  id          bigserial PRIMARY KEY,
  actor_id    text REFERENCES "user"(id) ON DELETE SET NULL,
  action      text NOT NULL,
  target_type text NOT NULL,
  target_id   text,
  meta        jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_created_idx ON audit_log (created_at DESC);
CREATE INDEX IF NOT EXISTS audit_log_target_idx ON audit_log (target_type, target_id);

-- ---------------------------------------------------------------- Phase 2
-- Venue payment settings. PayMongo secrets are AES-256-GCM encrypted by the app.
ALTER TABLE venue ADD COLUMN IF NOT EXISTS allow_pay_at_venue boolean NOT NULL DEFAULT true;
ALTER TABLE venue ADD COLUMN IF NOT EXISTS paymongo_public_key text;
ALTER TABLE venue ADD COLUMN IF NOT EXISTS paymongo_secret_enc text;
ALTER TABLE venue ADD COLUMN IF NOT EXISTS paymongo_webhook_id text;
ALTER TABLE venue ADD COLUMN IF NOT EXISTS paymongo_webhook_secret_enc text;
ALTER TABLE venue ADD COLUMN IF NOT EXISTS paymongo_livemode boolean;
ALTER TABLE venue ADD COLUMN IF NOT EXISTS paymongo_connected_at timestamptz;

-- Booking payment tracking.
ALTER TABLE booking ADD COLUMN IF NOT EXISTS pay_method text CHECK (pay_method IN ('online', 'at_venue', 'cash', 'gcash_manual'));
ALTER TABLE booking ADD COLUMN IF NOT EXISTS checkout_session_id text;
ALTER TABLE booking ADD COLUMN IF NOT EXISTS payment_id text;
ALTER TABLE booking ADD COLUMN IF NOT EXISTS refund_cents int NOT NULL DEFAULT 0;
ALTER TABLE booking ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
CREATE INDEX IF NOT EXISTS booking_checkout_idx ON booking (checkout_session_id);

-- Processed webhook events (idempotency).
CREATE TABLE IF NOT EXISTS payment_event (
  id          text PRIMARY KEY,
  venue_id    text REFERENCES venue(id) ON DELETE CASCADE,
  type        text NOT NULL,
  booking_id  text REFERENCES booking(id) ON DELETE SET NULL,
  payload     jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- Phase 3: billing
-- Plan prices (monthly, centavos) and billing settings, edited by the platform admin.
INSERT INTO platform_setting (key, value) VALUES
  ('plan_prices', '{"manage":0,"capture":0,"club":0}'),
  ('billing', '{"manual_instructions":"","due_days":7}')
ON CONFLICT (key) DO NOTHING;

-- Monthly invoices to venues: subscription + Playbook booking fees for the period.
CREATE TABLE IF NOT EXISTS invoice (
  id                  text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  number              text NOT NULL UNIQUE,
  venue_id            text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  period_start        date NOT NULL,
  period_end          date NOT NULL,
  plan                text NOT NULL,
  subscription_cents  int  NOT NULL DEFAULT 0,
  booking_count       int  NOT NULL DEFAULT 0,
  booking_fee_cents   int  NOT NULL DEFAULT 0,
  total_cents         int  NOT NULL,
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'void')),
  due_date            date NOT NULL,
  checkout_session_id text,
  payment_id          text,
  paid_via            text,
  paid_at             timestamptz,
  note                text,
  created_by          text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invoice_status_idx ON invoice (status, due_date);

-- When a plan was chosen (trial venues pick a plan before the trial ends).
ALTER TABLE venue ADD COLUMN IF NOT EXISTS plan_chosen_at timestamptz;

-- ---------------------------------------------------------------- Open play (pickleball queue)
CREATE TABLE IF NOT EXISTS open_play_session (
  id             text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  venue_id       text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  code           text NOT NULL UNIQUE,
  title          text NOT NULL,
  sport          text NOT NULL DEFAULT 'pickleball',
  date           date NOT NULL,
  start_min      int  NOT NULL,
  end_min        int  NOT NULL CHECK (end_min > start_min),
  court_ids      text[] NOT NULL,
  fee_cents      int  NOT NULL DEFAULT 0,
  max_players    int  NOT NULL DEFAULT 24,
  mode           text NOT NULL DEFAULT 'all_off' CHECK (mode IN ('all_off', 'winners_stay')),
  skill_match    boolean NOT NULL DEFAULT false,
  status         text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'live', 'ended', 'cancelled')),
  created_by     text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS open_play_session_venue_idx ON open_play_session (venue_id, date);

CREATE TABLE IF NOT EXISTS open_play_player (
  id            text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  session_id    text NOT NULL REFERENCES open_play_session(id) ON DELETE CASCADE,
  user_id       text REFERENCES "user"(id) ON DELETE SET NULL,
  name          text NOT NULL,
  skill         text NOT NULL DEFAULT 'intermediate' CHECK (skill IN ('beginner', 'intermediate', 'advanced')),
  status        text NOT NULL DEFAULT 'registered' CHECK (status IN ('registered', 'waiting', 'playing', 'resting', 'left')),
  queue_at      timestamptz,
  games_played  int NOT NULL DEFAULT 0,
  win_streak    int NOT NULL DEFAULT 0,
  paid_cents    int NOT NULL DEFAULT 0,
  checked_in_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, user_id)
);
CREATE INDEX IF NOT EXISTS open_play_player_queue_idx ON open_play_player (session_id, status, queue_at);

CREATE TABLE IF NOT EXISTS open_play_game (
  id          text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  session_id  text NOT NULL REFERENCES open_play_session(id) ON DELETE CASCADE,
  resource_id text NOT NULL REFERENCES resource(id) ON DELETE CASCADE,
  team_a      text[] NOT NULL,
  team_b      text[] NOT NULL,
  winner      text CHECK (winner IN ('a', 'b')),
  status      text NOT NULL DEFAULT 'playing' CHECK (status IN ('playing', 'done')),
  started_at  timestamptz NOT NULL DEFAULT now(),
  ended_at    timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS open_play_one_game_per_court ON open_play_game (resource_id) WHERE status = 'playing';

ALTER TABLE resource_block ADD COLUMN IF NOT EXISTS open_play_session_id text REFERENCES open_play_session(id) ON DELETE CASCADE;

-- ---------------------------------------------------------------- Open play online fees
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS checkout_session_id text;
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS payment_id text;
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS paid_online boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------- Recurring bookings
CREATE TABLE IF NOT EXISTS booking_series (
  id             text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  venue_id       text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  resource_id    text NOT NULL REFERENCES resource(id) ON DELETE CASCADE,
  customer_name  text NOT NULL,
  customer_phone text,
  customer_email text,
  weekday        int  NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_min      int  NOT NULL,
  end_min        int  NOT NULL,
  first_date     date NOT NULL,
  weeks          int  NOT NULL CHECK (weeks BETWEEN 1 AND 52),
  price_cents    int  NOT NULL,
  notes          text,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  created_by     text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE booking ADD COLUMN IF NOT EXISTS series_id text REFERENCES booking_series(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS booking_series_idx ON booking (series_id);

-- ---------------------------------------------------------------- Messaging
CREATE TABLE IF NOT EXISTS booking_message (
  id          bigserial PRIMARY KEY,
  booking_id  text NOT NULL REFERENCES booking(id) ON DELETE CASCADE,
  author_id   text REFERENCES "user"(id) ON DELETE SET NULL,
  author_side text NOT NULL CHECK (author_side IN ('player', 'venue')),
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS booking_message_idx ON booking_message (booking_id, created_at);

CREATE TABLE IF NOT EXISTS venue_follower (
  venue_id   text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  user_id    text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  email_ok   boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (venue_id, user_id)
);

CREATE TABLE IF NOT EXISTS venue_announcement (
  id         text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  venue_id   text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  title      text NOT NULL,
  body       text NOT NULL,
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS venue_announcement_idx ON venue_announcement (venue_id, created_at DESC);

-- Expiring holds: keeps the frequent clean-up UPDATE an index lookup.
CREATE INDEX IF NOT EXISTS booking_held_expiry_idx ON booking (hold_expires_at) WHERE status = 'held';

-- ---------------------------------------------------------------- Free model: cut per player / per court
-- Venues pay no subscription. Playbook's cut is set by the platform admin:
-- open play (per checked-in player) and court bookings each have a mode
-- (fixed centavos, or percent with an optional minimum).
INSERT INTO platform_setting (key, value) VALUES
  ('cut', '{"open_play":{"mode":"fixed","value":3000,"min_cents":0},"court":{"mode":"percent","value":20,"min_cents":0},"staff_bookings":true}')
ON CONFLICT (key) DO NOTHING;

-- Open play: the cut is owed at check-in, whatever the payment method. Voids keep a trail.
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS platform_fee_cents int NOT NULL DEFAULT 0;
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS pay_method text CHECK (pay_method IN ('cash', 'online'));
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS paid_at timestamptz;
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS rental_cents int NOT NULL DEFAULT 0;
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS voided_at timestamptz;
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS void_reason text;
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS voided_by text REFERENCES "user"(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS open_play_player_checkin_idx ON open_play_player (checked_in_at) WHERE checked_in_at IS NOT NULL;

-- Final scores entered by the facilitator; the winner is derived from them.
ALTER TABLE open_play_game ADD COLUMN IF NOT EXISTS score_a int CHECK (score_a BETWEEN 0 AND 99);
ALTER TABLE open_play_game ADD COLUMN IF NOT EXISTS score_b int CHECK (score_b BETWEEN 0 AND 99);

-- Player level per sport. Starts self-declared, then moves with results.
CREATE TABLE IF NOT EXISTS player_skill (
  user_id    text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  sport      text NOT NULL,
  level      text NOT NULL CHECK (level IN ('beginner', 'intermediate', 'advanced')),
  rating     int  NOT NULL,
  games      int  NOT NULL DEFAULT 0,
  wins       int  NOT NULL DEFAULT 0,
  losses     int  NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, sport)
);

-- Court bookings: how many people, and rentals (no cut on rentals).
ALTER TABLE booking ADD COLUMN IF NOT EXISTS party_size int CHECK (party_size BETWEEN 1 AND 60);
ALTER TABLE booking ADD COLUMN IF NOT EXISTS rental_cents int NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS rental_item (
  id          text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  venue_id    text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  name        text NOT NULL,
  price_cents int  NOT NULL CHECK (price_cents >= 0),
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rental_item_venue_idx ON rental_item (venue_id);

CREATE TABLE IF NOT EXISTS rental_line (
  id                  bigserial PRIMARY KEY,
  venue_id            text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  item_id             text REFERENCES rental_item(id) ON DELETE SET NULL,
  name                text NOT NULL,
  qty                 int  NOT NULL CHECK (qty BETWEEN 1 AND 20),
  unit_cents          int  NOT NULL,
  booking_id          text REFERENCES booking(id) ON DELETE CASCADE,
  open_play_player_id text REFERENCES open_play_player(id) ON DELETE CASCADE,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rental_line_booking_idx ON rental_line (booking_id);
CREATE INDEX IF NOT EXISTS rental_line_player_idx ON rental_line (open_play_player_id);

-- Owners can block a player from their venue.
CREATE TABLE IF NOT EXISTS venue_player_block (
  venue_id   text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  user_id    text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  reason     text,
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (venue_id, user_id)
);

-- Weekly statements reuse the invoice table: add the open-play part.
ALTER TABLE invoice ADD COLUMN IF NOT EXISTS open_play_count int NOT NULL DEFAULT 0;
ALTER TABLE invoice ADD COLUMN IF NOT EXISTS open_play_fee_cents int NOT NULL DEFAULT 0;

-- Consent record: which Terms / Privacy Policy version an account agreed to, and when.
CREATE TABLE IF NOT EXISTS user_consent (
  id        bigserial PRIMARY KEY,
  user_id   text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  document  text NOT NULL,
  version   text NOT NULL,
  agreed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_consent_user_idx ON user_consent (user_id);

-- Where a venue is: country (ISO code), province or state, and city or town (`area`, kept under its old
-- name so existing queries still work). `place` is the one display label, "Pasig, Metro Manila".
-- `city` above is a legacy column nothing reads; use area / province / country.
ALTER TABLE venue ADD COLUMN IF NOT EXISTS country text NOT NULL DEFAULT 'PH' CHECK (country ~ '^[A-Z]{2}$');
ALTER TABLE venue ADD COLUMN IF NOT EXISTS province text;
-- Every venue so far was in Metro Manila, in one of these 17 cities. Only rows that have no province yet.
UPDATE venue SET province = 'Metro Manila'
 WHERE province IS NULL AND country = 'PH'
   AND area IN ('Caloocan','Las Piñas','Makati','Malabon','Mandaluyong','Manila','Marikina','Muntinlupa','Navotas',
                'Parañaque','Pasay','Pasig','Pateros','Quezon City','San Juan','Taguig','Valenzuela');
ALTER TABLE venue ADD COLUMN IF NOT EXISTS place text GENERATED ALWAYS AS (area || coalesce(', ' || province, '')) STORED;
CREATE INDEX IF NOT EXISTS venue_place_idx ON venue (country, province, area) WHERE status = 'active';

-- ---------------------------------------------------------------- Payments batch (Dec 2026)
-- Free play: a ₱0 court, a free day, or the first N open-play players free. Free carries no Playbook cut.
CREATE TABLE IF NOT EXISTS venue_free_day (
  id           text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  venue_id     text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  date         date NOT NULL,
  resource_ids text[],            -- NULL = every court
  note         text,
  created_by   text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (venue_id, date)
);
ALTER TABLE open_play_session ADD COLUMN IF NOT EXISTS free_slots int NOT NULL DEFAULT 0 CHECK (free_slots BETWEEN 0 AND 200);

-- What each open-play player owes for the session (0 for a free slot). Old rows take the session fee.
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS fee_cents int CHECK (fee_cents >= 0);
UPDATE open_play_player p SET fee_cents = s.fee_cents FROM open_play_session s WHERE s.id = p.session_id AND p.fee_cents IS NULL;

-- Open-play groups: one account registers friends (rows with no account) and runs the group.
-- The leader gets a check-in pass: a long token for the QR and a short code to type.
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS leader_id text REFERENCES open_play_player(id) ON DELETE CASCADE;
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS registered_by text REFERENCES "user"(id) ON DELETE SET NULL;
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS checkin_token text UNIQUE;
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS checkin_code text;
CREATE UNIQUE INDEX IF NOT EXISTS open_play_player_code_idx ON open_play_player (session_id, checkin_code) WHERE checkin_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS open_play_player_leader_idx ON open_play_player (leader_id) WHERE leader_id IS NOT NULL;

-- New ways to pay: a venue's own QR (player uploads a receipt) and free.
ALTER TABLE open_play_player DROP CONSTRAINT IF EXISTS open_play_player_pay_method_check;
ALTER TABLE open_play_player ADD CONSTRAINT open_play_player_pay_method_check CHECK (pay_method IN ('cash', 'online', 'qr', 'free'));
ALTER TABLE booking DROP CONSTRAINT IF EXISTS booking_pay_method_check;
ALTER TABLE booking ADD CONSTRAINT booking_pay_method_check CHECK (pay_method IN ('online', 'at_venue', 'cash', 'gcash_manual', 'qr', 'free'));

ALTER TABLE venue ADD COLUMN IF NOT EXISTS qr_pay_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE venue ADD COLUMN IF NOT EXISTS qr_pay_label text;
ALTER TABLE venue ADD COLUMN IF NOT EXISTS qr_pay_image bytea;
ALTER TABLE venue ADD COLUMN IF NOT EXISTS qr_pay_mime text;

-- A player's proof of payment to the venue's QR. The venue approves or rejects it. Images are cleared after 60 days.
CREATE TABLE IF NOT EXISTS payment_receipt (
  id                  text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  venue_id            text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  booking_id          text REFERENCES booking(id) ON DELETE CASCADE,
  open_play_player_id text REFERENCES open_play_player(id) ON DELETE CASCADE,
  amount_cents        int  NOT NULL CHECK (amount_cents > 0),
  reference           text,
  image               bytea,
  mime                text,
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reason              text,
  reviewed_by         text REFERENCES "user"(id) ON DELETE SET NULL,
  reviewed_at         timestamptz,
  created_by          text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK ((booking_id IS NULL) <> (open_play_player_id IS NULL))
);
CREATE INDEX IF NOT EXISTS payment_receipt_venue_idx ON payment_receipt (venue_id, status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS payment_receipt_one_pending_booking ON payment_receipt (booking_id) WHERE status = 'pending';
CREATE UNIQUE INDEX IF NOT EXISTS payment_receipt_one_pending_player ON payment_receipt (open_play_player_id) WHERE status = 'pending';

-- Statements: weekly or monthly (admin setting), billed from the day after billed_through. Never bills a day twice.
ALTER TABLE venue ADD COLUMN IF NOT EXISTS billed_through date;
-- One time: existing venues were billed weekly up to last Sunday (or their latest statement).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM platform_setting WHERE key = 'migrated_billed_through') THEN
    UPDATE venue v SET billed_through = greatest(
      (date_trunc('week', now() AT TIME ZONE 'Asia/Manila')::date - 1),
      (SELECT max(period_end) FROM invoice i WHERE i.venue_id = v.id))
     WHERE billed_through IS NULL AND approved_at IS NOT NULL;
    INSERT INTO platform_setting (key, value) VALUES ('migrated_billed_through', 'true');
  END IF;
END $$;

-- Pay-first credit: a venue that paid late tops up first; usage draws from the balance.
ALTER TABLE venue ADD COLUMN IF NOT EXISTS billing_mode text NOT NULL DEFAULT 'standard' CHECK (billing_mode IN ('standard', 'prepaid'));
ALTER TABLE venue ADD COLUMN IF NOT EXISTS billing_mode_reason text;
ALTER TABLE venue ADD COLUMN IF NOT EXISTS billing_mode_at timestamptz;
CREATE TABLE IF NOT EXISTS venue_credit (
  id          bigserial PRIMARY KEY,
  venue_id    text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  cents       int  NOT NULL CHECK (cents <> 0),
  kind        text NOT NULL CHECK (kind IN ('topup', 'statement', 'adjust')),
  invoice_id  text REFERENCES invoice(id) ON DELETE SET NULL,
  payment_ref text UNIQUE,
  note        text,
  created_by  text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS venue_credit_venue_idx ON venue_credit (venue_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS venue_credit_one_per_invoice ON venue_credit (invoice_id) WHERE kind = 'statement';
ALTER TABLE venue ADD COLUMN IF NOT EXISTS credit_checkout_id text;
-- Each billed court booking / open-play check-in points at its statement, so nothing is billed twice and nothing is skipped.
ALTER TABLE booking ADD COLUMN IF NOT EXISTS invoice_id text REFERENCES invoice(id) ON DELETE SET NULL;
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS invoice_id text REFERENCES invoice(id) ON DELETE SET NULL;
-- A period can now be billed in parts (an admin run mid-period, then the rest), so two statements may share a start day.
-- The row marks above are the guard against double billing now, not this constraint.
ALTER TABLE invoice DROP CONSTRAINT IF EXISTS invoice_venue_id_period_start_key;
CREATE INDEX IF NOT EXISTS invoice_venue_period_idx ON invoice (venue_id, period_start);
-- One time: late statements from before pay-first existed don't count toward it. Counting starts now for existing venues.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM platform_setting WHERE key = 'migrated_billing_mode_at') THEN
    UPDATE venue SET billing_mode_at = now() WHERE billing_mode_at IS NULL;
    INSERT INTO platform_setting (key, value) VALUES ('migrated_billing_mode_at', 'true');
  END IF;
END $$;

-- ---------------------------------------------------------------- Ask the venue (Dec 2026)
-- Quick answers: a row per catalog topic the owner answered (topic_key) or a question the owner added (topic_key NULL).
-- Players see these answers, so nothing private goes here.
CREATE TABLE IF NOT EXISTS venue_faq (
  id          text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  venue_id    text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  topic_key   text,
  question    text CHECK (question IS NULL OR length(question) BETWEEN 3 AND 200),
  keywords    text[] NOT NULL DEFAULT '{}',
  answer      text NOT NULL DEFAULT '' CHECK (length(answer) <= 1000),
  enabled     boolean NOT NULL DEFAULT true,
  updated_by  text REFERENCES "user"(id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (topic_key IS NOT NULL OR question IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS venue_faq_topic_idx ON venue_faq (venue_id, topic_key) WHERE topic_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS venue_faq_venue_idx ON venue_faq (venue_id);

-- What players asked the bot. Feeds "questions the bot couldn't answer" and the shared rate limit. Kept 90 days.
CREATE TABLE IF NOT EXISTS venue_ask (
  id          bigserial PRIMARY KEY,
  venue_id    text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  user_id     text REFERENCES "user"(id) ON DELETE SET NULL,
  client_key  text NOT NULL,                 -- hash of the visitor's IP (no raw IP stored)
  question    text NOT NULL CHECK (length(question) <= 300),
  topic       text,                          -- matched topic key, 'custom:<faq id>', or NULL when unanswered
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS venue_ask_venue_idx ON venue_ask (venue_id, created_at);
CREATE INDEX IF NOT EXISTS venue_ask_client_idx ON venue_ask (client_key, created_at);

-- A player's conversation with a venue (not tied to a booking; booking threads stay in booking_message).
CREATE TABLE IF NOT EXISTS venue_inquiry (
  id              text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  venue_id        text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  user_id         text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  subject         text NOT NULL CHECK (length(subject) BETWEEN 1 AND 120),
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered', 'done')),
  venue_unread    boolean NOT NULL DEFAULT true,
  player_unread   boolean NOT NULL DEFAULT false,
  last_message_at timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS venue_inquiry_venue_idx ON venue_inquiry (venue_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS venue_inquiry_user_idx ON venue_inquiry (user_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS venue_inquiry_message (
  id          bigserial PRIMARY KEY,
  inquiry_id  text NOT NULL REFERENCES venue_inquiry(id) ON DELETE CASCADE,
  author_id   text REFERENCES "user"(id) ON DELETE SET NULL,
  side        text NOT NULL CHECK (side IN ('player', 'venue')),
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS venue_inquiry_message_idx ON venue_inquiry_message (inquiry_id, created_at);
CREATE INDEX IF NOT EXISTS venue_inquiry_message_author_idx ON venue_inquiry_message (author_id, created_at);

-- Players a venue stopped hearing from. They can still read answers and book; they cannot message this venue.
CREATE TABLE IF NOT EXISTS venue_message_block (
  venue_id    text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  user_id     text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  reason      text,
  created_by  text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (venue_id, user_id)
);
-- Per-author rate limit on booking messages (same limit as venue conversations).
CREATE INDEX IF NOT EXISTS booking_message_author_idx ON booking_message (author_id, created_at);

-- ---------------------------------------------------------------- Tournaments
-- A venue event with one or more named brackets ("Bracket A – Intermediate"). Entries are typed names
-- (a player or a doubles team). Matches are generated from the entries; winners move on in a knockout.
CREATE TABLE IF NOT EXISTS tournament (
  id         text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  venue_id   text NOT NULL REFERENCES venue(id) ON DELETE CASCADE,
  code       text NOT NULL UNIQUE,
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  sport      text NOT NULL DEFAULT 'pickleball',
  date       date NOT NULL,
  team_size  int  NOT NULL DEFAULT 2 CHECK (team_size IN (1, 2)),
  status     text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'done')),
  notes      text CHECK (length(notes) <= 1000),
  created_by text REFERENCES "user"(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tournament_venue_idx ON tournament (venue_id, date DESC);

CREATE TABLE IF NOT EXISTS tournament_bracket (
  id            text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  tournament_id text NOT NULL REFERENCES tournament(id) ON DELETE CASCADE,
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  level         text NOT NULL DEFAULT 'open' CHECK (level IN ('open', 'beginner', 'intermediate', 'advanced')),
  format        text NOT NULL DEFAULT 'single_elim' CHECK (format IN ('single_elim', 'round_robin')),
  sort          int  NOT NULL DEFAULT 0,
  generated_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tournament_id, name)
);

CREATE TABLE IF NOT EXISTS tournament_entry (
  id         text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  bracket_id text NOT NULL REFERENCES tournament_bracket(id) ON DELETE CASCADE,
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  seed       int  NOT NULL CHECK (seed BETWEEN 1 AND 64),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tournament_entry_bracket_idx ON tournament_entry (bracket_id, seed);

CREATE TABLE IF NOT EXISTS tournament_match (
  id         text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  bracket_id text NOT NULL REFERENCES tournament_bracket(id) ON DELETE CASCADE,
  round      int  NOT NULL CHECK (round BETWEEN 1 AND 63),
  slot       int  NOT NULL CHECK (slot >= 0),
  entry_a    text REFERENCES tournament_entry(id) ON DELETE SET NULL,
  entry_b    text REFERENCES tournament_entry(id) ON DELETE SET NULL,
  bye        boolean NOT NULL DEFAULT false,
  score_a    int CHECK (score_a BETWEEN 0 AND 99),
  score_b    int CHECK (score_b BETWEEN 0 AND 99),
  winner     text CHECK (winner IN ('a', 'b')),
  court      text CHECK (length(court) <= 40),
  updated_by text REFERENCES "user"(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bracket_id, round, slot)
);

-- ---------------------------------------------------------------- Free court (self-serve, no sign-up)
-- The owner marks a court as a free court. The first player to arrive starts today's queue and becomes its host
-- (their phone shows the QR others scan). Players join with a name, level and how long they stay; nobody needs an
-- account. The host role passes on when the host leaves. Everything is deleted after midnight (Manila).
ALTER TABLE resource ADD COLUMN IF NOT EXISTS free_play boolean NOT NULL DEFAULT false;
ALTER TABLE open_play_session ADD COLUMN IF NOT EXISTS self_serve boolean NOT NULL DEFAULT false;
ALTER TABLE open_play_session ADD COLUMN IF NOT EXISTS host_player_id text REFERENCES open_play_player(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS open_play_one_free_court_per_day ON open_play_session (venue_id, date) WHERE self_serve;
-- Who joined from which phone (a hash of a random cookie) and connection (a hash of the IP), and until when they stay.
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS device_key text;
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS client_key text;
ALTER TABLE open_play_player ADD COLUMN IF NOT EXISTS until_at timestamptz;
CREATE INDEX IF NOT EXISTS open_play_player_device_idx ON open_play_player (session_id, device_key) WHERE device_key IS NOT NULL;

-- ---------------------------------------------------------------- Quick cup (a tournament started from the free court)
-- The free-court host picks players from the line; they get a knockout or round robin on some of the free courts while
-- the rest of the line keeps rotating on the others. The cup belongs to the day's free court, so it goes at midnight too.
ALTER TABLE tournament ADD COLUMN IF NOT EXISTS free_session_id text REFERENCES open_play_session(id) ON DELETE CASCADE;
ALTER TABLE tournament ADD COLUMN IF NOT EXISTS cup_court_ids text[];
CREATE UNIQUE INDEX IF NOT EXISTS tournament_one_live_cup ON tournament (free_session_id) WHERE free_session_id IS NOT NULL AND status <> 'done';
-- Which free-court players make up an entry (so they can enter their own scores).
ALTER TABLE tournament_entry ADD COLUMN IF NOT EXISTS player_ids text[];
