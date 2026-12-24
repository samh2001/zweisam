/**
 * Anruf (Ton/Video) von Gerät zu Gerät über WebRTC. Bild und Ton sind Ende-zu-Ende verschlüsselt (DTLS-SRTP, Schlüssel
 * entstehen nur auf den beiden Handys); der Server vermittelt nur den Aufbau. Der Sicherheitscode wird aus den Zertifikaten
 * beider Geräte berechnet – steht auf beiden Handys derselbe, hängt niemand dazwischen.
 * Der Anrufer macht immer das Angebot, das andere Gerät antwortet nur (keine Kollisionen).
 */
import { useSyncExternalStore } from 'react';
import type { CallEnd, CallInfo } from '@shared/types';
import { api, ApiError, errorText } from './api';
import { hold, release } from './hold';
import { onLive } from './live';
import { audioSession } from './voice';

export type Phase = 'idle' | 'incoming' | 'starting' | 'calling' | 'connecting' | 'active' | 'reconnecting';

export interface CallView {
  phase: Phase;
  info: CallInfo | null;
  /** eigene Kamera / eigenes Mikrofon an */
  cam: boolean;
  mic: boolean;
  /** Zustand der anderen Seite */
  peerCam: boolean;
  peerMic: boolean;
  front: boolean;
  local: MediaStream | null;
  remote: MediaStream | null;
  since: number | null;
  code: string | null;
}

const IDLE: CallView = { phase: 'idle', info: null, cam: false, mic: true, peerCam: false, peerMic: true, front: true, local: null, remote: null, since: null, code: null };
let view: CallView = IDLE;
const subs = new Set<() => void>();
function set(p: Partial<CallView>) {
  view = { ...view, ...p };
  subs.forEach((f) => f());
}
export function useCall(): CallView {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => view,
  );
}

type Note = { text: string; error?: boolean };
let onNote: (n: Note) => void = () => undefined;
export function setCallNote(f: (n: Note) => void) {
  onNote = f;
}

export const canCall = () => typeof RTCPeerConnection !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

let pc: RTCPeerConnection | null = null;
let ctl: RTCDataChannel | null = null;
let next = 0;
let queue: Promise<void> = Promise.resolve();
let poll = 0;
let pendingIce: RTCIceCandidateInit[] = [];
let lostTimer = 0;
/** Vermittler hat geantwortet (sonst gehen Anrufe nur im selben WLAN) */
let relayed = false;
let restartTimer = 0;
let lock: { release(): Promise<void> } | null = null;
/** zählt jeden Anruf hoch – verspätete Antworten eines alten Anrufs laufen ins Leere */
let run = 0;

type Signal = { sdp?: RTCSessionDescriptionInit; ice?: RTCIceCandidateInit; restart?: boolean };

const END_TEXT: Record<CallEnd, string> = {
  hangup: 'Anruf beendet',
  declined: 'Abgelehnt',
  missed: 'Keine Antwort',
  cancelled: 'Anruf abgebrochen',
  lost: 'Verbindung verloren',
  elsewhere: 'Auf einem anderen Gerät angenommen',
};

// ---------------------------------------------------------------- Aufräumen

function reset(note?: Note) {
  run++;
  window.clearInterval(poll);
  window.clearTimeout(lostTimer);
  window.clearTimeout(restartTimer);
  lostTimer = restartTimer = 0;
  view.local?.getTracks().forEach((t) => t.stop());
  ctl = null;
  if (pc) {
    pc.onicecandidate = pc.ontrack = pc.onconnectionstatechange = pc.ondatachannel = null;
    pc.close();
  }
  pc = null;
  pendingIce = [];
  next = 0;
  queue = Promise.resolve();
  void lock?.release().catch(() => undefined);
  lock = null;
  release('call');
  audioSession('auto');
  closeNotes();
  set(IDLE);
  if (note) onNote(note);
}

/** Klingel-Mitteilungen dieses Anrufs wegräumen */
function closeNotes() {
  void navigator.serviceWorker?.getRegistration().then(async (r) => {
    for (const n of (await r?.getNotifications()) ?? []) if (n.tag.startsWith('call-')) n.close();
  }, () => undefined);
}

// ---------------------------------------------------------------- Kamera & Mikrofon

const VIDEO = (front: boolean): MediaTrackConstraints => ({ facingMode: front ? 'user' : 'environment', width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } });
const AUDIO: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };

