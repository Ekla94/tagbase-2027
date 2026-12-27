import { Role } from "@prisma/client";
import { maskEmail, maskName } from "./validation";

export function canReserveSeat(role: Role): boolean {
  return role === Role.ATTENDEE;
}

export function canViewOrganizerDashboard(role: Role): boolean {
  return role === Role.ORGANIZER || role === Role.DEMO_ORGANIZER;
}

export function canScanCheckIn(role: Role): boolean {
  return role === Role.ORGANIZER || role === Role.DEMO_ORGANIZER;
}

export function canPerformOrganizerWriteAction(role: Role): boolean {
  return role === Role.ORGANIZER;
}

export function canExportOrganizerData(role: Role): boolean {
  return role === Role.ORGANIZER;
}

export function canSeeUnmaskedEmails(role: Role): boolean {
  return role === Role.ORGANIZER;
}

export function formatEmailForViewer(email: string, viewerRole: Role): string {
  return canSeeUnmaskedEmails(viewerRole) ? email : maskEmail(email);
}

export function formatNameForViewer(name: string, viewerRole: Role): string {
  return canSeeUnmaskedEmails(viewerRole) ? name : maskName(name);
}

export function getOrganizerPermissions(role: Role) {
  return {
    canView: canViewOrganizerDashboard(role),
    canScan: canScanCheckIn(role),
    canWrite: canPerformOrganizerWriteAction(role),
    canExport: canExportOrganizerData(role),
    canSeeUnmaskedEmails: canSeeUnmaskedEmails(role),
    isDemoOrganizer: role === Role.DEMO_ORGANIZER,
  };
}
