/**
 * Pure conversion of raw pi session entries (and live `message_end` messages)
 * into the UI render model: user/assistant/custom messages, tool call/result
 * pairing, compaction dividers, usage totals and fallback titles.
 *
 * No DOM / React imports so `node --test` can run this file directly.
 */

import { hashString, isRecord, truncate } from "./format.ts";
import type {
  AssistantBlock,
  AssistantItem,
  CompactionItem,
  ConversationItem,
  CustomItem,
  ImageContent,
  ToolItem,
  ToolTruncation,
  UsageSummary,
  UserItem,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Small readers
// ---------------------------------------------------------------------------

function toNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isoToMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function safeSerialize(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value ?? null) ?? "";
  } catch {
    return String(value);
  }
}

function messageId(role: string, timestamp: number | null, content: unknown): string {
  return `${role}:${timestamp ?? 0}:${hashString(safeSerialize(content))}`;
}

export function toolItemId(toolCallId: string): string {
  return `tool:${toolCallId}`;
}

export function contentToTextAndImages(content: unknown): { text: string; images: ImageContent[] } {
  if (typeof content === "string") return { text: content, images: [] };
  if (!Array.isArray(content)) return { text: "", images: [] };
  const texts: string[] = [];
  const images: ImageContent[] = [];
  for (const raw of content) {
    if (typeof raw === "string") {
      texts.push(raw);
      continue;
    }
    if (!isRecord(raw)) continue;
    if (raw.type === "text" && typeof raw.text === "string") {
      texts.push(raw.text);
    } else if (raw.type === "image" && typeof raw.data === "string" && raw.data && typeof raw.mimeType === "string") {
      images.push({ type: "image", data: raw.data, mimeType: raw.mimeType });
    }
  }
  return { text: texts.join("\n"), images };
}

interface ParsedAssistant {
  blocks: AssistantBlock[];
  toolCalls: { id: string; name: string; args: unknown }[];
}

export function parseAssistantContent(content: unknown): ParsedAssistant {
  const blocks: AssistantBlock[] = [];
  const toolCalls: { id: string; name: string; args: unknown }[] = [];
  if (typeof content === "string") {
    if (content.length > 0) blocks.push({ type: "text", text: content });
    return { blocks, toolCalls };
  }
  if (!Array.isArray(content)) return { blocks, toolCalls };
  content.forEach((raw, index) => {
    if (typeof raw === "string") {
      if (raw.length > 0) blocks.push({ type: "text", text: raw });
      return;
    }
    if (!isRecord(raw)) return;
    if (raw.type === "text") {
      if (typeof raw.text === "string" && raw.text.length > 0) blocks.push({ type: "text", text: raw.text });
    } else if (raw.type === "thinking") {
      const thinking = typeof raw.thinking === "string" ? raw.thinking : "";
      const redacted = raw.redacted === true;
      if (thinking.length > 0 || redacted) {
        blocks.push(redacted ? { type: "thinking", thinking, redacted: true } : { type: "thinking", thinking });
      }
    } else if (raw.type === "toolCall") {
      const rawId = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : "";
      const id = rawId || `anon:${hashString(`${index}:${safeSerialize(raw)}`)}`;
      const name = typeof raw.name === "string" && raw.name ? raw.name : "tool";
      const args = raw.arguments !== undefined ? raw.arguments : raw.args;
      toolCalls.push({ id, name, args: args ?? {} });
    }
  });
  return { blocks, toolCalls };
}

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

export function emptyUsage(): UsageSummary {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costTotal: 0 };
}

function readUsageSummary(raw: unknown): UsageSummary | null {
  if (!isRecord(raw)) return null;
  const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
  const cost = isRecord(raw.cost) ? raw.cost : {};
  const input = num(raw.input);
  const output = num(raw.output);
  const cacheRead = num(raw.cacheRead);
  const cacheWrite = num(raw.cacheWrite);
  const totalTokens = num(raw.totalTokens) || input + output + cacheRead + cacheWrite;
  const costTotal = num(cost.total);
  if (totalTokens === 0 && costTotal === 0) return null;
  return { input, output, cacheRead, cacheWrite, totalTokens, costTotal };
}

/** Usage attached to an assistant message (used for live accounting). */
export function messageUsageSummary(message: unknown): UsageSummary | null {
  if (!isRecord(message)) return null;
  if (message.role !== "assistant") return null;
  return readUsageSummary(message.usage);
}

export function addUsage(a: UsageSummary | null | undefined, b: UsageSummary | null | undefined): UsageSummary {
  const base = a ?? emptyUsage();
  if (!b) return { ...base };
  return {
    input: base.input + b.input,
    output: base.output + b.output,
    cacheRead: base.cacheRead + b.cacheRead,
    cacheWrite: base.cacheWrite + b.cacheWrite,
    totalTokens: base.totalTokens + b.totalTokens,
    costTotal: base.costTotal + b.costTotal,
  };
}

