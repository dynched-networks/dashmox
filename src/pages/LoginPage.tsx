import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, Eye, EyeOff, Info, LoaderCircle, Lock, LogIn, ShieldCheck } from 'lucide-react';
import { api } from '../api';
import { LogoMark } from '../components/Logo';

interface LoginPageProps {
  notice: string | null;
  onSignedIn: () => void;
}

export function LoginPage({ notice, onSignedIn }: LoginPageProps) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (error && !submitting) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [error, submitting]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting) return;
    if (!password) {
      setError('Enter the admin password.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await api.login(password);
      onSignedIn();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not sign in.');
      setSubmitting(false);
    }
  };

  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="login-card__head">
          <div className="login-brand">
            <LogoMark size={56} />
            <div className="login-brand__text">
              <span className="brand__name login-brand__name">
                dashmox<span>.</span>
              </span>
              <span className="boot-cobrand login-brand__sub">
                <span>Dynched Networks</span>
                <span className="boot-cobrand__x">×</span>
                <span>Proxmox VE</span>
              </span>
            </div>
          </div>
        </div>

        <div className="login-card__body">
          <div className="login-card__intro">
            <span className="eyebrow">
              <Lock size={13} />
              Admin access
            </span>
            <h1>Sign in</h1>
            <p>Enter the admin password to open the cockpit and manage storage moves and VM migrations.</p>
          </div>

          {notice && (
            <div className="notice notice--info login-notice" role="status">
              <Info size={15} />
              <span>{notice}</span>
            </div>
          )}

          <form
            className="login-form"
            onSubmit={(event) => {
              void handleSubmit(event);
            }}
            noValidate
          >
            <div className="field">
              <label htmlFor="login-password">Admin password</label>
              <div className="login-password">
                <input
                  ref={inputRef}
                  id="login-password"
                  name="password"
                  className="input"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (error) setError(null);
                  }}
                  placeholder="Enter your password"
                  autoComplete="current-password"
                  autoFocus
                  disabled={submitting}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? 'login-error' : undefined}
                  autoCapitalize="none"
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="login-password__toggle"
                  onClick={() => setShowPassword((visible) => !visible)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  title={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              {error && (
                <p className="form-error" id="login-error" role="alert">
                  <AlertCircle size={14} />
                  <span>{error}</span>
                </p>
              )}
            </div>
            <button type="submit" className="btn btn--primary login-submit" disabled={submitting || password.length === 0}>
              {submitting ? <LoaderCircle size={16} className="spin" /> : <LogIn size={16} />}
              <span>{submitting ? 'Signing in…' : 'Sign in'}</span>
            </button>
          </form>

          <p className="login-card__foot">
            <ShieldCheck size={14} />
            <span>
              One admin password protects this cockpit. Use HTTPS when Dashmox is not on a trusted network. Set or change
              it with <code>DASHMOX_ADMIN_PASSWORD</code>.
            </span>
          </p>
        </div>
      </div>
    </div>
  );
}
