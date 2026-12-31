/**
 * Web focus evidence: bridges pi-web's daemon `web_focus` notifications to the
 * pi-focus extension.
 *
 * The pi-web and pi-focus extensions run in the same pi process under the same
 * resource loader, so they share `pi.events`. That event bus (not a global slot)
 * is the channel of record: it is per-loader, so pi-subagents child sessions —
 * which load their own copy of the ambient extensions — cannot cross-talk, and
 * subscriptions are dropped automatically when the extension is invalidated.
 */

/** Channel pi-focus subscribes to for web (pi-web browser) focus evidence. */
export const WEB_FOCUS_EVIDENCE_CHANNEL = "pi-focus:web";

/** Payload of `pi-focus:web`. */
export interface WebFocusEvidence {
	focused: boolean;
	/** This session's id; pi-focus ignores evidence addressed to another session. */
	sessionId?: string;
}

interface EventBusLike {
	emit(channel: string, data: unknown): void;
}

/**
 * Emits one piece of web focus evidence for `sessionId`. Returns whether the
 * event was emitted; never throws (a stale pi runtime throws from `emit`, and
 * pi-focus being absent is not an error).
 */
export function emitWebFocusEvidence(
	pi: { events?: EventBusLike } | null | undefined,
	sessionId: string | null | undefined,
	focused: boolean,
): boolean {
	if (typeof focused !== "boolean") return false;
	const payload: WebFocusEvidence =
		typeof sessionId === "string" && sessionId.length > 0 ? { focused, sessionId } : { focused };
	try {
		const events = pi?.events;
		if (!events || typeof events.emit !== "function") return false;
		events.emit(WEB_FOCUS_EVIDENCE_CHANNEL, payload);
		return true;
	} catch {
		return false;
	}
}
