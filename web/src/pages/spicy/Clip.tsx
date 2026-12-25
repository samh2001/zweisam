/** Video, das zuverlässig losläuft: Das iPhone spielt mit Ton nicht immer von selbst – dann stumm starten statt schwarz zu bleiben. */
import { useEffect, useRef, type VideoHTMLAttributes } from 'react';

export function Clip({ onBroken, ...props }: VideoHTMLAttributes<HTMLVideoElement> & { /** lässt sich nicht abspielen (oder es kommt lange kein Bild) */ onBroken?: (why: string) => void }) {
  const el = useRef<HTMLVideoElement>(null);
  const broken = useRef(onBroken);
  broken.current = onBroken;
  useEffect(() => {
    const v = el.current!;
    let on = true;
    const fail = () => on && broken.current?.(v.error ? `Fehler ${v.error.code}` : 'kein Bild');
    const late = window.setTimeout(() => !v.videoWidth && fail(), 12_000);
    v.addEventListener('error', fail);
    v.play().catch((e: unknown) => {
      if (!on || (e as DOMException)?.name !== 'NotAllowedError') return;
      v.muted = true;
      void v.play().catch(() => undefined);
    });
    return () => {
      on = false;
      window.clearTimeout(late);
      v.removeEventListener('error', fail);
    };
  }, [props.src]);
  return <video ref={el} controls playsInline loop {...props} />;
}
