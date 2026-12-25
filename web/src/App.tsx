/** Einstieg: Einrichtung → Anmeldung → App. Routen der Module. */
import { lazy, Suspense, useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { useQuery } from '@tanstack/react-query';
import type { Me } from '@shared/types';
import { ApiError, get, onApiEvent } from './lib/api';
import { makePersister, qc, shouldPersist } from './lib/query';
import { warmUp } from './lib/warm';
import { SessionProvider, useSession } from './lib/session';
import { startSync, stopSync } from './lib/sync';
import { clearOutbox } from './lib/outbox';
import { applyTheme } from './lib/theme';
import { MODULES, defaultDesign } from '@shared/settings';
import { Shell, useModulePath, useModules } from './shell/Shell';
import { ConfirmHost, Toasts } from './ui/kit';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { Login } from './pages/auth/Login';
import { SetupWizard } from './pages/auth/Setup';
import { InvitePage } from './pages/auth/Invite';
import Dashboard from './pages/dashboard/Dashboard';

import Calendar from './pages/calendar/Calendar';
import Tasks from './pages/tasks/Tasks';
import Waste from './pages/waste/Waste';
import Meals from './pages/meals/Meals';
import Stars from './pages/stars/Stars';
import Goals from './pages/goals/Goals';
import Office, { OfficeDocuments } from './pages/office/Office';
import Board from './pages/board/Board';

// Seltener genutzte Bereiche als eigene Dateien; nach dem Start im Leerlauf vorgeladen,
// damit der Service Worker sie zwischenspeichert und sie auch offline öffnen.
const loaders = {
  shopping: () => import('./pages/shopping/Shopping'),
  caseDetail: () => import('./pages/office/CaseDetail'),
  formEditor: () => import('./pages/office/FormEditor'),
  finance: () => import('./pages/finance/Finance'),
  notifications: () => import('./pages/notifications/Notifications'),
  settings: () => import('./pages/settings/Settings'),
  welcome: () => import('./pages/auth/Welcome'),
  chat: () => import('./pages/chat/Chat'),
  location: () => import('./pages/location/Location'),
  spicy: () => import('./pages/spicy/Spicy'),
  rules: () => import('./pages/rules/Rules'),
  smoke: () => import('./pages/smoke/Smoke'),
};
const Shopping = lazy(loaders.shopping);
const Chat = lazy(loaders.chat);
const LocationPage = lazy(loaders.location);
const Spicy = lazy(loaders.spicy);
const CaseDetail = lazy(loaders.caseDetail);
const FormEditor = lazy(loaders.formEditor);
const Finance = lazy(loaders.finance);
const Notifications = lazy(loaders.notifications);
const Settings = lazy(loaders.settings);
const Rules = lazy(loaders.rules);
const Smoke = lazy(loaders.smoke);
const Welcome = lazy(loaders.welcome);

function preloadChunks() {
  const run = () => Object.values(loaders).forEach((l) => void l().catch(() => undefined));
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 8000 });
  else setTimeout(run, 3000);
}

const WALL_KEY = 'zw.wall';

export function App() {
  const wall = localStorage.getItem(WALL_KEY) === '1';
  return (
    <PersistQueryClientProvider
      client={qc}
      persistOptions={{
        persister: makePersister(),
        maxAge: 1000 * 60 * 60 * 24 * 14,
        buster: __BUILD__,
        dehydrateOptions: { shouldDehydrateQuery: (q) => q.state.status === 'success' && shouldPersist(q.queryKey, wall) },
      }}
    >
      <BrowserRouter>
        <Gate />
      </BrowserRouter>
    </PersistQueryClientProvider>
  );
}

