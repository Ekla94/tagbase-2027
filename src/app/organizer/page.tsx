import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { EVENT_SLUG } from "@/lib/constants";
import { prisma } from "@/lib/db";
import { formatDateTimeIST } from "@/lib/format";
import {
  canViewOrganizerDashboard,
  formatEmailForViewer,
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
  const event = await prisma.event.findUnique({ where: { slug: EVENT_SLUG } });

  const [available, held, confirmed, users] = event
    ? await Promise.all([
        prisma.seat.count({ where: { eventId: event.id, status: "AVAILABLE" } }),
        prisma.seat.count({ where: { eventId: event.id, status: "HELD" } }),
        prisma.seat.count({ where: { eventId: event.id, status: "CONFIRMED" } }),
        prisma.user.findMany({
          orderBy: { createdAt: "desc" },
          take: 25,
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            createdAt: true,
          },
        }),
      ])
    : [0, 0, 0, []];

  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Organizer Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {event?.name ?? "Tagbase 2027"} ·{" "}
            {event ? formatDateTimeIST(event.startsAt) : ""}
          </p>
        </div>
        <span
          className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${
            permissions.isDemoOrganizer
              ? "border-amber-200 bg-amber-50 text-amber-800"
              : "border-emerald-200 bg-emerald-50 text-emerald-700"
          }`}
        >
          {permissions.isDemoOrganizer
            ? "View-Only Demo Organizer"
            : "Full Organizer Access"}
        </span>
      </div>

      {permissions.isDemoOrganizer && (
        <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <strong>View-only mode:</strong> Email addresses are masked on the
          server, and check-in, undo, refund, reconcile, and CSV export actions
          are disabled and blocked by the API.
        </div>
      )}

      <section className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase text-slate-500">Total</p>
          <p className="mt-1 text-2xl font-bold text-slate-900">
            {event?.totalSeats ?? 100}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase text-slate-500">
            Available
          </p>
          <p className="mt-1 text-2xl font-bold text-emerald-700">
            {available}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase text-slate-500">Held</p>
          <p className="mt-1 text-2xl font-bold text-amber-600">{held}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <p className="text-xs font-medium uppercase text-slate-500">
            Confirmed
          </p>
          <p className="mt-1 text-2xl font-bold text-indigo-700">{confirmed}</p>
        </div>
      </section>

      <section className="mt-6 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!permissions.canWrite}
          className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
        >
          Reconcile Payments (Phase 4)
        </button>
        <button
          type="button"
          disabled={!permissions.canWrite}
          className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
        >
          Check-In Scanner (Phase 6)
        </button>
        <button
          type="button"
          disabled={!permissions.canExport}
          className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
        >
          Export CSV (Phase 6)
        </button>
      </section>

      <section className="mt-8 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-slate-900">
            Registered Accounts Preview ({users.length})
          </h2>
          <p className="text-xs text-slate-500">
            Emails are{" "}
            {permissions.canSeeUnmaskedEmails
              ? "visible (full organizer)."
              : "masked server-side (demo organizer)."}
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase text-slate-500">
              <tr>
                <th className="px-5 py-3">Name</th>
                <th className="px-5 py-3">Email</th>
                <th className="px-5 py-3">Role</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="px-5 py-3 font-medium text-slate-900">
                    {u.name}
                  </td>
                  <td className="px-5 py-3 font-mono text-xs text-slate-700">
                    {formatEmailForViewer(u.email, user.role)}
                  </td>
                  <td className="px-5 py-3 text-xs font-medium text-slate-600">
                    {u.role}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
