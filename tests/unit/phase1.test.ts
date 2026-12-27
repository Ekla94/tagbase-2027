import { describe, expect, it } from "vitest";
import {
  EVENT_STARTS_AT_ISO,
  HOLD_MINUTES,
  TICKET_PRICE_PAISE,
  TOTAL_SEATS,
  seatLabelForNumber,
} from "@/lib/constants";
import { formatDateTimeIST, formatINRFromPaise } from "@/lib/format";
import { canTransitionBooking } from "@/lib/state-machine";

describe("Phase 1 foundation helpers", () => {
  it("pins fixed event rules correctly", () => {
    expect(TOTAL_SEATS).toBe(100);
    expect(TICKET_PRICE_PAISE).toBe(19900);
    expect(HOLD_MINUTES).toBe(5);
  });

  it("formats seat labels across rows A-J", () => {
    expect(seatLabelForNumber(1)).toBe("A-01");
    expect(seatLabelForNumber(10)).toBe("A-10");
    expect(seatLabelForNumber(11)).toBe("B-01");
    expect(seatLabelForNumber(100)).toBe("J-10");
  });

  it("formats event date/time explicitly in IST regardless of host timezone", () => {
    const formatted = formatDateTimeIST(EVENT_STARTS_AT_ISO);
    expect(formatted).toContain("24");
    expect(formatted).toContain("Feb");
    expect(formatted).toContain("2027");
    expect(formatted.toLowerCase()).toContain("5:00");
    expect(formatted.toLowerCase()).toContain("pm");
    expect(formatted).toContain("IST");
  });

  it("formats INR price from paise", () => {
    expect(formatINRFromPaise(19900)).toBe("₹199");
  });

  it("enforces allowed booking state machine transitions", () => {
    expect(canTransitionBooking("PENDING", "CONFIRMED")).toBe(true);
    expect(canTransitionBooking("PENDING", "EXPIRED")).toBe(true);
    expect(canTransitionBooking("PENDING", "CANCELLED")).toBe(true);
    expect(canTransitionBooking("PENDING", "FAILED")).toBe(true);
    expect(canTransitionBooking("EXPIRED", "CONFIRMED")).toBe(true);
    expect(canTransitionBooking("EXPIRED", "REFUND_REQUIRED")).toBe(true);
    expect(canTransitionBooking("REFUND_REQUIRED", "REFUNDED")).toBe(true);

    // Disallowed transitions
    expect(canTransitionBooking("CONFIRMED", "FAILED")).toBe(false);
    expect(canTransitionBooking("CONFIRMED", "EXPIRED")).toBe(false);
    expect(canTransitionBooking("CONFIRMED", "CANCELLED")).toBe(false);
    expect(canTransitionBooking("REFUNDED", "CONFIRMED")).toBe(false);
    expect(canTransitionBooking("PENDING", "PENDING")).toBe(false);
  });
});
