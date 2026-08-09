import type { Metadata } from "next";
import { IBM_Plex_Mono } from "next/font/google";
import { LandingChrome } from "@/components/landing/landing-chrome";
import "./globals.css";

const ibmPlexMono = IBM_Plex_Mono({
  variable: "--font-ibm-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "execute sandbox",
  description:
    "Self-hosted sandbox pool for coding agents and operators — warm Incus environments, agent API, guest HTTPS.",
};

/** Runs before paint to apply saved / system theme (avoids flash). */
const themeBootScript = `(function(){try{var t=localStorage.getItem("theme");var d=t==="dark"||(t!=="light"&&window.matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d);}catch(e){}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${ibmPlexMono.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body className="flex min-h-full flex-col bg-background text-foreground">
        <LandingChrome>{children}</LandingChrome>
      </body>
    </html>
  );
}
