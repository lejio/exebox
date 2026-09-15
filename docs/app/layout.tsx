import { RootProvider } from 'fumadocs-ui/provider/next';
import { IBM_Plex_Mono } from 'next/font/google';
import type { Metadata } from 'next';
import './global.css';

const ibmPlexMono = IBM_Plex_Mono({
  variable: '--font-ibm-plex-mono',
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
});

export const metadata: Metadata = {
  title: {
    default: 'execute sandbox docs',
    template: '%s | execute sandbox',
  },
  description:
    'Self-hosted sandbox pool docs — bootstrap, CLI, architecture, and guest HTTPS.',
};

export default function Layout({ children }: LayoutProps<'/'>) {
  return (
    <html
      lang="en"
      className={`${ibmPlexMono.variable} font-sans`}
      suppressHydrationWarning
    >
      <body className="flex min-h-screen flex-col">
        <RootProvider>{children}</RootProvider>
      </body>
    </html>
  );
}
