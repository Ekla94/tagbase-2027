-- Single-round-trip atomic reservation function.
-- Keeps the exact same canonical lock order:
--   1) users (FOR UPDATE)
--   2) bookings (ORDER BY id ASC FOR UPDATE)
--   3) seats (ORDER BY id/seat_number ASC FOR UPDATE [SKIP LOCKED])
-- Runs inside PostgreSQL as one implicit transaction (1 network RTT instead of ~8),
-- preventing connection pool exhaustion (P2024) under high concurrent demand.

CREATE OR REPLACE FUNCTION "reserve_seat_atomic"(
  p_user_id TEXT,
  p_event_slug TEXT,
  p_new_booking_id TEXT,
  p_new_booking_code TEXT
)
RETURNS TABLE (
  outcome TEXT,
  reused BOOLEAN,
  expired_previous BOOLEAN,
  booking_id TEXT,
  booking_code TEXT,
  event_id TEXT,
  seat_id TEXT,
  seat_label TEXT,
  original_seat_number INT,
  status TEXT,
  amount_paise INT,
  razorpay_order_id TEXT,
  hold_expires_at TIMESTAMP,
  checked_in_at TIMESTAMP,
  created_at TIMESTAMP,
  server_time TIMESTAMP,
  total_seats INT,
  available_seats INT,
  held_seats INT,
  confirmed_seats INT
)
LANGUAGE plpgsql
AS $$
DECLARE
  v_now TIMESTAMP := (NOW() AT TIME ZONE 'UTC');
  v_role "Role";
  v_event RECORD;
  v_active RECORD;
  v_expired_ids TEXT[] := ARRAY[]::TEXT[];
  v_expired_seat_ids TEXT[] := ARRAY[]::TEXT[];
  v_expired_prev BOOLEAN := FALSE;
  v_has_failed BOOLEAN;
  v_next_status "BookingStatus";
  v_seat_id TEXT;
  v_seat_number INT;
  v_seat_label TEXT;
  v_stale_exists BOOLEAN;
  v_stale_b_ids TEXT[];
  v_stale_s_ids TEXT[];
  v_stale_rec RECORD;
  v_has_captured BOOLEAN;
  v_total INT;
  v_avail INT;
  v_held INT;
  v_conf INT;
  v_ins RECORD;