async function media(video: boolean): Promise<MediaStream> {
  audioSession('play-and-record');
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: AUDIO, video: video ? VIDEO(true) : false });
  } catch (e) {
    // Kamera belegt/gesperrt → wenigstens sprechen
    if (video) {
      try {
        return await navigator.mediaDevices.getUserMedia({ audio: AUDIO });
      } catch {
        /* auch kein Mikrofon */
      }
    }
    throw new Error(e instanceof DOMException && e.name === 'NotAllowedError' ? 'Mikrofon/Kamera nicht erlaubt – in den Einstellungen des Handys freigeben' : 'Mikrofon oder Kamera nicht verfügbar');
  }
}

async function keepAwake() {
  try {
    lock = (await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen')) ?? null;
  } catch {
    /* egal */
  }
}

// ---------------------------------------------------------------- Aufbau

function send(s: Signal): Promise<unknown> {
  const id = view.info?.id;
  if (!id) return Promise.resolve();
  return api('POST', `/api/calls/${id}/signal`, { data: JSON.stringify(s) }).catch((e) => {
    // Netz kurz weg: einmal nachfassen
    if (!(e instanceof ApiError)) return new Promise((r) => setTimeout(r, 1200)).then(() => api('POST', `/api/calls/${id}/signal`, { data: JSON.stringify(s) }).catch(() => undefined));
  });
}

const tellPeer = () => {
  if (ctl?.readyState === 'open') ctl.send(JSON.stringify({ cam: view.cam, mic: view.mic }));
};

async function safetyCode() {
  const fp = (sdp?: string) => /a=fingerprint:\S+ (\S+)/.exec(sdp ?? '')?.[1]?.toUpperCase();
  const a = fp(pc?.localDescription?.sdp);
  const b = fp(pc?.remoteDescription?.sdp);
  if (!a || !b) return;
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode([a, b].sort().join('|'))));
  const n = h.slice(0, 8).reduce((x, y) => (x << 8n) | BigInt(y), 0n) % 1_000_000_000_000n;
  set({ code: String(n).padStart(12, '0').replace(/(\d{4})(?=\d)/g, '$1 ') });
}

async function buildPeer(me: number) {
  const { iceServers } = await api<{ iceServers: RTCIceServer[] }>('GET', '/api/calls/ice');
  if (me !== run) return;
  const force = localStorage.getItem('zw.relay') === '1';
  const p = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle', iceTransportPolicy: force ? 'relay' : 'all' });
  pc = p;
  const remote = new MediaStream();
  set({ remote });
  relayed = false;
  p.onicecandidate = (e) => {
    if (!e.candidate) return;
    if (/ typ relay/.test(e.candidate.candidate)) relayed = true;
    void send({ ice: e.candidate.toJSON() });
  };
  p.ontrack = (e) => {
    if (!remote.getTracks().includes(e.track)) remote.addTrack(e.track);
    set({ remote });
  };
  // Zustand von Kamera/Mikrofon direkt zwischen den Geräten (auch verschlüsselt)
  ctl = p.createDataChannel('ctl', { negotiated: true, id: 1 });
  ctl.onopen = tellPeer;
  ctl.onmessage = (e) => {
    try {
      const m = JSON.parse(String(e.data)) as { cam?: boolean; mic?: boolean };
      set({ peerCam: !!m.cam, peerMic: m.mic !== false });
    } catch {
      /* egal */
    }
  };
  p.onconnectionstatechange = () => {
    if (pc !== p) return;
    const s = p.connectionState;
    if (s === 'connected') {
      window.clearTimeout(lostTimer);
      window.clearTimeout(restartTimer);
      lostTimer = restartTimer = 0;
      set({ phase: 'active', since: view.since ?? Date.now() });
      void safetyCode();
    } else if (s === 'disconnected' || s === 'failed') {
      if (view.phase === 'active') set({ phase: 'reconnecting' });
      giveUpIn(30_000);
      if (!restartTimer) restartTimer = window.setTimeout(() => ((restartTimer = 0), restart()), s === 'failed' ? 0 : 3000);
    }
  };
  giveUpIn(25_000);
  if (view.info?.role === 'caller') {
    addLocal(p);
    await offer();
  }
}

