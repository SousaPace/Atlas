import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic gate only: sends visitors without a session cookie to /login.
 * Real validation (expiry at shift change, revocation, role) happens server-side in every
 * page and server action.
 */
export function proxy(request: NextRequest) {
  if (!request.cookies.has("traza_session")) {
    const url = new URL("/login", request.url);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  // Public, non-sensitive assets (brand artwork, app icons) must load on the login screen too.
  matcher: [
    "/((?!login|api/health|_next/static|_next/image|brand/|icon\\.png|apple-icon\\.png|favicon\\.ico).*)",
  ],
};