/**
 * Session usage totals from raw entries: assistant messages, tool-result nested
 * usage and standalone `usage` / `compaction` / `branch_summary` entries.
 */
export function summarizeUsage(entries: unknown): UsageSummary {
  let total = emptyUsage();
  if (!Array.isArray(entries)) return total;
  for (const raw of entries) {
    if (!isRecord(raw)) continue;
    if (raw.type === "message" && isRecord(raw.message)) {
      const role = raw.message.role;
      if (role === "assistant" || role === "toolResult") {
        total = addUsage(total, readUsageSummary(raw.message.usage));
      }
    } else if (raw.type === "usage" || raw.type === "compaction" || raw.type === "branch_summary") {
      total = addUsage(total, readUsageSummary(raw.usage));
    }
  }
  return total;
}

// ---------------------------------------------------------------------------
// Message -> render items
// ---------------------------------------------------------------------------

interface ToolResultFields {
  toolCallId: string;
  toolName: string;
  resultText: string;
  resultImages: ImageContent[];
  isError: boolean;
  timestamp: number | null;
}

function toolResultFromMessage(message: Record<string, unknown>): ToolResultFields {
  const timestamp = toNumber(message.timestamp);
  const { text, images } = contentToTextAndImages(message.content);
  const rawId = typeof message.toolCallId === "string" && message.toolCallId.trim() ? message.toolCallId.trim() : "";
  const toolCallId = rawId || `anon:${hashString(`${timestamp ?? 0}:${safeSerialize(message.content)}`)}`;
  return {
    toolCallId,
    toolName: typeof message.toolName === "string" ? message.toolName : "",
    resultText: text,
    resultImages: images,
    isError: message.isError === true,
    timestamp,
  };
}

function assistantItemFromMessage(message: Record<string, unknown>): AssistantItem {
  const timestamp = toNumber(message.timestamp);
  const parsed = parseAssistantContent(message.content);
  const provider = typeof message.provider === "string" ? message.provider : "";
  const model = typeof message.model === "string" ? message.model : "";
  const modelInfo = provider || model ? { provider, model } : null;
  return {
    kind: "assistant",
    id: messageId("assistant", timestamp, message.content),
    timestamp,
    blocks: parsed.blocks,
    model: modelInfo,
    usage: messageUsageSummary(message),
    stopReason: typeof message.stopReason === "string" ? message.stopReason : null,
    errorMessage: typeof message.errorMessage === "string" && message.errorMessage ? message.errorMessage : null,
  };
}

/**
 * Server truncation marker of a raw entry (`truncated: true` + `originalBytes`/
 * `keptBytes`/`entryRef`, WEB_PROTOCOL.md). Undefined for untruncated entries,
 * so items only grow a `truncated` field when the server actually capped text.
 */
export function entryTruncation(entry: unknown): ToolTruncation | undefined {
  if (!isRecord(entry) || entry.truncated !== true) return undefined;
  const entryRef = typeof entry.entryRef === "string" && entry.entryRef ? entry.entryRef : "";
  if (!entryRef) return undefined;
  const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);
  return { originalBytes: num(entry.originalBytes), keptBytes: num(entry.keptBytes), entryRef };
}

