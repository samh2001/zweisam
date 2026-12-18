import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { reportServiceWorkerError } from './lib/cert';
import { ErrorBoundary, reloadOnce } from './ui/ErrorBoundary';

declare global {
  const __BUILD__: string;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

// Nach einem Server-Update fehlen alte Programmteile → neu laden statt weißer Seite
window.addEventListener('vite:preloadError', (e) => {
  if (reloadOnce()) e.preventDefault();
});

// Tastatur am Handy offen → schwebende Knöpfe ausblenden (sonst liegen sie über dem Eingabefeld)
if (window.matchMedia?.('(pointer: coarse)').matches) {
  const TYPING = 'input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=range]):not([type=color]), textarea, [contenteditable="true"]';
  document.addEventListener('focusin', (e) => {
    if ((e.target as HTMLElement | null)?.matches?.(TYPING)) document.body.classList.add('kb-open');
  });
  document.addEventListener('focusout', () => document.body.classList.remove('kb-open'));
}

// Offline-Fähigkeit und Push (nur über https bzw. localhost möglich)
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(reportServiceWorkerError);
  });
}

// iPhone ignoriert „user-scalable=no“ teilweise → Pinch-Zoom abfangen (Zeichenflächen regeln Gesten selbst)
for (const ev of ['gesturestart', 'gesturechange'] as const) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });
document.addEventListener(
  'touchmove',
  (e) => {
    if (e.touches.length > 1 && !(e.target as Element | null)?.closest?.('[data-allow-zoom]')) e.preventDefault();
  },
  { passive: false },
);
