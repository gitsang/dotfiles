import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ConnectionState, ConversationItem, ConversationState } from "../types.ts";
import { streamDraftText } from "../stream.ts";
import { buildTurns, isTurnRunning, pickActiveTurnKey, turnNavEntries, type TurnAnchor } from "../turns.ts";
import { ConversationItemView, StreamingMessage, isVisibleItem } from "./MessageItems.tsx";
import { TurnNav } from "./TurnNav.tsx";
import { TurnProcess } from "./TurnProcess.tsx";
import { ArrowDown as ArrowDownIcon, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { Btn } from "./kit/Btn.tsx";
import { useFoldVersion } from "./useFold.ts";

/** Empty / loading screen card: one centered shadcn `Card`, `min(440px,100%)` wide. */
const SCREEN_CARD_CLASS =
  "w-[min(440px,100%)] items-center gap-2.5 rounded-[14px] border border-border px-6 py-7 text-center ring-0";
/** Same card while something is still loading (dashed edge). */
const SCREEN_CARD_LOADING_CLASS = `${SCREEN_CARD_CLASS} border-dashed`;

export interface ChatViewProps {
  conv: ConversationState | null;
  selected: boolean;
  /** Selected session is still a `starting` launch placeholder (no stream yet). */
  starting?: boolean;
  conn: ConnectionState;
  hasSessions: boolean;
  onStartCli: () => void;
  onImport: () => void;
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

/** Distance (px) from the bottom that still counts as "following the tail". */
const STICK_THRESHOLD_PX = 80;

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
  starting = false,
  conn,
  hasSessions,
  onStartCli,
  onImport,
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
  /** Mirrors `stickRef` as state so the "jump to latest" button can render. */
  const [atBottom, setAtBottom] = useState(true);
  const firstId = visibleItems[0]?.id ?? "";
  const lastId = visibleItems.length > 0 ? visibleItems[visibleItems.length - 1].id : "";
  const visibleCount = visibleItems.length;
  const hasConv = conv !== null;
  // Any fold click can change the content height without touching `conv`.
  const foldVersion = useFoldVersion();
  const lastTurnIndex = turns.length - 1;

  // Pre-paint layout work: restore scroll after prepends, follow the tail when
  // stuck to the bottom, and refresh the stored scroll metrics.
  useLayoutEffect(() => {
    if (!selected || !conv) {
      prevMetricsRef.current = null;
      setAtBottom(true);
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
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD_PX;
    setAtBottom((prev) => (prev === nearBottom ? prev : nearBottom));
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
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD_PX;
    stickRef.current = nearBottom;
    setAtBottom((prev) => (prev === nearBottom ? prev : nearBottom));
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

  // A fold toggle changes the content height without a `conv` change. Re-measure
  // the follow state (never `scrollTop`: the fold header must not move out from
  // under the pointer) so expanding an old turn above the tail drops `stickRef`
  // before the next streaming delta would yank the view back down.
  useLayoutEffect(() => {
    if (!selected || !conv) return;
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD_PX;
    stickRef.current = nearBottom;
    setAtBottom((prev) => (prev === nearBottom ? prev : nearBottom));
    scheduleActiveTurn();
  }, [foldVersion, scheduleActiveTurn]);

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

  /** Back to the tail and follow it again (the transcript was scrolled up). */
  const jumpToLatest = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = true;
    setAtBottom(true);
    el.scrollTo({ top: el.scrollHeight, behavior: prefersReducedMotion() ? "auto" : "smooth" });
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

  // Empty / loading screens share one centered shadcn `Card`: `min(440px, 100%)`
  // wide, token surface, dashed edge while something is still loading.
  const emptyScreen = (card: ReactNode) => (
    <div className="flex min-h-0 min-w-0 flex-1 flex-row">
      <div className="flex flex-1 items-center justify-center overflow-y-auto p-6">{card}</div>
    </div>
  );

  if (!selected) {
    return emptyScreen(
      <Card className={SCREEN_CARD_CLASS}>
        <div className="inline-flex items-center gap-2 font-semibold tracking-[0.01em]">
          <span className="inline-flex size-[30px] items-center justify-center rounded-[9px] bg-primary text-[19px] leading-none font-bold text-primary-foreground">
            π
          </span>
          <span className="text-[19px] leading-none font-semibold">pi-web</span>
        </div>
        <h2 className="mt-1 text-base font-semibold">{hasSessions ? "No session selected" : "No sessions yet"}</h2>
        <p className="text-[13px] text-muted-foreground">
          {hasSessions
            ? "Pick a live session to follow its conversation and control it from here."
            : "Start a pi CLI session in tmux, or import an existing session from disk."}
        </p>
        <div className="mt-1.5 flex gap-2">
          <Btn variant="default" size="default" onClick={onStartCli}>
            <Plus size={15} aria-hidden="true" /> Start CLI
          </Btn>
          <Btn variant="ghost" size="default" onClick={onImport}>
            Import session
          </Btn>
        </div>
        <p className="mt-1.5 text-[11.5px] leading-[1.5] text-faint">
          pi-web follows pi CLI/TUI processes that load the pi-web extension and connect to this daemon. Sessions
          show up here while they are live; saved sessions can be imported from disk.
        </p>
      </Card>,
    );
  }

  if (!conv) {
    if (starting) {
      return emptyScreen(
        <Card className={SCREEN_CARD_LOADING_CLASS}>
          <span className="spinner spinner-lg" />
          <h2 className="mt-1 text-base font-semibold">Starting pi CLI…</h2>
          <p className="text-[13px] text-muted-foreground">
            Waiting for the new pi process to connect to the pi-web daemon.
          </p>
        </Card>,
      );
    }
    return emptyScreen(
      <Card className={SCREEN_CARD_LOADING_CLASS}>
        <span className="spinner spinner-lg" />
        <h2 className="mt-1 text-base font-semibold">
          {conn === "reconnecting" ? "Reconnecting to session…" : "Loading session…"}
        </h2>
        <p className="text-[13px] text-muted-foreground">
          {conn === "reconnecting"
            ? "The live stream dropped. The browser retries automatically and reloads a fresh snapshot."
            : "Fetching the session snapshot from the daemon."}
        </p>
      </Card>,
    );
  }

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
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-row">
      {/* `.chat-scroll` / `.chat-inner` stay CSS hooks: the transcript owns the
          scrollbox (`overscroll-behavior: contain`, `overflow-anchor: none` for
          the manual prepend restoration) and the narrow/keyboard-offset paddings
          live in the global mobile layer. */}
      <div className="chat-scroll" ref={scrollRef} onScroll={handleScroll}>
        <div className="chat-inner mx-auto flex w-full max-w-[var(--chat-w)] flex-col gap-4 px-5 pt-5 pb-7">
          {loadingOlder && (
            <div
              className="flex min-h-7 items-center justify-center gap-2 text-center text-[12px] text-muted-foreground"
              role="status"
              aria-live="polite"
            >
              <span className="spinner" />
              <span>Loading older messages…</span>
            </div>
          )}
          {!loadingOlder && olderError && (
            <div
              className="flex min-h-7 flex-wrap items-center justify-center gap-2 text-center text-[12px] text-destructive-foreground"
              role="alert"
            >
              <span>{olderError}</span>
              <Btn variant="ghost" size="sm" onClick={onLoadOlder}>
                Retry
              </Btn>
            </div>
          )}
          {!loadingOlder && !olderError && hasMoreOlder && (
            <div className="flex min-h-7 items-center justify-center py-0.5 text-center">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-[12px] font-normal text-faint hover:bg-accent hover:text-foreground"
                onClick={onLoadOlder}
              >
                Load older messages
              </Button>
            </div>
          )}
          {turns.map((turn, index) => (
            <section className="flex min-w-0 flex-col gap-4" key={turn.key} data-turn-key={turn.key} data-turn-index={turn.index}>
              {turn.opener && <ConversationItemView item={turn.opener} sessionId={conv.sessionId} opener />}
              <TurnProcess
                turn={turn}
                sessionId={conv.sessionId}
                running={isTurnRunning(turn, index === lastTurnIndex, conv.state === "busy")}
              />
              {turn.answer.map((item) => (
                <ConversationItemView key={item.id} item={item} sessionId={conv.sessionId} />
              ))}
            </section>
          ))}
          {hasStreamContent && !compaction && <StreamingMessage text={streamText} thinking={streamThinking} />}
          {compaction && compactionLabel ? (
            <div
              className="flex items-center gap-2 py-0.5 text-[12.5px] text-primary"
              role="status"
            >
              <span className="spinner" />
              <span>{compactionLabel}</span>
            </div>
          ) : (
            conv.state === "busy" &&
            !hasStreamContent && (
              <div className="flex items-center gap-2 py-0.5 text-[12.5px] text-muted-foreground">
                <span className="spinner" />
                <span>Agent is working…</span>
              </div>
            )
          )}
          {showNoMessages && (
            <div className="py-[18px] text-center text-[12.5px] text-faint">
              No messages yet — send a prompt below to get started.
            </div>
          )}
        </div>
      </div>
      {!atBottom && visibleItems.length > 0 && (
        <Button
          type="button"
          variant="outline"
          className={cn(
            "chat-jump-latest absolute right-[calc(var(--turn-nav-w)+14px)] bottom-3.5 z-[15] h-10 min-w-10 gap-[5px] rounded-full px-3 text-[12px] font-normal text-muted-foreground",
            "shadow-[var(--shadow-pop)] hover:bg-accent hover:text-foreground",
          )}
          onClick={jumpToLatest}
          title="Jump to the latest message"
          aria-label="Jump to the latest message"
        >
          <ArrowDownIcon size={15} aria-hidden="true" />
          <span className="chat-jump-latest-label">Latest</span>
        </Button>
      )}
      <TurnNav entries={navEntries} activeKey={activeKey} onJump={jumpToTurn} />
    </div>
  );
}
