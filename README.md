# Tagbase 2027 — Event Ticketing & Venue Entry System

> **Live Demo:** https://tagbase-2027.vercel.app  
> **Event:** Tagbase 2027 · **Wed, 24 Feb 2027, 05:00 PM IST** · **Anna Auditorium, VIT Vellore**

Built to eliminate last year's manual-registration failures (overbooking, payment discrepancies, and chaotic gate entry). One mobile-friendly web app handles everything from seat reservation through Razorpay Test Mode checkout, signed QR tickets, and atomic venue check-in.

### Fixed Business Rules
- **Capacity:** Exactly **100 seats** (`A-01` to `J-10`)
- **Price:** **₹199** (`19900` paise INR) — always enforced server-side and by DB `CHECK` constraint
- **Seat hold:** **5 minutes** after reserving (persists across refreshes and popup closes)
- **Payments:** **Razorpay TEST MODE only** (keys enforced to start with `rzp_test_`)
- **Tickets:** One unique HMAC-signed random QR token per confirmed booking (**zero personal data inside QR**)
- **Roles:** `ATTENDEE`, view-only `DEMO_ORGANIZER`, and full `ORGANIZER`

---

## Reviewer Demo Logins

| Role | Email | Password | Access Level |
|---|---|---|---|
| **Demo Organizer** *(strictly view-only)* | `organizer@tagbase.in` | `tagbaseorganizer@all` | View dashboard, metrics, filters, and audit logs. **Names and emails are masked server-side** (cannot search by raw name or email). Check-in (QR & manual), undo, refund retry, reconcile, and CSV export return `403` on the server. |
| **Demo Attendee** | `attendee@tagbase.in` | `tagbaseattendee@all` | Standard `ATTENDEE` account. **Can hold only 1 active ticket per user** — to try reserving/paying/cancelling, please sign up your own throwaway attendee account. |
| **Evaluator Organizer** *(temporary Test Mode access)* | `evaluator@tagbase.in` | `Evaluatorpassword@all` | Separate full `ORGANIZER` account for Test Mode evaluation only: unmasked records, QR & manual check-in, undo with reason, reconcile, refund retry, and CSV export. Can be disabled anytime with `scripts/disable-evaluator.ts`. |

> The **Evaluator Organizer** login above is **temporary Test Mode access** and should be disabled after evaluation via `npx tsx --env-file=.env scripts/disable-evaluator.ts --confirm`. The owner's primary **`ORGANIZER`** account stays strictly private (only in local `.env` and Vercel Environment Variables).

---

## Try It in 5 Minutes

1. **Browse event:** Open `/` — see date/time locked in **IST (`Asia/Kolkata`)**, venue, ₹199 price, and fresh server-rendered **Available / Held / Confirmed** counts on load/navigation.
2. **Try Attendee flow:** Click **Sign up to Reserve** (create any fresh test email — client cannot pick a role; server forces `ATTENDEE`).
3. **Reserve & Checkout:** Click **Reserve Seat (₹199)** → see the refresh-safe 5-minute countdown. Close the Razorpay popup (`X`) to confirm the hold stays active. Refresh the page to confirm the timer continues accurately.
4. **Pay in Razorpay Test Mode:** Click **Pay ₹199** → choose either **Netbanking** (any bank) or **Card** (see test details below). Try a **failed** payment first (your seat hold stays `PENDING` so you can retry!), then complete a **successful** payment. *(No real money is charged — never enter real card details.)*
5. **Download QR ticket:** Open **My Tickets** (`/tickets`) → see Booking ID, Payment ID, check-in status, refund status, and downloadable PNG QR code containing only `tb1.<random>.<hmac>`.
6. **Preview Organizer Dashboard:** Log in as the **Demo Organizer** above → open **Organizer** (`/organizer`) → see live revenue/seat metrics, search & filters, audit logs, masked emails, and disabled write/export buttons (enforced server-side with `403`).

---

## Architecture

