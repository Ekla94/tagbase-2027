export const EVENT_SLUG = "tagbase-2027";
export const EVENT_NAME = "Tagbase 2027";
export const EVENT_DESCRIPTION =
  "VIT Vellore's flagship college fest evening featuring live talks, interactive showcases, and community experiences at Anna Auditorium.";
export const EVENT_VENUE = "Anna Auditorium, VIT Vellore";
// 24 February 2027, 5:00 PM IST (UTC+05:30) = 2027-02-24T11:30:00Z
export const EVENT_STARTS_AT_ISO = "2027-02-24T17:00:00+05:30";
export const EVENT_TIMEZONE = "Asia/Kolkata";

export const TOTAL_SEATS = 100;
export const TICKET_PRICE_PAISE = 19900; // ₹199.00
export const TICKET_PRICE_INR = 199;
export const TICKET_CURRENCY = "INR";
export const HOLD_MINUTES = 5;
export const HOLD_DURATION_MS = HOLD_MINUTES * 60 * 1000;

export function seatLabelForNumber(seatNumber: number): string {
  const rowIndex = Math.floor((seatNumber - 1) / 10);
  const colNumber = ((seatNumber - 1) % 10) + 1;
  const rowLetter = String.fromCharCode(65 + rowIndex); // A..J
  return `${rowLetter}-${String(colNumber).padStart(2, "0")}`;
}
