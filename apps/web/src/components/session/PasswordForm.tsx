import { FormEvent, useEffect, useState } from 'react';
import { LockKeyhole } from 'lucide-react';
import { Button, Field, Input } from '../ui';
import { LoginError } from '../../context/AuthContext';

interface PasswordFormProps {
  onSubmit: (password: string) => Promise<void>;
  submitLabel: string;
  autoFocus?: boolean;
}

/** Password field + submit, with throttling countdown. Shared by the login page and the session lock. */
export const PasswordForm = ({ onSubmit, submitLabel, autoFocus = true }: PasswordFormProps) => {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [retryUntil, setRetryUntil] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!retryUntil) return;
    const interval = window.setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= retryUntil) setRetryUntil(null);
    }, 500);
    return () => window.clearInterval(interval);
  }, [retryUntil]);

  const waitSeconds = retryUntil ? Math.max(0, Math.ceil((retryUntil - now) / 1000)) : 0;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!password || busy || waitSeconds > 0) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(password);
      setPassword('');
    } catch (err) {
      const e = err instanceof LoginError ? err : new LoginError('Não foi possível entrar.');
      if (e.retryAfter) {
        setRetryUntil(Date.now() + e.retryAfter * 1000);
        setError('Muitas tentativas erradas.');
      } else if (e.code === 'INVALID_PASSWORD') {
        setError('Senha incorreta.');
      } else if (e.code === 'PASSWORD_NOT_SET') {
        setError('Nenhuma senha configurada. Rode "npm run set-password" no servidor.');
      } else {
        setError(e.message || 'Não foi possível entrar.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <Field label="Senha" error={error && waitSeconds > 0 ? `${error} Tente de novo em ${waitSeconds}s.` : error}>
        <Input
          type="password"
          autoComplete="current-password"
          autoFocus={autoFocus}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      <Button type="submit" fullWidth size="lg" icon={LockKeyhole} isLoading={busy} disabled={!password || waitSeconds > 0}>
        {submitLabel}
      </Button>
    </form>
  );
};
