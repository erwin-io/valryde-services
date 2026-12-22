export function modeForUser(user) {
  const roles = user?.roles;
  if (!Array.isArray(roles)) return null;
  if (roles.includes('ADMIN')) return 'push';
  return roles.some(r => ['COMMUTER', 'DRIVER', 'OPERATOR'].includes(r)) ? 'poll' : null;
}

export function createAuthorizer(authOrigin, request = fetch) {
  const me = new URL('/api/auth/me', authOrigin);
  return async token => {
    const result = await request(me, {
      headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', redirect: 'error',
      signal: AbortSignal.timeout(3000),
    });
    if (!result.ok) return null;
    return modeForUser((await result.json())?.user);
  };
}
