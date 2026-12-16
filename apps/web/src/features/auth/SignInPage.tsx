import { useState, type SubmitEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ErrorNote } from '../../ui/ErrorNote.js';
import { useSignIn } from '../../lib/session.js';

export function SignInPage({ mode }: { mode: 'login' | 'register' }) {
  const [params] = useSearchParams();
  const next = params.get('next')?.startsWith('/') ? (params.get('next') as string) : '/';
  const navigate = useNavigate();
  const signIn = useSignIn(mode);
  const [form, setForm] = useState({ email: '', password: '', fullName: '' });

  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    const body = mode === 'register' ? form : { email: form.email, password: form.password };
    signIn.mutate(body, { onSuccess: () => void navigate(next, { replace: true }) });
  };
  const other = mode === 'login' ? 'register' : 'login';

  return (
    <section style={{ maxWidth: '26rem' }}>
      <h1>{mode === 'login' ? 'Sign in' : 'Create an account'}</h1>
      <ErrorNote error={signIn.error} />
      <form onSubmit={submit} className="field" style={{ gap: 'var(--space-3)' }}>
        {mode === 'register' && (
          <label className="field">
            <span>Full name</span>
            <input
              required
              autoComplete="name"
              value={form.fullName}
              onChange={(e) => setForm({ ...form, fullName: e.target.value })}
            />
          </label>
        )}
        <label className="field">
          <span>Email</span>
          <input
            required
            type="email"
            autoComplete="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
          />
        </label>
        <label className="field">
          <span>Password{mode === 'register' && ' (at least 10 characters)'}</span>
          <input
            required
            type="password"
            minLength={mode === 'register' ? 10 : 1}
            autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
          />
        </label>
        <div className="row">
          <button className="button" type="submit" disabled={signIn.isPending}>
            {mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
          <Link to={`/${other}?next=${encodeURIComponent(next)}`}>
            {mode === 'login' ? 'Create an account instead' : 'I already have an account'}
          </Link>
        </div>
      </form>
    </section>
  );
}