```mermaid
flowchart LR
    U[Attendee / Organizer Browser] -->|HTTPS| V[Next.js 15 App Router on Vercel sin1]
    V -->|Pooled DATABASE_URL| PGB[Neon PgBouncer Pooler]
    PGB --> DB[(Neon PostgreSQL ap-southeast-1)]
    MIG[Prisma Migrate CLI] -->|Direct DIRECT_URL| DB
    V -->|Create Order / Refund / Fetch| RZP[Razorpay TEST API]
    RZP -->|POST raw body + HMAC sig| WH["/api/webhooks/razorpay"]
    WH --> V
    CRON[Vercel Daily Cron] -->|Bearer CRON_SECRET| INT["/api/internal/cleanup & /reconcile"]
    INT --> V
```

### Key Design Guarantees
- **Single-round-trip atomic reservation (`reserve_seat_atomic`):** Locks rows in strict canonical order (`users → bookings id ASC → seats id ASC`) using `SELECT ... FOR UPDATE SKIP LOCKED`. Cuts ~8 network round-trips to **1**, eliminating connection-pool timeouts under 500 concurrent requests.
- **Database safety net:** Raw SQL partial unique indexes enforce **1 active booking per seat** and **1 active booking per user**, plus `CHECK` constraints enforce `amount_paise = 19900`, `seat_number BETWEEN 1 AND 100`, and fixed event rules.
- **One idempotent payment brain (`confirmPayment`):** Browser callback, `payment.captured` webhook, `order.paid` webhook, and reconciliation all share the exact same idempotent function.
- **Webhook retry & crash recovery:** `webhook_events` deduplicates `PROCESSED`/`IGNORED`, allows retries for `FAILED` and stale `RECEIVED` (>2 min), and returns HTTP `500` on failure so Razorpay retries.
- **No middleware auth reliance:** Every protected page and API calls `getCurrentUser()` (live DB role check) rather than relying on `withAuth` middleware (mitigating `CVE-2026-145493`). Emails are NFKC-normalized before validation/lookup/storage (mitigating `CVE-2026-73420`).
- **Serverless-safe PostgreSQL rate limiting:** Atomic `INSERT ... ON CONFLICT DO UPDATE` counters in `rate_limit_buckets`. Login limits key on **IP** and **IP + email** (never account-wide/permanent), so strangers cannot lock out public demo accounts.
- **Atomic check-in:** Single conditional `UPDATE ... WHERE status = 'CONFIRMED' AND checked_in_at IS NULL RETURNING ...`. Simultaneous scans yield **1 GREEN** and the rest **YELLOW** (with IST timestamp + scanner name).
- **Consistent IST formatting:** All UI timestamps explicitly use `Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata' })` so Vercel's UTC servers never render UTC times.

---

## Database Schema (PostgreSQL + Prisma)

| Table | Purpose | Key Constraints |
|---|---|---|
| `users` | Attendees, `DEMO_ORGANIZER`, `ORGANIZER` | `email` UNIQUE (NFKC-normalized lowercase) |
| `events` | Single Tagbase 2027 config | `slug` UNIQUE; `CHECK` enforces 100 seats, ₹199, 5-min hold |
| `seats` | 100 individual seat rows (`A-01`..`J-10`) | `(event_id, seat_number)` UNIQUE; `current_booking_id` UNIQUE; `CHECK 1..100` |
| `bookings` | Lifecycle state + separate check-in fields | Partial UNIQUE active seat & active user; `razorpay_order_id` UNIQUE; `ticket_token` UNIQUE; `CHECK amount_paise=19900` |
| `payments` | 1-to-many attempts & duplicate charges | `razorpay_payment_id` UNIQUE |
| `refunds` | Idempotent refund tracking & retry | `payment_id` UNIQUE; `idempotency_key` UNIQUE; `razorpay_refund_id` UNIQUE |
| `webhook_events` | Deduplication, retry & crash recovery | `event_id` UNIQUE; `status` (`RECEIVED/PROCESSED/IGNORED/FAILED`) |
| `audit_logs` | Check-ins, undos (w/ reason), refunds, reconciles | Indexed by `booking_id` and `action` |
| `rate_limit_buckets` | Atomic serverless rate-limit windows | PK `(key, window_start)`; indexed by `expires_at` |

---

## Local Setup (Fresh Clone)

```bash
git clone https://github.com/Ekla94/tagbase-2027.git
cd tagbase-2027
npm install
cp .env.example .env   # On Windows PowerShell: Copy-Item .env.example .env
# Fill in .env (see table below — never commit .env!)
npx prisma migrate deploy
npx prisma db seed
npm run dev
```

### Environment Variable Names

