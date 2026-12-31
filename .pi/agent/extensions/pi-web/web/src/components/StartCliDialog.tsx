import { useEffect, useRef, useState } from "react";
import type { ActionResult } from "../launch.ts";
import { CWD_POLICY_HINT, validateCwdInput } from "../launch.ts";
import { shortCwd } from "../format.ts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { AppDialog } from "./kit/Dialog.tsx";
import { Btn } from "./kit/Btn.tsx";
import { Field } from "./kit/Field.tsx";

export interface StartCliDialogProps {
  onCancel: () => void;
  /** Starts a new pi CLI window in `cwd` (`POST /api/cli`); error is shown inline. */
  onStart: (cwd: string) => Promise<ActionResult>;
  /** Prefill for the path field (selected session cwd / home guess). */
  initialCwd?: string;
  /** Recent directories offered as one-click chips (home guess first). */
  suggestions?: string[];
}

/** Inline `<code>` chips in the description (`pi`, `pi-web`). */
const CODE_CLASS =
  "rounded border border-border bg-[var(--code-inline-bg)] px-1 py-px font-mono text-xs";

/** Card box: 460px, scrollable, and the phone bottom sheet the old `.modal-card` gave it. */
const DIALOG_CLASS = [
  "w-[min(460px,100%)] max-w-[calc(100%-2rem)] max-h-[min(86vh,720px)] gap-2.5 overflow-y-auto",
  "max-sm:top-auto max-sm:bottom-0 max-sm:translate-y-0 max-sm:w-full max-sm:max-w-none",
  "max-sm:max-h-[calc(var(--app-h,100dvh)-12px)] max-sm:rounded-t-2xl max-sm:rounded-b-none",
  "max-sm:px-3.5 max-sm:pt-3.5 max-sm:pb-[calc(14px+env(safe-area-inset-bottom,0px))]",
].join(" ");

/**
 * "Start CLI": starts a fresh pi CLI/TUI window inside the shared tmux session
 * `pi-web` (`POST /api/cli { cwd }`). Shows inline errors for `cwd_not_allowed`,
 * `tmux_unavailable`, `launch_timeout`, `window_died`, …
 *
 * Migrated onto the kit `AppDialog` (Phase 2c): `role="dialog"` +
 * `aria-modal="true"` (so the shell's Escape handlers stay out of the way),
 * `Escape` / close button / outside click cancel it (all swallowed while
 * starting), focus is trapped inside and returns to the opener on close, and
 * the recent-directory pills are shadcn `Button`s on the accent tokens.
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
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      titleId="start-cli-title"
      title="Start pi CLI"
      description={
        <>
          Starts a new <code className={CODE_CLASS}>pi</code> CLI window in tmux session{" "}
          <code className={CODE_CLASS}>pi-web</code>. The new process connects back to this pi-web daemon and appears in
          the session list when it is live.
        </>
      }
      closeLabel="Close"
      busy={busy}
      className={DIALOG_CLASS}
    >
      <form
        className="flex min-h-0 flex-1 flex-col gap-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label="Working directory" htmlFor="start-cli-cwd" hint={CWD_POLICY_HINT}>
          <Input
            id="start-cli-cwd"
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
            className="h-9 text-[13px] md:text-[13px]"
          />
        </Field>
        {suggestions.length > 0 && (
          <div className="flex flex-col gap-1.5" role="group" aria-label="Recent directories">
            <span className="text-xs font-medium text-muted-foreground">Recent directories</span>
            <div className="flex flex-wrap gap-1.5">
              {suggestions.slice(0, 8).map((dir) => {
                const active = dir === cwd.trim();
                return (
                  <Button
                    key={dir}
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-active={active ? "true" : undefined}
                    className={cn(
                      "h-auto max-w-[240px] gap-1.5 rounded-full border px-2.5 py-1.5 font-mono text-[11px] leading-tight font-normal",
                      active
                        ? "border-primary-border bg-primary-soft text-primary hover:bg-primary-soft hover:text-primary"
                        : "border-border bg-secondary text-muted-foreground hover:border-input hover:bg-accent hover:text-foreground",
                      "max-[820px]:min-h-10 max-[820px]:px-3",
                    )}
                    title={dir}
                    disabled={busy}
                    onClick={() => {
                      editedRef.current = true;
                      setCwd(dir);
                      if (error) setError(null);
                    }}
                  >
                    <span className="truncate">{shortCwd(dir)}</span>
                  </Button>
                );
              })}
            </div>
          </div>
        )}
        {error && (
          <div
            role="alert"
            className="rounded-md border border-destructive-border bg-[var(--bg-error)] px-2.5 py-1.5 text-[12.5px] leading-[1.45] break-words text-destructive-foreground"
          >
            {error}
          </div>
        )}
        <div className="mt-1 flex flex-wrap items-center justify-end gap-2">
          <Btn variant="ghost" size="default" onClick={onCancel} disabled={busy}>
            Cancel
          </Btn>
          <Btn type="submit" variant="default" size="default" disabled={busy}>
            {busy ? (
              <>
                <span className="spinner spinner-xs" aria-hidden="true" /> Starting…
              </>
            ) : (
              "Start CLI"
            )}
          </Btn>
        </div>
      </form>
    </AppDialog>
  );
}
