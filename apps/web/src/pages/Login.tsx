import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import RectaMark from '../components/RectaMark';
import { PasswordForm } from '../components/session/PasswordForm';

const Login = () => {
  const { login } = useAuth();
  const navigate = useNavigate();

  return (
    <div className="relative min-h-screen flex flex-col items-center justify-center overflow-hidden bg-surface py-12 px-4 sm:px-6 lg:px-8">
      <div className="pointer-events-none absolute left-1/2 top-1/3 h-[520px] w-[520px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-brand/15 blur-3xl" aria-hidden="true" />
      <div className="relative max-w-sm w-full space-y-7 bg-surface-elevated p-7 sm:p-8 rounded-2xl shadow-floating ring-1 ring-line-subtle">
        <div className="text-center">
          <div className="mark-hover mx-auto flex w-fit justify-center">
            <RectaMark className="h-9 w-auto text-content" />
          </div>
          <h1 className="mt-5 font-rounded text-[28px] font-bold tracking-tight text-content">Recta</h1>
          <p className="mt-2 text-sm text-content-secondary">Digite sua senha para entrar.</p>
        </div>
        <PasswordForm
          submitLabel="Entrar"
          onSubmit={async (password) => {
            await login(password);
            navigate('/app', { replace: true });
          }}
        />
      </div>
    </div>
  );
};

export default Login;
