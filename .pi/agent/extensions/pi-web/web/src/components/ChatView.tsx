import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ConnectionState, ConversationItem, ConversationState } from "../types.ts";
import { streamDraftText } from "../stream.ts";
import { buildTurns, pickActiveTurnKey, turnNavEntries, type TurnAnchor } from "../turns.ts";
import { ConversationItemView, StreamingMessage, isVisibleItem } from "./MessageItems.tsx";
import { TurnNav } from "./TurnNav.tsx";
import { TurnProcess } from "./TurnProcess.tsx";
import { PlusIcon } from "./Icons.tsx";

export interface ChatViewProps {
  conv: ConversationState | null;
  selected: boolean;
  conn: ConnectionState;
  hasSessions: boolean;
  onNewSession: () => void;
  hasMoreOlder: boolean;
  loadingOlder: boolean;
  olderError: string | null;
  onLoadOlder: () => void;
}

interface ScrollMetrics {
  sessionId: string;
  firstItemId: string;
  firstItemOffset: number | null;
  lastItemId: string;
  count: number;
  scrollHeight: number;
}

function findItemOffset(container: HTMLElement, itemId: string): number | null {
  if (!itemId) return null;
  const nodes = container.querySelectorAll<HTMLElement>("[data-item-id]");
  const containerTop = container.getBoundingClientRect().top;
  for (const node of nodes) {
    if (node.dataset.itemId === itemId) {
      return node.getBoundingClientRect().top - containerTop + container.scrollTop;
    }
  }
  return null;
}

const NO_ITEMS: ConversationItem[] = [];

/** Content-relative tops of every rendered turn anchor, in DOM (visual) order. */
function collectTurnAnchors(container: HTMLElement): TurnAnchor[] {
  const containerTop = container.getBoundingClientRect().top;
  const anchors: TurnAnchor[] = [];
  for (const node of container.querySelectorAll<HTMLElement>("[data-turn-key]")) {
    const key = node.dataset.turnKey;
    if (!key) continue;
    anchors.push({ key, top: node.getBoundingClientRect().top - containerTop + container.scrollTop });
  }
  return anchors;
}

