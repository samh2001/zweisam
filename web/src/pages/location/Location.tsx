/** „Wo seid ihr?“ – Karte mit beiden Personen, Standort teilen, den anderen fragen. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { Person, PersonLocation } from '@shared/types';
import { PageHead } from '../../shell/Shell';
import { useApi } from '../../lib/query';
import { useSession } from '../../lib/session';
import { act } from '../../lib/actions';
import { errorText } from '../../lib/api';
import { toast, toastError } from '../../lib/toast';
import { ago } from '../../lib/format';
import { distanceM, fmtDistance, reportPosition } from '../../lib/geo';
import { qc } from '../../lib/query';
import { Icon } from '../../ui/icons';
import { Avatar, Button, ErrorBox, Skeleton, ToggleRow } from '../../ui/kit';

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
  const people = q.data?.people ?? [];
  const mine = people.find((x) => x.userId === uid);
  const partner = people.find((x) => x.userId !== uid);
  const personOf = (id: string) => me.members.find((m) => m.id === id);

  const send = async (quiet = false) => {
    setBusy('send');
    try {
      await reportPosition(0);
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
          <LocMap people={people} personOf={personOf} />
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
                    Nur {partner ? (personOf(partner.userId)?.name ?? 'der andere') : 'der andere'} sieht ihn. Gespeichert wird nur die letzte Position, kein Verlauf. Er wird aktualisiert, solange
                    die App offen ist – und wenn du auf die Nachricht „Wo bist du?“ tippst. Ausschalten löscht ihn sofort.
                  </>
                }
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function PersonCard({ loc, person, other, own, action }: { loc: PersonLocation; person?: Person; other?: PersonLocation['position']; own?: boolean; action?: React.ReactNode }) {
  const pos = loc.position;
  const dist = pos && other ? distanceM(pos, other) : null;
  return (
    <div className="card loc-card">
      <div className="row" style={{ gap: 12 }}>
        <Avatar person={person} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="strong">{own ? 'Du' : (person?.name ?? '')}</div>
          <div className="small muted">
            {!loc.sharing ? 'teilt den Standort nicht' : !pos ? 'noch kein Standort' : `${ago(pos.at)}${pos.accuracy ? ` · ±${pos.accuracy < 1000 ? Math.round(pos.accuracy) + ' m' : fmtDistance(pos.accuracy)}` : ''}`}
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
          <Icon name="map" size={16} /> <span className="btn-label">Route</span>
        </a>
      )}
    </div>
  );
}

function LocMap({ people, personOf }: { people: PersonLocation[]; personOf: (id: string) => Person | undefined }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef('');
  const pts = useMemo(() => people.filter((p) => p.position), [people]);

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: false, attributionControl: true }).setView([51.16, 10.45], 5);
    L.tileLayer('/api/tiles/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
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
    const key = pts.map((p) => `${p.userId}:${p.position!.lat.toFixed(3)},${p.position!.lon.toFixed(3)}`).join('|');
    if (key && key !== fitted.current) {
      fitted.current = key;
      if (pts.length === 1) m.setView([pts[0].position!.lat, pts[0].position!.lon], 15);
      else m.fitBounds(L.latLngBounds(pts.map((p) => [p.position!.lat, p.position!.lon] as [number, number])), { padding: [48, 48], maxZoom: 16 });
    }
  }, [pts, personOf]);

  return (
    <div className="loc-map-wrap" data-allow-zoom>
      <div ref={el} className="loc-map" />
      {pts.length > 0 && (
        <button
          type="button"
          className="loc-fit"
          aria-label="Alle zeigen"
          onClick={() => {
            fitted.current = '';
            const m = map.current;
            if (!m) return;
            if (pts.length === 1) m.setView([pts[0].position!.lat, pts[0].position!.lon], 15);
            else m.fitBounds(L.latLngBounds(pts.map((p) => [p.position!.lat, p.position!.lon] as [number, number])), { padding: [48, 48], maxZoom: 16 });
          }}
        >
          <Icon name="locate" size={19} />
        </button>
      )}
    </div>
  );
}