BEGIN
  -- 0. Fetch immutable event metadata
  SELECT e."id", e."price_paise", e."total_seats", e."hold_minutes"
    INTO v_event
  FROM "events" e
  WHERE e."slug" = p_event_slug;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      'EVENT_NOT_FOUND'::TEXT, FALSE, FALSE,
      NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::INT,
      NULL::TEXT, NULL::INT, NULL::TEXT, NULL::TIMESTAMP, NULL::TIMESTAMP, NULL::TIMESTAMP,
      v_now, 0, 0, 0, 0;
    RETURN;
  END IF;

  -- 1. Lock caller's user row first (canonical order: users -> bookings -> seats).
  SELECT u."role" INTO v_role
  FROM "users" u
  WHERE u."id" = p_user_id
  FOR UPDATE;

  IF NOT FOUND OR v_role = 'DEMO_ORGANIZER' THEN
    RETURN QUERY SELECT
      'FORBIDDEN_ROLE'::TEXT, FALSE, FALSE,
      NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::INT,
      NULL::TEXT, NULL::INT, NULL::TEXT, NULL::TIMESTAMP, NULL::TIMESTAMP, NULL::TIMESTAMP,
      v_now, 0, 0, 0, 0;
    RETURN;
  END IF;

  -- 2. Lock all active bookings for this user & event in canonical id ASC order.
  FOR v_active IN
    SELECT b.*, (b."hold_expires_at" <= v_now) AS is_expired
    FROM "bookings" b
    WHERE b."user_id" = p_user_id
      AND b."event_id" = v_event."id"
      AND b."status" IN ('PENDING', 'CONFIRMED')
    ORDER BY b."id" ASC
    FOR UPDATE
  LOOP
    IF v_active."status" = 'CONFIRMED' THEN
      RETURN QUERY SELECT
        'ALREADY_CONFIRMED'::TEXT, FALSE, FALSE,
        NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::INT,
        NULL::TEXT, NULL::INT, NULL::TEXT, NULL::TIMESTAMP, NULL::TIMESTAMP, NULL::TIMESTAMP,
        v_now, 0, 0, 0, 0;
      RETURN;
    END IF;

    IF v_active."status" = 'PENDING' AND NOT v_active.is_expired THEN
      -- Valid PENDING booking -> return as-is WITHOUT extending hold_expires_at!
      SELECT s."label" INTO v_seat_label
      FROM "seats" s
      WHERE s."id" = v_active."seat_id";

      RETURN QUERY SELECT
        'OK'::TEXT, TRUE, FALSE,
        v_active."id", v_active."booking_code", v_active."event_id",
        v_active."seat_id", v_seat_label, v_active."original_seat_number",
        v_active."status"::TEXT, v_active."amount_paise", v_active."razorpay_order_id",
        v_active."hold_expires_at"::TIMESTAMP, v_active."checked_in_at"::TIMESTAMP,
        v_active."created_at"::TIMESTAMP, v_now, 0, 0, 0, 0;
      RETURN;
    END IF;

    -- Expired PENDING booking owned by this user
    v_expired_prev := TRUE;
    v_expired_ids := array_append(v_expired_ids, v_active."id");
    IF v_active."seat_id" IS NOT NULL THEN
      v_expired_seat_ids := array_append(v_expired_seat_ids, v_active."seat_id");
    END IF;
  END LOOP;

  IF v_expired_prev THEN
    -- Lock own expired seats in id ASC order and release them
    IF array_length(v_expired_seat_ids, 1) > 0 THEN
      PERFORM 1
      FROM "seats" s
      WHERE s."id" = ANY(v_expired_seat_ids)
      ORDER BY s."id" ASC
      FOR UPDATE;

      UPDATE "seats" s
      SET "status" = 'AVAILABLE',
          "current_booking_id" = NULL,
          "hold_expires_at" = NULL,
          "updated_at" = NOW()
      WHERE s."id" = ANY(v_expired_seat_ids)
        AND s."status" = 'HELD'
        AND s."current_booking_id" = ANY(v_expired_ids);
    END IF;

    FOR i IN 1 .. array_length(v_expired_ids, 1) LOOP
      SELECT EXISTS (
        SELECT 1 FROM "payments" p
        WHERE p."booking_id" = v_expired_ids[i]
          AND p."status" = 'FAILED'
      ) INTO v_has_failed;

      v_next_status := CASE WHEN v_has_failed THEN 'FAILED'::"BookingStatus" ELSE 'EXPIRED'::"BookingStatus" END;

      UPDATE "bookings" b
      SET "status" = v_next_status,
          "seat_id" = NULL,
          "ticket_token" = NULL,
          "ticket_issued_at" = NULL,
          "updated_at" = NOW()
      WHERE b."id" = v_expired_ids[i];
    END LOOP;
  END IF;

  -- 3. Pick one AVAILABLE seat with SELECT ... FOR UPDATE SKIP LOCKED
  SELECT s."id", s."seat_number", s."label"
    INTO v_seat_id, v_seat_number, v_seat_label
  FROM "seats" s
  WHERE s."event_id" = v_event."id"
    AND s."status" = 'AVAILABLE'
  ORDER BY s."seat_number" ASC
  LIMIT 1
  FOR UPDATE SKIP LOCKED;

  -- 4. Only if no AVAILABLE seat was found, check if any stale holds actually exist.
  --    When all 100 seats are actively held/confirmed (no stale holds), skip cleanup immediately!
  IF v_seat_id IS NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM "bookings" b
      WHERE b."event_id" = v_event."id"
        AND b."status" = 'PENDING'
        AND b."hold_expires_at" <= v_now
      UNION ALL
      SELECT 1 FROM "seats" s
      WHERE s."event_id" = v_event."id"
        AND s."status" = 'HELD'
        AND s."hold_expires_at" <= v_now
      LIMIT 1
    ) INTO v_stale_exists;

    IF v_stale_exists THEN
      -- Deadlock-free SKIP LOCKED cleanup in canonical order: bookings (id ASC) -> seats (id ASC)
      v_stale_b_ids := ARRAY[]::TEXT[];
      v_stale_s_ids := ARRAY[]::TEXT[];

      FOR v_stale_rec IN
        SELECT b."id", b."seat_id"
        FROM "bookings" b
        WHERE b."event_id" = v_event."id"
          AND b."status" = 'PENDING'
          AND b."hold_expires_at" <= v_now
        ORDER BY b."id" ASC
        LIMIT 20
        FOR UPDATE SKIP LOCKED
      LOOP
        SELECT EXISTS (
          SELECT 1 FROM "payments" p
          WHERE p."booking_id" = v_stale_rec."id"
            AND p."status" = 'CAPTURED'
        ) INTO v_has_captured;

        IF NOT v_has_captured THEN
          v_stale_b_ids := array_append(v_stale_b_ids, v_stale_rec."id");
          IF v_stale_rec."seat_id" IS NOT NULL THEN
            v_stale_s_ids := array_append(v_stale_s_ids, v_stale_rec."seat_id");
          END IF;
        END IF;
      END LOOP;

      IF array_length(v_stale_b_ids, 1) > 0 THEN
        IF array_length(v_stale_s_ids, 1) > 0 THEN
          UPDATE "seats" s
          SET "status" = 'AVAILABLE',
              "current_booking_id" = NULL,
              "hold_expires_at" = NULL,
              "updated_at" = NOW()
          WHERE s."id" IN (
            SELECT s2."id"
            FROM "seats" s2
            WHERE s2."id" = ANY(v_stale_s_ids)
              AND s2."status" = 'HELD'
              AND s2."hold_expires_at" <= v_now
              AND s2."current_booking_id" = ANY(v_stale_b_ids)
            ORDER BY s2."id" ASC
            FOR UPDATE SKIP LOCKED
          );
        END IF;

        FOR i IN 1 .. array_length(v_stale_b_ids, 1) LOOP
          -- Only expire if its seat is no longer held by it
          IF NOT EXISTS (
            SELECT 1 FROM "seats" s
            WHERE s."current_booking_id" = v_stale_b_ids[i]
              AND s."status" = 'HELD'
          ) THEN
            SELECT EXISTS (
              SELECT 1 FROM "payments" p
              WHERE p."booking_id" = v_stale_b_ids[i]
                AND p."status" = 'FAILED'
            ) INTO v_has_failed;

            v_next_status := CASE WHEN v_has_failed THEN 'FAILED'::"BookingStatus" ELSE 'EXPIRED'::"BookingStatus" END;

            UPDATE "bookings" b
            SET "status" = v_next_status,
                "seat_id" = NULL,
                "ticket_token" = NULL,
                "ticket_issued_at" = NULL,
                "updated_at" = NOW()
            WHERE b."id" = v_stale_b_ids[i];
          END IF;
        END LOOP;
      END IF;

      -- Release orphan expired HELD seats
      UPDATE "seats" s
      SET "status" = 'AVAILABLE',
          "current_booking_id" = NULL,
          "hold_expires_at" = NULL,
          "updated_at" = NOW()
      WHERE s."id" IN (
        SELECT s2."id"
        FROM "seats" s2
        LEFT JOIN "bookings" b2 ON b2."id" = s2."current_booking_id"
        WHERE s2."event_id" = v_event."id"
          AND s2."status" = 'HELD'
          AND s2."hold_expires_at" <= v_now
          AND (b2."id" IS NULL OR b2."status" <> 'PENDING')
        ORDER BY s2."id" ASC
        LIMIT 20
        FOR UPDATE OF s2 SKIP LOCKED
      );

      -- Retry seat selection once
      SELECT s."id", s."seat_number", s."label"
        INTO v_seat_id, v_seat_number, v_seat_label
      FROM "seats" s
      WHERE s."event_id" = v_event."id"
        AND s."status" = 'AVAILABLE'
      ORDER BY s."seat_number" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED;
    END IF;
  END IF;

  -- 5. Still no seat -> return live counts with ALL_SEATS_HELD or SOLD_OUT
  IF v_seat_id IS NULL THEN
    SELECT
      COUNT(*)::INT,
      COUNT(*) FILTER (
        WHERE s."status" = 'AVAILABLE'
           OR (s."status" = 'HELD' AND s."hold_expires_at" <= v_now)
      )::INT,
      COUNT(*) FILTER (
        WHERE s."status" = 'HELD' AND s."hold_expires_at" > v_now
      )::INT,
      COUNT(*) FILTER (
        WHERE s."status" = 'CONFIRMED'
      )::INT
      INTO v_total, v_avail, v_held, v_conf
    FROM "seats" s
    WHERE s."event_id" = v_event."id";

    RETURN QUERY SELECT
      CASE WHEN (v_held > 0 OR v_avail > 0) THEN 'ALL_SEATS_HELD' ELSE 'SOLD_OUT' END::TEXT,
      FALSE, v_expired_prev,
      NULL::TEXT, NULL::TEXT, v_event."id", NULL::TEXT, NULL::TEXT, NULL::INT,
      NULL::TEXT, NULL::INT, NULL::TEXT, NULL::TIMESTAMP, NULL::TIMESTAMP, NULL::TIMESTAMP,
      v_now, v_total, v_avail, v_held, v_conf;
    RETURN;
  END IF;

  -- 6. Insert PENDING booking and mark locked seat HELD
  INSERT INTO "bookings" (
    "id", "booking_code", "event_id", "user_id", "seat_id",
    "original_seat_number", "status", "amount_paise",
    "hold_expires_at", "created_at", "updated_at"
  )
  VALUES (
    p_new_booking_id, p_new_booking_code, v_event."id", p_user_id, v_seat_id,
    v_seat_number, 'PENDING', v_event."price_paise",
    (v_now + make_interval(mins => v_event."hold_minutes"))::TIMESTAMP,
    v_now::TIMESTAMP, v_now::TIMESTAMP
  )
  RETURNING * INTO v_ins;

  UPDATE "seats" s
  SET "status" = 'HELD',
      "current_booking_id" = v_ins."id",
      "hold_expires_at" = v_ins."hold_expires_at",
      "updated_at" = NOW()
  WHERE s."id" = v_seat_id;

  RETURN QUERY SELECT
    'OK'::TEXT, FALSE, v_expired_prev,
    v_ins."id", v_ins."booking_code", v_ins."event_id",
    v_ins."seat_id", v_seat_label, v_ins."original_seat_number",
    v_ins."status"::TEXT, v_ins."amount_paise", v_ins."razorpay_order_id",
    v_ins."hold_expires_at"::TIMESTAMP, v_ins."checked_in_at"::TIMESTAMP,
    v_ins."created_at"::TIMESTAMP, v_now, 0, 0, 0, 0;
END;
$$;
