import { memo } from "react";
import type {
  AssistantItem,
  CompactionItem,
  ConversationItem,
  CustomItem,
  ToolItem,
  UserItem,
} from "../types.ts";
import { formatClock, formatCost, formatTokens } from "../format.ts";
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

function CustomMessage({ item }: { item: CustomItem }) {
  const isShell = item.customType === "bash";
  return (
    <article className="msg msg-custom" data-item-id={item.id}>
      <div className="msg-head">
        <span className="msg-role">{isShell ? "Shell" : item.customType}</span>
        {item.timestamp !== null && <span className="msg-time">{formatClock(item.timestamp)}</span>}
      </div>
      <div className="bubble custom-bubble">
        {isShell ? <pre className="plain-pre">{item.text}</pre> : <Markdown text={item.text} />}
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

export const ConversationItemView = memo(function ConversationItemView({ item }: { item: ConversationItem }) {
  switch (item.kind) {
    case "user":
      return <UserMessage item={item} />;
    case "assistant":
      return <AssistantMessage item={item} />;
    case "tool":
      return <ToolCard item={item as ToolItem} />;
    case "custom":
      return <CustomMessage item={item} />;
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
