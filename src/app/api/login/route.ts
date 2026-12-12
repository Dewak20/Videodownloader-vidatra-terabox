import { NextRequest, NextResponse } from 'next/server';
import { AUTH_COOKIE, sessionToken, timingSafeEqualStr } from '@/lib/auth/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const password = process.env.APP_PASSWORD;
  const form = await req.formData().catch(() => null);
  const given = String(form?.get('password') || '');
  const next = String(form?.get('next') || '/');
  const safeNext = next.startsWith('/') && !next.startsWith('//') ? next : '/';

  if (!password) {
    return NextResponse.redirect(new URL('/', req.url), 303);
  }

  const expected = await sessionToken(password);
  const ok = timingSafeEqualStr(await sessionToken(given), expected);
  if (!ok) {
    // Slow down guessing a little
    await new Promise((r) => setTimeout(r, 800));
    const back = new URL('/login', req.url);
    back.searchParams.set('error', '1');
    if (safeNext !== '/') back.searchParams.set('next', safeNext);
    return NextResponse.redirect(back, 303);
  }

  const res = NextResponse.redirect(new URL(safeNext, req.url), 303);
  res.cookies.set(AUTH_COOKIE, expected, {
    httpOnly: true,
    secure: req.nextUrl.protocol === 'https:',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
  });
  return res;
}
