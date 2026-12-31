import { useCallback, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ApiError, describeError, getEntryFull } from "../api.ts";
import type { ToolItem, ToolStatus } from "../types.ts";
import { formatArgsSummary, formatBytes, formatDuration, hashString, truncate } from "../format.ts";
import { fullOutputCache, fullOutputKey, loadFullToolOutput } from "../fulloutput.ts";
import { toolFoldKey } from "../collapse.ts";
import { Check, ChevronRight, LoaderCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Btn } from "./kit/Btn.tsx";
import { ImageGrid } from "./ImageGrid.tsx";
import { useFoldValue } from "./useFold.ts";

function prettyJson(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/** `Running…` / `done` / `error` glyph: lucide icon + the state as accessible name. */
function StatusGlyph({ status }: { status: ToolStatus }) {
  const running = status === "running" || status === "pending";
  const label = running ? status : status === "error" ? "error" : "done";
  return (
    <span
      role="img"
      aria-label={label}
      className={cn(
        "inline-flex size-4 flex-none items-center justify-center",
        running ? "text-warning" : status === "error" ? "text-destructive" : "text-success",
      )}
    >
      {running ? (
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
      ) : status === "error" ? (
        <X className="size-3.5" aria-hidden="true" />
      ) : (
        <Check className="size-3.5" aria-hidden="true" />
      )}
    </span>
  );
}

/** Truncated-output hint: `output truncated — 1.2 MB total, 24.0 kB kept` + the load button. */
function TruncationRow({
  truncation,
  loading,
  loadError,
  onLoadFull,
}: {
  truncation: NonNullable<ToolItem["truncated"]>;
  loading: boolean;
  loadError: string | null;
  onLoadFull: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-input bg-card px-2.5 py-2">
      <span className="font-mono text-[11.5px] text-muted-foreground">
        output truncated — {formatBytes(truncation.originalBytes)} total, {formatBytes(truncation.keptBytes)} kept
      </span>
      <Btn variant="ghost" size="sm" className="inline-flex items-center gap-1.5" onClick={onLoadFull} disabled={loading}>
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
  );
}

/** One labelled block of the tool body (`Arguments` / `Live output` / `Result` / `Error`). */
function ToolSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="text-[10.5px] font-semibold tracking-[0.04em] uppercase text-faint">{label}</div>
      {children}
    </div>
  );
}

/** Scrollable monospace block for args / live output / result. */
const PRE_CLASS =
  "m-0 max-h-[320px] overflow-y-auto rounded-md border border-border bg-code px-2.5 py-2 font-mono text-[12px] leading-[1.5] break-words whitespace-pre-wrap";

/**
 * Collapsible tool call card: name, args summary, live output, result/error, duration.
 *
 * Collapsed by default (an error card opens by default so a failure is never
 * hidden); the open state is remembered per session + item in the fold store,
 * so it survives the turn group folding/unfolding and a page reload.
 *
 * When the server capped this entry's output (`item.truncated`) the result starts
 * collapsed as a one-line hint; clicking it (or retrying after a failure) loads
 * the full output once via `GET /api/sessions/:id/entries/:entryRef/full` and
 * renders it in place. Folding/unfolding the card itself never fetches.
 *
 * Tailwind + shadcn `Button` (head) / kit `Btn` (load full output); the body
 * element stays in the DOM so `aria-controls` always resolves.
 */
