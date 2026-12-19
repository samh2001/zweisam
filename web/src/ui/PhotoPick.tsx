/**
 * Foto aufnehmen oder auswählen – überall gleich: „Kamera“ öffnet direkt die Kamera (auch Android, dort fehlt sie in der
 * neuen Fotoauswahl oft), „Foto/Datei“ die Galerie bzw. Dateiauswahl. Am PC gibt es nur die Auswahl.
 */
import { useRef, type ReactNode } from 'react';

export const canCamera = () => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

export function usePhotoPick(onFiles: (files: File[]) => void, opts: { accept?: string; multiple?: boolean } = {}) {
  const cam = useRef<HTMLInputElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  const take = (el: HTMLInputElement) => {
    const files = [...(el.files ?? [])];
    el.value = '';
    if (files.length) onFiles(files);
  };
  const inputs: ReactNode = (
    <>
      <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={(e) => take(e.currentTarget)} />
      <input ref={pick} type="file" accept={opts.accept ?? 'image/*'} multiple={opts.multiple} hidden onChange={(e) => take(e.currentTarget)} />
    </>
  );
  return {
    inputs,
    camera: () => cam.current?.click(),
    gallery: () => pick.current?.click(),
    hasCamera: canCamera(),
  };
}
