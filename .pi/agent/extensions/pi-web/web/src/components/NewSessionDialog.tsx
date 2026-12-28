import { useState } from "react";
import { XIcon } from "./Icons.tsx";

export interface NewSessionDialogProps {
  onCancel: () => void;
  /** Resolves true when the session was created (dialog closes). */
  onCreate: (cwd: string) => Promise<boolean>;
}

export function NewSessionDialog({ onCancel, onCreate }: NewSessionDialogProps) {
  const [cwd, setCwd] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    const ok = await onCreate(cwd.trim());
    setBusy(false);
    if (ok) onCancel();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <form
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-session-title"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="modal-head">
          <h2 id="new-session-title" className="modal-title">
            New session
          </h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onCancel}>
            <XIcon size={16} />
          </button>
        </div>
        <p className="modal-text">
          Starts a new daemon-owned <code>pi --mode rpc</code> session in the working directory below.
        </p>
        <label className="field">
          <span className="field-label">Working directory</span>
          <input
            className="text-input"
            type="text"
            autoFocus
            placeholder="Default: home directory"
            value={cwd}
            onChange={(event) => setCwd(event.target.value)}
            disabled={busy}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
        </label>
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Starting…" : "Start session"}
          </button>
        </div>
      </form>
    </div>
  );
}
