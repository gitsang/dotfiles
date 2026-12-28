import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, KeyboardEvent } from "react";
import type { ConversationState, DeliverAs, EditorTextInjection, PromptImage, UiCommand } from "../types.ts";
import { applyEditorText } from "../stream.ts";
import { completeSlashCommand, matchSlashCommands, normalizeCommandName } from "../commands.ts";
import type { ToastKind } from "./Toasts.tsx";
import { PaperclipIcon, SendIcon, StopIcon, XIcon } from "./Icons.tsx";

const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const COMMAND_MENU_ID = "composer-command-menu";

interface AttachedImage extends PromptImage {
  id: number;
  name: string;
}

export interface ComposerProps {
  conv: ConversationState | null;
  /** Slash commands for the selected session (`[]` for history). */
  commands: UiCommand[];
  /** Imperative draft injection from `editor_text` events (seq-guarded). */
  editorInject: EditorTextInjection | null;
  onSend: (text: string, deliverAs: DeliverAs | undefined, images: PromptImage[]) => Promise<boolean>;
  onAbort: () => void;
  /** Called on focus/keystroke so a history session can be prewarmed. */
  onWake: () => void;
  onToast: (text: string, kind?: ToastKind) => void;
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

export function Composer({ conv, commands, editorInject, onSend, onAbort, onWake, onToast }: ComposerProps) {
  const [text, setText] = useState("");
  const [images, setImages] = useState<AttachedImage[]>([]);
  const [sending, setSending] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const imageSeq = useRef(0);
  const injectSeqRef = useRef(0);

  const state = conv?.state ?? null;
  const source = conv?.source ?? null;
  const busy = state === "busy";
  const offline = state === "offline";
  // History sessions are wakeable: the daemon auto-resumes them on the first
  // command (prompt / set_model / set_thinking / ...). No explicit Resume click.
  const history = source === "history";
  const ready = conv !== null && (!offline || history);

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

  // Reset the draft when switching sessions.
  useEffect(() => {
    setText("");
    setImages([]);
    setSending(false);
    setMenuIndex(0);
    setMenuDismissed(false);
  }, [conv?.sessionId]);

  // Apply `editor_text` injections from the extension: `set` replaces the
  // draft, `append` appends at the end. Only new injections are applied; the
  // draft is never clobbered while no event arrives.
  useEffect(() => {
    const inject = editorInject;
    if (!inject) return;
    if (inject.seq === injectSeqRef.current) return;
    injectSeqRef.current = inject.seq;
    setText((prev) => applyEditorText(prev, { text: inject.text, mode: inject.mode }));
    window.requestAnimationFrame(() => {
      const el = textRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      try {
        el.setSelectionRange(end, end);
      } catch {
        // Some browsers refuse setSelectionRange on disabled inputs.
      }
    });
  }, [editorInject]);

  const complete = (command: UiCommand) => {
    setText(completeSlashCommand(text, command.name));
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
    setSending(true);
    try {
      const ok = await onSend(
        text,
        deliverAs,
        images.map((image) => ({ mimeType: image.mimeType, data: image.data })),
      );
      if (ok) {
        setText("");
        setImages([]);
      }
    } finally {
      setSending(false);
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
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
        event.preventDefault();
        const command = slash.items[activeIndex];
        if (command) complete(command);
        return;
      }
    }
    if (event.key !== "Enter" || event.shiftKey) return;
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
  const sendingLabel = history ? "Waking…" : "Sending…";
  const placeholder = !conv
    ? "Connecting to session…"
    : history
      ? "Send a message to wake this session…"
      : !ready
        ? "Session is offline"
        : busy
          ? "Steer the running turn (Enter) or queue a follow-up…"
          : "Send a message…";
  const hint = !conv
    ? "Waiting for the session snapshot…"
    : history
      ? "History session · sending a message wakes it automatically · Enter to send · Shift+Enter for newline"
      : !ready
        ? "Session is offline"
        : busy
          ? "Enter steers the running turn · Follow up queues for the next turn · Shift+Enter for newline"
          : "Enter to send · Shift+Enter for newline";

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
              setText(event.target.value);
              if (history) onWake();
            }}
            onFocus={() => {
              if (history) onWake();
            }}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            aria-label="Message"
            aria-autocomplete="list"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? COMMAND_MENU_ID : undefined}
            disabled={!ready || sending}
          />
          <div className="composer-actions">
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
            {busy ? (
              <>
                <button type="button" className="btn btn-danger-ghost" onClick={onAbort} title="Stop the agent (abort)">
                  <StopIcon size={12} /> Stop
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={!canSend}
                  onClick={() => void send("followUp")}
                  title="Queue as a follow-up after the current turn"
                >
                  Follow up
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!canSend}
                  onClick={() => void send("steer")}
                  title="Deliver now, steering the current turn"
                >
                  {sending ? (
                    <>
                      <span className="spinner spinner-xs" /> {sendingLabel}
                    </>
                  ) : (
                    "Steer"
                  )}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                disabled={!canSend}
                onClick={() => void send(undefined)}
                title="Send (Enter)"
              >
                {sending ? (
                  <>
                    <span className="spinner spinner-xs" /> {sendingLabel}
                  </>
                ) : (
                  <>
                    <SendIcon size={14} /> Send
                  </>
                )}
              </button>
            )}
          </div>
        </div>
        <div className="composer-hint">{hint}</div>
      </div>
    </div>
  );
}
