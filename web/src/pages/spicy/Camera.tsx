/** Kamera in der App: Foto oder Video landet nur im Arbeitsspeicher und danach verschlüsselt im Tresor – nie in der Galerie. */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { errorText } from '../../lib/api';
import { useSession } from '../../lib/session';
import { hold, release } from '../../lib/hold';
import { holdKey, newDraft, snapshot, type Draft, type SpicyMeta, type VaultKey } from '../../lib/spicy';
import { toastError } from '../../lib/toast';
import { canDim, findLedLens, forgetLedLens, hasTorch, ledLens, mainLens, setTorch } from '../../lib/torch';
import { audioSession } from '../../lib/voice';
import { fmtSeconds } from '../chat/recorder';
import { Clip } from './Clip';
import { DetailsSheet, type Details } from './Details';
import { Icon } from '../../ui/icons';
import { Button, IconButton, Segmented, chooseDialog, useLongPress } from '../../ui/kit';

const MAX_SEC = 180;
/** MP4 zuerst: spielt auch das iPhone. WebM nur, wo es nichts anderes gibt. */
const TYPES = [
  // „High“ bzw. „Main“ für Full-HD – das einfache Profil ist nur für kleine Videos gedacht und macht Klötzchen
  'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1.4D0028,mp4a.40.2',
  'video/mp4;codecs=avc1.640028,opus',
  'video/mp4;codecs=avc1.4D0028,opus',
  'video/mp4',
  'video/webm;codecs=h264,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm',
];
// Safari kann nur ein MP4-Format; genauere Wünsche nimmt es an und bricht dann beim Aufnehmen ab
const APPLE = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const formats = () => (APPLE ? ['video/mp4'] : TYPES).filter((t) => MediaRecorder.isTypeSupported(t));
/** Bit je Sekunde nach Bildgröße: Full-HD 8 Mbit, HD 5 */
const rate = (t: MediaStreamTrack) => {
  const { width = 1280, height = 720 } = t.getSettings();
  return Math.round(Math.min(8_000_000, Math.max(3_000_000, width * height * 5.4)));
};

/** Aufnahme starten; kann das Handy ein Format doch nicht, das nächste nehmen */
function startRecorder(s: MediaStream): MediaRecorder {
  const base = { videoBitsPerSecond: rate(s.getVideoTracks()[0]), audioBitsPerSecond: 128_000, videoKeyFrameIntervalDuration: 1000 };
  for (const mimeType of [...formats(), undefined]) {
    try {
      const r = new MediaRecorder(s, mimeType ? { ...base, mimeType } : base);
      r.start(1000);
      return r;
    } catch {
      /* nächstes Format */
    }
  }
  throw new Error('Video geht auf diesem Handy nicht');
}

export interface Shot {
  blob: Blob;
  meta: SpicyMeta;
}

const LEVEL = 'zw.cam.flash';
function readLevel(): { front: number; back: number } {
  const ok = (n: unknown) => (typeof n === 'number' && n >= 0.1 && n <= 1 ? n : 1);
  try {
    const v = JSON.parse(localStorage.getItem(LEVEL) ?? '{}');
    return { front: ok(v?.front), back: ok(v?.back) };
  } catch {
    return { front: 1, back: 1 };
  }
}

