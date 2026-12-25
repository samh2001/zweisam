/** Vor allem im Spicy-Bereich: einrichten, Handy verbinden oder PIN eingeben. Erst danach wird der Inhalt überhaupt eingebaut. */
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SpicyState } from '@shared/types';
import { api, ApiError, errorText, get } from '../../lib/api';
import { getDetector } from '../../lib/scanner';
import { useSession } from '../../lib/session';
import { cleanCode, CODE_LEN, codeFits, createVault, dropDrafts, forgetDevice, hasDevice, joinVault, lock, pinLength, revealCode, showCode, spicySupported, unlock, useAutoLock, useUnlocked } from '../../lib/spicy';
import { toast, toastError } from '../../lib/toast';
import { PasswordInput } from '../auth/PasswordInput';
import { Decrypting } from './Decrypting';
import { Icon } from '../../ui/icons';
import { Button, Empty, ErrorBox, Field, Help, PinPad, Sheet, Skeleton } from '../../ui/kit';

const MIN_PIN = 6;

export function SpicyGate({ children, title = 'Spicy' }: { children: ReactNode; title?: string }) {
  const { me } = useSession();
  const uid = me.user!.id;
  const unlocked = useUnlocked();
  useAutoLock();
  const [st, setSt] = useState<(SpicyState & { device: boolean }) | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [code, setCode] = useState<string | null>(null);
  const [forgot, setForgot] = useState(false);
  const load = useCallback(async () => {
    setErr(null);
    try {
      const [s, device] = await Promise.all([get<SpicyState>('/api/spicy'), hasDevice(uid)]);
      setSt({ ...s, device: device && s.exists });
      setForgot(false);
    } catch (e) {
      setErr(e);
    }
  }, [uid]);
  // auch nach jedem Sperren: vielleicht wurde der Tresor inzwischen geleert
  useEffect(() => {
    if (spicySupported() && !unlocked) void load();
  }, [load, unlocked]);

  if (!spicySupported()) return <Empty icon="lock" title="Geht nur in der installierten App über https" mood="sleepy" />;
  if (unlocked) return <Cover>{children}</Cover>;
  if (err) return <ErrorBox error={err} retry={() => void load()} />;
  if (!st) return <Skeleton rows={3} />;
  if (code) return <CodeCard code={code} onDone={() => (setCode(null), void load())} />;
  if (!st.exists) return <Setup onDone={(c) => setCode(c)} onExists={() => void load()} uid={uid} />;
  if (!st.device || forgot) return <Join st={st} uid={uid} onDone={() => void load()} onBack={forgot ? () => setForgot(false) : undefined} />;
  return <Unlock uid={uid} title={title} onGone={() => void load()} onForgot={() => setForgot(true)} />;
}

/**
 * App-Umschalter/Benachrichtigungsleiste: Inhalt abdecken, sobald das Fenster nicht mehr vorne ist. Das iPhone macht sein Bild für den
 * Umschalter sofort beim Verlassen – für ein neues Zeichnen durch React ist es da zu spät. Darum liegt die Abdeckung fertig bereit und
 * wird direkt im Ereignis eingeblendet.
 */
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function cover(b: HTMLButtonElement | null, on: boolean) {
  b?.classList.toggle('on', on);
  b?.setAttribute('aria-hidden', String(!on));
}
function Cover({ children }: { children: ReactNode }) {
  const el = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const on = () => cover(el.current, true);
    const off = () => cover(el.current, false);
    // die Freigabe-Abfrage für Kamera/Mikrofon nimmt auch den Fokus weg – dabei nichts abdecken
    const blur = () => !document.querySelector('.spicy-full .cam') && on();
    const vis = () => (document.visibilityState === 'visible' ? off() : on());
    // iPhone: Wischen vom unteren Rand nach oben öffnet den Umschalter, noch bevor die App etwas davon erfährt
    let low = false;
    const start = (e: TouchEvent) => (low = e.touches[0].clientY > window.innerHeight - 34);
    const move = (e: TouchEvent) => low && e.touches[0].clientY < window.innerHeight - 40 && on();
    const cancel = () => low && on();
    const end = () => {
      if (low && document.hasFocus()) off();
      low = false;
    };
    // ohne „capture“: sonst käme hier auch jedes Verlassen eines Knopfes oder Feldes an
    const list: Array<[EventTarget, string, (e: never) => void]> = [
      [window, 'blur', blur],
      [window, 'focus', off],
      [window, 'pagehide', on],
      [document, 'freeze', on],
      [document, 'visibilitychange', vis],
    ];
    if (IOS) list.push([window, 'touchstart', start], [window, 'touchmove', move], [window, 'touchcancel', cancel], [window, 'touchend', end]);
    for (const [t, n, f] of list) t.addEventListener(n, f as EventListener, { passive: true });
    return () => {
      for (const [t, n, f] of list) t.removeEventListener(n, f as EventListener);
    };
  }, []);
  return (
    <>
      {children}
      {createPortal(
        <button ref={el} type="button" className="spicy-cover" aria-label="Weiter" aria-hidden tabIndex={-1} onClick={() => cover(el.current, false)}>
          <Icon name="lock" size={44} />
        </button>,
        document.body,
      )}
    </>
  );
}

