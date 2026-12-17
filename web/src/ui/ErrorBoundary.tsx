/** Fängt Abstürze einer Seite ab, statt die ganze App weiß zu lassen. Nach einem Server-Update fehlende Programmteile → einmal neu laden. */
import { Component, type ReactNode } from 'react';

const RELOAD_KEY = 'zweisam-chunk-reload';

export function isChunkError(e: unknown): boolean {
  const m = String((e as Error)?.message ?? e);
  return /dynamically imported module|Importing a module script failed|Failed to fetch|error loading dynamically|ChunkLoadError|Unable to preload/i.test(m);
}

/** Einmal neu laden (nicht in Schleife): neue Version vom Server holen */
export function reloadOnce(): boolean {
  const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
  if (Date.now() - last < 30_000) return false;
  sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  location.reload();
  return true;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: string }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error) {
    if (isChunkError(error) && reloadOnce()) return;
    console.error(error);
    void fetch('/api/client-error', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: String(error?.message ?? error).slice(0, 500), stack: String(error?.stack ?? '').slice(0, 2000), path: location.pathname }),
    }).catch(() => undefined);
  }

  override componentDidUpdate(prev: { resetKey?: string }) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  override render() {
    const e = this.state.error;
    if (!e) return this.props.children;
    return (
      <div className="card col" style={{ gap: 10, margin: 16 }} role="alert">
        <div className="strong">Diese Seite konnte nicht angezeigt werden</div>
        <div className="tiny muted" style={{ wordBreak: 'break-word' }}>{String(e.message || e)}</div>
        <div className="row wrap">
          <button type="button" className="btn primary" onClick={() => location.reload()}>
            Neu laden
          </button>
          <button type="button" className="btn" onClick={() => this.setState({ error: null })}>
            Nochmal versuchen
          </button>
        </div>
      </div>
    );
  }
}