function findTurnAnchor(container: HTMLElement, key: string): HTMLElement | null {
  for (const node of container.querySelectorAll<HTMLElement>("[data-turn-key]")) {
    if (node.dataset.turnKey === key) return node;
  }
  return null;
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function ChatView({
  conv,
  selected,
  conn,
  hasSessions,
  onNewSession,
  hasMoreOlder,
  loadingOlder,
  olderError,
  onLoadOlder,
}: ChatViewProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const restoringRef = useRef(false);
  const prevMetricsRef = useRef<ScrollMetrics | null>(null);
  const autoLoadKeyRef = useRef("");

  const stream = conv?.streaming ? streamDraftText(conv.streaming) : null;
  const streamText = stream?.text ?? "";
  const streamThinking = stream?.thinking ?? "";
  const hasStreamContent = streamText.length > 0 || streamThinking.length > 0;
  // Memoised on `items` (not `conv`): streaming deltas replace the state object
  // but keep the item array, so turns are only rebuilt when items really change.
  const items = conv?.items ?? NO_ITEMS;
  const visibleItems = useMemo(() => items.filter(isVisibleItem), [items]);
  const turns = useMemo(() => buildTurns(visibleItems), [visibleItems]);
  const navEntries = useMemo(() => turnNavEntries(turns), [turns]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const activeRafRef = useRef(0);
  const firstId = visibleItems[0]?.id ?? "";
  const lastId = visibleItems.length > 0 ? visibleItems[visibleItems.length - 1].id : "";
  const visibleCount = visibleItems.length;
  const hasConv = conv !== null;

  // Pre-paint layout work: restore scroll after prepends, follow the tail when
  // stuck to the bottom, and refresh the stored scroll metrics.
  useLayoutEffect(() => {
    if (!selected || !conv) {
      prevMetricsRef.current = null;
      return;
    }
    const el = scrollRef.current;
    if (!el) return;

    const prev = prevMetricsRef.current;
    const sessionChanged = !prev || prev.sessionId !== conv.sessionId;
    if (sessionChanged) {
      stickRef.current = true;
      restoringRef.current = false;
      autoLoadKeyRef.current = "";
    }

    const isPrepend =
      !sessionChanged &&
      prev !== null &&
      visibleCount > prev.count &&
      prev.firstItemId !== firstId &&
      prev.lastItemId === lastId;

    if (isPrepend) {
      restoringRef.current = true;
      if (stickRef.current) {
        el.scrollTop = el.scrollHeight;
      } else {
        const anchorOffset = findItemOffset(el, prev.firstItemId);
        if (anchorOffset !== null && prev.firstItemOffset !== null) {
          el.scrollTop = Math.max(0, el.scrollTop + (anchorOffset - prev.firstItemOffset));
        } else {
          const delta = el.scrollHeight - prev.scrollHeight;
          if (delta > 0) el.scrollTop += delta;
        }
      }
      requestAnimationFrame(() => {
        restoringRef.current = false;
      });
    } else if (stickRef.current) {
      el.scrollTop = el.scrollHeight;
    }

    prevMetricsRef.current = {
      sessionId: conv.sessionId,
      firstItemId: firstId,
      firstItemOffset: findItemOffset(el, firstId),
      lastItemId: lastId,
      count: visibleCount,
      scrollHeight: el.scrollHeight,
    };
  }, [conv, selected, firstId, lastId, visibleCount, hasMoreOlder, loadingOlder, olderError]);

  // --- right-hand turn navigation -----------------------------------------
  // Active turn tracking is rAF-throttled: scroll events are frequent, so the
  // measurement + state update runs at most once per frame and only re-renders
  // when the active turn actually changes.
  const refreshActiveTurn = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const anchors = collectTurnAnchors(el);
    const next = pickActiveTurnKey(anchors, {
      scrollTop: el.scrollTop,
      viewportHeight: el.clientHeight,
      scrollHeight: el.scrollHeight,
    });
    setActiveKey((prev) => (prev === next ? prev : next));
  }, []);

  const scheduleActiveTurn = useCallback(() => {
    if (activeRafRef.current) return;
    activeRafRef.current = requestAnimationFrame(() => {
      activeRafRef.current = 0;
      refreshActiveTurn();
    });
  }, [refreshActiveTurn]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    scheduleActiveTurn();
    if (restoringRef.current) return;
    if (el.scrollTop <= 100 && hasMoreOlder && !loadingOlder && !olderError) {
      onLoadOlder();
    }
  }, [hasMoreOlder, loadingOlder, olderError, onLoadOlder, scheduleActiveTurn]);

  useEffect(
    () => () => {
      if (activeRafRef.current) {
        cancelAnimationFrame(activeRafRef.current);
        activeRafRef.current = 0;
      }
    },
    [],
  );

  // Re-measure when the turn list, the session or the viewport changes.
  useEffect(() => {
    if (!selected || !hasConv) {
      setActiveKey(null);
      return;
    }
    scheduleActiveTurn();
  }, [selected, hasConv, conv?.sessionId, turns, scheduleActiveTurn]);

  useEffect(() => {
    if (!selected || !hasConv) return;
    window.addEventListener("resize", scheduleActiveTurn);
    return () => window.removeEventListener("resize", scheduleActiveTurn);
  }, [selected, hasConv, scheduleActiveTurn]);

  const jumpToTurn = useCallback((key: string) => {
    const el = scrollRef.current;
    if (!el) return;
    const node = findTurnAnchor(el, key);
    if (!node) return;
    const containerTop = el.getBoundingClientRect().top;
    const top = node.getBoundingClientRect().top - containerTop + el.scrollTop - 12;
    setActiveKey(key);
    el.scrollTo({ top: Math.max(0, top), behavior: prefersReducedMotion() ? "auto" : "smooth" });
  }, []);

  // Fill short conversations: keep requesting older pages until the viewport
  // has enough content or the server reports no more history.
  useEffect(() => {
    if (!selected || !conv) return;
    if (!hasMoreOlder || loadingOlder || olderError) return;
    const el = scrollRef.current;
    if (!el) return;
    if (el.scrollHeight > el.clientHeight + 100) return;
    const key = `${conv.sessionId}:${conv.olderCursor ?? ""}:${visibleCount}:${firstId}`;
    if (autoLoadKeyRef.current === key) return;
    autoLoadKeyRef.current = key;
    onLoadOlder();
  }, [selected, conv, hasMoreOlder, loadingOlder, olderError, onLoadOlder, visibleCount, firstId]);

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
  const showNoMessages =
    visibleItems.length === 0 &&
    !hasStreamContent &&
    conv.state !== "busy" &&
    !hasMoreOlder &&
    !loadingOlder &&
    !olderError;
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
      <div className="chat-scroll" ref={scrollRef} onScroll={handleScroll}>
        <div className="chat-inner">
          {loadingOlder && (
            <div className="chat-history-banner chat-history-loading" role="status" aria-live="polite">
              <span className="spinner" />
              <span>Loading older messages…</span>
            </div>
          )}
          {!loadingOlder && olderError && (
            <div className="chat-history-banner chat-history-error" role="alert">
              <span>{olderError}</span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={onLoadOlder}>
                Retry
              </button>
            </div>
          )}
          {!loadingOlder && !olderError && hasMoreOlder && (
            <div className="chat-history-banner chat-history-more">
              <button type="button" className="chat-history-more-btn" onClick={onLoadOlder}>
                Load older messages
              </button>
            </div>
          )}
          {turns.map((turn) => (
            <section className="turn" key={turn.key} data-turn-key={turn.key} data-turn-index={turn.index}>
              {turn.user && <ConversationItemView item={turn.user} sessionId={conv.sessionId} />}
              <TurnProcess turn={turn} sessionId={conv.sessionId} />
              {turn.answer.map((item) => (
                <ConversationItemView key={item.id} item={item} sessionId={conv.sessionId} />
              ))}
            </section>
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
      <TurnNav entries={navEntries} activeKey={activeKey} onJump={jumpToTurn} />
    </div>
  );
}
