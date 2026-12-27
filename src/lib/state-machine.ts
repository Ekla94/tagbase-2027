import { BookingStatus } from "@prisma/client";

/**
 * Explicit allow-list of Booking status transitions.
 * Check-in state is tracked separately (checkedInAt / checkedInById).
 */
export const ALLOWED_BOOKING_TRANSITIONS: Record<
  BookingStatus,
  readonly BookingStatus[]
> = {
  PENDING: ["CONFIRMED", "EXPIRED", "CANCELLED", "FAILED"],
  CONFIRMED: ["REFUND_REQUIRED"],
  EXPIRED: ["CONFIRMED", "REFUND_REQUIRED"],
  CANCELLED: ["CONFIRMED", "REFUND_REQUIRED"],
  FAILED: ["CONFIRMED", "REFUND_REQUIRED"],
  REFUND_REQUIRED: ["REFUNDED"],
  REFUNDED: [],
};

export function canTransitionBooking(
  from: BookingStatus,
  to: BookingStatus
): boolean {
  if (from === to) return false;
  return ALLOWED_BOOKING_TRANSITIONS[from].includes(to);
}

export function assertValidBookingTransition(
  from: BookingStatus,
  to: BookingStatus
): void {
  if (!canTransitionBooking(from, to)) {
    throw new Error(`Invalid booking state transition: ${from} -> ${to}`);
  }
}

export const ACTIVE_BOOKING_STATUSES: readonly BookingStatus[] = [
  "PENDING",
  "CONFIRMED",
];