| Variable | Required in Vercel | Purpose |
|---|---|---|
| `DATABASE_URL` | Yes | Neon **pooled** URL (hostname contains `-pooler`) |
| `DIRECT_URL` | Yes | Neon **direct** URL for Prisma migrations |
| `NEXTAUTH_SECRET` | Yes | 32-byte random base64 secret for JWT signing |
| `NEXTAUTH_URL` | Yes | Local: `http://localhost:3000` · Live: `https://<app>.vercel.app` |
| `ORGANIZER_NAME`, `ORGANIZER_EMAIL`, `ORGANIZER_PASSWORD` | Yes | Private full organizer account (seed) |
| `EVALUATOR_NAME`, `EVALUATOR_EMAIL`, `EVALUATOR_PASSWORD` | No *(local scripts only)* | Separate temporary evaluator `ORGANIZER` account (published in README for Test Mode review; disable after review via `scripts/disable-evaluator.ts`) |
| `DEMO_ORGANIZER_NAME`, `DEMO_ORGANIZER_EMAIL`, `DEMO_ORGANIZER_PASSWORD` | Yes | View-only demo organizer account (seed) |
| `DEMO_ATTENDEE_NAME`, `DEMO_ATTENDEE_EMAIL`, `DEMO_ATTENDEE_PASSWORD` | Yes | Demo attendee account (seed) |
| `QR_SIGNING_SECRET` | Yes | 32-byte random hex secret for HMAC-signed QR payloads |
| `CRON_SECRET` | Yes | Bearer secret protecting `/api/internal/cleanup` & `/reconcile` |
| `RAZORPAY_KEY_ID` | Yes | Razorpay **Test Mode** key (`rzp_test_...`) |
| `RAZORPAY_KEY_SECRET` | Yes | Razorpay **Test Mode** secret |
| `RAZORPAY_WEBHOOK_SECRET` | Yes | HMAC secret matching Razorpay Dashboard webhook |
| `NEXT_PUBLIC_RAZORPAY_KEY_ID` | Yes | Public Test key ID for browser Checkout (matches `RAZORPAY_KEY_ID`) |
| `TEST_DATABASE_URL`, `TEST_DIRECT_URL` | **No** *(local tests only)* | Separate Neon test project for concurrency/mutation suites |

---

## Razorpay Test Mode Payment Steps

Click **Pay ₹199** on the checkout page to open Razorpay Checkout, then choose either **Netbanking** or **Card**. Verified against official Razorpay Test Mode docs — **no real money is charged, and you should never enter real card or bank details.**

If a payment fails, your booking stays `PENDING` and your **seat hold remains active** until the 5-minute countdown expires, so you can click **Pay ₹199** again to retry.

### Option 1: Netbanking (fastest)
1. In the checkout modal, select **Netbanking** and pick **any bank** from the list.
2. Razorpay opens a mock bank page with two buttons:
   - **Success** → simulates a successful payment and confirms your ticket.
   - **Failure** → simulates a failed payment (your seat hold stays active so you can retry).

### Option 2: Test Card
Do not assume the checkout popup shows test card details — enter these manually:
- **Card number (Indian Visa Debit):** `4100 2800 0000 1007` *(other official Indian test cards: Mastercard Credit `5555 5100 0008 1006`, Mastercard Prepaid `5180 2872 0009 1001`)*
- **Expiry:** Any future date (e.g., `12/30`)
- **CVV:** Any random 3-digit number (e.g., `123`)
- **Mock bank OTP page:**
  - **Success:** Enter any OTP with **4 to 10 digits** (e.g., `123456`) and submit.
  - **Failure:** Enter an OTP with **fewer than 4 digits** (e.g., `12`) and submit (your seat hold stays active so you can retry).

---

## Step-by-Step User Guides

### Attendee
1. Sign up at `/signup` or log in at `/login`.
2. On `/`, check live seat counts and click **Reserve Seat (₹199)**.
3. Complete Razorpay Test Checkout within 5 minutes (closing the popup keeps the hold; **Cancel Hold** releases it immediately).
4. Visit `/tickets` to inspect booking/payment/check-in/refund status and **Download QR PNG**.

