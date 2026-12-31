
import { NextRequest, NextResponse } from "next/server";

const isDevelopment = process.env.NODE_ENV === "development";

const connectSource = isDevelopment
  ? "'self' http://localhost:* ws://localhost:* https://*.supabase.co wss://*.supabase.co"
  : "'self' https://*.supabase.co wss://*.supabase.co";

export function proxy(request: NextRequest) {
  // Generate a unique nonce for every request.
  const nonce = btoa(crypto.randomUUID());

  const scriptSource = isDevelopment
    ? `'self' 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval'`
    : `'self' 'nonce-${nonce}' 'strict-dynamic'`;

  const styleSource = isDevelopment
    ? "'self' 'unsafe-inline'"
    : `'self' 'nonce-${nonce}'`;

  // Content Security Policy
  const contentSecurityPolicy = [
    "default-src 'self'",
    `script-src ${scriptSource}`,
    `style-src ${styleSource}`,
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src ${connectSource}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");

  // Forward nonce and CSP to Next.js during server rendering.
  const requestHeaders = new Headers(request.headers);

  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set(
    "Content-Security-Policy",
    contentSecurityPolicy
  );

  // Continue request with updated headers.
  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  // Apply CSP to the browser response.
  response.headers.set(
    "Content-Security-Policy",
    contentSecurityPolicy
  );

  return response;
}

// Apply security middleware to application routes.
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};
