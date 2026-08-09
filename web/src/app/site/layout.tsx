import type { Metadata } from "next";
import { LandingChrome } from "@/components/landing/landing-chrome";

export const metadata: Metadata = {
  title: "execute sandbox",
  description:
    "Self-hosted sandbox pool for coding agents and operators — warm Incus environments, agent API, guest HTTPS.",
};

export default function SiteLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return <LandingChrome>{children}</LandingChrome>;
}