### Organizer (`/organizer` & `/organizer/scan`)
- **Dashboard:** View live seats, gross/net revenue, refunds, mismatches, search/filter transactions, inspect audit log, click **Reconcile Pending Orders**, retry failed refunds, or **Export CSV** (formula-injection safe).
- **Camera Scanner (`/organizer/scan`):** Tap **Start Camera** (requires HTTPS on phones). Camera pauses immediately on decode so one scan sends one request; shows **GREEN** (valid), **YELLOW** (already used + IST time + scanner), or **RED** (invalid/tampered/not confirmed). Tap **Scan Next Ticket** to resume. Network errors show a neutral **Retry** card (never valid/invalid).
- **Manual Check-In & Undo:** Search attendee by name/email/booking ID after checking physical ID and click **Check In**. Mistaken check-ins can be undone with a **mandatory reason** (saved to `audit_logs`).

---

## Tests & Commands

```bash
npm run typecheck    # TypeScript check
npm run lint         # ESLint check
npm test             # Vitest unit tests (19/19 across phases 1–6)
npm run build        # prisma generate + next build
node scripts/check-secrets.mjs   # Scans working tree + full git history

# Database/load tests (REQUIRE isolated TEST_DATABASE_URL / TEST_DIRECT_URL!)
npx tsx --env-file=.env scripts/test-phase3-concurrency.ts
npx tsx --env-file=.env scripts/test-phase4-payments.ts
npx tsx --env-file=.env scripts/test-phase5-tickets.ts
npx tsx --env-file=.env scripts/test-phase6-organizer.ts
npx tsx --env-file=.env scripts/test-phase7-http-load.ts
```

---

## Edge-Case Matrix & Real Test Results

| Scenario | How It's Handled | Tested Result |
|---|---|---|
| 500 concurrent HTTP reservations | Single-RTT `reserve_seat_atomic` + `SKIP LOCKED` | **100 × `201`, 400 × `409 ALL_SEATS_HELD`, 0 errors, 0 dupes** (`wall=8.5s, p50=7.6s, p95=8.4s` locally on 1 process / 25-conn pool) |
| 50 users racing for last seat | `SKIP LOCKED` + partial unique indexes | **1 × `201`, 49 × `409 ALL_SEATS_HELD`, 0 errors** (`wall=888ms`) |
| Double click / two tabs | User row lock returns same unexpired `PENDING` booking | **1 created, 4 reused** with identical `holdExpiresAt` |
| Tab closed right after paying | Webhook confirms independently via `confirmPayment` | **Real Razorpay Test Mode:** `TB27-WLFJ75` confirmed by `WEBHOOK`, both `payment.captured` + `order.paid` `PROCESSED` |
| On-time Razorpay payment | Confirmed within 5-min hold | **Real Razorpay Test Mode:** `TB27-LEZX8H` confirmed in 26s (`PAYMENT_CONFIRMED`) |
| `payment.failed` | Logged in `payments`; never downgrades `CONFIRMED` or frees hold | **Verified real + mocked:** hold stays `PENDING` until expiry |
| Forged webhook / checkout signature | HMAC-SHA256 + `timingSafeEqual` on raw body | Rejected with **HTTP `400`** |
| Altered amount (100 paise) | Hardcoded `19900` server-side + DB `CHECK` + refund | Rejected, **not confirmed**, mismatch logged, refund queued |
| Duplicate & out-of-order webhooks | `webhook_events` dedup + idempotent `confirmPayment` | Single ticket; late `payment.failed` ignored on `CONFIRMED` |
| Webhook failure / crash | Returns HTTP `500` on error; retries `FAILED` & stale `RECEIVED` (>2 min) | Mocked: `500 → retry succeeds (attempts=2)`; stale `RECEIVED` recovered |
| Late payment (free seat) | Reassigns available seat and confirms | **Verified real** (`TB27-Q37CQS`, `TB27-S9EH65`) **+ mocked** |
| Late payment (sold out) | `REFUND_REQUIRED` (seat/ticket cleared) → auto-refund → `REFUNDED` | Mocked refund outage (`attempts=1`) → retry → `REFUNDED` (`attempts=2`) |
| Late payment vs. newer `PENDING` | Cancels unpaid newer `PENDING`, confirms paid old; if cancelled order is later paid → auto-refunded | **Mocked:** passed cleanly without breaking unique user constraint |
| Duplicate captured payment | Second payment ID auto-refunded (`DUPLICATE_PAYMENT`) | Mocked: original booking stays `CONFIRMED` |
| Simultaneous QR scans | Atomic single-row conditional `UPDATE` | **5 parallel scans → 1 GREEN, 4 YELLOW** (with IST time & scanner) |
| Forged / refunded QR | HMAC check + DB `ticket_token` lookup (`NULL` on refund) | Both rejected **`400 RED`** |
| Undo check-in | Mandatory ≥3-char reason + `CHECK_IN_UNDO` audit log | Short reason `400`; valid reason `200` + re-scan `GREEN` |
| Cross-user IDOR & RBAC | Server checks owner/role on every page & API | All 4 IDOR + 8 attendee→organizer + 5 `DEMO_ORGANIZER` write calls → **`403`** |
| CSV formula injection | Neutralizes leading `= + - @ \t \r` with `'` | `=CMD|' /C calc'!A0` exported safely as `'=CMD|' /C calc'!A0` |
| Public demo account brute force | Rate limited by IP & IP+email (never account-wide) | Attacker IP blocked; other IP logged into demo attendee cleanly |

