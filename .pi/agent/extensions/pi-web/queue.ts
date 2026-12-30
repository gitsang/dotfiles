/**
 * Pending-queue mirror: steer / follow-up messages pi has queued but has not
 * delivered yet.
 *
 * pi 1.12.0 does NOT expose its queue to extensions: `queue_update` is an
 * `AgentSession` session event (not in the extension event union), and
 * `ExtensionContext` only offers `hasPendingMessages()` (a boolean). pi-web
 * therefore mirrors the queue extension-side and publishes it in the exact
 * `{steering, followUp}` shape of pi's own `queue_update` (PROTOCOL.md
 * "Pending queue"):
 *
 *   - enqueue: the `input` event with a `streamingBehavior` (steer / followUp);
 *   - dequeue: the user `message_start` of the delivered message (pi removes
 *     the message from its queue right before emitting it; steering first, then
 *     follow-up, matched by text — same order as pi);
 *   - correction: `hasPendingMessages() === false` clears the mirror (covers
 *     `clearQueue()` from Esc / dequeue, an aborted turn, template/skill text
 *     that expanded differently, and inputs swallowed by another extension).
 *
 * This module is pure (no pi imports, no I/O) so `node --test` can run it.
 */

import { MAX_QUEUE_ITEM_CHARS, isRecord, type DeliverAs, type QueueState } from "./protocol.ts";

/**
 * Grace window after the newest enqueue during which `hasPendingMessages()`
 * must NOT be trusted as a clear signal: `input` fires before pi actually
 * pushes the message into its queue.
 */
export const QUEUE_GRACE_MS = 2_000;

interface QueueEntry {
	/** Display text: the raw input text, or a `[N images]` placeholder. */
	text: string;
	/** `Date.now()` of the enqueue. */
	at: number;
}

/** Display text of one queued message (raw text, or a placeholder for image-only input). */
export function queueDisplayText(text: unknown, imageCount = 0): string {
	const raw = typeof text === "string" ? text : "";
	if (raw.trim().length > 0) return raw;
	const images = typeof imageCount === "number" && Number.isFinite(imageCount) ? Math.trunc(imageCount) : 0;
	return images > 0 ? `[${images} image${images === 1 ? "" : "s"}]` : "";
}

/** Queue identity text of a delivered user message (mirror of `queueDisplayText`). */
export function queuedMessageText(message: unknown): string {
	if (!isRecord(message)) return "";
	const content = message.content;
	let text = "";
	let images = 0;
	if (typeof content === "string") {
		text = content;
	} else if (Array.isArray(content)) {
		const parts: string[] = [];
		for (const block of content) {
			if (typeof block === "string") parts.push(block);
			else if (isRecord(block)) {
				if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
				else if (block.type === "image") images += 1;
			}
		}
		text = parts.join("");
	}
	return queueDisplayText(text, images);
}

/** Bounded pending-queue mirror (display only; see module docs). */
export class PendingQueueTracker {
	private steering: QueueEntry[] = [];
	private followUp: QueueEntry[] = [];
	/** Highest enqueue timestamp since the last `clear()` (0 when never pushed). */
	private newest = 0;

	get size(): number {
		return this.steering.length + this.followUp.length;
	}

	get newestAt(): number {
		return this.newest;
	}

	/** Records one queued message. False when there is nothing displayable. */
	push(mode: DeliverAs, text: unknown, imageCount = 0, at: number = Date.now()): boolean {
		const display = queueDisplayText(text, imageCount);
		if (display.length === 0) return false;
		const stamp = typeof at === "number" && Number.isFinite(at) ? at : Date.now();
		const entry: QueueEntry = { text: display, at: stamp };
		if (mode === "followUp") this.followUp.push(entry);
		else this.steering.push(entry);
		if (stamp > this.newest) this.newest = stamp;
		return true;
	}

	/**
	 * Removes the message a user `message_start` just delivered: the earliest
	 * matching entry in `steering`, then in `followUp` (pi's own order).
	 */
	removeDelivered(text: unknown): boolean {
		const target = typeof text === "string" ? text : "";
		if (target.trim().length === 0) return false;
		const trimmed = target.trim();
		for (const list of [this.steering, this.followUp]) {
			const index = list.findIndex((item) => item.text === target || item.text.trim() === trimmed);
			if (index === -1) continue;
			list.splice(index, 1);
			return true;
		}
		return false;
	}

	/** Empties the mirror. True when something was dropped. */
	clear(): boolean {
		if (this.size === 0) return false;
		this.steering = [];
		this.followUp = [];
		this.newest = 0;
		return true;
	}

	/** The `{steering, followUp}` payload, each item capped at `maxChars`. */
	snapshot(maxChars: number = MAX_QUEUE_ITEM_CHARS): QueueState {
		const limit =
			typeof maxChars === "number" && Number.isFinite(maxChars) && maxChars > 0 ? Math.trunc(maxChars) : MAX_QUEUE_ITEM_CHARS;
		const cut = (text: string): string => (text.length > limit ? `${text.slice(0, Math.max(1, limit - 1))}\u2026` : text);
		return {
			steering: this.steering.map((item) => cut(item.text)),
			followUp: this.followUp.map((item) => cut(item.text)),
		};
	}
}
