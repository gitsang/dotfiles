/**
 * Pending-queue view helpers (steer/follow-up messages pi has queued but not
 * delivered yet).
 *
 * The wire shape is pi's own `queue_update` shape (`{steering, followUp}`, whole
 * queue, oldest first). pi does not expose `queue_update` to extensions, so the
 * pi-web extension mirrors the queue and the daemon broadcasts it as a `queue`
 * event / `snapshot.queue` (WEB_PROTOCOL.md "Pending queue"). This module is the
 * pure normalization + row model used by the reducer and the Composer strip.
 *
 * No DOM / React imports so `node --test` can run this file directly.
 */

import { isRecord } from "./format.ts";
import type { SessionQueue } from "./types.ts";

/** A string list of a queue payload; non-arrays and non-string items are dropped. */
function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

/** Normalizes a queue payload/snapshot field; anything malformed becomes empty. */
export function normalizeQueue(value: unknown): SessionQueue {
  if (!isRecord(value)) return { steering: [], followUp: [] };
  return { steering: stringList(value.steering), followUp: stringList(value.followUp) };
}

/** Total number of queued messages. */
export function queueSize(queue: SessionQueue | null | undefined): number {
  const normalized = normalizeQueue(queue);
  return normalized.steering.length + normalized.followUp.length;
}

/** One rendered row of the queue strip. */
export interface QueueRow {
  /** `steer` = interrupts the running turn, `follow-up` = runs after the turn ends. */
  mode: "steer" | "follow-up";
  /** 1-based position inside its own list (steering and follow-up are numbered separately). */
  position: number;
  text: string;
}

/**
 * Rows of the composer queue strip: steering items first, then follow-up items,
 * each numbered from 1 (the order pi drains them in).
 */
export function queueRows(queue: SessionQueue | null | undefined): QueueRow[] {
  const normalized = normalizeQueue(queue);
  const rows: QueueRow[] = [];
  for (let index = 0; index < normalized.steering.length; index += 1) {
    rows.push({ mode: "steer", position: index + 1, text: normalized.steering[index] });
  }
  for (let index = 0; index < normalized.followUp.length; index += 1) {
    rows.push({ mode: "follow-up", position: index + 1, text: normalized.followUp[index] });
  }
  return rows;
}
