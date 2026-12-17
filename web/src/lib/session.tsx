/**
 * Sitzung: wer ist angemeldet (Handy: Person; Wandtablet: Gerät), wer bedient gerade (Wand: Personenwahl),
 * PIN-Abfrage für geschützte Aktionen, Design anwenden.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Me, Person } from '@shared/types';
import type { WallSettings } from '@shared/settings';
import { api, ApiError, setActingProvider } from './api';
import { setActingGetter, setPinAsker } from './actions';
import { applyTheme, msUntilNextSwitch } from './theme';
import { setTz } from './format';
import { setSoundsEnabled } from './fx';
import { qc } from './query';
import { Avatar, PinPad, Sheet, Button } from '../ui/kit';

// ---------------------------------------------------------------- handelnde Person (Wand)

let acting: string | null = null;
let actingAt = 0;
const actingSubs = new Set<() => void>();
function setActingRaw(id: string | null) {
  acting = id;
  actingAt = Date.now();
  actingSubs.forEach((f) => f());
}
/** Person wechseln (stabile Funktion): sensible Bereiche neu laden, da Sichtbarkeit an der Person hängt */
function changeActing(id: string | null) {
  if (id === acting) return;
  setActingRaw(id);
  void qc.invalidateQueries();
}
export function useActing(): string | null {
  return useSyncExternalStore(
    (f) => {
      actingSubs.add(f);
      return () => actingSubs.delete(f);
    },
    () => acting,
  );
}

export interface Session {
  me: Me;
  isWall: boolean;
  members: Person[];
  person: (id: string | null | undefined) => Person | undefined;
  /** Person, der Aktionen zugeordnet werden (Handy: ich; Wand: gewählt oder null) */
  acting: string | null;
  setActing: (id: string | null) => void;
  wall: WallSettings | null;
  tz: string;
  /** Darf die handelnde Person gerade Sensibles sehen (Wand: PIN bestätigt)? */
  elevated: (id: string | null) => boolean;
  /** Wand: PIN abfragen (true = bestätigt) */
  requestPin: (personId?: string | null) => Promise<boolean>;
}

const Ctx = createContext<Session | null>(null);
export function useSession(): Session {
  const s = useContext(Ctx);
  if (!s) throw new Error('Sitzung fehlt');
  return s;
}

/** Sitzung für eine geladene Me-Antwort */
export function SessionProvider({ me, children }: { me: Me; children: ReactNode }) {
  const isWall = me.kind === 'wall';
  const actingNow = useActing();
  const [elev, setElev] = useState<Record<string, number>>({});
  const [pinReq, setPinReq] = useState<{ mode: 'person' | 'pin'; personId: string | null; reason: string; resolve: (ok: boolean) => void } | null>(null);
  const wall = me.device?.settings ?? null;

  // Handy: handelnde Person ist immer die angemeldete Person
  useEffect(() => {
    if (!isWall) setActingRaw(me.user?.id ?? null);
  }, [isWall, me.user?.id]);

  useEffect(() => {
    setActingProvider(() => (isWall ? acting : null));
    setActingGetter(() => (isWall ? acting : null));
  }, [isWall]);

  // Wand: nach x Sekunden ohne Bedienung wieder „Haushalt“
  useEffect(() => {
    if (!isWall || !wall) return;
    const touch = () => {
      if (acting) actingAt = Date.now();
    };
    window.addEventListener('pointerdown', touch, true);
    window.addEventListener('keydown', touch, true);
    const t = setInterval(() => {
      if (acting && Date.now() - actingAt > wall.personTimeoutSec * 1000) {
        setActingRaw(null);
        void api('POST', '/api/wall/lock').catch(() => undefined);
        setElev({});
      }
    }, 2000);
    return () => {
      window.removeEventListener('pointerdown', touch, true);
      window.removeEventListener('keydown', touch, true);
      clearInterval(t);
    };
  }, [isWall, wall]);

  // Design anwenden (und bei „nach Uhrzeit“ rechtzeitig umschalten)
  // Am eigenen Gerät gilt das eigene Aussehen, am Wandtablet das des Haushalts
  const design = (!isWall && me.design) || me.household.design;
  useEffect(() => {
    const d = design;
    setTz(me.household.timezone);
    setSoundsEnabled(d.sounds);
    let timer: ReturnType<typeof setTimeout>;
    const run = () => {
      applyTheme(d, me.household.timezone, { wall: isWall });
      timer = setTimeout(run, msUntilNextSwitch(d, me.household.timezone));
    };
    run();
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const onMq = () => applyTheme(d, me.household.timezone, { wall: isWall });
    mq?.addEventListener?.('change', onMq);
    return () => {
      clearTimeout(timer);
      mq?.removeEventListener?.('change', onMq);
    };
  }, [design, me.household.timezone, isWall]);

  const person = useCallback((id: string | null | undefined) => me.members.find((m) => m.id === id), [me.members]);

  const elevated = useCallback(
    (id: string | null) => {
      if (!isWall) return true;
      if (!id) return false;
      return (elev[id] ?? 0) > Date.now() || me.elevated.includes(id);
    },
    [isWall, elev, me.elevated],
  );

  const ask = useCallback(
    (mode: 'person' | 'pin', personId: string | null, reason: string) =>
      new Promise<boolean>((resolve) => setPinReq({ mode, personId, reason, resolve })),
    [],
  );

  const requestPin = useCallback(
    async (personId?: string | null) => {
      if (!isWall) return true;
      const pid = personId ?? acting;
      if (pid && elevated(pid)) return true;
      // ohne gewählte Person: erst „Wer bist du?“, dann PIN (PinSheet erledigt beides)
      return ask('pin', pid ?? null, 'PIN-Bestätigung erforderlich');
    },
    [isWall, elevated, ask],
  );

  // Für Schreibaktionen (actions.ts): Person/PIN abfragen
  useEffect(() => {
    setPinAsker(async (code, reason) => {
      if (!isWall) return false;
      if (code === 'person_required') return ask('person', null, reason);
      return ask('pin', acting, reason);
    });
  }, [isWall, ask]);

  const value = useMemo<Session>(
    () => ({
      me,
      isWall,
      members: me.members,
      person,
      acting: isWall ? actingNow : (me.user?.id ?? null),
      setActing: changeActing,
      wall,
      tz: me.household.timezone,
      elevated,
      requestPin,
    }),
    [me, isWall, person, actingNow, wall, elevated, requestPin],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      {pinReq && (
        <PinSheet
          req={pinReq}
          members={me.members}
          onElevated={(id, until) => setElev((e) => ({ ...e, [id]: Date.parse(until) }))}
          onClose={(ok) => {
            pinReq.resolve(ok);
            setPinReq(null);
          }}
        />
      )}
    </Ctx.Provider>
  );
}