function processMessage(
  items: ConversationItem[],
  toolIndex: Map<string, number>,
  message: Record<string, unknown>,
  truncation?: ToolTruncation,
): void {
  const role = typeof message.role === "string" ? message.role : "";
  const timestamp = toNumber(message.timestamp);

  switch (role) {
    case "user": {
      const { text, images } = contentToTextAndImages(message.content);
      if (!text.trim() && images.length === 0) return;
      const item: UserItem = { kind: "user", id: messageId("user", timestamp, message.content), timestamp, text, images };
      items.push(item);
      return;
    }
    case "assistant": {
      const item = assistantItemFromMessage(message);
      items.push(item);
      const parsed = parseAssistantContent(message.content);
      for (const call of parsed.toolCalls) {
        if (toolIndex.has(call.id)) continue;
        const toolItem: ToolItem = {
          kind: "tool",
          id: toolItemId(call.id),
          toolCallId: call.id,
          toolName: call.name,
          args: call.args,
          status: "pending",
          timestamp,
        };
        toolIndex.set(call.id, items.length);
        items.push(toolItem);
      }
      return;
    }
    case "toolResult": {
      const fields = toolResultFromMessage(message);
      const index = toolIndex.get(fields.toolCallId);
      if (index !== undefined) {
        const existing = items[index];
        if (existing && existing.kind === "tool") {
          items[index] = {
            ...existing,
            toolName: existing.toolName || fields.toolName,
            resultText: fields.resultText,
            resultImages: fields.resultImages,
            isError: fields.isError,
            status: fields.isError ? "error" : "ok",
            endedAt: fields.timestamp ?? existing.endedAt ?? null,
            ...(truncation ? { truncated: truncation } : {}),
          };
          return;
        }
      }
      const orphan: ToolItem = {
        kind: "tool",
        id: toolItemId(fields.toolCallId),
        toolCallId: fields.toolCallId,
        toolName: fields.toolName || "tool",
        args: undefined,
        status: fields.isError ? "error" : "ok",
        resultText: fields.resultText,
        resultImages: fields.resultImages,
        isError: fields.isError,
        timestamp: fields.timestamp,
        endedAt: fields.timestamp,
        ...(truncation ? { truncated: truncation } : {}),
      };
      toolIndex.set(fields.toolCallId, items.length);
      items.push(orphan);
      return;
    }
    case "custom": {
      if (message.display === false) return;
      const customType = typeof message.customType === "string" && message.customType ? message.customType : "custom";
      const { text, images } = contentToTextAndImages(message.content);
      if (!text.trim() && images.length === 0) return;
      const item: CustomItem = {
        kind: "custom",
        id: messageId("custom", timestamp, message.content),
        timestamp,
        customType,
        text,
        images,
      };
      items.push(item);
      return;
    }
    case "bashExecution": {
      const command = typeof message.command === "string" ? message.command : "";
      const output = typeof message.output === "string" ? message.output : "";
      const exitCode = typeof message.exitCode === "number" ? message.exitCode : undefined;
      let text = `$ ${command}`;
      if (output) text += `\n${output}`;
      if (exitCode !== undefined && exitCode !== 0) text += `\n[exit code ${exitCode}]`;
      const item: CustomItem = {
        kind: "custom",
        id: messageId("bash", timestamp, `${command}\n${output}`),
        timestamp,
        customType: "bash",
        text,
        images: [],
        // The server caps `bashExecution.output` too (WEB_PROTOCOL.md "Entry text cap"),
        // so the shell item carries the same marker as a truncated tool result.
        ...(truncation ? { truncated: truncation } : {}),
      };
      items.push(item);
      return;
    }
    default:
      // system, compactionSummary, branchSummary, unknown roles: not rendered.
      return;
  }
}

/**
 * Convert a single live `message_end` message into render items.
 *
 * `truncation` is the server's cap marker of that frame (方案 A applies to live
 * `message_end` frames exactly like to snapshot/page entries, so a huge
 * `toolResult`/`bashExecution` text arrives capped and marked).
 */
export function messageToItems(message: unknown, truncation?: ToolTruncation): ConversationItem[] {
  if (!isRecord(message)) return [];
  const items: ConversationItem[] = [];
  const toolIndex = new Map<string, number>();
  processMessage(items, toolIndex, message, truncation);
  return items;
}

/**
 * Convert raw session entries (active branch from `SessionSnapshot.entries`,
 * docs/session-format.md) into render items. Unknown / metadata entries are
 * ignored; a `compaction` entry becomes a subtle divider.
 *
 * `startIndex` is the absolute active-branch index of `entries[0]` (used when
 * converting a tail/page separately) so fallback ids for entries without ids
 * stay globally unique.
 */
export function entriesToItems(entries: unknown, startIndex: number = 0): ConversationItem[] {
  const items: ConversationItem[] = [];
  if (!Array.isArray(entries)) return items;
  const toolIndex = new Map<string, number>();
  const baseIndex = typeof startIndex === "number" && Number.isFinite(startIndex) && startIndex > 0 ? Math.floor(startIndex) : 0;
  // `fallbackIndex` is incremented before use, so the first entry at
  // `startIndex = 0` gets `e1` (preserving existing behavior) and a page at
  // `startIndex = 80` starts at `e81` without colliding with entries 0..79.
  let fallbackIndex = baseIndex;

  for (const raw of entries) {
    fallbackIndex += 1;
    if (!isRecord(raw)) continue;
    const type = typeof raw.type === "string" ? raw.type : "";

    if (type === "message") {
      if (isRecord(raw.message)) processMessage(items, toolIndex, raw.message, entryTruncation(raw));
    } else if (type === "custom_message") {
      if (raw.display === false) continue;
      const customType = typeof raw.customType === "string" && raw.customType ? raw.customType : "custom";
      const { text, images } = contentToTextAndImages(raw.content);
      if (!text.trim() && images.length === 0) continue;
      const entryId = typeof raw.id === "string" && raw.id ? raw.id : `e${fallbackIndex}`;
      const item: CustomItem = {
        kind: "custom",
        id: `custom-entry:${entryId}`,
        timestamp: isoToMs(raw.timestamp),
        customType,
        text,
        images,
      };
      items.push(item);
    } else if (type === "compaction") {
      const entryId = typeof raw.id === "string" && raw.id ? raw.id : `e${fallbackIndex}`;
      const tokensBefore = typeof raw.tokensBefore === "number" && Number.isFinite(raw.tokensBefore) ? raw.tokensBefore : undefined;
      const item: CompactionItem = {
        kind: "compaction",
        id: `compaction:${entryId}`,
        timestamp: isoToMs(raw.timestamp),
        summary: typeof raw.summary === "string" ? raw.summary : "",
        tokensBefore,
      };
      items.push(item);
    }
    // model_change / thinking_level_change / label / custom / branch_summary /
    // usage / context_edit / session header / unknown: ignored.
  }
  return items;
}

