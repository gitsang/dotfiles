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
import { formatBytes, formatClock, formatCost, formatTokens, hashString } from "../format.ts";
import { fullOutputCache, fullOutputKey, loadFullToolOutput } from "../fulloutput.ts";
import { customFoldKey, thinkingFoldKey } from "../collapse.ts";
import { firstLinePreview, isFoldableCustomText, summarizeThinking, textSizeLabel } from "../turns.ts";
import { Markdown } from "./Markdown.tsx";
import { ToolCard } from "./ToolCard.tsx";
import { ImageGrid } from "./ImageGrid.tsx";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { Btn } from "./kit/Btn.tsx";
import { useFoldValue } from "./useFold.ts";

/**
 * Thinking block: collapsed by default into a one-line summary (first line +
 * size). The expand/collapse choice of a landed message is remembered per
 * session + item in the fold store; the streaming block keeps local state.
 * `<details>`/`<summary>` gives native keyboard support and exposes the
 * expanded state to assistive tech.
 */
function ThinkingBlock({
  thinking,
  redacted,
  live,
  sessionId,
  itemId,
  index,
}: {
  thinking: string;
  redacted?: boolean;
  live?: boolean;
  /** Present on landed messages: binds the open state to the fold store. */
  sessionId?: string;
  itemId?: string;
  index?: number;
}) {
  const foldKey = sessionId && itemId !== undefined && index !== undefined ? thinkingFoldKey(itemId, index) : "";
  const [storedOpen, setStoredOpen] = useFoldValue(sessionId ?? "", foldKey, false);
  const [localOpen, setLocalOpen] = useState(false);
  const controlled = Boolean(foldKey);
  const open = controlled ? storedOpen : localOpen;
  const { preview, meta } = summarizeThinking(thinking, redacted === true);
  const toggle = () => (controlled ? setStoredOpen(!storedOpen) : setLocalOpen(!localOpen));
  return (
    <details className={`thinking-block${live ? " thinking-live" : ""}`} open={open}>
      <summary
        onClick={(event) => {
          // Controlled `<details>`: toggle ourselves so the state can be remembered.
          event.preventDefault();
          toggle();
        }}
      >
        <span className="thinking-label">
          Thinking{live ? "…" : ""}
          {redacted ? " (redacted)" : ""}
        </span>
        {!open && preview && <span className="thinking-preview">{preview}</span>}
        {!open && meta && <span className="thinking-meta">{meta}</span>}
      </summary>
      {open && <div className="thinking-text">{thinking || (redacted ? "Reasoning redacted by the provider." : "")}</div>}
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

function AssistantMessage({ item, sessionId }: { item: AssistantItem; sessionId: string }) {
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
            <ThinkingBlock
              key={index}
              thinking={block.thinking}
              redacted={block.redacted}
              sessionId={sessionId}
              itemId={item.id}
              index={index}
            />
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
 *
 * Multi-line / long bodies are folded by default into a `<Role> preview · N lines`
 * head (remembered per session + item in the fold store). The body is only
 * rendered while open, so a long folded custom message costs no Markdown work
 * (the loaded-full-text state stays in this component and survives a fold).
 */
function CustomMessage({ item, sessionId, opener = false }: { item: CustomItem; sessionId: string; opener?: boolean }) {
  const isShell = item.customType === "bash";
  const roleLabel = isShell ? "Shell" : item.customType.startsWith("telecom-") ? "Telecom" : item.customType;
  // A turn opener (injected telecom message that opened a new round) always
  // shows its full body: the 200-char / multi-line fold would hide exactly the
  // message the user has to read, and it is the only head of that turn.
  const foldable = !opener && isFoldableCustomText(item.text);
  const [open, setOpen] = useFoldValue(sessionId, customFoldKey(item.id), false);
  const bodyId = `custom-body-${hashString(item.id)}`;
  const preview = firstLinePreview(item.text, 72);
  const sizeLabel = textSizeLabel(item.text);
  const metaLabel = item.truncated && sizeLabel ? `${sizeLabel} · truncated` : sizeLabel;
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
        {foldable ? (
          <button
            type="button"
            className="msg-fold-btn"
            aria-expanded={open}
            aria-controls={bodyId}
            aria-label={`${roleLabel}${preview ? ` ${preview}` : ""} · ${open ? "点击折叠" : "点击展开"}`}
            title={open ? "Collapse message" : "Expand message"}
            onClick={() => setOpen(!open)}
          >
            <ChevronRight className={cn("chevron", open && "open")} size={12} aria-hidden="true" />
            <span className="msg-role">{roleLabel}</span>
            {!open && preview && <span className="msg-fold-preview">{preview}</span>}
            {!open && metaLabel && <span className="msg-fold-meta">{metaLabel}</span>}
          </button>
        ) : (
          <span className="msg-role">{roleLabel}</span>
        )}
        {item.timestamp !== null && <span className="msg-time">{formatClock(item.timestamp)}</span>}
      </div>
      <div
        className={`bubble custom-bubble${foldable && !open ? " msg-body-collapsed" : ""}`}
        id={bodyId}
        aria-hidden={foldable && !open ? true : undefined}
      >
        {(!foldable || open) && showTruncatedHint && truncation && (
          <div className="tool-truncated">
            <span className="tool-truncated-note">
              output truncated — {formatBytes(truncation.originalBytes)} total, {formatBytes(truncation.keptBytes)} kept
            </span>
            <Btn
              variant="ghost"
              size="sm"
              className="tool-truncated-btn"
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
            </Btn>
            {loadError && (
              <span className="tool-truncated-error" role="alert">
                {loadError}
              </span>
            )}
          </div>
        )}
        {(!foldable || open) && (isShell ? <pre className="plain-pre">{text}</pre> : <Markdown text={text} />)}
        {(!foldable || open) && <ImageGrid images={item.images} />}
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
  opener = false,
}: {
  item: ConversationItem;
  /** Session id, needed to fetch a truncated tool/custom output in full. */
  sessionId: string;
  /** This item opens its turn (`turn.opener`): keep an injected custom body fully visible. */
  opener?: boolean;
}) {
  switch (item.kind) {
    case "user":
      return <UserMessage item={item} />;
    case "assistant":
      return <AssistantMessage item={item} sessionId={sessionId} />;
    case "tool":
      return <ToolCard item={item as ToolItem} sessionId={sessionId} />;
    case "custom":
      return <CustomMessage item={item} sessionId={sessionId} opener={opener} />;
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
