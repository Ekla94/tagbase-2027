import Link from "next/link";
import { redirect } from "next/navigation";
import { ScannerClient } from "@/components/ScannerClient";
import { getCurrentUser } from "@/lib/auth";
import {
  canViewOrganizerDashboard,
  getOrganizerPermissions,
} from "@/lib/permissions";

export const dynamic = "force-dynamic";

export default async function OrganizerScanPage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login?callbackUrl=/organizer/scan");
  }

  if (!canViewOrganizerDashboard(user.role)) {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-center">
        <div className="rounded-2xl border border-red-200 bg-white p-8 shadow-sm">
          <h1 className="text-2xl font-bold text-red-700">403 — Forbidden</h1>
          <p className="mt-3 text-sm text-slate-600">
            Organizer access is required to use the venue gate scanner.
          </p>
          <Link
            href="/"
            className="mt-6 inline-block rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white"
          >
            Back to event page
          </Link>
        </div>
      </main>
    );
  }

  const permissions = getOrganizerPermissions(user.role);

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <ScannerClient permissions={permissions} />
    </main>
  );
}
