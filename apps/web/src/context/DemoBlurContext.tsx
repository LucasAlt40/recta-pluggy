import { useCallback, useSyncExternalStore, ReactNode } from 'react';
import { setValuesHidden, subscribeValuesHidden, valuesHidden } from '../lib/hideValues';

/**
 * Hide values (eye button). The state lives in lib/hideValues so formatCurrency can mask amounts
 * everywhere; this hook lets components re-render when it changes.
 */
export const DemoBlurProvider = ({ children }: { children: ReactNode }) => <>{children}</>;

export const useDemoBlur = () => {
  const isBlurred = useSyncExternalStore(subscribeValuesHidden, valuesHidden, () => false);
  const toggleBlur = useCallback(() => setValuesHidden(!valuesHidden()), []);
  return { isBlurred, toggleBlur };
};