function Gate() {
  const loc = useLocation();
  const [authKick, setAuthKick] = useState(0);
  useEffect(() => {
    applyTheme(defaultDesign(), 'Europe/Berlin', { wall: localStorage.getItem(WALL_KEY) === '1' });
  }, []);
  const setup = useQuery({ queryKey: ['setup-status'], queryFn: () => get<{ setUp: boolean }>('/api/setup/status'), staleTime: Infinity, gcTime: 0, networkMode: 'always' });
  const me = useQuery({
    queryKey: ['me'],
    queryFn: () => get<Me>('/api/me'),
    enabled: setup.data?.setUp === true || setup.isError,
    retry: (n, e) => !(e instanceof ApiError) && n < 3,
    staleTime: 60_000,
  });
  useEffect(
    () =>
      onApiEvent((e) => {
        if (e.type === 'unauthorized') setAuthKick((n) => n + 1);
      }),
    [],
  );
  useEffect(() => {
    // Nur wenn man angemeldet war (Sitzung abgelaufen/abgemeldet): Status neu holen → Anmeldemaske
    if (authKick && me.data && !me.isFetching) void me.refetch();
  }, [authKick]); // eslint-disable-line react-hooks/exhaustive-deps

  const meData = me.data && !(me.error instanceof ApiError && me.error.status === 401) ? me.data : null;
  useEffect(() => {
    if (meData) {
      localStorage.setItem(WALL_KEY, meData.kind === 'wall' ? '1' : '0');
      startSync();
    }
  }, [meData]);
  const signedIn = !!meData;
  useEffect(() => {
    if (!signedIn) return;
    preloadChunks();
    const t = window.setTimeout(() => void warmUp(qc.getQueryData<Me>(['me'])!), 1500);
    return () => window.clearTimeout(t);
  }, [signedIn]);

  if (loc.pathname.startsWith('/einladung/')) {
    return (
      <>
        <Routes>
          <Route path="/einladung/:code" element={<InvitePage />} />
        </Routes>
        <Toasts />
      </>
    );
  }
  if (setup.data && !setup.data.setUp) return <SetupWizard onDone={() => void setup.refetch().then(() => me.refetch())} />;
  if (me.error instanceof ApiError && me.error.status === 401) {
    return (
      <>
        <Login
          onDone={(m) => {
            qc.setQueryData(['me'], m);
            void me.refetch();
          }}
        />
        <Toasts />
      </>
    );
  }
  if (!meData) {
    if (me.isError || setup.isError)
      return (
        <div className="auth-wrap">
          <div className="auth-card center">
            <img src="/icon.svg" className="auth-logo" alt="" />
            <p className="muted">Server nicht erreichbar – neuer Versuch läuft …</p>
            <span className="spinner" />
          </div>
        </div>
      );
    return (
      <div className="auth-wrap">
        <span className="spinner" />
      </div>
    );
  }
  return (
    <SessionProvider me={meData}>
      <StartedFlag />
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<Home />} />
          <Route path="kalender" element={<Lazy el={<Calendar />} />} />
          <Route path="aufgaben" element={<Lazy el={<Tasks />} />} />
          <Route path="einkauf" element={<Lazy el={<Shopping />} />} />
          <Route path="muell" element={<Lazy el={<Waste />} />} />
          <Route path="essen" element={<Lazy el={<Meals />} />} />
          <Route path="sterne" element={<Lazy el={<Stars />} />} />
          <Route path="regeln" element={<Lazy el={<Rules />} />} />
          <Route path="ziele" element={<Lazy el={<Goals />} />} />
          <Route path="rauchen" element={<Lazy el={<Smoke />} />} />
          <Route path="buero" element={<Lazy el={<Office />} />} />
          <Route path="buero/dokumente" element={<Lazy el={<OfficeDocuments />} />} />
          <Route path="buero/formulare" element={<Lazy el={<FormEditor />} />} />
          <Route path="buero/formulare/:id" element={<Lazy el={<FormEditor />} />} />
          <Route path="buero/:id" element={<Lazy el={<CaseDetail />} />} />
          <Route path="finanzen/*" element={<Lazy el={<Finance />} />} />
          <Route path="pinnwand/*" element={<Lazy el={<Board />} />} />
          <Route path="chat" element={<Lazy el={<Chat />} />} />
          <Route path="standort" element={<Lazy el={<LocationPage />} />} />
          <Route path="spicy" element={<Lazy el={<Spicy />} />} />
          <Route path="benachrichtigungen" element={<Lazy el={<Notifications />} />} />
          <Route path="einstellungen/*" element={<Lazy el={<Settings />} />} />
          <Route path="willkommen" element={<Lazy el={<Welcome />} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </SessionProvider>
  );
}

function Lazy({ el }: { el: React.ReactNode }) {
  const loc = useLocation();
  return (
    <ErrorBoundary resetKey={loc.pathname}>
    <Suspense
      fallback={
        <div className="center" style={{ minHeight: '40vh' }}>
          <span className="spinner" />
        </div>
      }
    >
      {el}
    </Suspense>
    </ErrorBoundary>
  );
}

/** Abmelden: lokale Daten dieses Geräts entfernen */
export async function logoutAndClear() {
  stopSync();
  try {
    await fetch('/api/auth/logout', { method: 'POST', headers: { 'idempotency-key': crypto.randomUUID?.() ?? String(Date.now()) } });
  } catch {
    /* offline: Cookie bleibt bis zum Ablauf */
  }
  clearOutbox();
  qc.clear();
  localStorage.removeItem('zw.cache.v1');
  localStorage.removeItem(WALL_KEY);
  window.location.href = '/';
}

export { ConfirmHost };

/** Startseite: beim Öffnen der App einmal zur gewählten Seite springen (danach führt „Übersicht“ wieder zur Übersicht) */
const STARTED = 'zw.started';
const BOOT = Date.now();
function Home() {
  const { me, isWall } = useSession();
  const modules = useModules();
  const nav = useNavigate();
  const [initial] = useState(() => {
    if (isWall || sessionStorage.getItem(STARTED)) return false;
    sessionStorage.setItem(STARTED, '1');
    return true;
  });
  const path = useModulePath();
  const target = me.startPage && modules.includes(me.startPage) ? path(me.startPage) : null;
  const [go] = useState(() => (initial ? target : null));
  useEffect(() => {
    // Zwischenspeicher war älter als die Wahl (z. B. am anderen Gerät geändert) → mit frischen Daten kurz nach dem Start noch springen
    if (initial && !go && target && Date.now() - BOOT < 5000) nav(target, { replace: true });
  }, [initial, go, target, nav]);
  if (go) return <Navigate to={go} replace />;
  return <Dashboard />;
}
function StartedFlag() {
  // erst nach dem ersten Zeichnen setzen, damit Home beim Start noch springen kann
  useEffect(() => {
    sessionStorage.setItem(STARTED, '1');
  }, []);
  return null;
}