/** Wie lang die eigene PIN ist (merkt sich dieses Handy beim ersten Öffnen) */
function usePinLength(uid: string): number | undefined {
  const [n, setN] = useState<number>();
  useEffect(() => void pinLength(uid).then(setN), [uid]);
  return n;
}

function Unlock({ uid, title, onGone, onForgot }: { uid: string; title: string; onGone: () => void; onForgot: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const auto = usePinLength(uid);
  const submit = async (pin: string) => {
    setBusy(true);
    setErr(null);
    try {
      await unlock(uid, pin);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'device_gone') {
        toastError(e.message);
        onGone();
      } else setErr(errorText(e));
    }
    setBusy(false);
  };
  if (busy) return <Decrypting />;
  return (
    <div className="spicy-gate">
      <span className="spicy-lock">
        <Icon name="lock" size={30} />
      </span>
      <h2>{title}</h2>
      <PinPad length={auto ?? MIN_PIN} auto={auto} onDone={(p) => void submit(p)} error={err} />
      <Button
        size="small"
        variant="ghost"
        onClick={onForgot}
      >
        PIN vergessen
      </Button>
    </div>
  );
}

/** Zweimal dieselbe neue PIN */
function NewPin({ onPin, busy }: { onPin: (pin: string) => void; busy: boolean }) {
  const [first, setFirst] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const done = (p: string) => {
    setErr(null);
    if (first === null) {
      if (p.length < MIN_PIN) return window.setTimeout(() => setErr(`Mindestens ${MIN_PIN} Ziffern`));
      if (/^(\d)\1+$/.test(p) || '01234567890'.includes(p) || '09876543210'.includes(p)) return window.setTimeout(() => setErr('Zu leicht zu erraten'));
      return setFirst(p);
    }
    if (p !== first) {
      setFirst(null);
      return window.setTimeout(() => setErr('Nicht gleich – nochmal von vorne'));
    }
    onPin(p);
  };
  return (
    <>
      <h2>{first === null ? 'Eigene PIN festlegen' : 'PIN wiederholen'}</h2>
      <PinPad key={first === null ? 'a' : 'b'} length={first?.length ?? MIN_PIN} auto={first?.length} onDone={done} error={err} busy={busy} />
    </>
  );
}

function Setup({ uid, onDone, onExists }: { uid: string; onDone: (code: string) => void; onExists: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="spicy-gate">
      <span className="spicy-lock">
        <Icon name="shield-check" size={30} />
      </span>
      <NewPin
        busy={busy}
        onPin={async (pin) => {
          setBusy(true);
          try {
            onDone(await createVault(uid, pin));
          } catch (e) {
            toastError(errorText(e));
            // der andere war schneller → jetzt mit dem Code verbinden
            if (e instanceof ApiError && e.status === 409) onExists();
          }
          setBusy(false);
        }}
      />
      <Help label="Wie sicher ist das?">
        Alles wird schon auf dem Handy verschlüsselt. Auf dem Server liegt nur Unlesbares, auch in Sicherungen. Die PIN gilt nur für dieses Handy; nach zehn falschen Versuchen hilft nur noch der Code.
      </Help>
    </div>
  );
}

/** Der Code: für das zweite Handy und falls die PIN weg ist */
function CodeCard({ code, onDone }: { code: string; onDone: () => void }) {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    void import('qrcode').then((m) => m.default.toDataURL(`ZWS1:${code}`, { margin: 1, width: 440 })).then(setQr);
  }, [code]);
  return (
    <div className="spicy-gate">
      <h2>
        Euer Code{' '}
        <Help>
          Auf dem anderen Handy im Spicy-Bereich scannen oder eintippen. Danach gut aufbewahren: Sind PIN und Code auf beiden Handys weg, kommt niemand mehr an die Inhalte – auch nicht über den Server. Nicht per Chat verschicken.
        </Help>
      </h2>
      {qr && <img className="tfa-qr" src={qr} alt="Code zum Scannen" />}
      <code className="spicy-code">{showCode(code)}</code>
      <div className="row" style={{ gap: 8 }}>
        <Button icon="copy" onClick={() => void navigator.clipboard?.writeText(showCode(code)).then(() => toast('Kopiert'))}>
          Kopieren
        </Button>
        <Button variant="primary" onClick={onDone}>
          Gespeichert
        </Button>
      </div>
    </div>
  );
}

