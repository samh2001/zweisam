/** „Wo seid ihr?“ – Karte mit beiden Personen, Standort teilen, den anderen fragen. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { addDays } from '@shared/dates';
import { ROUTE_DAYS, type Person, type PersonLocation, type RoutePoint } from '@shared/types';
import { PageHead } from '../../shell/Shell';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { act } from '../../lib/actions';
import { api, errorText } from '../../lib/api';
import { toast, toastError } from '../../lib/toast';
import { ago, dayLabel, timeOf, today } from '../../lib/format';
import { distanceM, fmtDistance, reportPosition, useGeoDenied } from '../../lib/geo';
import { qc } from '../../lib/query';
import { Icon } from '../../ui/icons';
import { Avatar, Button, ErrorBox, IconButton, Skeleton, ToggleRow } from '../../ui/kit';
import { routeView } from './route';
import { BackgroundRow } from './Background';

interface Data {
  people: PersonLocation[];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function markerIcon(p: Person) {
  const inner = p.avatar ? `<img src="/api/files/${esc(p.avatar)}" alt="" />` : esc(p.emoji || p.name.slice(0, 1).toUpperCase());
  return L.divIcon({
    className: 'loc-marker',
    html: `<div class="loc-pin" style="--c:${esc(p.color)}"><span>${inner}</span></div>`,
    iconSize: [46, 54],
    iconAnchor: [23, 52],
  });
}

export default function LocationPage() {
  const { me, isWall } = useSession();
  const uid = me.user?.id ?? '';
  const q = useApi<Data>(['location'], isWall ? null : '/api/location', { refetchInterval: 60_000 });
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState<string | null>(null);
  const denied = useGeoDenied();
  const [routeOn, setRouteOn] = useState(false);
  const [day, setDay] = useState(today());
  const route = useApi<{ day: string; people: Array<{ userId: string; points: RoutePoint[] }> }>(['location', 'route', day], !isWall && routeOn ? `/api/location/route?day=${day}` : null);
  const routes = useMemo(() => (routeOn ? (route.data?.people ?? []) : []), [routeOn, route.data]);
  // Solange die Karte offen ist, meldet sich die offene App der anderen Person laufend frisch
  useEffect(() => {
    if (isWall) return;
    const ping = () => document.visibilityState === 'visible' && void api('POST', '/api/location/ping', {}).catch(() => undefined);
    ping();
    const t = setInterval(ping, 20_000);
    document.addEventListener('visibilitychange', ping);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', ping);
    };
  }, [isWall]);
  const people = q.data?.people ?? [];
  const mine = people.find((x) => x.userId === uid);
  const partner = people.find((x) => x.userId !== uid);
  const personOf = (id: string) => me.members.find((m) => m.id === id);

  const send = async (quiet = false) => {
    setBusy('send');
    try {
      await reportPosition();
      await qc.invalidateQueries({ queryKey: ['location'] });
      if (!quiet) toast('Standort aktualisiert');
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const setSharing = async (on: boolean) => {
    const r = await act('PUT', '/api/location/sharing', { on }, { topics: ['location'], label: 'Standort teilen', ok: on ? 'Standort wird geteilt' : 'Standort nicht mehr geteilt' });
    if (r.ok && on) void send(true);
  };

  // Aus dem Push „… möchte wissen, wo du bist“: sofort senden
  const asked = params.get('senden') === '1';
  useEffect(() => {
    if (!asked || !mine) return;
    setParams({}, { replace: true });
    if (mine.sharing) void send();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, !!mine]);

  const ask = async () => {
    setBusy('ask');
    const r = await act<{ sharing: boolean }>('POST', '/api/location/ask', {}, { topics: [], label: 'Fragen' });
    setBusy(null);
    if (r.ok) toast(`${partner ? personOf(partner.userId)?.name ?? 'Der andere' : 'Der andere'} bekommt eine Nachricht`);
  };

  if (isWall) return <Navigate to="/" replace />;
  if (q.error) return <ErrorBox error={q.error} retry={() => void q.refetch()} />;

  return (
    <div className="page loc-page">
      <PageHead title="Wo seid ihr?" />
      {!q.data ? (
        <Skeleton rows={4} />
      ) : (
        <>
          <LocMap people={people} personOf={personOf} routes={routes} routeOn={routeOn} onRoute={() => setRouteOn((v) => !v)} live={!routeOn || day === today()} />
          {routeOn && <RouteBar day={day} setDay={setDay} routes={routes} loading={route.isLoading} personOf={personOf} uid={uid} />}
          <div className="col" style={{ gap: 12 }}>
            {partner && (
              <PersonCard
                loc={partner}
                person={personOf(partner.userId)}
                other={mine?.position ?? null}
                action={
                  <Button size="small" icon="bell" loading={busy === 'ask'} onClick={() => void ask()}>
                    Wo bist du?
                  </Button>
                }
              />
            )}
            {mine && (
              <PersonCard
                loc={mine}
                person={me.user ?? undefined}
                own
                denied={denied}
                action={
                  mine.sharing ? (
                    <Button size="small" icon="locate" loading={busy === 'send'} onClick={() => void send()}>
                      Jetzt senden
                    </Button>
                  ) : null
                }
              />
            )}
            <div className="card">
              <ToggleRow
                label="Meinen Standort teilen"
                checked={!!mine?.sharing}
                onChange={(on) => void setSharing(on)}
                help={
                  <>
                    Nur {partner ? (personOf(partner.userId)?.name ?? 'der andere') : 'der andere'} sieht ihn. Solange die App offen ist, wird er laufend aktualisiert. Ausschalten löscht ihn sofort.
                    Bei geschlossener App sendet ein Handy nur mit „Auch im Hintergrund“.
                  </>
                }
              />
              {mine?.sharing && (
                <>
                  <ToggleRow
                    label="Meine Route aufzeichnen"
                    checked={mine.history}
                    onChange={(on) => void act('PUT', '/api/location/history', { on }, { topics: ['location'], label: 'Route', ok: on ? 'Route wird aufgezeichnet' : 'Route gelöscht' })}
                    help={<>Zeigt auf der Karte, wo du am Tag warst – für dich und {partner ? (personOf(partner.userId)?.name ?? 'den anderen') : 'den anderen'}. Bleibt {ROUTE_DAYS} Tage. Ausschalten löscht alles.</>}
                  />
                  <BackgroundRow state={mine.background} />
                </>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function PersonCard({ loc, person, other, own, denied, action }: { loc: PersonLocation; person?: Person; other?: PersonLocation['position']; own?: boolean; denied?: boolean; action?: React.ReactNode }) {
  const pos = loc.position;
  const dist = pos && other ? distanceM(pos, other) : null;
  return (
    <div className="card loc-card">
      <div className="row" style={{ gap: 12 }}>
        <Avatar person={person} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="strong">{own ? 'Du' : (person?.name ?? '')}</div>
          <div className="small muted">
            {!loc.sharing ? 'teilt den Standort nicht' : own && denied ? 'Zugriff gesperrt – in den Handy-Einstellungen erlauben' : pos && Date.now() - Date.parse(pos.at) < 90_000 ? 'live' : !pos ? 'noch kein Standort' : `${ago(pos.at)}${pos.accuracy ? ` · ±${pos.accuracy < 1000 ? Math.round(pos.accuracy) + ' m' : fmtDistance(pos.accuracy)}` : ''}`}
          </div>
          {pos && (
            <div className="row wrap tiny muted" style={{ gap: 10, marginTop: 4 }}>
              {dist != null && (
                <span className="row" style={{ gap: 4 }}>
                  <Icon name="navigation" size={13} /> {fmtDistance(dist)}
                </span>
              )}
              {pos.battery != null && (
                <span className="row" style={{ gap: 4 }}>
                  <Icon name={pos.charging ? 'battery-charging' : 'battery'} size={13} /> {Math.round(pos.battery * 100)} %
                </span>
              )}
            </div>
          )}
        </div>
        {action}
      </div>
      {!own && pos && (
        <a className="btn small block" style={{ marginTop: 10 }} href={`https://www.google.com/maps/dir/?api=1&destination=${pos.lat},${pos.lon}`} target="_blank" rel="noreferrer">
          <Icon name="navigation" size={16} /> <span className="btn-label">Hinfahren</span>
        </a>
      )}
    </div>
  );
}

function RouteBar({
  day,
  setDay,
  routes,
  loading,
  personOf,
  uid,
}: {
  day: string;
  setDay: (d: string) => void;
  routes: Route[];
  loading: boolean;
  personOf: (id: string) => Person | undefined;
  uid: string;
}) {
  const t0 = today();
  const filled = routes.filter((r) => r.points.length);
  return (
    <div className="card route-bar">
      <div className="row route-day">
        <IconButton icon="chevron-left" label="Tag zurück" size="small" disabled={day <= addDays(t0, -ROUTE_DAYS)} onClick={() => setDay(addDays(day, -1))} />
        <span className="grow strong">{dayLabel(day, { weekday: true })}</span>
        <IconButton icon="chevron-right" label="Tag vor" size="small" disabled={day >= t0} onClick={() => setDay(addDays(day, 1))} />
      </div>
      {!filled.length && !loading && <div className="small muted route-none">Keine Route an diesem Tag</div>}
      {filled.map((r) => {
        const v = routeView(r.points);
        const p = personOf(r.userId);
        return (
          <div key={r.userId} className="row route-sum">
            <span className="route-dot" style={{ background: p?.color }} />
            <span className="grow">{r.userId === uid ? 'Du' : p?.name}</span>
            <span className="small muted">
              {v.meters < 1000 ? `${Math.round(v.meters / 10) * 10} m` : fmtDistance(v.meters)} · {v.stops.length === 1 ? '1 Halt' : `${v.stops.length} Halte`}
            </span>
          </div>
        );
      })}
    </div>
  );
}

type Route = { userId: string; points: RoutePoint[] };

function LocMap({
  people,
  personOf,
  routes,
  routeOn,
  onRoute,
  live,
}: {
  people: PersonLocation[];
  personOf: (id: string) => Person | undefined;
  routes: Route[];
  routeOn: boolean;
  onRoute: () => void;
  /** aktuelle Positionen zeigen (nicht bei vergangenen Tagen) */
  live: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const pts = useMemo(() => (live ? people.filter((p) => p.position) : []), [people, live]);
  const routeLayer = useRef<L.LayerGroup | null>(null);
  const touched = useRef(false);
  const moving = useRef(false);
  const routeKey = routes.map((r) => `${r.userId}:${r.points[0]?.at ?? ''}`).join('|');
  const all = (): [number, number][] => [...pts.map((p) => [p.position!.lat, p.position!.lon] as [number, number]), ...routes.flatMap((r) => r.points.map((x) => [x.lat, x.lon] as [number, number]))];
  const fit = () => {
    const m = map.current;
    const l = all();
    if (!m || !l.length) return;
    moving.current = true;
    if (l.length === 1) m.setView(l[0], 15, { animate: false });
    else m.fitBounds(L.latLngBounds(l), { padding: [48, 48], maxZoom: 16, animate: false });
    moving.current = false;
  };

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: false, attributionControl: true }).setView([51.16, 10.45], 5);
    L.tileLayer('/api/tiles/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(m);
    routeLayer.current = L.layerGroup().addTo(m);
    layer.current = L.layerGroup().addTo(m);
    // selbst verschoben → Karte springt nicht mehr bei jeder neuen Position
    m.on('dragstart zoomstart', (e) => {
      if (e.type === 'dragstart' || !moving.current) touched.current = true;
    });
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    const g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    for (const p of pts) {
      const pos = p.position!;
      const person = personOf(p.userId);
      if (pos.accuracy && pos.accuracy < 3000) L.circle([pos.lat, pos.lon], { radius: pos.accuracy, color: person?.color ?? '#3d74c5', weight: 1, fillOpacity: 0.12 }).addTo(g);
      if (person) L.marker([pos.lat, pos.lon], { icon: markerIcon(person), title: person.name }).addTo(g);
    }
    if (!touched.current) fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pts, personOf]);

  // Route: durchgezogen, wo gemeldet wurde; gestrichelt, wo dazwischen nichts kam. Punkte = Halte ab 10 Minuten.
  useEffect(() => {
    const g = routeLayer.current;
    if (!g) return;
    g.clearLayers();
    for (const r of routes) {
      const color = personOf(r.userId)?.color ?? '#3d74c5';
      const v = routeView(r.points);
      for (const l of v.legs)
        L.polyline(
          [
            [l.from.lat, l.from.lon],
            [l.to.lat, l.to.lon],
          ],
          { color, weight: l.gap ? 3 : 5, opacity: l.gap ? 0.55 : 0.85, dashArray: l.gap ? '4 9' : undefined, interactive: false },
        ).addTo(g);
      for (const p of r.points) {
        const stop = v.stops.includes(p);
        const time = p.at.slice(0, 16) === p.until.slice(0, 16) ? timeOf(p.at) : `${timeOf(p.at)} – ${timeOf(p.until)}`;
        L.circleMarker([p.lat, p.lon], { radius: stop ? 8 : 4, color: '#fff', weight: stop ? 3 : 1, fillColor: color, fillOpacity: 1 })
          .bindPopup(`${esc(personOf(r.userId)?.name ?? '')}<br><b>${esc(time)}</b>`, { closeButton: false })
          .addTo(g);
      }
    }
    if (!touched.current) fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routes, personOf]);
  useEffect(() => {
    touched.current = false;
    fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey, routeOn]);

  return (
    <div className="loc-map-wrap" data-allow-zoom>
      <div ref={el} className="loc-map" />
      <button type="button" className={`loc-route${routeOn ? ' on' : ''}`} aria-pressed={routeOn} onClick={onRoute}>
        <Icon name="route" size={18} /> Route
      </button>
      {(pts.length > 0 || routes.some((r) => r.points.length > 0)) && (
        <button
          type="button"
          className="loc-fit"
          aria-label="Alle zeigen"
          onClick={() => {
            touched.current = false;
            fit();
          }}
        >
          <Icon name="locate" size={19} />
        </button>
      )}
    </div>
  );
}
