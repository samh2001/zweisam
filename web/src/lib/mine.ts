/** „Meins zuerst“: eigene und gemeinsame Einträge vor denen der anderen Person – für jede Person aus ihrer Sicht. */
import { useCallback } from 'react';
import { useSession } from './session';

/** Zuständigkeit einer Aufgabe als Personenliste (leer = gemeinsam/niemand bestimmt) */
export const whoOf = (assignee: string | 'both' | null): string[] => (assignee && assignee !== 'both' ? [assignee] : []);

/** Betrifft der Eintrag diese Person? Gemeinsames betrifft beide; ohne Person gilt alles. */
export const concerns = (persons: string[], uid: string | null): boolean => !uid || !persons.length || persons.includes(uid);

/** 0 = meins/gemeinsam, 1 = nur die andere Person. Am Wandtablet ohne gewählte Person ist alles gleich. */
export function useMineRank(): (persons: string[]) => 0 | 1 {
  const { acting } = useSession();
  return useCallback((persons) => (concerns(persons, acting) ? 0 : 1), [acting]);
}
