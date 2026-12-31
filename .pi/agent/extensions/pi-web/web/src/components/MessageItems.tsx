import { memo, useCallback, useId, useRef, useState } from "react";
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
import { ChevronRight, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { Btn } from "./kit/Btn.tsx";
import { useFoldValue } from "./useFold.ts";

/** Shared message-head row: role, optional model, right-aligned clock. */
const MSG_HEAD_CLASS = "flex min-w-0 items-baseline gap-[7px] text-[11px] text-faint";
const MSG_ROLE_CLASS = "text-[11.5px] font-semibold tracking-[0.02em] text-muted-foreground";
const MSG_TIME_CLASS = "ml-auto text-[10.5px] whitespace-nowrap";

/**
 * Thinking block: collapsed by default into a one-line summary (first line +
 * size). The expand/collapse choice of a landed message is remembered per
 * session + item in the fold store; the streaming block keeps local state.
 *
 * shadcn `Collapsible` gives the disclosure semantics (`aria-expanded` /
 * `aria-controls` on the trigger, the body only mounted while open) with a
 * shadcn `Button` trigger instead of the old hand-styled `<details>`.
 *
 * Closed-state contract: `CollapsibleContent` is used **without** `forceMount`,
 * so while closed the content element is not in the DOM at all (no `hidden`
 * attribute, zero children — measured in the headless smoke). That is what
 * keeps a folded thinking block from costing any layout/Markdown work. If a
 * future Radix/shadcn upgrade changes `CollapsibleContent` to keep the element
 * (e.g. for exit animations), the smoke's "collapsed body renders nothing"
 * check and this comment must be revisited together.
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
  const bodyId = useId();
  const foldKey = sessionId && itemId !== undefined && index !== undefined ? thinkingFoldKey(itemId, index) : "";
  const [storedOpen, setStoredOpen] = useFoldValue(sessionId ?? "", foldKey, false);
  const [localOpen, setLocalOpen] = useState(false);
  const controlled = Boolean(foldKey);
  const open = controlled ? storedOpen : localOpen;
  const setOpen = (next: boolean) => (controlled ? setStoredOpen(next) : setLocalOpen(next));
  const { preview, meta } = summarizeThinking(thinking, redacted === true);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="min-w-0 border-l-2 border-input py-0.5 pl-2.5">
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          aria-controls={bodyId}
          className={cn(
            "h-auto max-w-full min-w-0 justify-start gap-1.5 rounded-md px-1 py-0 text-xs font-medium aria-expanded:bg-transparent",
            live ? "text-primary hover:bg-transparent hover:text-primary" : "text-faint hover:bg-transparent hover:text-muted-foreground",
          )}
        >
          <ChevronRight className={cn("chevron size-3 shrink-0", open && "open")} aria-hidden="true" />
          <span className="shrink-0 whitespace-nowrap">
            Thinking{live ? "…" : ""}
            {redacted ? " (redacted)" : ""}
          </span>
          {live && (
            <span
              className="size-1.5 shrink-0 rounded-full bg-primary animate-[pulse-dot_1s_ease-in-out_infinite] motion-reduce:animate-none"
              aria-hidden="true"
            />
          )}
          {!open && preview && (
            <span className="min-w-0 truncate text-[11.5px] font-normal text-muted-foreground">{preview}</span>
          )}
          {!open && meta && <span className="shrink-0 font-mono text-[10.5px] whitespace-nowrap text-faint">{meta}</span>}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent id={bodyId}>
        <div className="mt-1.5 max-h-[320px] overflow-y-auto text-[12.5px] leading-[1.55] break-words whitespace-pre-wrap text-muted-foreground">
          {thinking || (redacted ? "Reasoning redacted by the provider." : "")}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function UserMessage({ item }: { item: UserItem }) {
  return (
    <article className="flex min-w-0 flex-col items-end gap-1" data-item-id={item.id}>
      <div className={cn(MSG_HEAD_CLASS, "w-full justify-end")}>
        <span className={MSG_ROLE_CLASS}>You</span>
        {/* Local optimistic echo: sent, but pi has not reported it back yet (R1). */}
        {item.pending === true && <span className="text-[10.5px] italic whitespace-nowrap text-faint">sending…</span>}
        {item.timestamp !== null && (
          <span className="text-[10.5px] whitespace-nowrap">{formatClock(item.timestamp)}</span>
        )}
      </div>
      <div className="flex max-w-[86%] min-w-0 flex-col gap-2 rounded-[12px_12px_4px_12px] border border-border bg-secondary px-3 py-2 text-sm leading-[1.55] max-[820px]:max-w-[94%]">
        {item.text && <div className="break-words whitespace-pre-wrap">{item.text}</div>}
        <ImageGrid images={item.images} />
      </div>
    </article>
  );
}

