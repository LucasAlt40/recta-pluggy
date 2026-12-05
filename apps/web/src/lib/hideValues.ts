/**
 * "Ocultar valores", as bank apps do: while on, every amount shows as "R$ ••••". Kept outside
 * React so plain helpers (formatCurrency) can read it; the choice survives reloads.
 */
const KEY = 'demo-blur-enabled';

const read = (): boolean => {
  try {
    return localStorage.getItem(KEY) === 'true';
  } catch {
    return false;
  }
};

let hidden = read();
const listeners = new Set<() => void>();

export const valuesHidden = (): boolean => hidden;

export const setValuesHidden = (value: boolean): void => {
  if (value === hidden) return;
  hidden = value;
  try {
    localStorage.setItem(KEY, String(value));
  } catch {
    /* private mode: keep it for this tab only */
  }
  listeners.forEach((l) => l());
};

export const subscribeValuesHidden = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const MASK = '••••';