export function SpicyCamera({
  start,
  onClose,
  onSave,
}: {
  /** liegengebliebene Aufnahme: gleich mit der Vorschau beginnen */
  start?: Shot & { draft: Draft };
  onClose: () => void;
  onSave: (s: Shot & { id: string; vault: VaultKey }, send: boolean) => Promise<boolean>;
}) {
  const { me } = useSession();
  const draft = useRef<Draft | null>(start?.draft ?? null);
  const [vault] = useState(holdKey);
  const el = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const [mode, setMode] = useState<'image' | 'video'>('image');
  const [front, setFront] = useState(true);
  const [ready, setReady] = useState(false);
  const [sec, setSec] = useState<number | null>(null);
  const [shot, setShot] = useState<(Shot & { url: string }) | null>(() => (start ? { blob: start.blob, meta: start.meta, url: URL.createObjectURL(start.blob) } : null));
  const [busy, setBusy] = useState<'save' | 'send' | null>(null);
  const [info, setInfo] = useState<Details>({ title: start?.meta.title, note: start?.meta.note, cat: start?.meta.cat });
  const [edit, setEdit] = useState(false);
  /** Blitz: hinten die LED am Handy, vorne leuchtet der Bildschirm weiß */
  const [flash, setFlash] = useState(false);
  const [led, setLed] = useState(false);
  /** Helligkeit vom Blitz, vorne und hinten getrennt; lang auf den Blitz drücken zeigt den Regler */
  const [level, setLevel] = useState(readLevel);
  const side = front ? 'front' : 'back';
  const [dim, setDim] = useState(false);
  const lp = useLongPress(() => {
    setFlash(true);
    setDim(true);
  });
  const [seek, setSeek] = useState(false);
  /** neu starten, z. B. mit anderer Linse */
  const [round, setRound] = useState(0);
  const searched = useRef(false);
  const alive = useRef(true);
  const [firing, setFiring] = useState(false);
  const video = mode === 'video' && typeof MediaRecorder !== 'undefined';

  const track = () => stream.current?.getVideoTracks()[0];

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);
  useEffect(() => {
    hold('spicy', 30 * 60_000);
    alive.current = true;
    return () => {
      alive.current = false;
      release('spicy');
      audioSession('auto');
    };
  }, []);
  useEffect(() => {
    if (shot) return;
    let gone = false;
    setReady(false);
    void (async () => {
      try {
        if (video) audioSession('play-and-record');
        const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
        const ask = (v: MediaTrackConstraints) => navigator.mediaDevices.getUserMedia({ video: { ...v, ...size }, audio: video }).catch((e) => {
            // Mikrofon nicht erlaubt oder belegt: lieber ohne Ton filmen als gar nicht
            if (!video) throw e;
            return navigator.mediaDevices.getUserMedia({ video: { ...v, ...size } }).then((s) => {
              if (!gone) toastError('Ohne Ton – Mikrofon ist nicht freigegeben');
              return s;
            });
          });
        const lens = front ? null : (ledLens() ?? (await mainLens()));
        if (gone) return;
        const s = lens
          ? await ask({ deviceId: { exact: lens } }).catch(() => {
              // Kennung gilt nicht mehr
              forgetLedLens();
              return ask({ facingMode: 'environment' });
            })
          : await ask({ facingMode: front ? 'user' : 'environment' });
        if (gone) return s.getTracks().forEach((t) => t.stop());
        stream.current = s;
        el.current!.srcObject = s;
        // meldet sich play() nicht zurück (iPhone), trotzdem weiter
        await Promise.race([el.current!.play().catch(() => undefined), new Promise((r) => window.setTimeout(r, 1500))]);
        if (!gone) setReady(true);
      } catch (e) {
        if (gone) return;
        toastError(e instanceof DOMException && e.name === 'NotAllowedError' ? 'Kamera nicht erlaubt – in den Einstellungen des Handys freigeben' : `Kamera nicht verfügbar (${(e as Error)?.name ?? 'unbekannt'})`);
        onClose();
      }
    })();
    return () => {
      gone = true;
      // mitten im Filmen gesperrt/weggewischt: sauber beenden, der Rest geht noch in den Entwurf
      if (rec.current?.state === 'recording') rec.current.stop();
      rec.current = null;
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [front, video, !!shot, stop, round]);

  // Blitz hinten an → Licht prüfen, sonst die Linse mit der LED suchen
  useEffect(() => {
    setLed(false);
    if (front || !ready || !flash) return;
    let gone = false;
    void (async () => {
      const t = track();
      // Kamera wird gerade gewechselt
      if (!t) return;
      if (await hasTorch(t)) {
        if (!gone) setLed(true);
        return;
      }
      if (gone) return;
      if (searched.current || rec.current?.state === 'recording') {
        setFlash(false);
        toastError(searched.current ? `Licht geht nicht (${t.label || 'Kamera unbekannt'})` : 'Blitz bitte vor der Aufnahme einschalten');
        return;
      }
      searched.current = true;
      setSeek(true);
      setReady(false);
      const skip = t.getSettings().deviceId;
      stop();
      await findLedLens(skip, () => !alive.current);
      if (!alive.current) return;
      setSeek(false);
      setRound((r) => r + 1);
    })();
    return () => void (gone = true);
  }, [front, ready, flash, stop]);
  // Video: Licht an, solange der Blitz eingeschaltet ist; beim Ausschalten wieder aus. Beim Einstellen auch fürs Foto.
  const shine = led && (video || dim);
  useEffect(() => {
    if (!shine) return;
    const t = track();
    void setTorch(t, true, readLevel().back).then((ok) => !ok && t?.readyState === 'live' && toastError(`Licht geht nicht (${t.label || 'Kamera unbekannt'})`));
    return () => void setTorch(track(), false);
  }, [shine]);
  useEffect(() => {
    if (!shine) return;
    const t = window.setTimeout(() => void setTorch(track(), true, level.back), 80);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level.back]);
  // Regler wieder weg: Blitz aus, Kamera gedreht, daneben getippt oder ein paar Sekunden nichts
  useEffect(() => setDim(false), [front, video, shot]);
  useEffect(() => {
    if (!dim) return;
    if (!flash) return setDim(false);
    if (!front && led && !canDim(track())) {
      setDim(false);
      toastError('Die LED kann hier nur an und aus');
      return;
    }
    const t = window.setTimeout(() => setDim(false), 5000);
    const away = (e: PointerEvent) => !(e.target as Element).closest?.('.spicy-dim') && setDim(false);
    window.addEventListener('pointerdown', away);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('pointerdown', away);
    };
  }, [dim, flash, front, led, level]);
  useEffect(() => () => void (shot && URL.revokeObjectURL(shot.url)), [shot]);
  const keep = () => (draft.current = newDraft(me.user!.id, vault));
  const discard = () => {
    const d = draft.current;
    draft.current = null;
    return d?.drop();
  };
  useEffect(() => {
    if (sec === null) return;
    if (sec >= MAX_SEC) return rec.current?.stop();
    const t = window.setTimeout(() => setSec((s) => (s === null ? s : s + 1)), 1000);
    return () => window.clearTimeout(t);
  }, [sec]);

  const take = async () => {
    if (!video) {
      if (firing) return;
      const lit = flash && (front || led);
      if (lit) {
        setFiring(true);
        if (!front) await setTorch(track(), true, level.back);
        // Belichtung braucht einen Moment
        await new Promise((r) => window.setTimeout(r, front ? 1000 : 650));
      }
      const blob = el.current ? await snapshot(el.current) : null;
      if (lit) {
        setFiring(false);
        if (!front) void setTorch(track(), false);
      }
      if (!blob) return;
      const meta: SpicyMeta = { kind: 'image', mime: 'image/jpeg', duration: null };
      const d = keep();
      d.meta(meta);
      d.add(blob);
      if (alive.current) setShot({ blob, url: URL.createObjectURL(blob), meta });
      return;
    }
    if (rec.current?.state === 'recording') return rec.current.stop();
    if (!stream.current) return;
    let r: MediaRecorder;
    try {
      r = startRecorder(stream.current);
    } catch (e) {
      return toastError(errorText(e));
    }
    const mime = (r.mimeType || 'video/mp4').split(';')[0];
    const d = keep();
    d.meta({ kind: 'video', mime, duration: null });
    const parts: Blob[] = [];
    const t0 = Date.now();
    r.ondataavailable = (e) => {
      if (!e.data.size) return;
      parts.push(e.data);
      d.add(e.data);
    };
    r.onerror = (e) => toastError(`Aufnahme abgebrochen (${(e as Event & { error?: Error }).error?.name ?? 'unbekannt'})`);
    r.onstop = () => {
      audioSession('playback');
      const meta: SpicyMeta = { kind: 'video', mime, duration: Math.max(1, Math.round((Date.now() - t0) / 1000)) };
      d.meta(meta);
      if (!alive.current) return;
      const blob = new Blob(parts, { type: mime });
      setSec(null);
      if (blob.size) return setShot({ blob, url: URL.createObjectURL(blob), meta });
      void discard();
      toastError(`Es kam kein Video an (${mime})`);
    };
    rec.current = r;
    setSec(0);
  };
  const save = async (send: boolean) => {
    if (!shot) return;
    setBusy(send ? 'send' : 'save');
    const d = draft.current!;
    if (await onSave({ id: d.id, vault, blob: shot.blob, meta: { ...shot.meta, ...info } }, send)) {
      await d.drop();
      onClose();
    } else setBusy(null);
  };
  const leave = async () => {
    // beim Filmen: erst anhalten und zeigen
    if (rec.current?.state === 'recording') return rec.current.stop();
    if (!shot) return onClose();
    const c = await chooseDialog({
      title: 'Aufnahme behalten?',
      choices: [
        { value: 'drop', label: 'Verwerfen', variant: 'danger' },
        { value: 'save', label: 'In den Tresor', variant: 'primary' },
      ],
    });
    if (c === 'save') void save(false);
    else if (c === 'drop') {
      await discard();
      onClose();
    }
  };

  return createPortal(
    <div className={`spicy-full${!shot && front && flash ? ` lit${level.front < 0.6 ? ' low' : ''}` : ''}`} style={{ '--lit': `${level.front * 100}%` } as CSSProperties} role="dialog" aria-modal="true" aria-label="Kamera">
      {shot ? (
        shot.meta.kind === 'image' ? <img src={shot.url} alt="Aufnahme" /> : <Clip src={shot.url} />
      ) : (
        <video ref={el} className={`cam${front ? ' mirror' : ''}`} muted playsInline />
      )}
      {firing && front && <div className="spicy-burst" aria-hidden="true" />}
      <div className="spicy-top">
        <IconButton icon="x" label="Schließen" disabled={!!busy} onClick={() => void leave()} />
        {sec !== null && (
          <span className="spicy-rec">
            <i /> {fmtSeconds(sec)}
          </span>
        )}
        {shot && <IconButton icon="pencil" label="Titel und Details" disabled={!!busy} onClick={() => setEdit(true)} />}
        {!shot && (
          <span className="row" style={{ gap: 8 }}>
            <IconButton icon="zap" label={flash ? 'Blitz aus' : 'Blitz an'} className={flash ? 'flash-on' : ''} aria-pressed={flash} disabled={firing || seek} onClick={() => setFlash((f) => !f)} {...lp} />
            {sec === null && <IconButton icon="switch-camera" label="Kamera drehen" disabled={firing || seek} onClick={() => setFront((f) => !f)} />}
          </span>
        )}
      </div>
      {!shot && dim && flash && (front || led) && (
        <label className="spicy-dim">
          <Icon name="sun" size={16} />
          <input
            type="range"
            aria-label="Helligkeit vom Blitz"
            min={0.1}
            max={1}
            step={0.05}
            value={level[side]}
            onChange={(e) => {
              const l = { ...level, [side]: Number(e.target.value) };
              setLevel(l);
              localStorage.setItem(LEVEL, JSON.stringify(l));
            }}
          />
          <Icon name="sun" size={24} />
        </label>
      )}
      {shot && edit && (
        <DetailsSheet
          title="Titel und Details"
          ok="Fertig"
          start={info}
          onClose={() => setEdit(false)}
          onSave={(d) => {
            setInfo(d);
            draft.current?.meta({ ...shot.meta, ...d });
            setEdit(false);
          }}
        />
      )}
      <div className="spicy-bottom">
        {shot ? (
          <>
            <Button disabled={!!busy} onClick={() => (void discard(), setInfo({}), setShot(null))}>
              Nochmal
            </Button>
            <Button icon="lock" loading={busy === 'save'} disabled={!!busy} onClick={() => void save(false)}>
              Tresor
            </Button>
            <Button variant="primary" icon="send" loading={busy === 'send'} disabled={!!busy} onClick={() => void save(true)}>
              Schicken
            </Button>
          </>
        ) : (
          <div className="col" style={{ alignItems: 'center', gap: 16 }}>
            <button type="button" className={`spicy-shutter${video ? ' vid' : ''}${sec !== null ? ' on' : ''}`} aria-label={sec !== null ? 'Aufnahme beenden' : video ? 'Aufnahme starten' : 'Foto aufnehmen'} disabled={!ready || firing || seek} onClick={() => void take()}>
              <i />
            </button>
            {sec === null ? (
              <Segmented
                value={mode}
                onChange={(m) => !seek && setMode(m)}
                label="Art"
                options={[
                  { value: 'image', label: 'Foto' },
                  { value: 'video', label: 'Video' },
                ]}
              />
            ) : (
              <span style={{ height: 42 }}>
                <Icon name="mic" size={18} />
              </span>
            )}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
