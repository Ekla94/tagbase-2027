import Link from "next/link";
import { redirect } from "next/navigation";
import { OrganizerDashboardClient } from "@/components/OrganizerDashboardClient";
import { getCurrentUser } from "@/lib/auth";
import { EVENT_NAME, EVENT_STARTS_AT_ISO } from "@/lib/constants";
import { formatDateTimeIST } from "@/lib/format";
import {
  canViewOrganizerDashboard,
  getOrganizerPermissions,
} from "@/lib/permissions";

export const dynamic = "force-dynamic";

export default async function OrganizerPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login?callbackUrl=/organizer");
  }

  if (!canViewOrganizerDashboard(user.role)) {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-center">
        <div className="rounded-2xl border border-red-200 bg-white p-8 shadow-sm">
          <h1 className="text-2xl font-bold text-red-700">403 — Forbidden</h1>
          <p className="mt-3 text-sm text-slate-600">
            Your account ({user.role}) does not have access to the organizer
            dashboard.
          </p>
          <Link
            href="/"
            className="mt-6 inline-block rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            Back to event page
          </Link>
        </div>
      </main>
    );
  }

  const permissions = getOrganizerPermissions(user.role);

  return (
    <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
      <OrganizerDashboardClient
        permissions={permissions}
        eventName={EVENT_NAME}
        eventDateLabel={formatDateTimeIST(EVENT_STARTS_AT_ISO)}
      />
    </main>
  );
}