/**
 * Title fallback: last `session_info.name`, else first user message preview,
 * else the supplied fallback (usually the project name).
 */
export function deriveTitle(entries: unknown, fallback: string = ""): string {
  if (!Array.isArray(entries)) return fallback;
  let name = "";
  let firstUser = "";
  for (const raw of entries) {
    if (!isRecord(raw)) continue;
    if (raw.type === "session_info" && typeof raw.name === "string" && raw.name.trim()) {
      name = raw.name.trim();
    }
    if (!firstUser && raw.type === "message" && isRecord(raw.message) && raw.message.role === "user") {
      const { text } = contentToTextAndImages(raw.message.content);
      if (text.trim()) firstUser = text.trim();
    }
  }
  if (name) return name;
  if (firstUser) return truncate(firstUser.replace(/\s+/g, " "), 80);
  return fallback;
}

// ---------------------------------------------------------------------------
// Reconcile live `message_end` with existing items (dedupe / merge)
// ---------------------------------------------------------------------------

export function mergeConversationItem(existing: ConversationItem, incoming: ConversationItem): ConversationItem {
  if (existing.kind === "tool" && incoming.kind === "tool") {
    const status = incoming.status === "pending" ? existing.status : incoming.status;
    const hasArgs = incoming.args !== undefined && incoming.args !== null;
    return {
      ...existing,
      ...incoming,
      status,
      toolName: incoming.toolName || existing.toolName,
      args: hasArgs ? incoming.args : existing.args,
      resultText: incoming.resultText ?? existing.resultText,
      resultImages: incoming.resultImages ?? existing.resultImages,
      partial: incoming.partial ?? existing.partial,
      isError: incoming.isError ?? existing.isError,
      details: incoming.details ?? existing.details,
      truncated: incoming.truncated ?? existing.truncated,
      startedAt: existing.startedAt ?? incoming.startedAt ?? null,
      endedAt: incoming.endedAt ?? existing.endedAt ?? null,
      durationMs: incoming.durationMs ?? existing.durationMs ?? null,
      timestamp: existing.timestamp ?? incoming.timestamp ?? null,
    };
  }
  if (existing.kind === "custom" && incoming.kind === "custom") {
    // Live `message_end` frames carry the same marker as snapshot entries (both are
    // capped by the same server rule), so a capped live item simply replaces the
    // capped snapshot item. Keep the old marker when an incoming item lacks one
    // (e.g. a cached/older frame): the “load full output” path must not vanish.
    return {
      ...existing,
      ...incoming,
      customType: incoming.customType || existing.customType,
      text: incoming.text || existing.text,
      images: incoming.images.length > 0 ? incoming.images : existing.images,
      truncated: incoming.truncated ?? existing.truncated,
      timestamp: existing.timestamp ?? incoming.timestamp ?? null,
    };
  }
  return incoming;
}

/** Insert an item, or merge it into the existing item with the same id. */
export function upsertConversationItem(items: ConversationItem[], incoming: ConversationItem): ConversationItem[] {
  const index = items.findIndex((item) => item.id === incoming.id);
  if (index === -1) return [...items, incoming];
  const next = items.slice();
  next[index] = mergeConversationItem(items[index], incoming);
  return next;
}

/**
 * Apply a live `message_end`: append new messages, replace/dedupe messages
 * already present in the snapshot entries, and attach tool results to their
 * tool call cards by `toolCallId`.
 */
export function applyMessageEnd(items: ConversationItem[], message: unknown): ConversationItem[] {
  const incoming = messageToItems(message);
  let next = items;
  for (const item of incoming) {
    next = upsertConversationItem(next, item);
  }
  return next;
}
