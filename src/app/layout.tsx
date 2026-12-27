import type { Metadata } from "next";
import "@fontsource/anton/400.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./globals.css";
import { Navbar } from "@/components/Navbar";
import { Providers } from "@/components/Providers";
import { EVENT_NAME, EVENT_VENUE } from "@/lib/constants";

export const metadata: Metadata = {
  title: `${EVENT_NAME} — Ticketing & Entry`,
  description: `${EVENT_NAME} at ${EVENT_VENUE}. 100 seats, ₹199.`,
};

// Runs synchronously before first paint so Paper/Ink theme never flashes on reload.
const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('tb-theme');document.documentElement.dataset.theme=t==='paper'?'paper':'ink';}catch(e){document.documentElement.dataset.theme='ink';}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-theme="ink" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-bg font-sans text-fg antialiased selection:bg-vermilion selection:text-ink">
        <Providers>
          <Navbar />
          {children}
        </Providers>
      </body>
    </html>
  );
}