function AssistantMessage({ item, sessionId }: { item: AssistantItem; sessionId: string }) {
  const hasError = Boolean(item.errorMessage);
  if (item.blocks.length === 0 && !hasError) return null;
  return (
    <article className="flex min-w-0 flex-col gap-1" data-item-id={item.id}>
      <div className={MSG_HEAD_CLASS}>
        <span className={MSG_ROLE_CLASS}>Assistant</span>
        {item.model?.model && (
          <span className="font-mono text-[10.5px] text-faint" title={`${item.model.provider}/${item.model.model}`}>
            {item.model.model}
          </span>
        )}
        {item.timestamp !== null && <span className={MSG_TIME_CLASS}>{formatClock(item.timestamp)}</span>}
      </div>
      <div className="flex min-w-0 flex-col gap-2 py-0.5 text-sm leading-[1.55]">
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
        {hasError && (
          <div className="rounded-md border border-destructive-border bg-destructive-soft px-2.5 py-2 text-[12.5px] break-words whitespace-pre-wrap text-destructive-foreground-strong">
            {item.errorMessage}
          </div>
        )}
      </div>
      {item.usage && (item.usage.totalTokens > 0 || item.usage.costTotal > 0) && (
        <div className="flex gap-2.5 font-mono text-[10.5px] text-faint">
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

  const bodyCollapsed = foldable && !open;

  return (
    <article className="flex min-w-0 flex-col gap-1" data-item-id={item.id} data-custom-type={item.customType}>
      <div className={MSG_HEAD_CLASS}>
        {foldable ? (
          <Button
            type="button"
            variant="ghost"
            aria-expanded={open}
            aria-controls={bodyId}
            aria-label={`${roleLabel}${preview ? ` ${preview}` : ""} · ${open ? "点击折叠" : "点击展开"}`}
            title={open ? "Collapse message" : "Expand message"}
            onClick={() => setOpen(!open)}
            className="h-auto max-w-full min-w-0 justify-start gap-[5px] rounded-md px-1 py-0 text-left text-[11px] font-normal text-faint hover:bg-accent hover:text-foreground aria-expanded:bg-transparent aria-expanded:text-foreground"
          >
            <ChevronRight className={cn("chevron size-3 shrink-0", open && "open")} aria-hidden="true" />
            <span className={MSG_ROLE_CLASS}>{roleLabel}</span>
            {!open && preview && (
              <span className="min-w-0 truncate text-[11px] font-normal text-muted-foreground">{preview}</span>
            )}
            {!open && metaLabel && (
              <span className="font-mono text-[10.5px] whitespace-nowrap text-faint">{metaLabel}</span>
            )}
          </Button>
        ) : (
          <span className={MSG_ROLE_CLASS}>{roleLabel}</span>
        )}
        {item.timestamp !== null && <span className={MSG_TIME_CLASS}>{formatClock(item.timestamp)}</span>}
      </div>
      <div
        className={cn(
          "flex min-w-0 flex-col gap-2 rounded-md border border-dashed border-input bg-purple-soft px-3 py-2 text-sm leading-[1.55]",
          bodyCollapsed && "msg-body-collapsed",
        )}
        id={bodyId}
        aria-hidden={bodyCollapsed ? true : undefined}
      >
        {(!foldable || open) && showTruncatedHint && truncation && (
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-input bg-card px-2.5 py-2">
            <span className="font-mono text-[11.5px] text-muted-foreground">
              output truncated — {formatBytes(truncation.originalBytes)} total, {formatBytes(truncation.keptBytes)} kept
            </span>
            <Btn
              variant="ghost"
              size="sm"
              className="inline-flex items-center gap-1.5"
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
              <span className="text-[11.5px] break-words text-destructive-foreground" role="alert">
                {loadError}
              </span>
            )}
          </div>
        )}
        {(!foldable || open) &&
          (isShell ? (
            <pre className="m-0 font-mono text-[12.5px] break-words whitespace-pre-wrap">{text}</pre>
          ) : (
            <Markdown text={text} />
          ))}
        {(!foldable || open) && <ImageGrid images={item.images} />}
      </div>
    </article>
  );
}

/** Same `Collapsible` + `forceMount`-less closed-state contract as `ThinkingBlock`. */
function CompactionDivider({ item }: { item: CompactionItem }) {
  const bodyId = useId();
  return (
    <div className="flex items-center gap-2.5 py-1 text-[11.5px] text-faint" data-item-id={item.id}>
      <div className="h-px flex-auto bg-border" />
      <Collapsible className="min-w-0 max-w-[70%] flex-[0_1_auto] text-center">
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            aria-controls={bodyId}
            className="h-auto max-w-full min-w-0 justify-center px-1.5 py-0.5 text-[11.5px] font-normal text-faint hover:text-muted-foreground aria-expanded:bg-transparent aria-expanded:text-faint"
          >
            <span className="min-w-0 truncate">
              Context compacted{item.tokensBefore !== undefined ? ` · ${formatTokens(item.tokensBefore)} tokens` : ""}
            </span>
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent id={bodyId}>
          {item.summary ? (
            <div className="mt-1.5 rounded-md border border-border bg-card px-2.5 py-2 text-left text-[12.5px]">
              <Markdown text={item.summary} />
            </div>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
      <div className="h-px flex-auto bg-border" />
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
    <article className="msg-streaming flex min-w-0 flex-col gap-1" data-streaming="true">
      <div className={MSG_HEAD_CLASS}>
        <span className={MSG_ROLE_CLASS}>Assistant</span>
        <span className="inline-flex items-center gap-[5px] text-[10.5px] text-primary">
          <LoaderCircle className="size-3 animate-spin" aria-hidden="true" /> streaming
        </span>
      </div>
      <div className="flex min-w-0 flex-col gap-2 py-0.5 text-sm leading-[1.55]">
        {thinking && <ThinkingBlock thinking={thinking} live />}
        {text && <Markdown text={text} />}
        {text && (
          <div className="flex h-3.5 items-center" aria-hidden="true">
            <span className="inline-block h-3.5 w-[7px] rounded-[2px] bg-primary animate-[blink_1s_steps(2,start)_infinite] motion-reduce:animate-none" />
          </div>
        )}
      </div>
    </article>
  );
}
