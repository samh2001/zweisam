/** Kamera in der App: Foto oder Video landet nur im Arbeitsspeicher und danach verschlüsselt im Tresor – nie in der Galerie. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { hold, release } from '../../lib/hold';
import { snapshot, type SpicyMeta } from '../../lib/spicy';
import { toastError } from '../../lib/toast';
import { findLedLens, forgetLedLens, hasTorch, ledLens, setTorch } from '../../lib/torch';
import { audioSession } from '../../lib/voice';
import { fmtSeconds } from '../chat/recorder';
import { DetailsSheet, type Details } from './Details';
import { Icon } from '../../ui/icons';
import { Button, IconButton, Segmented } from '../../ui/kit';

const MAX_SEC = 180;
/** MP4 zuerst: spielt auch das iPhone. WebM nur, wo es nichts anderes gibt. */
const TYPES = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4;codecs=avc1,opus', 'video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'];

export interface Shot {
  blob: Blob;
  meta: SpicyMeta;
}

export function SpicyCamera({ onClose, onSave }: { onClose: () => void; onSave: (s: Shot, send: boolean) => Promise<boolean> }) {
  const el = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const [mode, setMode] = useState<'image' | 'video'>('image');
  const [front, setFront] = useState(true);
  const [ready, setReady] = useState(false);
  const [sec, setSec] = useState<number | null>(null);
  const [shot, setShot] = useState<(Shot & { url: string }) | null>(null);
  const [busy, setBusy] = useState<'save' | 'send' | null>(null);
  const [info, setInfo] = useState<Details>({});
  const [edit, setEdit] = useState(false);
  /** Blitz: hinten die LED am Handy, vorne leuchtet der Bildschirm weiß */
  const [flash, setFlash] = useState(false);
  const [led, setLed] = useState(false);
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
        const ask = (v: MediaTrackConstraints) => navigator.mediaDevices.getUserMedia({ video: { ...v, ...size }, audio: video });
        const lens = front ? null : ledLens();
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
        await el.current!.play().catch(() => undefined);
        if (!gone) setReady(true);
      } catch (e) {
        if (gone) return;
        toastError(e instanceof DOMException && e.name === 'NotAllowedError' ? 'Kamera nicht erlaubt – in den Einstellungen des Handys freigeben' : 'Kamera nicht verfügbar');
        onClose();
      }
    })();
    return () => {
      gone = true;
      if (rec.current?.state === 'recording') {
        rec.current.ondataavailable = rec.current.onstop = null;
        rec.current.stop();
      }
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
        toastError(searched.current ? 'Dieses Handy gibt das Kameralicht im Browser nicht frei' : 'Blitz bitte vor der Aufnahme einschalten');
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
  // Video: Licht an, solange der Blitz eingeschaltet ist; beim Ausschalten wieder aus
  useEffect(() => {
    if (!led || !video) return;
    void setTorch(track(), true);
    return () => void setTorch(track(), false);
  }, [led, video]);
  useEffect(() => () => void (shot && URL.revokeObjectURL(shot.url)), [shot]);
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
        if (!front) await setTorch(track(), true);
        // Belichtung braucht einen Moment
        await new Promise((r) => window.setTimeout(r, front ? 1000 : 650));
      }
      const blob = el.current ? await snapshot(el.current) : null;
      if (lit) {
        setFiring(false);
        if (!front) void setTorch(track(), false);
      }
      if (blob) setShot({ blob, url: URL.createObjectURL(blob), meta: { kind: 'image', mime: 'image/jpeg', duration: null } });
      return;
    }
    if (rec.current?.state === 'recording') return rec.current.stop();
    const type = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    const r = new MediaRecorder(stream.current!, { ...(type ? { mimeType: type } : {}), videoBitsPerSecond: 3_000_000, audioBitsPerSecond: 96_000 });
    const parts: Blob[] = [];
    const t0 = Date.now();
    r.ondataavailable = (e) => e.data.size && parts.push(e.data);
    r.onstop = () => {
      const mime = (r.mimeType || type || 'video/mp4').split(';')[0];
      const blob = new Blob(parts, { type: mime });
      setSec(null);
      setShot({ blob, url: URL.createObjectURL(blob), meta: { kind: 'video', mime, duration: Math.max(1, Math.round((Date.now() - t0) / 1000)) } });
    };
    rec.current = r;
    r.start(1000);
    setSec(0);
  };
  const save = async (send: boolean) => {
    if (!shot) return;
    setBusy(send ? 'send' : 'save');
    if (await onSave({ blob: shot.blob, meta: { ...shot.meta, ...info } }, send)) onClose();
    else setBusy(null);
  };

  return createPortal(
    <div className={`spicy-full${!shot && front && flash ? ' lit' : ''}`} role="dialog" aria-modal="true" aria-label="Kamera">
      {shot ? (
        shot.meta.kind === 'image' ? <img src={shot.url} alt="Aufnahme" /> : <video src={shot.url} controls playsInline autoPlay loop />
      ) : (
        <video ref={el} className={`cam${front ? ' mirror' : ''}`} muted playsInline />
      )}
      {firing && front && <div className="spicy-burst" aria-hidden="true" />}
      <div className="spicy-top">
        <IconButton icon="x" label="Schließen" disabled={!!busy} onClick={onClose} />
        {sec !== null && (
          <span className="spicy-rec">
            <i /> {fmtSeconds(sec)}
          </span>
        )}
        {shot && <IconButton icon="pencil" label="Titel und Details" disabled={!!busy} onClick={() => setEdit(true)} />}
        {!shot && (
          <span className="row" style={{ gap: 8 }}>
            <IconButton icon="zap" label={flash ? 'Blitz aus' : 'Blitz an'} className={flash ? 'flash-on' : ''} aria-pressed={flash} disabled={firing || seek} onClick={() => setFlash((f) => !f)} />
            {sec === null && <IconButton icon="switch-camera" label="Kamera drehen" disabled={firing || seek} onClick={() => setFront((f) => !f)} />}
          </span>
        )}
      </div>
      {shot && edit && (
        <DetailsSheet
          title="Titel und Details"
          ok="Fertig"
          start={info}
          onClose={() => setEdit(false)}
          onSave={(d) => {
            setInfo(d);
            setEdit(false);
          }}
        />
      )}
      <div className="spicy-bottom">
        {shot ? (
          <>
            <Button disabled={!!busy} onClick={() => setShot(null)}>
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
