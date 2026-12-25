/** Anruf-Fenster: klingeln, annehmen, Bild und Ton. Sitzt einmal im Rahmen der App und bleibt beim Seitenwechsel bestehen. */
import { useEffect, useRef, useState } from 'react';
import { acceptCall, canCall, flipCam, hangup, initCalls, setCallNote, startCall, toggleCam, toggleMic, useCall, type Phase } from '../lib/call';
import { RING_LOOP, sounds } from '../lib/fx';
import { useHidden } from '../lib/hidden';
import { useSession } from '../lib/session';
import { toast, toastError } from '../lib/toast';
import { Icon } from './icons';
import { Avatar, Help, IconButton, Menu } from './kit';

/** Hörer im Kopf des Chats: Anruf oder Videoanruf */
export function CallButton() {
  const hidden = useHidden();
  if (!canCall() || hidden('chat.call')) return null;
  return (
    <Menu
      icon="phone"
      label="Anrufen"
      items={[
        { label: 'Videoanruf', icon: 'video', onClick: () => void startCall(true) },
        { label: 'Anruf', icon: 'phone', onClick: () => void startCall(false) },
      ]}
    />
  );
}

function Video({ stream, muted, mirror, className, kick }: { stream: MediaStream | null; kick?: unknown; muted?: boolean; mirror?: boolean; className?: string }) {
  const el = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = el.current;
    if (!v || v.srcObject === stream) return;
    v.srcObject = stream;
    void v.play().catch(() => undefined);
  }, [stream]);
  // iPhone spielt Ton erst ab, wenn das eigene Mikrofon läuft: danach nochmal anstoßen
  useEffect(() => {
    const v = el.current;
    if (v?.srcObject && v.paused) void v.play().catch(() => undefined);
  }, [kick]);
  return <video ref={el} className={`${className ?? ''}${mirror ? ' mirror' : ''}`} autoPlay playsInline muted={muted} />;
}

const PHASE: Record<Phase, string> = { idle: '', incoming: '', starting: 'Startet …', calling: 'Klingelt …', connecting: 'Verbindet …', active: '', reconnecting: 'Verbindet neu …' };

function Clock({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  return <>{`${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${String(Math.floor(s / 60) % 60).padStart(s >= 3600 ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}`}</>;
}

export function CallHost() {
  const { me } = useSession();
  const c = useCall();
  const [small, setSmall] = useState(false);
  const partner = me.members.find((m) => m.id !== me.user?.id);
  useEffect(() => {
    setCallNote((n) => (n.error ? toastError(n.text) : toast(n.text)));
    return canCall() ? initCalls() : undefined;
  }, []);
  // Klingeln bzw. Freizeichen
  useEffect(() => {
    if (c.phase !== 'incoming' && c.phase !== 'calling') return;
    const inc = c.phase === 'incoming';
    const go = () => {
      if (!inc) return sounds.dial();
      sounds.ring();
      try {
        navigator.vibrate?.([900, 500, 900]);
      } catch {
        /* egal */
      }
    };
    go();
    const t = setInterval(go, inc ? RING_LOOP : 4000);
    return () => {
      clearInterval(t);
      sounds.hush();
      if (inc) navigator.vibrate?.(0);
    };
  }, [c.phase]);
  useEffect(() => {
    if (c.phase === 'idle' || c.phase === 'incoming') setSmall(false);
  }, [c.phase]);
  if (c.phase === 'idle') return null;

  const name = partner?.name ?? '';
  if (c.phase === 'incoming') {
    const video = !!c.info?.video;
    return (
      <div className="call incoming" role="dialog" aria-label={`${name} ruft an`}>
        <div className="call-who">
          <span className="call-pulse">
            <Avatar person={partner} size="big" />
          </span>
          <h2>{name}</h2>
          <span>{video ? 'Videoanruf' : 'Anruf'}</span>
        </div>
        <div className="call-bar answer">
          <CallKey icon="phone-off" label="Ablehnen" kind="bad" onClick={() => void hangup(true)} />
          {video && <CallKey icon="phone" label="Nur Ton" onClick={() => void acceptCall(false)} />}
          <CallKey icon={video ? 'video' : 'phone'} label="Annehmen" kind="good" onClick={() => void acceptCall(video)} />
        </div>
      </div>
    );
  }
  const showRemote = c.peerCam && !!c.remote;
  return (
    <div className={`call${small ? ' small' : ''}${showRemote ? ' has-video' : ''}`} role="dialog" aria-label={`Anruf mit ${name}`} onClick={small ? () => setSmall(false) : undefined}>
      {/* immer eingebaut: darüber läuft auch der Ton */}
      <Video stream={c.remote} kick={c.local} className={`call-remote${showRemote ? '' : ' off'}`} />
      {!showRemote && (
        <div className="call-who">
          <Avatar person={partner} size="big" />
          {!small && <h2>{name}</h2>}
        </div>
      )}
      {!small && (
        <>
          <div className="call-top">
            <IconButton icon="shrink" label="Verkleinern" onClick={() => setSmall(true)} />
            <span className="call-state">
              {showRemote && <span className="strong">{name}</span>}
              <span>
                {c.phase === 'active' && c.since ? <Clock since={c.since} /> : PHASE[c.phase]}
                {!c.peerMic && ' · stumm'}
              </span>
            </span>
            {c.code ? (
              <span className="call-lock">
                <Icon name="shield-check" size={16} />
                <Help label="Verschlüsselung">
                  Ende-zu-Ende verschlüsselt. Sicherheitscode: <b className="nowrap">{c.code}</b>. Steht bei {name} derselbe, hört niemand mit.
                </Help>
              </span>
            ) : (
              <span className="call-lock" />
            )}
          </div>
          {c.cam && c.local && <Video stream={c.local} muted mirror={c.front} className="call-self" />}
          <div className="call-bar">
            <CallKey icon={c.mic ? 'mic' : 'mic-off'} label={c.mic ? 'Stumm' : 'Ton an'} off={!c.mic} onClick={toggleMic} />
            <CallKey icon={c.cam ? 'video' : 'video-off'} label={c.cam ? 'Kamera aus' : 'Kamera an'} off={!c.cam} onClick={() => void toggleCam()} />
            {c.cam && <CallKey icon="switch-camera" label="Drehen" onClick={() => void flipCam()} />}
            <CallKey icon="phone-off" label="Auflegen" kind="bad" onClick={() => void hangup()} />
          </div>
        </>
      )}
    </div>
  );
}

function CallKey({ icon, label, kind, off, onClick }: { icon: string; label: string; kind?: 'good' | 'bad'; off?: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`call-key${kind ? ` ${kind}` : ''}${off ? ' off' : ''}`} onClick={onClick}>
      <span>
        <Icon name={icon} size={25} />
      </span>
      {label}
    </button>
  );
}
