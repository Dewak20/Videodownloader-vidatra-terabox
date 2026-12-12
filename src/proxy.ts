import { NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE, sessionToken, timingSafeEqualStr } from '@/lib/auth/session';

/**
 * Optional password gate. Set APP_PASSWORD (e.g. in Vercel env vars) to lock the
 * whole app — including /api/proxy — to people who know the password.
 * Without APP_PASSWORD the app stays open.
 */
export async function proxy(req: NextRequest) {
  const password = process.env.APP_PASSWORD;
  if (!password) return NextResponse.next();

  const { pathname } = req.nextUrl;
  if (pathname === '/login' || pathname === '/api/login') return NextResponse.next();

  const cookie = req.cookies.get(AUTH_COOKIE)?.value || '';
  if (cookie && timingSafeEqualStr(cookie, await sessionToken(password))) {
    return NextResponse.next();
  }

  if (pathname.startsWith('/api/')) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const loginUrl = new URL('/login', req.url);
  if (pathname !== '/') loginUrl.searchParams.set('next', pathname);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
