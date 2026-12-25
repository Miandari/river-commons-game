// The top of the client: /admin for researchers, /s/<studyId> for participants, a landing page otherwise.
// The researcher pages are a chunk of their own, loaded only on /admin.
import { lazy, Suspense } from 'react';
import { Landing } from '../screens/StatusScreens.js';
import { LiveText } from '../ui/LiveText.js';
import { Page } from '../ui/Page.js';
import { routeFor } from './route.js';
import { StudyApp } from './StudyApp.js';

const AdminApp = lazy(() => import('../admin/index.js').then((m) => ({ default: m.AdminApp })));

export function Root({ pathname = window.location.pathname }: { pathname?: string }) {
  const route = routeFor(pathname);
  switch (route.kind) {
    case 'admin':
      return (
        <Suspense fallback={<AdminOpening />}>
          <AdminApp />
        </Suspense>
      );
    case 'study':
      return <StudyApp studyId={route.studyId} />;
    case 'landing':
      return <Landing />;
  }
}

function AdminOpening() {
  return (
    <Page>
      <LiveText className="lead quiet">Opening the researcher pages.</LiveText>
    </Page>
  );
}
