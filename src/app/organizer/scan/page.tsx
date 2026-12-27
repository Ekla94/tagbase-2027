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
      <main className="mx-auto max-w-xl px-4 py-16">
        <div className="border-l-4 border-status-bad bg-surface p-6 sm:p-8">
          <p className="font-mono text-xs uppercase tracking-[0.14em] text-status-bad-text">
            403 · Forbidden
          </p>
          <h1 className="mt-2 font-poster text-3xl uppercase text-fg">
            Organizer access required
          </h1>
          <Link
            href="/"
            className="mt-6 inline-flex min-h-[44px] items-center rounded-[2px] bg-vermilion px-4 py-2 text-sm font-bold uppercase tracking-[0.05em] text-vermilion-ink hover:bg-vermilion-hover"
          >
            Back to event
          </Link>
        </div>
      </main>
    );
  }

  const permissions = getOrganizerPermissions(user.role);

  return (
    <main className="mx-auto max-w-3xl px-4 py-6 sm:px-6 sm:py-8">
      <ScannerClient permissions={permissions} />
    </main>
  );
}
