import { useState } from "react";
import { Btn } from "./kit/Btn.tsx";

export interface LoginProps {
  onSubmit: (password: string) => void | Promise<void>;
  busy: boolean;
  error: string | null;
  passwordRequired?: boolean;
}

export function Login({ onSubmit, busy, error, passwordRequired = true }: LoginProps) {
  const [password, setPassword] = useState("");

  return (
    <div className="login-screen">
      <form
        className="login-card"
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          void onSubmit(password);
        }}
      >
        <div className="brand brand-lg">
          <span className="brand-mark">π</span>
          <span className="brand-name">pi-web</span>
        </div>
        <h1 className="login-title">Sign in</h1>
        <p className="login-sub">
          {passwordRequired
            ? "Enter the pi-web daemon password to continue."
            : "The daemon has no password configured. Continue to open the dashboard."}
        </p>
        {passwordRequired && (
          <input
            className="text-input login-input"
            type="password"
            name="password"
            autoFocus
            autoComplete="current-password"
            placeholder="Password"
            aria-label="Password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            disabled={busy}
          />
        )}
        {error && (
          <div className="login-error" role="alert">
            {error}
          </div>
        )}
        <Btn type="submit" variant="default" size="default" className="w-full" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </Btn>
        <p className="login-hint">Password cookie auth · local daemon only</p>
      </form>
    </div>
  );
}
