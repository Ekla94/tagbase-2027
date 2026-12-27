import type { Metadata } from "next";
import "./globals.css";
import { Navbar } from "@/components/Navbar";
import { Providers } from "@/components/Providers";
import { EVENT_DESCRIPTION, EVENT_NAME, EVENT_VENUE } from "@/lib/constants";

export const metadata: Metadata = {
  title: `${EVENT_NAME} — Event Ticketing & Venue Entry`,
  description: `${EVENT_DESCRIPTION} ${EVENT_VENUE}.`,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans antialiased">
        <Providers>
          <Navbar />
          {children}
        </Providers>
      </body>
    </html>
  );
}