function giveUpIn(ms: number) {
  if (lostTimer) return;
  lostTimer = window.setTimeout(() => {
    const was = view.since;
    const reached = relayed;
    void hangup(true);
    onNote({ text: was ? 'Verbindung verloren' : reached ? 'Verbindung kam nicht zustande' : 'Anruf-Vermittler nicht erreichbar', error: true });
  }, ms);
}

/** Netz gewechselt (WLAN ↔ Mobilfunk) → Weg neu suchen, Gespräch läuft weiter */
function restart() {
  if (!pc || pc.connectionState === 'connected') return;
  if (view.info?.role === 'caller') void offer(true);
  else void send({ restart: true });
}

/** Ton und Bild immer beidseitig anlegen – die Kamera lässt sich dann ohne neuen Aufbau zuschalten */
function addLocal(p: RTCPeerConnection) {
  const [a] = view.local?.getAudioTracks() ?? [];
  const [v] = view.local?.getVideoTracks() ?? [];
  p.addTransceiver(a ?? 'audio', { direction: 'sendrecv' });
  p.addTransceiver(v ?? 'video', { direction: 'sendrecv' });
}

async function offer(iceRestart = false) {
  const p = pc!;
  await p.setLocalDescription(await p.createOffer({ iceRestart }));
  await send({ sdp: p.localDescription! });
}

async function handle(s: Signal) {
  const p = pc;
  if (!p) return;
  if (s.restart) {
    if (view.info?.role === 'caller') await offer(true);
    return;
  }
  if (s.sdp) {
    await p.setRemoteDescription(s.sdp);
    for (const c of pendingIce.splice(0)) await p.addIceCandidate(c).catch(() => undefined);
    if (s.sdp.type === 'offer') {
      for (const t of p.getTransceivers()) {
        const kind = t.receiver.track.kind;
        const track = view.local?.getTracks().find((x) => x.kind === kind) ?? null;
        t.direction = 'sendrecv';
        if (t.sender.track !== track) await t.sender.replaceTrack(track);
      }
      await p.setLocalDescription(await p.createAnswer());
      await send({ sdp: p.localDescription! });
    }
  } else if (s.ice) {
    if (p.remoteDescription) await p.addIceCandidate(s.ice).catch(() => undefined);
    else pendingIce.push(s.ice);
  }
}