---

## Technical Decisions & Trade-Offs

- **`reserve_seat_atomic` SQL function vs. pure Prisma interactive tx:** Before moving logic into Postgres, 500 concurrent requests hit **192 `P2024`/`P2028` pool timeouts** (11.0s) because each reserve made ~8 sequential RTTs over the internet. Moving the locked transaction into 1 SQL call dropped direct 500-user runs to **0 errors in 2.45s**. *Trade-off:* business logic lives partially in a SQL migration instead of only TypeScript.
- **`next-auth` v4 on Next.js 15.5 (not Next 16 / v5 beta):** v4 is stable and officially supports Next 12–15 without `--legacy-peer-deps`. Known v4 CVEs (`CVE-2026-145493`, `CVE-2026-73420`) are mitigated by avoiding `withAuth` middleware and applying NFKC email normalization.
- **Neon PostgreSQL vs. Supabase:** Neon free tier scales to zero and auto-wakes (~300–500ms) instead of hard-pausing after 7 days; offers 1 GB storage, 100 projects, and built-in PgBouncer (`-pooler`).
- **PostgreSQL rate limits vs. Redis:** Zero extra service on free tier and works across stateless Vercel functions, at the cost of 1–2 tiny DB writes per protected request.
- **Vercel Hobby cron limits:** Legacy Hobby crons run at most once daily (`vercel.json`: cleanup `03:00 UTC`, reconcile `03:30 UTC`). Lazy expiry on every read/write + the organizer **Reconcile** button cover real-time recovery.

---

## Venue Internet Failure Backup Plan

1. **30 min before doors open:** Full organizer exports the confirmed attendee CSV onto two offline devices (plus printed copy).
2. **Hotspot failover:** Keep a backup SIM/mobile hotspot ready at Anna Auditorium.
3. **Offline mode:** Split master sheet A–M / N–Z across two desks; verify physical ID + Booking ID + Seat and mark admitted with timestamp + volunteer initials.
4. **Sync back:** Record every offline check-in via `/organizer/scan` manual search once internet returns.

---

## Known Limitations

- **Neon Free cold starts:** First query after 5 min idle takes ~300–500ms.
- **Hobby cron cadence:** Daily built-in cron only (sub-daily reconciliation requires the organizer button or an external scheduler hitting `/api/internal/reconcile` with `CRON_SECRET`).
- **HTTPS required for camera:** Mobile browsers block `getUserMedia` on plain `http://` LAN IPs (use Vercel HTTPS or VS Code dev tunnel).
- **Dependency audit:** `npm audit` reports 0 critical, 1 moderate (`next@15.5.31` build-time `postcss`), and 5 high (`prisma@6.19.3` dev-only `@prisma/config`) — none are runtime user-input paths.
- **Local vs. Vercel latency:** Local HTTP load testing queued 500 requests through one Node process (25 pooled connections, India → Singapore ~50ms RTT); Vercel scales horizontally in `sin1` against Neon's 10,000-connection PgBouncer pool.
- **Pre-submission cleanup:** Use `npx tsx --env-file=.env scripts/cleanup-test-data.ts` (dry run by default; pass `--confirm` only after review) to remove explicit test accounts without touching the 3 seeded accounts.

---

## Security

