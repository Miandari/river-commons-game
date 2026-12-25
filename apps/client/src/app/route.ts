// Which part of the client a path belongs to. Study links are /s/<studyId>?<platform ids>, the
// researcher pages live under /admin, and anything else gets the landing page.

export type Route = { kind: 'study'; studyId: string } | { kind: 'admin' } | { kind: 'landing' };

const STUDY_PATH = /^\/s\/([^/]+)\/?$/;

export function routeFor(pathname: string): Route {
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return { kind: 'admin' };
  const match = STUDY_PATH.exec(pathname);
  if (match) {
    const studyId = safeDecode(match[1]!);
    if (studyId) return { kind: 'study', studyId };
  }
  return { kind: 'landing' };
}

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment).trim() || null;
  } catch {
    return null;
  }
}
