/**
 * Zeichnen-Editor (Vollbild): Stift, Marker, Neon, Radierer, Füllen, Formen, Sticker; Farben, Stärke,
 * Rückgängig/Wiederholen, Hintergründe (auch eigenes Foto). Alles als Befehlsliste → Rückgängig ohne Speicherfresser.
 * Ebenen: Hintergrund | Zeichnung | Vorschau. Export als PNG (Hintergrund + Zeichnung).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as RPE } from 'react';
import { canCamera } from '../../ui/PhotoPick';
import { Icon } from '../../ui/icons';
import { confirmDialog, IconButton, Popover } from '../../ui/kit';
import { buzz } from '../../lib/fx';

type Tool = 'pen' | 'marker' | 'neon' | 'eraser' | 'fill' | 'line' | 'arrow' | 'rect' | 'ellipse' | 'stamp';
type Pt = [number, number, number]; // x, y, Druck (logische Pixel)
type Op =
  | { t: 'stroke'; tool: 'pen' | 'marker' | 'neon' | 'eraser'; color: string; size: number; pts: Pt[] }
  | { t: 'shape'; tool: 'line' | 'arrow' | 'rect' | 'ellipse'; color: string; size: number; a: [number, number]; b: [number, number] }
  | { t: 'fill'; color: string; x: number; y: number }
  | { t: 'stamp'; emoji: string; x: number; y: number; size: number }
  | { t: 'clear' };

type Bg = { kind: 'white' } | { kind: 'paper' } | { kind: 'grid' } | { kind: 'dots' } | { kind: 'night' } | { kind: 'image'; img: HTMLImageElement | ImageBitmap };

export const DRAW_COLORS = [
  '#1d1d1f', '#ffffff', '#8a8f98', '#e53935', '#ff7043', '#ffb300', '#fdd835', '#7cb342',
  '#2e9e6b', '#26c6da', '#1e88e5', '#3949ab', '#8e24aa', '#d81b60', '#f48fb1', '#8d6e63',
];
const STAMPS = ['❤️', '😘', '⭐', '🌸', '😂', '🥰', '🔥', '🍜', '🎉', '👍', '☀️', '🌙', '🐱', '🐶', '🍕', '☕'];
const SHAPES: Array<{ k: 'line' | 'arrow' | 'rect' | 'ellipse'; icon: string; label: string }> = [
  { k: 'line', icon: 'line', label: 'Linie' },
  { k: 'arrow', icon: 'arrow-up-right', label: 'Pfeil' },
  { k: 'rect', icon: 'square', label: 'Rechteck' },
  { k: 'ellipse', icon: 'circle', label: 'Kreis' },
];
const BGS: Array<{ k: Bg['kind']; label: string }> = [
  { k: 'white', label: 'Weiß' },
  { k: 'paper', label: 'Papier' },
  { k: 'grid', label: 'Karo' },
  { k: 'dots', label: 'Punkte' },
  { k: 'night', label: 'Tafel' },
];

const SIZE_DEFAULT: Record<string, number> = { pen: 6, marker: 22, neon: 10, eraser: 28, line: 6, arrow: 6, rect: 6, ellipse: 6, stamp: 14, fill: 6 };

export function DrawEditor({ onClose, onSend, background }: { onClose: () => void; onSend: (png: Blob) => Promise<boolean> | boolean; background?: string | null }) {
  const wrap = useRef<HTMLDivElement>(null);
  const bgC = useRef<HTMLCanvasElement>(null);
  const drC = useRef<HTMLCanvasElement>(null);
  const lvC = useRef<HTMLCanvasElement>(null);
  const [size, setSizeState] = useState({ w: 0, h: 0, dpr: 1 });
  const [tool, setTool] = useState<Tool>('pen');
  const [color, setColor] = useState('#e53935');
  const [sizes, setSizes] = useState<Record<string, number>>(SIZE_DEFAULT);
  const [stamp, setStamp] = useState('❤️');
  const [ops, setOps] = useState<Op[]>([]);
  const [redo, setRedo] = useState<Op[]>([]);
  const [bg, setBg] = useState<Bg>({ kind: 'white' });
  const [menu, setMenu] = useState<null | { k: 'shapes' | 'stamps' | 'bg'; el: HTMLElement }>(null);
  const [busy, setBusy] = useState(false);
  const cur = useRef<Op | null>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  const camIn = useRef<HTMLInputElement>(null);
  const brush = sizes[tool] ?? 6;
  const setBrush = (v: number) => setSizes((s) => ({ ...s, [tool]: v }));

  // ------------------------------------------------------------ Größe (einmal, beim Öffnen; feste Leinwand)
  useLayoutEffect(() => {
    const el = wrap.current!;
    const r = el.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    setSizeState({ w: Math.floor(r.width), h: Math.floor(r.height), dpr });
  }, []);

  // empfangene Zeichnung weitermalen
  useEffect(() => {
    if (!background) return;
    const img = new Image();
    img.onload = () => setBg({ kind: 'image', img });
    img.src = background;
  }, [background]);

  const ctx = (c: HTMLCanvasElement | null) => {
    const x = c!.getContext('2d', { willReadFrequently: false })!;
    x.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
    return x;
  };

  // ------------------------------------------------------------ Hintergrund
  useEffect(() => {
    if (!size.w) return;
    const c = bgC.current!;
    const x = ctx(c);
    paintBg(x, bg, size.w, size.h);
    // Füllungen hängen vom Hintergrund ab → neu zeichnen
    replay(ops);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bg, size]);

  const replay = useCallback(
    (list: Op[]) => {
      if (!size.w) return;
      const c = drC.current!;
      const x = ctx(c);
      x.clearRect(0, 0, size.w, size.h);
      for (const op of list) drawOp(x, op, { bg: bgC.current!, draw: c, dpr: size.dpr });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [size],
  );

  const commit = (op: Op) => {
    const next = [...ops, op];
    setOps(next);
    setRedo([]);
    if (op.t === 'clear') replay(next);
    else drawOp(ctx(drC.current), op, { bg: bgC.current!, draw: drC.current!, dpr: size.dpr });
  };
  const undo = () => {
    if (!ops.length) return;
    const next = ops.slice(0, -1);
    setRedo([ops[ops.length - 1], ...redo]);
    setOps(next);
    replay(next);
    buzz(8);
  };
  const doRedo = () => {
    if (!redo.length) return;
    const [op, ...rest] = redo;
    const next = [...ops, op];
    setOps(next);
    setRedo(rest);
    replay(next);
  };

  // ------------------------------------------------------------ Zeiger
  const pos = (e: RPE<HTMLCanvasElement>): Pt => {
    const r = e.currentTarget.getBoundingClientRect();
    const p = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5;
    return [e.clientX - r.left, e.clientY - r.top, p];
  };
  const down = (e: RPE<HTMLCanvasElement>) => {
    if (cur.current) return; // zweiter Finger ignorieren
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = pos(e);
    if (tool === 'fill') {
      commit({ t: 'fill', color, x: p[0], y: p[1] });
      buzz(10);
      return;
    }
    if (tool === 'stamp') {
      commit({ t: 'stamp', emoji: stamp, x: p[0], y: p[1], size: brush * 3.2 });
      buzz(10);
      return;
    }
    if (tool === 'line' || tool === 'arrow' || tool === 'rect' || tool === 'ellipse') {
      cur.current = { t: 'shape', tool, color, size: brush, a: [p[0], p[1]], b: [p[0], p[1]] };
    } else {
      cur.current = { t: 'stroke', tool, color, size: brush, pts: [p] };
    }
    preview();
  };
  const move = (e: RPE<HTMLCanvasElement>) => {
    const op = cur.current;
    if (!op) return;
    if (op.t === 'stroke') {
      const evs = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? [];
      const r = e.currentTarget.getBoundingClientRect();
      for (const ce of evs.length ? evs : [e.nativeEvent as PointerEvent]) {
        const p: Pt = [ce.clientX - r.left, ce.clientY - r.top, ce.pointerType === 'pen' && ce.pressure > 0 ? ce.pressure : 0.5];
        const last = op.pts[op.pts.length - 1];
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= 1.2) op.pts.push(p);
      }
    } else if (op.t === 'shape') {
      const p = pos(e);
      op.b = [p[0], p[1]];
    }
    preview();
  };
  const up = () => {
    const op = cur.current;
    cur.current = null;
    const lx = ctx(lvC.current);
    lx.clearRect(0, 0, size.w, size.h);
    if (!op) return;
    if (op.t === 'shape' && Math.hypot(op.a[0] - op.b[0], op.a[1] - op.b[1]) < 3) return;
    commit(op);
  };
  const raf = useRef(0);
  const preview = () => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      const op = cur.current;
      const lx = ctx(lvC.current);
      lx.clearRect(0, 0, size.w, size.h);
      if (!op) return;
      if (op.t === 'stroke' && op.tool === 'eraser') {
        // Radierer: Vorschau als halbtransparente Spur, wirkt erst beim Loslassen
        drawOp(lx, { ...op, tool: 'marker', color: 'rgba(140,140,140,0.35)' } as Op, null);
      } else drawOp(lx, op, null);
    });
  };

  // ------------------------------------------------------------ Senden / Schließen
  const exportPng = () =>
    new Promise<Blob>((res, rej) => {
      const out = document.createElement('canvas');
      const scale = Math.min(size.dpr, 1600 / Math.max(size.w, size.h));
      out.width = Math.round(size.w * scale);
      out.height = Math.round(size.h * scale);
      const x = out.getContext('2d')!;
      x.drawImage(bgC.current!, 0, 0, out.width, out.height);
      x.drawImage(drC.current!, 0, 0, out.width, out.height);
      out.toBlob((b) => (b ? res(b) : rej(new Error('Export fehlgeschlagen'))), 'image/png');
    });
  const send = async () => {
    if (!ops.length && bg.kind !== 'image') return;
    setBusy(true);
    try {
      const ok = await onSend(await exportPng());
      if (ok) onClose();
    } finally {
      setBusy(false);
    }
  };
  const close = async () => {
    if (ops.length && !(await confirmDialog({ title: 'Zeichnung verwerfen?', ok: 'Verwerfen', danger: true }))) return;
    onClose();
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) doRedo();
        else undo();
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
  // Seite darunter nicht scrollen
  useEffect(() => {
    document.documentElement.classList.add('draw-open');
    return () => document.documentElement.classList.remove('draw-open');
  }, []);

  const pickPhoto = async (f: File | undefined) => {
    if (!f) return;
    try {
      const bmp = await createImageBitmap(f);
      setBg({ kind: 'image', img: bmp });
    } catch {
      /* kein Bild */
    }
  };

  const shapeActive = SHAPES.find((s) => s.k === tool);
  const canvasStyle: CSSProperties = { width: size.w, height: size.h };
  return (
    <div className="draw" role="dialog" aria-modal="true" aria-label="Zeichnen">
      <div className="draw-top">
        <IconButton icon="x" label="Schließen" onClick={() => void close()} />
        <IconButton icon="undo" label="Rückgängig" disabled={!ops.length} onClick={undo} />
        <IconButton icon="redo" label="Wiederholen" disabled={!redo.length} onClick={doRedo} />
        <span className="spacer" />
        <IconButton icon="image" label="Hintergrund" onClick={(e) => setMenu({ k: 'bg', el: e.currentTarget })} />
        <IconButton icon="trash-2" label="Alles löschen" disabled={!ops.length || ops[ops.length - 1].t === 'clear'} onClick={() => commit({ t: 'clear' })} />
        <button type="button" className="btn primary draw-send" onClick={() => void send()} disabled={busy || (!ops.length && bg.kind !== 'image')}>
          <Icon name="send" size={18} />
          Senden
        </button>
      </div>

      <div className="draw-stage" ref={wrap}>
        {size.w > 0 && (
          <>
            <canvas ref={bgC} width={size.w * size.dpr} height={size.h * size.dpr} style={canvasStyle} />
            <canvas ref={drC} width={size.w * size.dpr} height={size.h * size.dpr} style={canvasStyle} />
            <canvas
              ref={lvC}
              className={`draw-live tool-${tool}`}
              width={size.w * size.dpr}
              height={size.h * size.dpr}
              style={canvasStyle}
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
              aria-label="Zeichenfläche"
            />
          </>
        )}
      </div>

      <div className="draw-tools">
        <div className="draw-row tools" role="toolbar" aria-label="Werkzeuge">
          <ToolBtn k="pen" icon="pen" label="Stift" tool={tool} setTool={setTool} />
          <ToolBtn k="marker" icon="highlighter" label="Marker" tool={tool} setTool={setTool} />
          <ToolBtn k="neon" icon="sparkles" label="Neon" tool={tool} setTool={setTool} />
          <ToolBtn k="eraser" icon="eraser" label="Radierer" tool={tool} setTool={setTool} />
          <ToolBtn k="fill" icon="paint-bucket" label="Füllen" tool={tool} setTool={setTool} />
          <button
            type="button"
            className={`draw-tool${shapeActive ? ' on' : ''}`}
            aria-pressed={!!shapeActive}
            aria-label="Formen"
            onClick={(e) => setMenu({ k: 'shapes', el: e.currentTarget })}
          >
            <Icon name={shapeActive?.icon ?? 'shapes'} size={22} />
            <span>{shapeActive?.label ?? 'Formen'}</span>
          </button>
          <button
            type="button"
            className={`draw-tool${tool === 'stamp' ? ' on' : ''}`}
            aria-pressed={tool === 'stamp'}
            aria-label="Sticker"
            onClick={(e) => (tool === 'stamp' ? setMenu({ k: 'stamps', el: e.currentTarget }) : (setTool('stamp'), setMenu({ k: 'stamps', el: e.currentTarget })))}
          >
            <span className="draw-emoji">{stamp}</span>
            <span>Sticker</span>
          </button>
        </div>
        {tool !== 'eraser' && tool !== 'stamp' && (
          <div className="draw-row colors" role="radiogroup" aria-label="Farbe">
            {DRAW_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={color === c}
                aria-label={`Farbe ${c}`}
                className={`draw-color${color === c ? ' on' : ''}`}
                style={{ '--dc': c } as CSSProperties}
                onClick={() => setColor(c)}
              />
            ))}
            <label className={`draw-color custom${DRAW_COLORS.includes(color) ? '' : ' on'}`} aria-label="Eigene Farbe" style={{ '--dc': color } as CSSProperties}>
              <Icon name="pipette" size={16} />
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
            </label>
          </div>
        )}
        {tool !== 'fill' && (
          <div className="draw-row size">
            <span className="draw-dot" style={{ '--ds': `${Math.min(34, tool === 'stamp' ? brush * 1.6 : brush)}px`, '--dc': tool === 'eraser' ? 'var(--muted)' : color } as CSSProperties} aria-hidden="true">
              {tool === 'stamp' ? stamp : null}
            </span>
            <input
              type="range"
              min={tool === 'stamp' ? 6 : 1}
              max={tool === 'marker' || tool === 'eraser' ? 70 : tool === 'stamp' ? 40 : 40}
              value={brush}
              onChange={(e) => setBrush(Number(e.target.value))}
              aria-label="Stärke"
              className="draw-range"
            />
          </div>
        )}
      </div>

      <Popover anchor={menu?.el ?? null} open={menu?.k === 'shapes'} onClose={() => setMenu(null)} width={200}>
        {SHAPES.map((s) => (
          <button
            key={s.k}
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              setTool(s.k);
              setMenu(null);
            }}
          >
            <Icon name={s.icon} size={18} /> {s.label}
          </button>
        ))}
      </Popover>
      <Popover anchor={menu?.el ?? null} open={menu?.k === 'stamps'} onClose={() => setMenu(null)} width={260}>
        <div className="draw-stamps">
          {STAMPS.map((s) => (
            <button
              key={s}
              type="button"
              aria-label={`Sticker ${s}`}
              className={stamp === s ? 'on' : ''}
              onClick={() => {
                setStamp(s);
                setTool('stamp');
                setMenu(null);
              }}
            >
              {s}
            </button>
          ))}
        </div>
      </Popover>
      <Popover anchor={menu?.el ?? null} open={menu?.k === 'bg'} onClose={() => setMenu(null)} width={220}>
        {BGS.map((b) => (
          <button
            key={b.k}
            type="button"
            role="menuitem"
            className="menu-item"
            aria-current={bg.kind === b.k}
            onClick={() => {
              setBg({ kind: b.k } as Bg);
              setMenu(null);
            }}
          >
            <span className={`draw-bg-swatch bg-${b.k}`} /> {b.label}
            {bg.kind === b.k && <Icon name="check" size={16} className="push-right" />}
          </button>
        ))}
        <button
          type="button"
          role="menuitem"
          className="menu-item"
          onClick={() => {
            setMenu(null);
            fileIn.current?.click();
          }}
        >
          <Icon name="image-plus" size={18} /> Auf Foto malen
        </button>
        {canCamera() && (
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              setMenu(null);
              camIn.current?.click();
            }}
          >
            <Icon name="camera" size={18} /> Foto aufnehmen und bemalen
          </button>
        )}
      </Popover>
      <input ref={fileIn} type="file" accept="image/*" hidden onChange={(e) => (void pickPhoto(e.target.files?.[0]), (e.target.value = ''))} />
      <input ref={camIn} type="file" accept="image/*" capture="environment" hidden onChange={(e) => (void pickPhoto(e.target.files?.[0]), (e.target.value = ''))} />
    </div>
  );
}