No web app is unhackable. These are the concrete protections currently in place and the residual risks to understand:

- **Auth & Sessions:** `next-auth` v4 JWT sessions (`24h` expiry) with explicit `HttpOnly`, `SameSite=Lax`, and HTTPS `Secure` cookies (`__Secure-` prefix on Vercel/HTTPS). Passwords hashed with bcrypt (`cost 12`). New signups require **10+ characters with uppercase, lowercase, and a number**, reject common weak passwords, normalize emails with NFKC, and hardcode `role = ATTENDEE`. There is no self-service password-change or profile-delete endpoint, so the public demo accounts cannot lock out or harm other users.
- **Role-Based Access & Public Demo Isolation:** Every protected page and API calls `getCurrentUser()` against PostgreSQL directly (no `withAuth` middleware). JWT sessions include a SHA-256 fingerprint of the user's password hash (`pwdVer`), so rotating a password immediately invalidates all previously issued sessions. Staff accounts cannot reserve seats (`403`). `DEMO_ORGANIZER` is **strictly view-only**: **names and emails are masked server-side** (`A*** M***`, `ra***@v***.ac.in`), raw name/email search is blocked, and check-in (QR and manual), undo, reconcile, refund retry, and CSV export all return `403`. Ticket QR endpoints are strictly owner-only (`403` for everyone else, including organizers).
- **Temporary Evaluator Account:** For Test Mode evaluation only, a separate `ORGANIZER` account is published above in this README; the owner's primary `ORGANIZER` credentials are never published. Run `scripts/disable-evaluator.ts --confirm` after evaluation to rotate its password hash and invalidate all active sessions immediately via `pwdVer`.
- **Rate Limiting (Campus Wi-Fi Friendly):** Atomic PostgreSQL rate limits (`rate_limit_buckets`) scoped by IP and IP+email — never account-wide or permanent, so strangers cannot lock out public demo accounts and students behind shared campus NAT are not blocked prematurely. IP extraction trusts `x-vercel-forwarded-for`, then `x-real-ip`, then the **rightmost** valid `x-forwarded-for` entry to resist spoofed prefixes.
- **CSRF, Redirects & Input Limits:** Custom state-changing `POST` routes verify `Sec-Fetch-Site` and `Origin` via `verifySameOrigin()`. Login `callbackUrl` is sanitized server- and client-side to block `//`, `\`, control characters, and external URLs. JSON bodies are capped at `64 KB` (`413`), and Razorpay webhooks at `1 MB` (`413`).
- **Headers:** `Content-Security-Policy` (scoped to self-hosted fonts, Razorpay Checkout, and camera preview; `frame-ancestors 'none'`, `object-src 'none'`), `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(self), microphone=(), geolocation=()`, `Cross-Origin-Opener-Policy: same-origin-allow-popups`, and `X-Permitted-Cross-Domain-Policies: none`.
- **SQL, XSS, CSV & Payments:** Zero `$queryRawUnsafe`/`$executeRawUnsafe` calls; all raw queries use parameterized Prisma tags. React auto-escapes output (the only `dangerouslySetInnerHTML` is the static hardcoded theme-init snippet in `layout.tsx`). CSV exports neutralize formula prefixes (`= + - @ \t \r`). Test-only Razorpay keys (`rzp_test_`) and hardcoded `19900` paise INR are enforced server-side; checkout and raw-body webhook HMAC signatures use `crypto.timingSafeEqual`. QR tokens contain only a signed random secret (`tb1.<random>.<hmac>`) with zero personal data.
- **Remaining Risks / Honest Limitations:**
  - CSP keeps `'unsafe-inline'` for `script-src` and `style-src` because Next.js RSC inline hydration scripts, the pre-paint theme script, and Razorpay Checkout require it without per-request nonces.
  - `npm audit` reports 0 critical, 1 moderate (`next@15.5.31` build-time `postcss`), and 5 high (dev-only `@prisma/config` transitive packages); fixing them requires forced major upgrades (`next@16`, `prisma@8`) which were intentionally skipped for compatibility.
  - Signup returns `409` on duplicate email (with a generic message), so status-code timing/existence checks are still theoretically possible without email verification.
  - Keep **Vercel Deployment Protection / Password** off only as needed for the Razorpay webhook, and rotate secrets immediately if `.env` or a device is ever exposed.
