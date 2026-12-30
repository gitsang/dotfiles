import { memo, useCallback, useRef, useState } from "react";
import type {
  AssistantItem,
  CompactionItem,
  ConversationItem,
  CustomItem,
  ToolItem,
  UserItem,
} from "../types.ts";
import { ApiError, describeError, getEntryFull } from "../api.ts";
import { formatBytes, formatClock, formatCost, formatTokens } from "../format.ts";
import { fullOutputCache, fullOutputKey, loadFullToolOutput } from "../fulloutput.ts";
import { Markdown } from "./Markdown.tsx";
import { ToolCard } from "./ToolCard.tsx";
import { ImageGrid } from "./ImageGrid.tsx";

function ThinkingBlock({ thinking, redacted, live }: { thinking: string; redacted?: boolean; live?: boolean }) {
  return (
    <details className={`thinking-block${live ? " thinking-live" : ""}`}>
      <summary>
        <span className="thinking-label">
          Thinking{live ? "…" : ""}
          {redacted ? " (redacted)" : ""}
        </span>
      </summary>
      <div className="thinking-text">{thinking || (redacted ? "Reasoning redacted by the provider." : "")}</div>
    </details>
  );
}

function UserMessage({ item }: { item: UserItem }) {
  return (
    <article className="msg msg-user" data-item-id={item.id}>
      <div className="msg-head">
        <span className="msg-role">You</span>
        {/* Local optimistic echo: sent, but pi has not reported it back yet (R1). */}
        {item.pending === true && <span className="msg-pending">sending…</span>}
        {item.timestamp !== null && <span className="msg-time">{formatClock(item.timestamp)}</span>}
      </div>
      <div className="bubble user-bubble">
        {item.text && <div className="plain-text">{item.text}</div>}
        <ImageGrid images={item.images} />
      </div>
    </article>
  );
}

function AssistantMessage({ item }: { item: AssistantItem }) {
  const hasError = Boolean(item.errorMessage);
  if (item.blocks.length === 0 && !hasError) return null;
  return (
    <article className="msg msg-assistant" data-item-id={item.id}>
      <div className="msg-head">
        <span className="msg-role">Assistant</span>
        {item.model?.model && (
          <span className="msg-model" title={`${item.model.provider}/${item.model.model}`}>
            {item.model.model}
          </span>
        )}
        {item.timestamp !== null && <span className="msg-time">{formatClock(item.timestamp)}</span>}
      </div>
      <div className="bubble assistant-bubble">
        {item.blocks.map((block, index) =>
          block.type === "thinking" ? (
            <ThinkingBlock key={index} thinking={block.thinking} redacted={block.redacted} />
          ) : block.text.trim() ? (
            <Markdown key={index} text={block.text} />
          ) : null,
        )}
        {hasError && <div className="msg-error">{item.errorMessage}</div>}
      </div>
      {item.usage && (item.usage.totalTokens > 0 || item.usage.costTotal > 0) && (
        <div className="msg-foot">
          {item.usage.totalTokens > 0 && <span>{formatTokens(item.usage.totalTokens)} tok</span>}
          {item.usage.costTotal > 0 && <span>{formatCost(item.usage.costTotal)}</span>}
        </div>
      )}
    </article>
  );
}

/**
 * Custom / shell message. When the server capped this entry's text
 * (`item.truncated`, 方案 A) a hint with the kept/total size is shown above the
 * kept prefix, and clicking it loads the full text once through
 * `GET /api/sessions/:id/entries/:entryRef/full` (same path as `ToolCard`).
 */
