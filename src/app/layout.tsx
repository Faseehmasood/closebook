import * as React from "react";
import type { Metadata } from "next";
import localFont from "next/font/local";

import "./globals.css";
import { InstitutionalFooter } from "@/components/layout/institutional-footer";
import { InstitutionalHeader } from "@/components/layout/institutional-header";
import { PublicChromeFrame } from "@/components/layout/public-chrome-frame";

const inter = localFont({
  src: "./fonts/InterVariable.woff2",
  weight: "100 900",
  display: "swap",
  variable: "--font-inter",
});

export const metadata: Metadata = {
  title: {
    default: "Closebook | Institutional Capital Formation & Investor Relations",
    template: "%s | Closebook",
  },
  description:
    "Multi-tenant private markets capital formation, LP pipeline governance, virtual data rooms, and human-in-the-loop AI investor intelligence.",
};

export interface RootLayoutProps {
  children: React.ReactNode;
}

export default function RootLayout({
  children,
}: RootLayoutProps): React.JSX.Element {
  return (
    <html lang="en" className={inter.variable}>
      <body className="flex min-h-screen flex-col bg-background font-sans text-foreground antialiased">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground focus:shadow-md focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
        >
          Skip to main content
        </a>
        <PublicChromeFrame
          header={<InstitutionalHeader />}
          footer={<InstitutionalFooter />}
        >
          {children}
        </PublicChromeFrame>
      </body>
    </html>
  );
}
