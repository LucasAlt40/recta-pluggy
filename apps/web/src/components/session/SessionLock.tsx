import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { LockKeyhole } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { PasswordForm } from './PasswordForm';

/**
 * Shown over the app when the session ends while it is open. The app stays mounted
 * underneath, so the screen, filters and any half-filled form are still there after unlocking.
 * The content behind is blurred so balances are not readable while locked.
 */
export const SessionLock = () => {
  const { status, unlock, logout } = useAuth();
  const navigate = useNavigate();

  if (status !== 'locked') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-surface/70 backdrop-blur-xl p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="session-lock-title"
    >
      <div className="w-full max-w-sm space-y-6 rounded-2xl bg-surface-elevated p-7 shadow-floating ring-1 ring-line-subtle">
        <div className="text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-brand-soft text-brand-on-soft">
            <LockKeyhole className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 id="session-lock-title" className="mt-4 font-rounded text-xl font-bold text-content">Sessão expirada</h2>
          <p className="mt-1 text-sm text-content-secondary">Digite a senha para continuar de onde parou.</p>
        </div>
        <PasswordForm submitLabel="Continuar" onSubmit={unlock} />
        <button
          type="button"
          className="w-full text-center text-sm font-medium text-content-secondary hover:text-content"
          onClick={async () => {
            await logout();
            navigate('/login', { replace: true });
          }}
        >
          Sair
        </button>
      </div>
    </div>,
    document.body,
  );
};
