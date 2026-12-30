import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, KeyboardEvent } from "react";
import type {
  ConversationState,
  DeliverAs,
  ModelRef,
  PromptImage,
  ThinkingLevel,
  UiCommand,
} from "../types.ts";
import { completeSlashCommand, matchSlashCommands, normalizeCommandName } from "../commands.ts";
import { draftStore, sendCompletion } from "../drafts.ts";
import {
  actionForEvent,
  formatChords,
  insertNewline,
  isNativeNewlineEvent,
  primaryChord,
  type ResolvedKeymap,
} from "../keymap.ts";
import { PluginSlot, useSlotHasContributions } from "../plugins/Slot.tsx";
import type { HostSlotProps } from "../plugins/types.ts";
import { queueRows } from "../queue.ts";
import type { ToastKind } from "./Toasts.tsx";
import { PaperclipIcon, SendIcon, StopIcon, XIcon } from "./Icons.tsx";
import { ModelMenu, ThinkingMenu } from "./Selectors.tsx";

const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const COMMAND_MENU_ID = "composer-command-menu";

interface AttachedImage extends PromptImage {
  id: number;
  name: string;
}

export interface ComposerProps {
  conv: ConversationState | null;
  /** True while the selected session is still a `starting` launch placeholder. */
  starting?: boolean;
  /** Slash commands for the selected live session. */
  commands: UiCommand[];
  /** Host actions + selected session for plugin slots rendered inside the composer. */
  slotHost: HostSlotProps;
  model: ModelRef | null;
  thinkingLevel: string | null;
  models: ModelRef[];
  /** Model/thinking selectors are usable for a live session. */
  interactive: boolean;
  onSetModel: (provider: string, modelId: string) => void;
  onSetThinking: (level: ThinkingLevel) => void;
  onRefreshModels: () => void;
  onSend: (text: string, deliverAs: DeliverAs | undefined, images: PromptImage[]) => Promise<boolean>;
  onAbort: () => void;
  onToast: (text: string, kind?: ToastKind) => void;
  /** Effective composer keybindings (TUI keybindings + per-browser overrides). */
  keymap: ResolvedKeymap;
}

/** Enter without any modifier: the slash-command menu's "confirm" key. */
function isPlainEnter(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
  return event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
}

function readFileAsBase64(file: File): Promise<{ mimeType: string; data: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("read_failed"));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      const meta = comma >= 0 ? result.slice(0, comma) : "";
      const data = comma >= 0 ? result.slice(comma + 1) : "";
      const match = /^data:([^;]+);base64$/i.exec(meta);
      const mimeType = match?.[1] ?? (file.type || "application/octet-stream");
      if (!data) {
        reject(new Error("read_failed"));
        return;
      }
      resolve({ mimeType, data });
    };
    reader.readAsDataURL(file);
  });
}