export function ToolCard({ item, sessionId }: { item: ToolItem; sessionId: string }) {
  const [open, setOpen] = useFoldValue(sessionId, toolFoldKey(item.id), item.status === "error");
  const bodyId = `tool-body-${hashString(item.id)}`;
  const truncation = item.truncated;
  const entryRef = truncation?.entryRef ?? "";
  const cacheKey = entryRef ? fullOutputKey(sessionId, entryRef) : "";
  const [loadedText, setLoadedText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadingRef = useRef(false);
  const argsSummary = formatArgsSummary(item.args, 140);
  const hasArgs = item.args !== undefined && item.args !== null;
  const resultImages = item.resultImages ?? [];
  const partial = item.partial ?? "";
  // A previous expand (or the shared cache) already has the full output.
  const fullText = loadedText ?? (cacheKey ? fullOutputCache.get(cacheKey) : null);
  const showTruncatedHint = Boolean(truncation) && fullText === null;
  const resultText = fullText ?? item.resultText ?? "";

  const handleLoadFull = useCallback(() => {
    if (!entryRef || loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setLoadError(null);
    void loadFullToolOutput({ sessionId, entryRef, fetchEntry: getEntryFull })
      .then((text) => {
        loadingRef.current = false;
        setLoading(false);
        setLoadedText(text);
      })
      .catch((error: unknown) => {
        loadingRef.current = false;
        setLoading(false);
        if (error instanceof ApiError && error.status === 401) return;
        setLoadError(describeError(error, "Could not load full output"));
      });
  }, [entryRef, sessionId]);

  return (
    <div
      className={cn(
        "min-w-0 overflow-hidden rounded-[9px] border bg-card",
        item.status === "error" ? "border-destructive-border" : item.status === "running" ? "border-warning-border" : "border-border",
      )}
      data-item-id={item.id}
      data-tool-status={item.status}
    >
      <Button
        type="button"
        variant="ghost"
        className="tool-head h-auto w-full min-w-0 justify-start gap-2 rounded-none px-2.5 py-[7px] text-left text-xs font-normal text-foreground hover:bg-accent hover:text-foreground aria-expanded:bg-transparent aria-expanded:text-foreground"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={bodyId}
      >
        <StatusGlyph status={item.status} />
        <span className="flex-none font-mono text-[12.5px] font-semibold">{item.toolName || "tool"}</span>
        {argsSummary && (
          <span className="min-w-0 flex-auto truncate font-mono text-[11.5px] text-faint" title={argsSummary}>
            {argsSummary}
          </span>
        )}
        <span className="inline-flex flex-none items-center gap-[7px] text-[11px] text-faint">
          {typeof item.durationMs === "number" && (
            <span className="font-mono text-[10.5px]">{formatDuration(item.durationMs)}</span>
          )}
          {truncation && (
            <span className="font-mono text-[10.5px] font-semibold whitespace-nowrap text-warning-foreground">
              truncated
            </span>
          )}
          {item.status === "error" && <span className="font-semibold text-destructive">error</span>}
          <ChevronRight className={cn("chevron size-3.5", open && "open")} aria-hidden="true" />
        </span>
      </Button>
      {!open && item.status === "running" && partial && (
        <div className="truncate pr-2.5 pb-2 pl-[34px] font-mono text-[11.5px] text-muted-foreground">
          {truncate(partial, 240)}
        </div>
      )}
      {!open && item.status === "error" && resultText && (
        <div className="truncate pr-2.5 pb-2 pl-[34px] font-mono text-[11.5px] text-destructive-foreground">
          {truncate(resultText, 240)}
        </div>
      )}
      {/* The body element stays in the DOM (so `aria-controls` always resolves)
          while its content only mounts when open. */}
      <div
        className="tool-body flex min-w-0 flex-col gap-2.5 border-t border-border bg-background px-2.5 pt-2.5 pb-3"
        id={bodyId}
        hidden={!open}
      >
        {open && (
          <>
            {hasArgs && (
              <ToolSection label="Arguments">
                <pre className={PRE_CLASS}>{prettyJson(item.args)}</pre>
              </ToolSection>
            )}
            {partial && item.status === "running" && (
              <ToolSection label="Live output">
                <pre className={PRE_CLASS}>{partial}</pre>
              </ToolSection>
            )}
            {showTruncatedHint && truncation ? (
              <ToolSection label={item.status === "error" ? "Error" : "Result"}>
                <TruncationRow
                  truncation={truncation}
                  loading={loading}
                  loadError={loadError}
                  onLoadFull={handleLoadFull}
                />
              </ToolSection>
            ) : (
              resultText && (
                <ToolSection label={item.status === "error" ? "Error" : "Result"}>
                  <pre className={PRE_CLASS}>{resultText}</pre>
                </ToolSection>
              )
            )}
            {resultImages.length > 0 && (
              <div className="flex min-w-0 flex-col gap-1">
                <ImageGrid images={resultImages} />
              </div>
            )}
            {!hasArgs && !resultText && !partial && resultImages.length === 0 && (
              <div className="text-[12px] text-faint">
                {item.status === "running" || item.status === "pending" ? "Waiting for output…" : "No output."}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