function PinSheet({
  req,
  members,
  onClose,
  onElevated,
}: {
  req: { mode: 'person' | 'pin'; personId: string | null; reason: string };
  members: Person[];
  onClose: (ok: boolean) => void;
  onElevated: (id: string, until: string) => void;
}) {
  // PIN gefragt, aber noch niemand ausgewählt → zuerst die Person wählen lassen
  const [mode, setMode] = useState<'person' | 'pin'>(req.mode === 'pin' && !req.personId ? 'person' : req.mode);
  const [pid, setPid] = useState<string | null>(req.personId);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const p = members.find((m) => m.id === pid);
  const tries = useRef(0);

  const submit = async (pin: string) => {
    if (!pid) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ ok: boolean; until: string }>('POST', '/api/wall/elevate', { userId: pid, pin });
      onElevated(pid, r.until);
      void qc.invalidateQueries();
      onClose(true);
    } catch (e) {
      tries.current++;
      setErr(e instanceof ApiError ? e.message : 'Keine Verbindung');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open onClose={() => onClose(false)} title={mode === 'person' ? 'Wer bist du?' : `PIN von ${p?.name ?? ''}`}>
      {mode === 'person' ? (
        <div className="grid-2" style={{ padding: '6px 0 10px' }}>
          {members.map((m) => (
            <button
              key={m.id}
              type="button"
              className="card col"
              style={{ alignItems: 'center', cursor: 'pointer', padding: 20 }}
              onClick={() => {
                setActingRaw(m.id);
                setPid(m.id);
                if (req.mode === 'person') onClose(true);
                else setMode('pin');
              }}
            >
              <Avatar person={m} size="big" />
              <span className="strong">{m.name}</span>
            </button>
          ))}
        </div>
      ) : p && !p.hasPin ? (
        <div className="col">
          <p className="muted">Für {p.name} ist noch keine PIN festgelegt. Am Handy unter Einstellungen → Profil.</p>
          <Button onClick={() => onClose(false)}>OK</Button>
        </div>
      ) : (
        <div style={{ paddingBottom: 8 }}>
          <PinPad onDone={submit} error={err} busy={busy} />
          {members.length > 1 && (
            <div className="center" style={{ marginTop: 12 }}>
              <Button variant="ghost" size="small" onClick={() => setMode('person')}>
                Andere Person
              </Button>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
