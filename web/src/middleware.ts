import { NextResponse, type NextRequest } from "next/server";
import {
  appHostname,
  baseDomainFromEnv,
  classifyHost,
  hostnameFromHostHeader,
  isDashboardPath,
} from "@/lib/host";

export function middleware(request: NextRequest) {
  const base = baseDomainFromEnv();
  const host = hostnameFromHostHeader(request.headers.get("host"));
  const kind = classifyHost(host, base);
  const { pathname } = request.nextUrl;

  // Production apex + docs are on Vercel (`site/`). If traffic still hits the hub
  // with an apex Host, serve the local /site preview and bounce dashboard paths to app.
  if (kind === "marketing") {
    if (pathname === "/site" || pathname.startsWith("/site/")) {
      const url = request.nextUrl.clone();
      url.pathname =
        pathname === "/site" ? "/" : pathname.slice("/site".length) || "/";
      return NextResponse.redirect(url);
    }
    if (pathname === "/" || pathname === "") {
      const url = request.nextUrl.clone();
      url.pathname = "/site";
      return NextResponse.rewrite(url);
    }
    if (isDashboardPath(pathname)) {
      const url = request.nextUrl.clone();
      url.hostname = appHostname(base);
      url.port = "";
      url.protocol = "https:";
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  if (kind === "app") {
    if (pathname === "/site" || pathname.startsWith("/site/")) {
      const url = request.nextUrl.clone();
      url.pathname = "/";
      return NextResponse.redirect(url);
    }
    return NextResponse.next();
  }

  // Localhost: dashboard at /; /site preview matches Vercel apex landing.
  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * Skip Next internals and common static assets.
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
