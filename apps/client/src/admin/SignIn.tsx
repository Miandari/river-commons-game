// The way in: the researcher types or pastes the admin token, and it is checked with the server
// before anything else is shown.
import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../ui/Button.js';
import { httpAdminApi } from './api.js';

export interface SignInProps {
  fetch: typeof fetch;
  /** Why the researcher is here again, when it was not their choice. */
  message: string | null;
  onSignedIn(token: string): void;
}

export function SignIn({ fetch, message, onSignedIn }: SignInProps) {
  const [token, setToken] = useState('');
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    document.title = 'Sign in: River commons admin';
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const given = token.trim();
    if (!given) {
      setProblem('Please enter the admin token.');
      return;
    }
    setChecking(true);
    setProblem(null);
    const result = await httpAdminApi(given, fetch).overview();
    setChecking(false);
    if (result.ok) onSignedIn(given);
    else if (result.kind === 'auth') setProblem('The server did not accept this token. Please check it and try again.');
    else if (result.kind === 'network') setProblem(`The server cannot be reached. ${result.message} Please check that it is running, then try again.`);
    else setProblem(result.message);
  };

  const shown = problem ?? message;
  return (
    <div className="admin admin-signin">
      <main className="admin-signin-column">
        <h1>Researcher pages</h1>
        <p className="admin-signin-lead">Sign in with the admin token to see the studies, the people waiting and the games on this server.</p>
        <form className="admin-signin-form" onSubmit={submit} noValidate>
          <label htmlFor="admin-token">Admin token</label>
          <input
            id="admin-token"
            name="admin-token"
            type="password"
            autoComplete="current-password"
            spellCheck={false}
            value={token}
            onChange={(event) => setToken(event.target.value)}
            aria-invalid={problem ? true : undefined}
            aria-describedby={shown ? 'admin-token-problem' : undefined}
            autoFocus
          />
          {shown && (
            <p id="admin-token-problem" className="problem" role="alert">
              {shown}
            </p>
          )}
          <div>
            <Button kind="primary" type="submit" busy={checking}>
              {checking ? 'Checking' : 'Sign in'}
            </Button>
          </div>
        </form>
        <p className="admin-signin-note">
          The token is the server&rsquo;s ADMIN_TOKEN. When that is not set, the server makes a new one each time it starts and prints it in its log. The token
          is kept in this tab only and forgotten when the tab is closed.
        </p>
      </main>
    </div>
  );
}
