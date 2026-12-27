import { EVENT_TIMEZONE } from "./constants";

const istDateTimeFormatter = new Intl.DateTimeFormat("en-IN", {
  timeZone: EVENT_TIMEZONE,
  weekday: "short",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: true,
});

const istDateFormatter = new Intl.DateTimeFormat("en-IN", {
  timeZone: EVENT_TIMEZONE,
  day: "2-digit",
  month: "long",
  year: "numeric",
});

const istTimeFormatter = new Intl.DateTimeFormat("en-IN", {
  timeZone: EVENT_TIMEZONE,
  hour: "2-digit",
  minute: "2-digit",
  hour12: true,
});

const istTimestampFormatter = new Intl.DateTimeFormat("en-IN", {
  timeZone: EVENT_TIMEZONE,
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: true,
});

export function formatDateTimeIST(value: Date | string): string {
  const date = typeof value === "string" ? new Date(value) : value;
  return `${istDateTimeFormatter.format(date)} IST`;
}

export function formatDateIST(value: Date | string): string {
  const date = typeof value === "string" ? new Date(value) : value;
  return istDateFormatter.format(date);
}

export function formatTimeIST(value: Date | string): string {
  const date = typeof value === "string" ? new Date(value) : value;
  return `${istTimeFormatter.format(date)} IST`;
}

export function formatTimestampIST(value: Date | string): string {
  const date = typeof value === "string" ? new Date(value) : value;
  return `${istTimestampFormatter.format(date)} IST`;
}

export function formatINRFromPaise(paise: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(paise / 100);
}