function CustomMessage({ item, sessionId }: { item: CustomItem; sessionId: string }) {
  const isShell = item.customType === "bash";
  const truncation = item.truncated;
  const entryRef = truncation?.entryRef ?? "";
  const cacheKey = entryRef ? fullOutputKey(sessionId, entryRef) : "";
  const [loadedText, setLoadedText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadingRef = useRef(false);
  // A previous expand (or the shared cache) already has the full output.
  const fullText = loadedText ?? (cacheKey ? fullOutputCache.get(cacheKey) : null);
  const showTruncatedHint = Boolean(truncation) && fullText === null;
  const text = fullText ?? item.text;

  const handleLoadFull = useCallback(() => {
    if (!entryRef || loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setLoadError(null);
    void loadFullToolOutput({ sessionId, entryRef, fetchEntry: getEntryFull })
      .then((value) => {
        loadingRef.current = false;
        setLoading(false);
        setLoadedText(value);
      })
      .catch((error: unknown) => {
        loadingRef.current = false;
        setLoading(false);
        if (error instanceof ApiError && error.status === 401) return;
        setLoadError(describeError(error, "Could not load full output"));
      });
  }, [entryRef, sessionId]);

  return (
    <article className="msg msg-custom" data-item-id={item.id}>
      <div className="msg-head">
        <span className="msg-role">{isShell ? "Shell" : item.customType}</span>
        {item.timestamp !== null && <span className="msg-time">{formatClock(item.timestamp)}</span>}
      </div>
      <div className="bubble custom-bubble">
        {showTruncatedHint && truncation && (
          <div className="tool-truncated">
            <span className="tool-truncated-note">
              output truncated — {formatBytes(truncation.originalBytes)} total, {formatBytes(truncation.keptBytes)} kept
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-sm tool-truncated-btn"
              onClick={handleLoadFull}
              disabled={loading}
            >
              {loading ? (
                <>
                  <span className="spinner" /> Loading full output…
                </>
              ) : loadError ? (
                "Retry loading full output"
              ) : (
                "Click to load full output"
              )}
            </button>
            {loadError && (
              <span className="tool-truncated-error" role="alert">
                {loadError}
              </span>
            )}
          </div>
        )}
        {isShell ? <pre className="plain-pre">{text}</pre> : <Markdown text={text} />}
        <ImageGrid images={item.images} />
      </div>
    </article>
  );
}

function CompactionDivider({ item }: { item: CompactionItem }) {
  return (
    <div className="compaction-divider" data-item-id={item.id}>
      <div className="compaction-line" />
      <details className="compaction-details">
        <summary>
          Context compacted{item.tokensBefore !== undefined ? ` · ${formatTokens(item.tokensBefore)} tokens` : ""}
        </summary>
        {item.summary ? (
          <div className="compaction-summary">
            <Markdown text={item.summary} />
          </div>
        ) : null}
      </details>
      <div className="compaction-line" />
    </div>
  );
}

/** True when an item produces visible output (empty assistant stubs are hidden). */
export function isVisibleItem(item: ConversationItem): boolean {
  if (item.kind === "assistant") return item.blocks.length > 0 || Boolean(item.errorMessage);
  return true;
}

export const ConversationItemView = memo(function ConversationItemView({
  item,
  sessionId,
}: {
  item: ConversationItem;
  /** Session id, needed to fetch a truncated tool/custom output in full. */
  sessionId: string;
}) {
  switch (item.kind) {
    case "user":
      return <UserMessage item={item} />;
    case "assistant":
      return <AssistantMessage item={item} />;
    case "tool":
      return <ToolCard item={item as ToolItem} sessionId={sessionId} />;
    case "custom":
      return <CustomMessage item={item} sessionId={sessionId} />;
    case "compaction":
      return <CompactionDivider item={item} />;
  }
});

/** In-progress assistant message assembled from `message_delta` frames. */
export function StreamingMessage({ text, thinking }: { text: string; thinking: string }) {
  return (
    <article className="msg msg-assistant msg-streaming">
      <div className="msg-head">
        <span className="msg-role">Assistant</span>
        <span className="msg-streaming-tag">
          <span className="spinner" /> streaming
        </span>
      </div>
      <div className="bubble assistant-bubble">
        {thinking && <ThinkingBlock thinking={thinking} live />}
        {text && <Markdown text={text} />}
        {text && (
          <div className="stream-caret" aria-hidden="true">
            <span className="stream-cursor" />
          </div>
        )}
      </div>
    </article>
  );
}
