import { useEffect, useState } from "react";
import type { UiPromptOutcome, UiPromptRequest } from "../types.ts";
import { formatDuration } from "../format.ts";
import { XIcon } from "./Icons.tsx";

export interface PromptDialogProps {
  prompt: UiPromptRequest;
  queued: number;
  onSubmit: (prompt: UiPromptRequest, outcome: UiPromptOutcome) => void | Promise<void>;
}

const KIND_LABEL: Record<UiPromptRequest["kind"], string> = {
  confirm: "Confirmation",
  select: "Select",
  input: "Input",
  editor: "Editor",
};

const DISMISS: UiPromptOutcome = { answered: false, cancelled: true };

/** Modal for a bridged `ctx.ui.confirm/select/input/editor` prompt (PROTOCOL.md §uiPrompt). */
export function PromptDialog({ prompt, queued, onSubmit }: PromptDialogProps) {
  const [value, setValue] = useState(prompt.prefill ?? "");
  const [busy, setBusy] = useState(false);

  const submit = async (outcome: UiPromptOutcome) => {
    if (busy) return;
    setBusy(true);
    try {
      await onSubmit(prompt, outcome);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        void submit(DISMISS);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });

  const dismiss = () => void submit(DISMISS);

  return (
    <div className="modal-backdrop prompt-backdrop" role="presentation">
      <div className="modal-card prompt-card" role="dialog" aria-modal="true" aria-labelledby="prompt-title">
        <div className="modal-head">
          <span className="prompt-kind">{KIND_LABEL[prompt.kind]}</span>
          {queued > 0 && <span className="prompt-queued">+{queued} waiting</span>}
          <span className="modal-spacer" />
          <button type="button" className="icon-btn" aria-label="Cancel prompt" onClick={dismiss} disabled={busy}>
            <XIcon size={16} />
          </button>
        </div>
        <h2 id="prompt-title" className="modal-title prompt-title">
          {prompt.title || "Prompt"}
        </h2>
        {prompt.message && <p className="modal-text prompt-message">{prompt.message}</p>}

        {prompt.kind === "confirm" && (
          <div className="modal-actions">
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void submit({ answered: true, confirmed: false })}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              autoFocus
              onClick={() => void submit({ answered: true, confirmed: true })}
            >
              Confirm
            </button>
          </div>
        )}

        {prompt.kind === "select" && (
          <div className="prompt-options" role="listbox" aria-label={prompt.title}>
            {(prompt.options ?? []).length === 0 && <div className="prompt-empty">No options provided.</div>}
            {(prompt.options ?? []).map((option, index) => (
              <button
                key={`${index}:${option}`}
                type="button"
                role="option"
                className="prompt-option"
                disabled={busy}
                autoFocus={index === 0}
                onClick={() => void submit({ answered: true, value: option })}
              >
                {option}
              </button>
            ))}
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={dismiss}>
                Cancel
              </button>
            </div>
          </div>
        )}

        {prompt.kind === "input" && (
          <form
            className="prompt-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submit({ answered: true, value });
            }}
          >
            <input
              className="text-input"
              type="text"
              autoFocus
              placeholder={prompt.placeholder ?? ""}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              disabled={busy}
            />
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={dismiss}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                Submit
              </button>
            </div>
          </form>
        )}

        {prompt.kind === "editor" && (
          <form
            className="prompt-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submit({ answered: true, value });
            }}
          >
            <textarea
              className="text-input prompt-editor"
              rows={8}
              autoFocus
              placeholder={prompt.placeholder ?? ""}
              value={value}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  void submit({ answered: true, value });
                }
              }}
              disabled={busy}
            />
            <div className="modal-actions">
              <span className="prompt-hint">Ctrl+Enter to submit</span>
              <span className="modal-spacer" />
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={dismiss}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                Submit
              </button>
            </div>
          </form>
        )}

        <div className="prompt-foot">
          <span>Requested by a pi extension · expires in {formatDuration(prompt.timeoutMs)}</span>
        </div>
      </div>
    </div>
  );
}
