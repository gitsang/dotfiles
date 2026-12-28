import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, KeyboardEvent } from "react";
import type { ConversationState, DeliverAs, PromptImage } from "../types.ts";
import type { ToastKind } from "./Toasts.tsx";
import { PaperclipIcon, SendIcon, StopIcon, XIcon } from "./Icons.tsx";

const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

interface AttachedImage extends PromptImage {
  id: number;
  name: string;
}

export interface ComposerProps {
  conv: ConversationState | null;
  onSend: (text: string, deliverAs: DeliverAs | undefined, images: PromptImage[]) => Promise<boolean>;
  onAbort: () => void;
  onResume: () => void;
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

export function Composer({ conv, onSend, onAbort, onResume, onToast }: ComposerProps) {
  const [text, setText] = useState("");
  const [images, setImages] = useState<AttachedImage[]>([]);
  const [sending, setSending] = useState(false);
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const imageSeq = useRef(0);

  const state = conv?.state ?? null;
  const busy = state === "busy";
  const offline = state === "offline";
  const ready = conv !== null && !offline;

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
  }, [conv?.sessionId]);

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
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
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
  const placeholder = !conv
    ? "Connecting to session…"
    : offline
      ? "Session is offline — resume it to send prompts"
      : busy
        ? "Steer the running turn (Enter) or queue a follow-up…"
        : "Send a message…";

  return (
    <div className="composer">
      <div className="composer-inner">
        {offline && (
          <div className="composer-offline">
            <span>Session is offline — resume it to continue the conversation.</span>
            <button type="button" className="btn btn-primary btn-sm" onClick={onResume}>
              Resume in web
            </button>
          </div>
        )}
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
        <div className="composer-row">
          <textarea
            ref={textRef}
            className="composer-input"
            rows={1}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            aria-label="Message"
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
                  Steer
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
                <SendIcon size={14} /> Send
              </button>
            )}
          </div>
        </div>
        <div className="composer-hint">
          {!conv
            ? "Waiting for the session snapshot…"
            : offline
              ? "Offline · resume in web to continue"
              : busy
                ? "Enter steers the running turn · Follow up queues for the next turn · Shift+Enter for newline"
                : "Enter to send · Shift+Enter for newline"}
        </div>
      </div>
    </div>
  );
}
