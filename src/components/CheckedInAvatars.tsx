"use client";

import { useState } from "react";
import { initialsFromName } from "./ui-format";

export interface CheckedInAttendeeChip {
  id: string;
  name: string;
  bookingCode: string;
  checkedInAt: string;
}

/**
 * Micro-interaction 5: Avatar fan-out of recently checked-in attendees.
 * Uses only data already received by /organizer; respects demo masking (zero emails used).
 * Hidden completely when empty.
 */
export function CheckedInAvatars({
  attendees,
}: {
  attendees: CheckedInAttendeeChip[];
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [tapped, setTapped] = useState(false);
  const recent = attendees.slice(0, 6);

  if (recent.length === 0) return null;

  const expanded = hovered || focused || tapped;

  return (
    <div
      className="flex flex-wrap items-center gap-3"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={`${recent.length} recently checked-in attendees. Toggle to ${
          expanded ? "collapse" : "expand"
        }.`}
        onClick={() => setTapped((prev) => !prev)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        className="flex min-h-[44px] items-center"
      >
        {recent.map((a, idx) => {
          const offset = expanded ? idx * 6 : idx * -10;
          return (
            <span
              key={a.id}
              title={`${a.name} (${a.bookingCode})`}
              style={{
                transform: `translateX(${offset}px)`,
                zIndex: recent.length - idx,
              }}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center border-2 border-bg bg-ticket font-mono text-[11px] font-semibold text-ticket-fg transition-transform duration-200 ease-out"
            >
              {initialsFromName(a.name)}
            </span>
          );
        })}
      </button>

      {expanded && (
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
          {recent.map((a) => (
            <li key={a.id}>
              <span className="font-medium text-fg">{a.name}</span>{" "}
              <span className="font-mono text-[10px]">({a.bookingCode})</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