/** Stand vom Server holen und Neues abarbeiten (nacheinander) */
function sync(): Promise<void> {
  const me = run;
  queue = queue.then(async () => {
    const id = view.info?.id;
    if (!id || me !== run) return;
    let r: { call: CallInfo; signals: string[]; next: number };
    try {
      r = await api('GET', `/api/calls/${id}?after=${next}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404 && me === run) reset({ text: 'Anruf beendet' });
      return;
    }
    if (me !== run) return;
    if (r.call.state === 'ended') {
      const end = r.call.end ?? 'hangup';
      const quiet = view.phase === 'incoming' && end !== 'elsewhere';
      return reset(quiet ? undefined : { text: END_TEXT[end] });
    }
    set({ info: r.call });
    if (r.call.state === 'active' && view.phase === 'calling') {
      set({ phase: 'connecting' });
      await buildPeer(me).catch(fail);
    }
    if (view.phase === 'incoming' || !pc) return;
    next = r.next;
    for (const s of r.signals) {
      if (me !== run) return;
      await handle(JSON.parse(s) as Signal).catch((e) => console.warn('Anruf-Signal', e));
    }
  });
  return queue;
}

function fail(e: unknown) {
  const id = view.info?.id;
  if (id) void api('POST', `/api/calls/${id}/end`, {}).catch(() => undefined);
  reset({ text: errorText(e), error: true });
}

function startPolling() {
  window.clearInterval(poll);
  // Live-Ereignisse kommen sofort; das hier fängt nur Lücken der Live-Verbindung ab und hält den Anruf am Leben
  let i = 0;
  poll = window.setInterval(() => (view.phase === 'active' && ++i % 5 ? undefined : void sync()), 1500);
}

// ---------------------------------------------------------------- Bedienung

export async function startCall(video: boolean) {
  if (view.phase !== 'idle') return;
  const me = ++run;
  hold('call', 6 * 3600_000);
  set({ ...IDLE, phase: 'starting', cam: video });
  try {
    const local = await media(video);
    if (me !== run) return local.getTracks().forEach((t) => t.stop());
    set({ local, cam: local.getVideoTracks().length > 0 });
    void keepAwake();
    const info = await api<CallInfo>('POST', '/api/calls', { video });
    if (me !== run) return void api('POST', `/api/calls/${info.id}/end`, {}).catch(() => undefined);
    // beide haben gleichzeitig angerufen → schon verbunden
    set({ info, phase: info.role === 'callee' ? 'connecting' : 'calling' });
    if (info.role === 'callee') await buildPeer(me);
    startPolling();
    void sync();
  } catch (e) {
    if (me === run) fail(e);
  }
}

export async function acceptCall(video: boolean) {
  const info = view.info;
  if (view.phase !== 'incoming' || !info) return;
  const me = run;
  hold('call', 6 * 3600_000);
  set({ phase: 'connecting', cam: video });
  closeNotes();
  try {
    const local = await media(video);
    if (me !== run) return local.getTracks().forEach((t) => t.stop());
    set({ local, cam: local.getVideoTracks().length > 0 });
    void keepAwake();
    set({ info: await api<CallInfo>('POST', `/api/calls/${info.id}/accept`, {}) });
    if (me !== run) return;
    await buildPeer(me);
    startPolling();
    void sync();
  } catch (e) {
    if (me === run) fail(e);
  }
}

export async function hangup(silent = false) {
  const { info, phase } = view;
  reset(silent || phase !== 'active' ? undefined : { text: 'Anruf beendet' });
  if (info) await api('POST', `/api/calls/${info.id}/end`, {}).catch(() => undefined);
}

export function toggleMic() {
  const on = !view.mic;
  view.local?.getAudioTracks().forEach((t) => (t.enabled = on));
  set({ mic: on });
  tellPeer();
}

let switching = false;
async function swapCamera(front: boolean | null) {
  const local = view.local;
  if (!local || switching) return;
  switching = true;
  const me = run;
  try {
    // erst freigeben: viele Handys können nur eine Kamera gleichzeitig öffnen
    for (const t of local.getVideoTracks()) {
      t.stop();
      local.removeTrack(t);
    }
    const track = front === null ? null : (await navigator.mediaDevices.getUserMedia({ video: VIDEO(front) })).getVideoTracks()[0];
    if (me !== run) return track?.stop();
    if (track) local.addTrack(track);
    const sender = pc?.getTransceivers().find((t) => t.receiver.track.kind === 'video')?.sender;
    await sender?.replaceTrack(track);
    // neues Stream-Objekt, damit die Vorschau es merkt
    set({ local: new MediaStream(local.getTracks()), cam: !!track, front: front ?? view.front });
  } catch {
    set({ cam: false });
    onNote({ text: 'Kamera nicht verfügbar', error: true });
  } finally {
    switching = false;
    tellPeer();
  }
}
export const toggleCam = () => swapCamera(view.cam ? null : view.front);
export const flipCam = () => swapCamera(!view.front);

// ---------------------------------------------------------------- Eingehend

async function lookForCall() {
  if (view.phase !== 'idle') return;
  const { call } = await api<{ call: CallInfo | null }>('GET', '/api/calls/current').catch(() => ({ call: null }));
  if (!call || view.phase !== 'idle') return;
  run++;
  set({ ...IDLE, phase: 'incoming', info: call });
  hold('call', 60_000);
  startPolling();
}

/** Einmal im Rahmen der App starten */
export function initCalls(): () => void {
  const off = onLive((e) => {
    if (!e.call) return;
    if (view.info?.id === e.call) void sync();
    else void lookForCall();
  });
  const vis = () => {
    if (document.visibilityState !== 'visible') return;
    if (view.phase === 'idle') void lookForCall();
    else {
      void sync();
      if (view.phase === 'active') void keepAwake();
    }
  };
  const push = (e: MessageEvent) => e.data?.type === 'push' && void lookForCall();
  const bye = () => view.info && view.phase !== 'incoming' && navigator.sendBeacon?.(`/api/calls/${view.info.id}/end`);
  document.addEventListener('visibilitychange', vis);
  navigator.serviceWorker?.addEventListener('message', push);
  window.addEventListener('pagehide', bye);
  void lookForCall();
  return () => {
    off();
    document.removeEventListener('visibilitychange', vis);
    navigator.serviceWorker?.removeEventListener('message', push);
    window.removeEventListener('pagehide', bye);
  };
}
