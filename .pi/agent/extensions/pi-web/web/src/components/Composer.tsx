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
import { ArrowUp, Paperclip, Square, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandItem, CommandList } from "@/components/ui/command";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { IconButton } from "./kit/IconButton.tsx";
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
  const menuRef = useRef<HTMLDivElement | null>(null);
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
  // cmdk selects by item `value`: the textarea's highlight index and cmdk's
  // controlled value are the same fact, so arrow keys / hover agree.
  const activeValue = slash.items[activeIndex] ? normalizeCommandName(slash.items[activeIndex].name) : "";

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

  // Keep the highlighted row visible in a long slash list. cmdk only scrolls on
  // its own value paths (its combobox input, pointer moves); here the textarea
  // owns the arrows and drives the controlled `value`, so the scroll box (the
  // command root) follows the highlight itself. Rows are looked up by index: we
  // render them in `slash.items` order, and cmdk's `aria-selected` lands a render
  // later than this effect.
  useEffect(() => {
    if (!menuOpen) return;
    const rows = menuRef.current?.querySelectorAll('[role="option"]');
    rows?.[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [menuOpen, activeIndex, text]);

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
      <div className="mx-auto flex w-full max-w-[var(--chat-w)] flex-col gap-2">
        {images.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {images.map((image) => (
              <div
                className="relative size-14 overflow-hidden rounded-lg border border-input bg-background"
                key={image.id}
              >
                <img
                  className="block size-full object-cover"
                  src={`data:${image.mimeType};base64,${image.data}`}
                  alt={image.name}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="absolute top-0.5 right-0.5 size-[18px] rounded-full bg-scrim-strong p-0 text-on-scrim hover:bg-scrim-strong hover:text-on-scrim"
                  aria-label={`Remove ${image.name}`}
                  onClick={() => setImages((prev) => prev.filter((entry) => entry.id !== image.id))}
                >
                  <X size={11} aria-hidden="true" />
                </Button>
              </div>
            ))}
          </div>
        )}
        {queued.length > 0 && (
          <div className="flex max-h-[108px] flex-col gap-1 overflow-y-auto" role="status" aria-label="Queued messages">
            {queued.map((row) => (
              <div
                className="flex min-w-0 items-center gap-1.5 text-[12px] text-muted-foreground"
                key={`${row.mode}-${row.position}`}
                data-queue-mode={row.mode}
              >
                <Badge
                  variant="secondary"
                  className={cn(
                    "h-auto shrink-0 rounded-full border px-1.5 py-0 text-[10px] leading-[1.5] font-normal whitespace-nowrap",
                    row.mode === "steer"
                      ? "border-primary-border bg-primary-soft text-primary"
                      : row.mode === "follow-up"
                        ? "border-warning-border bg-warning-soft text-warning-foreground"
                        : "border-input bg-accent text-muted-foreground",
                  )}
                >
                  {row.mode} {row.position}
                </Badge>
                <span className="min-w-0 truncate" title={row.text}>
                  {row.text}
                </span>
              </div>
            ))}
          </div>
        )}
        {menuOpen && (
          <Command
            ref={menuRef}
            id={COMMAND_MENU_ID}
            value={activeValue}
            onValueChange={(next) => {
              const index = slash.items.findIndex((command) => normalizeCommandName(command.name) === next);
              if (index >= 0) setMenuIndex(index);
            }}
            shouldFilter={false}
            // The listbox / option roles and `aria-selected` are cmdk's; the
            // textarea keeps focus, so the four key handlers above drive the
            // controlled `value` instead of cmdk's own combobox input.
            //
            // The scroll box is this root, not `CommandList`: cmdk pins
            // `tabIndex={-1}` on the listbox (after spreading our props) but
            // spreads them *after* its own root `tabIndex`, so only the root can
            // be the keyboard-reachable scroll region a long list needs
            // (axe `scrollable-region-focusable`).
            tabIndex={0}
            className="h-auto max-h-[min(38vh,300px)] w-full gap-0.5 overflow-y-auto rounded-lg border border-input bg-popover p-1 shadow-[var(--shadow-pop)]"
          >
            <CommandList label="Slash commands" className="max-h-none overflow-x-visible overflow-y-visible p-0">
              {slash.items.map((command, index) => (
                <CommandItem
                  key={normalizeCommandName(command.name)}
                  value={normalizeCommandName(command.name)}
                  onSelect={() => complete(command)}
                  // Keep focus (and the caret) in the textarea while picking.
                  onMouseDown={(event) => event.preventDefault()}
                  className={cn(
                    "h-auto w-full items-baseline justify-start gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] leading-[1.4] text-foreground max-[820px]:min-h-10 [&>svg]:hidden",
                    index === activeIndex && "bg-accent shadow-[inset_2px_0_0_var(--accent)]",
                  )}
                >
                  <span className="shrink-0 font-mono text-[12px] text-primary">
                    /{normalizeCommandName(command.name)}
                  </span>
                  {command.description ? (
                    <span className="command-desc min-w-0 flex-auto truncate text-muted-foreground">
                      {command.description}
                    </span>
                  ) : null}
                  <span className="ml-auto shrink-0 text-[10.5px] tracking-[0.04em] uppercase text-faint">
                    {command.source}
                  </span>
                </CommandItem>
              ))}
            </CommandList>
          </Command>
        )}
        <div className="composer-row flex flex-col items-stretch gap-1 rounded-xl border border-input bg-background px-2.5 pt-2 pr-2 pb-1.5 transition-colors focus-within:border-primary-strong">
          {/* shadcn `Textarea`; `.composer-input` stays the 16px-on-phones hook
              (iOS zooms the page in for a focused field below 16px). */}
          <Textarea
            ref={textRef}
            className="composer-input min-h-6 max-h-[220px] w-full resize-none rounded-none border-0 bg-transparent px-0 py-1 text-[13.5px] leading-[1.5] placeholder:text-faint focus-visible:border-0 focus-visible:ring-0 md:text-[13.5px] md:leading-[1.5]"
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
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
            <IconButton
              label="Attach images"
              icon={<Paperclip />}
              className="composer-attach"
              disabled={!ready || sending}
              onClick={() => fileRef.current?.click()}
            />
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={onFilesPicked} />
            <div className="ml-auto flex min-w-0 flex-[0_1_auto] flex-wrap items-center justify-end gap-1.5">
              <ModelMenu
                model={model}
                models={models}
                disabled={!interactive}
                onSelect={onSetModel}
                onRefresh={onRefreshModels}
              />
              <ThinkingMenu level={thinkingLevel} disabled={!interactive} onSelect={onSetThinking} />
              {busy ? (
                <IconButton
                  label={stopTitle}
                  tooltip={stopTitle}
                  variant="destructive"
                  icon={<Square size={12} fill="currentColor" aria-hidden="true" />}
                  className="composer-stop"
                  onClick={onAbort}
                />
              ) : (
                <IconButton
                  label={sending ? sendingLabel : "Send"}
                  tooltip={sending ? sendingLabel : sendTitle}
                  variant="default"
                  icon={sending ? <span className="spinner spinner-xs" aria-hidden="true" /> : <ArrowUp />}
                  className="composer-send"
                  disabled={!canSend}
                  onClick={() => void send(undefined)}
                  // Keep focus (and the soft keyboard) in the textarea: the send
                  // button is the primary action on touch, where Enter is bound
                  // to newline by the user's TUI keymap.
                  onMouseDown={(event) => event.preventDefault()}
                />
              )}
            </div>
          </div>
        </div>
        {hasStatusSlot ? (
          <PluginSlot name="composer.status" host={statusHost} />
        ) : (
          // `.composer-hint` is a plugin-facing hook: `pi-statusline` renders its
          // own fallback with the same class, so the rule stays in `styles.css`.
          <div className="composer-hint">{hint}</div>
        )}
      </div>
    </div>
  );
}