function ToolBtn({ k, icon, label, tool, setTool }: { k: Tool; icon: string; label: string; tool: Tool; setTool: (t: Tool) => void }) {
  return (
    <button type="button" className={`draw-tool${tool === k ? ' on' : ''}`} aria-pressed={tool === k} aria-label={label} onClick={() => setTool(k)}>
      <Icon name={icon} size={22} />
      <span>{label}</span>
    </button>
  );
}

// ---------------------------------------------------------------- Zeichnen (rein, ohne React)

function paintBg(x: CanvasRenderingContext2D, bg: Bg, w: number, h: number) {
  x.clearRect(0, 0, w, h);
  const fill = bg.kind === 'night' ? '#26302c' : bg.kind === 'paper' ? '#fbf6ea' : '#ffffff';
  x.fillStyle = fill;
  x.fillRect(0, 0, w, h);
  if (bg.kind === 'grid') {
    x.strokeStyle = 'rgba(60,110,180,0.16)';
    x.lineWidth = 1;
    for (let i = 20; i < w; i += 20) line(x, i, 0, i, h);
    for (let j = 20; j < h; j += 20) line(x, 0, j, w, j);
  } else if (bg.kind === 'dots') {
    x.fillStyle = 'rgba(0,0,0,0.18)';
    for (let i = 18; i < w; i += 22) for (let j = 18; j < h; j += 22) x.fillRect(i - 1, j - 1, 2, 2);
  } else if (bg.kind === 'image') {
    const iw = bg.img.width;
    const ih = bg.img.height;
    const s = Math.max(w / iw, h / ih);
    x.drawImage(bg.img, (w - iw * s) / 2, (h - ih * s) / 2, iw * s, ih * s);
  }
}
function line(x: CanvasRenderingContext2D, a: number, b: number, c: number, d: number) {
  x.beginPath();
  x.moveTo(a + 0.5, b + 0.5);
  x.lineTo(c + 0.5, d + 0.5);
  x.stroke();
}

