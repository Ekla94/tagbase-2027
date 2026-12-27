import { InteractiveNetworkBg } from "@/components/InteractiveNetworkBg";
import { LoginForm } from "@/components/LoginForm";
import {
  formatPosterDateIST,
  formatPosterTimeIST,
} from "@/components/ui-format";
import {
  EVENT_NAME,
  EVENT_STARTS_AT_ISO,
  EVENT_VENUE,
  TICKET_PRICE_PAISE,
  TOTAL_SEATS,
} from "@/lib/constants";
import { formatINRFromPaise } from "@/lib/format";
import { sanitizeCallbackUrl } from "@/lib/validation";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ callbackUrl?: string }>;
}) {
  const params = await searchParams;
  const callbackUrl = sanitizeCallbackUrl(params.callbackUrl);

  return (
    <>
      <InteractiveNetworkBg />
      <main className="relative z-10 mx-auto max-w-5xl px-4 py-8 sm:px-6 sm:py-14">
        <div
          data-bg-exclude
          className="grid border border-rule md:grid-cols-[0.95fr_1.05fr]"
        >
        {/* Poster panel */}
        <aside className="flex flex-col justify-between border-b border-rule bg-ticket p-6 text-ticket-fg md:border-b-0 md:border-r sm:p-8">
          <div>
            <p className="font-mono text-[11px] font-medium uppercase tracking-[0.16em] text-ticket-muted">
              {EVENT_VENUE}
            </p>
            <h2 className="mt-2 font-poster text-5xl uppercase leading-[0.88] text-ticket-fg sm:text-6xl">
              {EVENT_NAME}
            </h2>
          </div>

          <dl className="mt-8 grid grid-cols-2 gap-4 border-t border-ticket-rule pt-5 text-xs">
            <div>
              <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
                Date
              </dt>
              <dd className="mt-0.5 font-semibold tabular-nums">
                {formatPosterDateIST(EVENT_STARTS_AT_ISO)}
              </dd>
            </div>
            <div>
              <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
                Time
              </dt>
              <dd className="mt-0.5 font-semibold tabular-nums">
                {formatPosterTimeIST(EVENT_STARTS_AT_ISO)}
              </dd>
            </div>
            <div>
              <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
                Price
              </dt>
              <dd className="mt-0.5 font-mono font-semibold tabular-nums">
                {formatINRFromPaise(TICKET_PRICE_PAISE)}
              </dd>
            </div>
            <div>
              <dt className="font-mono text-[10px] uppercase tracking-[0.12em] text-ticket-muted">
                Capacity
              </dt>
              <dd className="mt-0.5 font-mono font-semibold tabular-nums">
                {TOTAL_SEATS} seats
              </dd>
            </div>
          </dl>
        </aside>

        {/* Form panel */}
        <section className="bg-surface p-6 sm:p-8">
          <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
            Account Access
          </p>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-fg">
            Log in
          </h1>
          <p className="mt-1 text-sm text-muted">
            View your ticket or open the organizer dashboard.
          </p>
          <div className="mt-6">
            <LoginForm callbackUrl={callbackUrl} />
          </div>
        </section>
      </div>
    </main>
    </>
  );
}