export function Composer({
  conv,
  starting = false,
  commands,
  slotHost,
  model,
  thinkingLevel,
  models,
  interactive,
  onSetModel,
  onSetThinking,
  onRefreshModels,
  onSend,
  onAbort,
  onToast,
  keymap,
}: ComposerProps) {
  const sessionId = conv?.sessionId ?? null;
  const [text, setText] = useState(() => (sessionId ? draftStore().get(sessionId) : ""));
  const [images, setImages] = useState<AttachedImage[]>([]);
  const [sending, setSending] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [draftSession, setDraftSession] = useState<string | null>(sessionId);
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const imageSeq = useRef(0);
  // Latest selected session, readable after an awaited send resolves.
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  const state = conv?.state ?? null;
  const source = conv?.source ?? null;
  const busy = state === "busy";
  // Only a live session accepts commands; a `starting` launch placeholder has
  // no stream/extension connection yet.
  const ready = conv !== null && !starting && source !== "starting";

  const slash = useMemo(() => matchSlashCommands(text, commands), [text, commands]);
  const menuOpen = ready && slash.active && !menuDismissed && slash.items.length > 0;
  const activeIndex = slash.items.length > 0 ? Math.min(menuIndex, slash.items.length - 1) : 0;

  // Reset the highlighted suggestion when the typed slash prefix changes
  // (also re-opens the menu after Esc once the user keeps typing).
  useEffect(() => {
    setMenuIndex(0);
    setMenuDismissed(false);
  }, [slash.prefix]);

  // Auto-resize the textarea to its content (capped).
  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  // Per-session drafts: switching sessions (or reloading) restores what the
  // user was typing for that session (saved on every edit). Derived during
  // render so the previous session's text never flashes in the new one.
  if (draftSession !== sessionId) {
    setDraftSession(sessionId);
    setText(sessionId ? draftStore().get(sessionId) : "");
    setImages([]);
    setSending(false);
    setMenuIndex(0);
    setMenuDismissed(false);
  }

  const updateText = (value: string) => {
    setText(value);
    if (sessionId) draftStore().set(sessionId, value);
  };

  const complete = (command: UiCommand) => {
    updateText(completeSlashCommand(text, command.name));
    setMenuIndex(0);
    window.requestAnimationFrame(() => {
      const el = textRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      try {
        el.setSelectionRange(end, end);
      } catch {
        // ignore
      }
    });
  };

  const send = async (deliverAs?: DeliverAs) => {
    if (!ready || sending) return;
    if (!text.trim() && images.length === 0) return;
    // The send is bound to the session it was started from: switching sessions
    // while it is in flight must not clear the new session's input or draft.
    const startedSessionId = sessionId;
    setSending(true);
    try {
      const ok = await onSend(
        text,
        deliverAs,
        images.map((image) => ({ mimeType: image.mimeType, data: image.data })),
      );
      const target = sendCompletion(startedSessionId, sessionIdRef.current, ok);
      if (target.clearDraftFor) draftStore().remove(target.clearDraftFor);
      if (target.clearInput) {
        setText("");
        setImages([]);
      }
    } finally {
      // A session switch already reset `sending`; only our own session owns it.
      if (sessionIdRef.current === startedSessionId) setSending(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (menuOpen) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setMenuIndex((activeIndex + 1) % slash.items.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setMenuIndex((activeIndex - 1 + slash.items.length) % slash.items.length);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setMenuDismissed(true);
        return;
      }
      if (event.key === "Tab" || isPlainEnter(event)) {
        event.preventDefault();
        const command = slash.items[activeIndex];
        if (command) complete(command);
        return;
      }
    }
    const action = actionForEvent(keymap, event);
    if (action === "newline") {
      // Plain Enter / Shift+Enter already insert a newline in a textarea; other
      // newline chords (ctrl+j, alt+enter, ...) need us to insert it.
      if (isNativeNewlineEvent(event)) return;
      event.preventDefault();
      const element = event.currentTarget;
      const next = insertNewline(text, element.selectionStart, element.selectionEnd);
      updateText(next.text);
      window.requestAnimationFrame(() => {
        const node = textRef.current;
        if (!node) return;
        try {
          node.setSelectionRange(next.caret, next.caret);
        } catch {
          // ignore
        }
      });
      return;
    }
    if (action === "interrupt") {
      if (!busy) return;
      event.preventDefault();
      onAbort();
      return;
    }
    if (action !== "submit") return;
    event.preventDefault();
    if (busy) void send("steer");
    else void send(undefined);
  };

  const onFilesPicked = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    let allowance = MAX_IMAGES - images.length;
    if (allowance <= 0) {
      onToast(`At most ${MAX_IMAGES} images per prompt`, "error");
      return;
    }
    for (const file of files) {
      if (allowance <= 0) {
        onToast(`At most ${MAX_IMAGES} images per prompt`, "error");
        break;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        onToast(`Image "${file.name}" is larger than 5 MB`, "error");
        continue;
      }
      try {
        const { mimeType, data } = await readFileAsBase64(file);
        const id = ++imageSeq.current;
        setImages((prev) => (prev.length >= MAX_IMAGES ? prev : [...prev, { id, name: file.name || "image", mimeType, data }]));
        allowance -= 1;
      } catch {
        onToast(`Could not read "${file.name}"`, "error");
      }
    }
  };

  const canSend = ready && !sending && (text.trim().length > 0 || images.length > 0);
  const sendingLabel = "Sending…";
  const submitHint = keymap.submit.length > 0 ? primaryChord(keymap.submit) : "Send button";
  const newlineHint = formatChords(keymap.newline);
  const stopTitle =
    keymap.interrupt.length > 0 ? `Stop the agent (${primaryChord(keymap.interrupt)})` : "Stop the agent (abort)";
  const sendTitle = keymap.submit.length > 0 ? `Send (${primaryChord(keymap.submit)})` : "Send";
  const placeholder = starting
    ? "Starting pi CLI…"
    : !conv
      ? "Connecting to session…"
      : !ready
        ? "Session is not live"
        : busy
          ? `Steer the running turn (${submitHint})…`
          : "Send a message…";
  const hint = starting
    ? "Starting pi CLI… — sending is disabled until the new process connects to pi-web"
    : !conv
      ? "Waiting for the session snapshot…"
      : !ready
        ? "Session is not live"
        : busy
          ? `${submitHint} steers the running turn — queued, it only runs once the current turn ends · ${newlineHint} for newline`
          : `${submitHint} to send · ${newlineHint} for newline`;
  const hasStatusSlot = useSlotHasContributions("composer.status");
  // Pending steer/follow-up messages pi has queued (display-only mirror).
  const queued = useMemo(() => queueRows(conv?.queue), [conv?.queue]);
  const statusHost = useMemo<HostSlotProps>(
    () => ({
      ...slotHost,
      composer: {
        hint,
        sessionId: conv?.sessionId ?? null,
        source,
        state: conv ? (conv.state === "busy" ? "busy" : "idle") : null,
      },
    }),
    [slotHost, hint, conv?.sessionId, source, conv?.state],
  );

  return (
    <div className="composer">
      <div className="composer-inner">
        {images.length > 0 && (
          <div className="composer-images">
            {images.map((image) => (
              <div className="composer-image" key={image.id}>
                <img src={`data:${image.mimeType};base64,${image.data}`} alt={image.name} />
                <button
                  type="button"
                  className="composer-image-remove"
                  aria-label={`Remove ${image.name}`}
                  onClick={() => setImages((prev) => prev.filter((entry) => entry.id !== image.id))}
                >
                  <XIcon size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
        {queued.length > 0 && (
          <div className="composer-queue" role="status" aria-label="Queued messages">
            {queued.map((row) => (
              <div className={`composer-queue-row queue-${row.mode}`} key={`${row.mode}-${row.position}`}>
                <span className={`composer-queue-tag tag-${row.mode}`}>
                  {row.mode} {row.position}
                </span>
                <span className="composer-queue-text" title={row.text}>
                  {row.text}
                </span>
              </div>
            ))}
          </div>
        )}
        {menuOpen && (
          <div className="command-menu" id={COMMAND_MENU_ID} role="listbox" aria-label="Slash commands">
            {slash.items.map((command, index) => (
              <button
                key={normalizeCommandName(command.name)}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                className={`command-item${index === activeIndex ? " active" : ""}`}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setMenuIndex(index)}
                onClick={() => complete(command)}
              >
                <span className="command-name">/{normalizeCommandName(command.name)}</span>
                {command.description ? <span className="command-desc">{command.description}</span> : null}
                <span className="command-source">{command.source}</span>
              </button>
            ))}
          </div>
        )}
        <div className="composer-row">
          <textarea
            ref={textRef}
            className="composer-input"
            rows={1}
            value={text}
            onChange={(event) => {
              updateText(event.target.value);
            }}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            aria-label="Message"
            aria-autocomplete="list"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? COMMAND_MENU_ID : undefined}
            // Only a session that cannot take input disables the field. While a
            // send is in flight `readOnly` is used instead: `disabled` would drop
            // focus and dismiss the soft keyboard on a phone after every send.
            disabled={!ready}
            readOnly={sending}
          />
          <div className="composer-toolbar">
            <button
              type="button"
              className="icon-btn composer-attach"
              title="Attach images"
              aria-label="Attach images"
              disabled={!ready || sending}
              onClick={() => fileRef.current?.click()}
            >
              <PaperclipIcon size={16} />
            </button>
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={onFilesPicked} />
            <div className="composer-actions">
              <ModelMenu
                model={model}
                models={models}
                disabled={!interactive}
                onSelect={onSetModel}
                onRefresh={onRefreshModels}
              />
              <ThinkingMenu level={thinkingLevel} disabled={!interactive} onSelect={onSetThinking} />
              {busy ? (
                <button
                  type="button"
                  className="btn btn-danger-ghost btn-icon"
                  onClick={onAbort}
                  title={stopTitle}
                  aria-label={stopTitle}
                >
                  <StopIcon size={12} />
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary btn-icon composer-send"
                  disabled={!canSend}
                  onClick={() => void send(undefined)}
                  // Keep focus (and the soft keyboard) in the textarea: the send
                  // button is the primary action on touch, where Enter is bound
                  // to newline by the user's TUI keymap.
                  onMouseDown={(event) => event.preventDefault()}
                  title={sending ? sendingLabel : sendTitle}
                  aria-label={sending ? sendingLabel : "Send"}
                >
                  {sending ? <span className="spinner spinner-xs" aria-hidden="true" /> : <SendIcon size={14} />}
                </button>
              )}
            </div>
          </div>
        </div>
        {hasStatusSlot ? (
          <PluginSlot name="composer.status" host={statusHost} />
        ) : (
          <div className="composer-hint">{hint}</div>
        )}
      </div>
    </div>
  );
}
