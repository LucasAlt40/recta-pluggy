import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

/** Whose spending the home shows: the owner's, the family's (Família tag) or everything. */
export type Who = 'mine' | 'family' | 'all';

const STORAGE_KEY = 'recta.homeWho';

const WhoContext = createContext<{ who: Who; setWho: (who: Who) => void }>({ who: 'all', setWho: () => {} });

const saved = (): Who => {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === 'family' || value === 'all' ? value : 'mine';
  } catch {
    return 'mine';
  }
};

/**
 * Wraps the home: inside it the data hooks ask the API for the chosen view. Outside (Reports,
 * forms) they keep showing everything. The home starts on the owner's own spending.
 */
export function WhoProvider({ children }: { children: ReactNode }) {
  const [who, setState] = useState<Who>(saved);
  const setWho = useCallback((next: Who) => {
    setState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* private mode: the choice lasts until the page closes */
    }
  }, []);
  const value = useMemo(() => ({ who, setWho }), [who, setWho]);
  return <WhoContext.Provider value={value}>{children}</WhoContext.Provider>;
}

export const useWho = () => useContext(WhoContext);

/** Query parameter for the API (nothing when everything is shown). */
export const whoParam = (who: Who): Record<string, string> => (who === 'all' ? {} : { who });
