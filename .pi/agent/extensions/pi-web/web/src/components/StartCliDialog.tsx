import { useEffect, useRef, useState } from "react";
import type { ActionResult } from "../launch.ts";
import { CWD_POLICY_HINT, validateCwdInput } from "../launch.ts";
import { shortCwd } from "../format.ts";
import { XIcon } from "./Icons.tsx";

export interface StartCliDialogProps {
  onCancel: () => void;
  /** Starts a new pi CLI window in `cwd` (`POST /api/cli`); error is shown inline. */
  onStart: (cwd: string) => Promise<ActionResult>;
  /** Prefill for the path field (selected session cwd / home guess). */
  initialCwd?: string;
  /** Recent directories offered as one-click chips (home guess first). */
  suggestions?: string[];
}

/**
 * "Start CLI": starts a fresh pi CLI/TUI window inside the shared tmux session
 * `pi-web` (`POST /api/cli { cwd }`). Shows inline errors for `cwd_not_allowed`,
 * `tmux_unavailable`, `launch_timeout`, `window_died`, …
 */
export function StartCliDialog({ onCancel, onStart, initialCwd = "", suggestions = [] }: StartCliDialogProps) {
  const [cwd, setCwd] = useState(initialCwd);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editedRef = useRef(false);

  // When nothing was prefilled yet and suggestions arrive (e.g. the home guess
  // loaded asynchronously), fill the first suggestion unless the user typed.
  useEffect(() => {
    if (editedRef.current || cwd.trim().length > 0) return;
    const first = suggestions.find((value) => value.trim().length > 0);
    if (first) setCwd(first);
  }, [suggestions, cwd]);

  const submit = async () => {
    if (busy) return;
    const check = validateCwdInput(cwd);
    if (!check.ok) {
      setError(check.message ?? "Invalid working directory");
      return;
    }
    setBusy(true);
    setError(null);
    const result = await onStart(check.cwd);
    setBusy(false);
    if (result.ok) onCancel();
    else setError(result.error ?? "Could not start the pi CLI");
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <form
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="start-cli-title"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="modal-head">
          <h2 id="start-cli-title" className="modal-title">
            Start pi CLI
          </h2>
          <div className="modal-spacer" />
          <button type="button" className="icon-btn" aria-label="Close" onClick={onCancel} disabled={busy}>
            <XIcon size={16} />
          </button>
        </div>
        <p className="modal-text">
          Starts a new <code>pi</code> CLI window in tmux session <code>pi-web</code>. The new process connects back to
          this pi-web daemon and appears in the session list when it is live.
        </p>
        <label className="field">
          <span className="field-label">Working directory</span>
          <input
            className="text-input"
            type="text"
            autoFocus
            placeholder="Absolute path, e.g. /home/you/project"
            value={cwd}
            onChange={(event) => {
              editedRef.current = true;
              setCwd(event.target.value);
              if (error) setError(null);
            }}
            disabled={busy}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-invalid={error ? true : undefined}
          />
        </label>
        {suggestions.length > 0 && (
          <div className="cwd-suggestions" role="group" aria-label="Recent directories">
            <span className="field-label">Recent directories</span>
            <div className="cwd-suggestion-list">
              {suggestions.slice(0, 8).map((dir) => (
                <button
                  key={dir}
                  type="button"
                  className={`chip cwd-suggestion${dir === cwd.trim() ? " active" : ""}`}
                  title={dir}
                  disabled={busy}
                  onClick={() => {
                    editedRef.current = true;
                    setCwd(dir);
                    if (error) setError(null);
                  }}
                >
                  {shortCwd(dir)}
                </button>
              ))}
            </div>
          </div>
        )}
        {error && (
          <div className="modal-error" role="alert">
            {error}
          </div>
        )}
        <span className="field-hint">{CWD_POLICY_HINT}</span>
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? (
              <>
                <span className="spinner spinner-xs" aria-hidden="true" /> Starting…
              </>
            ) : (
              "Start CLI"
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
