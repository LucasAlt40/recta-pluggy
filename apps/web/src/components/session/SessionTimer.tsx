import { useEffect, useRef, useState } from 'react';
import { Timer } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useToastContext } from '../../context/ToastContext';
import { cn } from '../ui';

/** From this point the timer turns amber and a toast warns once. */
export const WARNING_MS = 5 * 60_000;

export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** "Sessão expira em 24:35" in the header. */
export const SessionTimer = ({ className }: { className?: string }) => {
  const { status, expiresAt } = useAuth();
  const { warning: showWarning } = useToastContext();
  const [now, setNow] = useState(Date.now());
  // Expiry for which the warning was already shown (a ref, so it fires once even under StrictMode).
  const warnedFor = useRef<number | null>(null);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  const remaining = expiresAt ? expiresAt - now : 0;
  const isWarning = remaining <= WARNING_MS;

  useEffect(() => {
    if (status !== 'authenticated' || !expiresAt || !isWarning || remaining <= 0) return;
    if (warnedFor.current === expiresAt) return;
    warnedFor.current = expiresAt;
    showWarning(`Sua sessão expira em ${formatRemaining(remaining)}. Salve o que estiver fazendo.`);
  }, [status, expiresAt, isWarning, remaining, showWarning]);

  if (status !== 'authenticated' || !expiresAt) return null;

  return (
    <div
      className={cn(
        'inline-flex items-center gap-1 sm:gap-1.5 rounded-full px-2 sm:px-2.5 py-1 text-xs font-medium tabular-nums',
        isWarning ? 'bg-warning/10 text-warning' : 'bg-surface-sunken text-content-secondary',
        className,
      )}
      role="timer"
      aria-live={isWarning ? 'polite' : 'off'}
      title="Tempo até a sessão expirar"
    >
      <Timer className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="hidden sm:inline">Sessão expira em {formatRemaining(remaining)}</span>
      <span className="sm:hidden">{formatRemaining(remaining)}</span>
    </div>
  );
};