function drawOp(x: CanvasRenderingContext2D, op: Op, layers: { bg: HTMLCanvasElement; draw: HTMLCanvasElement; dpr: number } | null) {
  x.save();
  if (op.t === 'clear') {
    x.clearRect(0, 0, x.canvas.width, x.canvas.height);
  } else if (op.t === 'stroke') {
    x.lineCap = 'round';
    x.lineJoin = 'round';
    x.strokeStyle = op.color;
    x.fillStyle = op.color;
    if (op.tool === 'marker') {
      x.globalAlpha = 0.38;
      x.lineCap = 'square';
    }
    if (op.tool === 'eraser') x.globalCompositeOperation = 'destination-out';
    if (op.tool === 'neon') {
      x.shadowColor = op.color;
      x.shadowBlur = op.size * 1.6;
    }
    strokePath(x, op.pts, op.size, op.tool === 'pen');
    if (op.tool === 'neon') {
      // heller Kern
      x.shadowBlur = 0;
      x.strokeStyle = 'rgba(255,255,255,0.85)';
      strokePath(x, op.pts, Math.max(1, op.size * 0.35), false);
    }
  } else if (op.t === 'shape') {
    x.lineCap = 'round';
    x.lineJoin = 'round';
    x.strokeStyle = op.color;
    x.lineWidth = op.size;
    const [ax, ay] = op.a;
    const [bx, by] = op.b;
    x.beginPath();
    if (op.tool === 'line' || op.tool === 'arrow') {
      x.moveTo(ax, ay);
      x.lineTo(bx, by);
      if (op.tool === 'arrow') {
        const ang = Math.atan2(by - ay, bx - ax);
        const hl = Math.max(14, op.size * 3.2);
        x.moveTo(bx, by);
        x.lineTo(bx - hl * Math.cos(ang - 0.45), by - hl * Math.sin(ang - 0.45));
        x.moveTo(bx, by);
        x.lineTo(bx - hl * Math.cos(ang + 0.45), by - hl * Math.sin(ang + 0.45));
      }
    } else if (op.tool === 'rect') {
      x.roundRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay), Math.min(12, op.size * 1.5));
    } else {
      x.ellipse((ax + bx) / 2, (ay + by) / 2, Math.abs(bx - ax) / 2, Math.abs(by - ay) / 2, 0, 0, Math.PI * 2);
    }
    x.stroke();
  } else if (op.t === 'stamp') {
    x.font = `${op.size}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText(op.emoji, op.x, op.y);
  } else if (op.t === 'fill' && layers) {
    floodFill(x, layers, op);
  }
  x.restore();
}

/** Weiche Linie durch die Punkte (Mittelpunkt-Kurven); beim Stift wirkt der Druck (Apple Pencil, S Pen) */
function strokePath(x: CanvasRenderingContext2D, pts: Pt[], size: number, pressure: boolean) {
  if (pts.length === 1) {
    x.beginPath();
    x.arc(pts[0][0], pts[0][1], size / 2, 0, Math.PI * 2);
    x.fill();
    return;
  }
  const varies = pressure && pts.some((p) => p[2] !== 0.5);
  if (!varies) {
    x.lineWidth = size;
    x.beginPath();
    x.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2;
      const my = (pts[i][1] + pts[i + 1][1]) / 2;
      x.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
    }
    const l = pts[pts.length - 1];
    x.lineTo(l[0], l[1]);
    x.stroke();
    return;
  }
  for (let i = 1; i < pts.length; i++) {
    x.lineWidth = size * (0.35 + pts[i][2] * 1.3);
    x.beginPath();
    x.moveTo(pts[i - 1][0], pts[i - 1][1]);
    x.lineTo(pts[i][0], pts[i][1]);
    x.stroke();
  }
}

/** Füllen: Fläche aus Hintergrund + Zeichnung bestimmen, Farbe nur in die Zeichen-Ebene schreiben */
function floodFill(x: CanvasRenderingContext2D, layers: { bg: HTMLCanvasElement; draw: HTMLCanvasElement; dpr: number }, op: { color: string; x: number; y: number }) {
  const W = layers.draw.width;
  const H = layers.draw.height;
  const sx = Math.floor(op.x * layers.dpr);
  const sy = Math.floor(op.y * layers.dpr);
  if (sx < 0 || sy < 0 || sx >= W || sy >= H) return;
  const comp = document.createElement('canvas');
  comp.width = W;
  comp.height = H;
  const cx = comp.getContext('2d', { willReadFrequently: true })!;
  cx.drawImage(layers.bg, 0, 0);
  cx.drawImage(layers.draw, 0, 0);
  const src = new Uint32Array(cx.getImageData(0, 0, W, H).data.buffer);
  const target = src[sy * W + sx];
  const tr = target & 255, tg = (target >> 8) & 255, tb = (target >> 16) & 255;
  const TOL = 48;
  const same = (v: number) => Math.abs((v & 255) - tr) + Math.abs(((v >> 8) & 255) - tg) + Math.abs(((v >> 16) & 255) - tb) <= TOL;
  const mask = new Uint8Array(W * H);
  const stack = [sx, sy];
  while (stack.length) {
    const y = stack.pop()!;
    let xx = stack.pop()!;
    let i = y * W + xx;
    while (xx >= 0 && !mask[i] && same(src[i])) {
      xx--;
      i--;
    }
    xx++;
    i++;
    let up = false;
    let dn = false;
    while (xx < W && !mask[i] && same(src[i])) {
      mask[i] = 1;
      if (y > 0) {
        const u = i - W;
        if (!mask[u] && same(src[u])) {
          if (!up) {
            stack.push(xx, y - 1);
            up = true;
          }
        } else up = false;
      }
      if (y < H - 1) {
        const d = i + W;
        if (!mask[d] && same(src[d])) {
          if (!dn) {
            stack.push(xx, y + 1);
            dn = true;
          }
        } else dn = false;
      }
      xx++;
      i++;
    }
  }
  // Rand der Fläche um 1 px wachsen lassen (keine hellen Säume an weichen Linien)
  const grown = mask.slice();
  for (let y = 1; y < H - 1; y++)
    for (let xx = 1; xx < W - 1; xx++) {
      const i = y * W + xx;
      if (!mask[i] && (mask[i - 1] || mask[i + 1] || mask[i - W] || mask[i + W])) grown[i] = 1;
    }
  const dx = layers.draw.getContext('2d', { willReadFrequently: true })!;
  const img = dx.getImageData(0, 0, W, H);
  const out = new Uint32Array(img.data.buffer);
  const c = hexToAbgr(op.color);
  for (let i = 0; i < grown.length; i++) if (grown[i]) out[i] = c;
  dx.putImageData(img, 0, 0);
  void x;
}

function hexToAbgr(hex: string): number {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
}