function Join({ st, uid, onDone, onBack }: { st: SpicyState; uid: string; onDone: () => void; /** PIN fällt einem doch wieder ein */ onBack?: () => void }) {
  const [text, setText] = useState('');
  const [ok, setOk] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [scan, setScan] = useState(false);
  const [wipe, setWipe] = useState(false);
  const check = async (raw: string) => {
    const c = cleanCode(raw);
    if (await codeFits(c, st)) setOk(c);
    else setErr('Code passt nicht');
  };
  if (ok)
    return (
      <div className="spicy-gate">
        <NewPin
          busy={busy}
          onPin={async (pin) => {
            setBusy(true);
            try {
              await joinVault(uid, ok, pin);
              onDone();
            } catch (e) {
              toastError(errorText(e));
            }
            setBusy(false);
          }}
        />
      </div>
    );
  return (
    <div className="spicy-gate">
      <span className="spicy-lock">
        <Icon name="qr-code" size={30} />
      </span>
      <h2>
        {onBack ? 'Neue PIN mit dem Code' : 'Handy verbinden'}{' '}
        <Help>Den Code zeigt das Handy, auf dem Spicy schon offen ist: oben rechts ⋯ → „Code zeigen“.</Help>
      </h2>
      {scan ? (
        <QrScan
          onCode={(c) => {
            setScan(false);
            void check(c);
          }}
          onClose={() => setScan(false)}
        />
      ) : (
        <Button variant="primary" icon="camera" onClick={() => setScan(true)}>
          Code scannen
        </Button>
      )}
      <Field label="Oder eintippen" error={err} className="spicy-field">
        <input className="input" value={text} onChange={(e) => (setText(e.target.value), setErr(null))} autoCapitalize="characters" autoCorrect="off" autoComplete="off" spellCheck={false} placeholder="XXXXX-XXXXX-XXXXX-XXXXX-XXXXX" />
      </Field>
      <Button disabled={cleanCode(text).length !== CODE_LEN} onClick={() => void check(text)}>
        Verbinden
      </Button>
      <Button size="small" variant="ghost" onClick={() => setWipe(true)}>
        Code verloren
      </Button>
      {onBack && (
        <Button size="small" variant="ghost" icon="arrow-left" onClick={onBack}>
          Zurück zur PIN
        </Button>
      )}
      {wipe && <WipeSheet onClose={() => setWipe(false)} onDone={onDone} />}
    </div>
  );
}

function QrScan({ onCode, onClose }: { onCode: (c: string) => void; onClose: () => void }) {
  const el = useRef<HTMLVideoElement>(null);
  const cb = useRef(onCode);
  cb.current = onCode;
  useEffect(() => {
    let stop = false;
    let stream: MediaStream | null = null;
    void (async () => {
      try {
        const [s, det] = await Promise.all([navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }), getDetector()]);
        stream = s;
        if (stop || !el.current) return s.getTracks().forEach((t) => t.stop());
        el.current.srcObject = s;
        await el.current.play().catch(() => undefined);
        while (!stop) {
          const hit = (await det.detect(el.current).catch(() => [])).find((x) => x.rawValue.startsWith('ZWS1:'));
          if (hit && !stop) return cb.current(hit.rawValue);
          await new Promise((r) => setTimeout(r, 200));
        }
      } catch {
        if (!stop) {
          toastError('Kamera nicht verfügbar');
          onClose();
        }
      }
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <video ref={el} className="spicy-scan" muted playsInline />;
}

export function WipeSheet({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { me } = useSession();
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Sheet
      open
      onClose={onClose}
      title="Alles löschen?"
      footer={
        <Button
          variant="danger"
          block
          loading={busy}
          disabled={!pw}
          onClick={async () => {
            setBusy(true);
            try {
              await api('POST', '/api/spicy/wipe', { password: pw });
              await forgetDevice(me.user!.id);
              await dropDrafts(me.user!.id);
              lock();
              toast('Tresor geleert');
              onClose();
              onDone();
            } catch (e) {
              toastError(errorText(e));
              setBusy(false);
            }
          }}
        >
          Endgültig löschen
        </Button>
      }
    >
      <p>Alle Bilder, Videos und Wünsche von euch beiden sind sofort weg und kommen nicht wieder.</p>
      <Field label="Dein Passwort">
        <PasswordInput value={pw} onChange={setPw} autoComplete="current-password" />
      </Field>
    </Sheet>
  );
}

/** Code fürs zweite Handy zeigen – nur nach erneuter PIN */
export function RevealSheet({ onClose }: { onClose: () => void }) {
  const { me } = useSession();
  const [code, setCode] = useState<string | null>(null);
  const auto = usePinLength(me.user!.id);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <Sheet open onClose={onClose} title={code ? 'Handy verbinden' : 'PIN eingeben'}>
      {code ? (
        <CodeCard code={code} onDone={onClose} />
      ) : (
        <PinPad
          length={auto ?? MIN_PIN}
          auto={auto}
          busy={busy}
          error={err}
          onDone={async (pin) => {
            setBusy(true);
            setErr(null);
            try {
              setCode(await revealCode(me.user!.id, pin));
            } catch (e) {
              if (e instanceof ApiError && e.code === 'device_gone') lock();
              setErr(errorText(e));
            }
            setBusy(false);
          }}
        />
      )}
    </Sheet>
  );
}
