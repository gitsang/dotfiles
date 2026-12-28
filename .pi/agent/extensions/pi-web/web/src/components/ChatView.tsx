import { useEffect, useMemo, useRef } from "react";
import type { ConnectionState, ConversationState } from "../types.ts";
import { streamDraftText } from "../stream.ts";
import { ConversationItemView, StreamingMessage, isVisibleItem } from "./MessageItems.tsx";
import { PlusIcon } from "./Icons.tsx";

export interface ChatViewProps {
  conv: ConversationState | null;
  selected: boolean;
  conn: ConnectionState;
  hasSessions: boolean;
  onNewSession: () => void;
}

export function ChatView({ conv, selected, conn, hasSessions, onNewSession }: ChatViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);

  const stream = conv?.streaming ? streamDraftText(conv.streaming) : null;
  const streamText = stream?.text ?? "";
  const streamThinking = stream?.thinking ?? "";
  const hasStreamContent = streamText.length > 0 || streamThinking.length > 0;
  const visibleItems = useMemo(() => (conv ? conv.items.filter(isVisibleItem) : []), [conv]);
  const lastId = conv && conv.items.length > 0 ? conv.items[conv.items.length - 1].id : "";

  const tailKey = conv
    ? `${conv.sessionId}:${conv.items.length}:${lastId}:${streamText.length}:${streamThinking.length}:${conv.state}`
    : "";

  // Reset stickiness when the selected session changes.
  useEffect(() => {
    stickRef.current = true;
  }, [conv?.sessionId]);

  // Follow the tail while the user is scrolled near the bottom.
  useEffect(() => {
    if (!stickRef.current) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [tailKey]);

  if (!selected) {
    return (
      <div className="chat-view">
        <div className="chat-empty">
          <div className="empty-card">
            <div className="brand brand-lg">
              <span className="brand-mark">π</span>
              <span className="brand-name">pi-web</span>
            </div>
            <h2 className="empty-title">{hasSessions ? "No session selected" : "No sessions yet"}</h2>
            <p className="empty-text">
              {hasSessions
                ? "Pick a session from the sidebar to follow its conversation and control it from here."
                : "Start a pi session in a terminal (with the pi-web extension enabled) or start a daemon-owned session below."}
            </p>
            <div className="empty-actions">
              <button type="button" className="btn btn-primary" onClick={onNewSession}>
                <PlusIcon size={15} /> New session
              </button>
            </div>
            <p className="empty-hint">
              Terminal sessions show up here automatically once the pi-web daemon is running; older sessions on disk
              appear as history and wake up automatically when you send them a message.
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!conv) {
    return (
      <div className="chat-view">
        <div className="chat-empty">
          <div className="empty-card empty-loading">
            <span className="spinner spinner-lg" />
            <h2 className="empty-title">{conn === "reconnecting" ? "Reconnecting to session…" : "Loading session…"}</h2>
            <p className="empty-text">
              {conn === "reconnecting"
                ? "The live stream dropped. The browser retries automatically and reloads a fresh snapshot."
                : "Fetching the session snapshot from the daemon."}
            </p>
          </div>
        </div>
      </div>
    );
  }

  const history = conv.source === "history" || conv.state === "offline";
  const showNoMessages = visibleItems.length === 0 && !hasStreamContent && conv.state !== "busy";
  const compaction = conv.compaction;
  const compactionLabel =
    compaction?.reason === "manual"
      ? "Compacting context…"
      : compaction?.reason === "overflow"
        ? "Context overflow detected, auto-compacting…"
        : compaction
          ? "Auto-compacting…"
          : null;

  return (
    <div className="chat-view">
      <div className="chat-scroll" ref={scrollRef} onScroll={() => {
        const el = scrollRef.current;
        if (!el) return;
        stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}>
        <div className="chat-inner">
          {visibleItems.map((item) => (
            <ConversationItemView key={item.id} item={item} />
          ))}
          {hasStreamContent && !compaction && <StreamingMessage text={streamText} thinking={streamThinking} />}
          {compaction && compactionLabel ? (
            <div className="working-indicator compaction-indicator" role="status">
              <span className="spinner" />
              <span>{compactionLabel}</span>
            </div>
          ) : (
            conv.state === "busy" &&
            !hasStreamContent && (
              <div className="working-indicator">
                <span className="spinner" />
                <span>Agent is working…</span>
              </div>
            )
          )}
          {showNoMessages && (
            <div className="chat-blank-hint">
              {history
                ? "History session — send a prompt below and it wakes up automatically."
                : "No messages yet — send a prompt below to get started."}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
