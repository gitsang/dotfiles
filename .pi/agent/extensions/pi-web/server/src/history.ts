/**
 * Pi session JSONL scanning, indexing and branch reconstruction.
 *
 * Session files live under the sessions root as `**\/<timestamp>_<uuid>.jsonl`
 * (docs/session-format.md): the first line is a `session` header, the rest are
 * tree entries linked by `id`/`parentId`. The active branch is reconstructed by
 * walking `parentId` from the last entry (or an explicit leaf id) backwards.
 */

import { createReadStream, statSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { countMessages, extractMessageText, isRecord, previewText, type ModelRef } from "./wire.ts";

export const DEFAULT_TITLE_PREVIEW_CHARS = 80;
/** Stop collecting branch entries beyond this cap (keeps huge sessions bounded). */
export const MAX_BRANCH_ENTRIES = 200_000;
/** Max bytes read per session file when building full snapshots. */
export const MAX_SESSION_FILE_BYTES = 256 * 1024 * 1024;
/** Max distinct session files kept in the branch cache (LRU). */
export const BRANCH_CACHE_MAX_ENTRIES = 8;
/** Default max age of the shared `list()` scan result (polling clients share one scan). */
export const DEFAULT_LIST_CACHE_MS = 1000;

export interface SessionIndexEntry {
	sessionFile: string;
	id: string;
	cwd: string;
	createdAt: string;
	updatedAt: string;
	/** Session name (session_info) or first user message preview or folder basename. */
	title: string;
	name: string | null;
	preview: string | null;
	messageCount: number;
	model: ModelRef | null;
	thinkingLevel: string | null;
	leafId: string | null;
	entryCount: number;
	size: number;
	mtimeMs: number;
}

export interface SessionBranch {
	header: Record<string, unknown> | null;
	/** Active branch entries, root → leaf (raw pi session entries). */
	entries: unknown[];
	leafId: string | null;
	/** Number of non-header entries parsed from the file. */
	totalEntries: number;
}

async function forEachJsonLine(
	file: string,
	onEntry: (entry: Record<string, unknown>) => void,
	options: { maxBytes?: number } = {},
): Promise<number> {
	let count = 0;
	const stream = createReadStream(file, { encoding: "utf8" });
	let buffer = "";
	let bytes = 0;
	const maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;
	const handleLine = (rawLine: string) => {
		let line = rawLine;
		if (line.endsWith("\r")) line = line.slice(0, -1);
		if (line.trim().length === 0) return;
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			return; // malformed line: skip
		}
		if (!isRecord(parsed)) return;
		count += 1;
		onEntry(parsed);
	};
	try {
		for await (const chunk of stream) {
			const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
			bytes += Buffer.byteLength(text, "utf8");
			buffer += text;
			let nl = buffer.indexOf("\n");
			while (nl !== -1) {
				handleLine(buffer.slice(0, nl));
				buffer = buffer.slice(nl + 1);
				nl = buffer.indexOf("\n");
			}
			if (bytes >= maxBytes) break;
		}
		if (buffer.trim().length > 0 && bytes < maxBytes) handleLine(buffer);
	} finally {
		stream.destroy();
	}
	return count;
}

function normalizeIso(value: unknown, fallbackMs: number): string {
	if (typeof value === "string") {
		const ms = Date.parse(value);
		if (!Number.isNaN(ms)) return new Date(ms).toISOString();
	}
	return new Date(fallbackMs).toISOString();
}

function deriveIdFromFilename(file: string): string {
	const leaf = basename(file).replace(/\.jsonl$/i, "");
	const idx = leaf.indexOf("_");
	if (idx >= 0 && idx < leaf.length - 1) return leaf.slice(idx + 1);
	return leaf;
}

function titleFromPreview(preview: string | null, name: string | null, cwd: string, file: string): string {
	if (name) return name;
	if (preview) return preview;
	const trimmedCwd = cwd.replace(/\/+$/, "");
	if (trimmedCwd) {
		const idx = trimmedCwd.lastIndexOf("/");
		return idx >= 0 ? trimmedCwd.slice(idx + 1) || trimmedCwd : trimmedCwd;
	}
	const dir = basename(join(file, ".."));
	return dir || "session";
}

/**
 * Reconstructs the active branch from raw session entries (tree mode).
 * - Legacy linear sessions (no entry has an `id`) are returned as-is.
 * - The leaf defaults to the last entry carrying an `id`.
 * - Missing parents / cycles end the walk safely.
 */
export function reconstructBranch(entries: unknown[], leafId?: string | null): { entries: unknown[]; leafId: string | null } {
	const byId = new Map<string, Record<string, unknown>>();
	const orderedIds: string[] = [];
	for (const entry of entries) {
		if (!isRecord(entry)) continue;
		const id = entry.id;
		if (typeof id !== "string" || id.length === 0) continue;
		byId.set(id, entry);
		orderedIds.push(id);
	}
	if (byId.size === 0) {
		// Legacy linear session (v1) without id/parentId.
		return { entries: entries.slice(), leafId: typeof leafId === "string" ? leafId : null };
	}
	let currentId: string | null = null;
	if (typeof leafId === "string" && byId.has(leafId)) currentId = leafId;
	else if (orderedIds.length > 0) currentId = orderedIds[orderedIds.length - 1];
	else currentId = null;

	const chain: unknown[] = [];
	const visited = new Set<string>();
	while (currentId !== null && !visited.has(currentId)) {
		if (chain.length >= MAX_BRANCH_ENTRIES) break;
		const entry = byId.get(currentId);
		if (!entry) break;
		visited.add(currentId);
		chain.push(entry);
		const parentId = entry.parentId;
		if (typeof parentId !== "string" || parentId.length === 0) break;
		if (!byId.has(parentId)) break; // orphan: stop at the missing parent
		currentId = parentId;
	}
	chain.reverse();
	return { entries: chain, leafId: typeof leafId === "string" && byId.has(leafId) ? leafId : (orderedIds[orderedIds.length - 1] ?? null) };
}

/** Streaming index pass over one session file (no entries retained). */
export async function indexSessionFile(file: string, statInfo: { size: number; mtimeMs: number }): Promise<SessionIndexEntry> {
	let headerId: string | null = null;
	let headerCwd: string | null = null;
	let headerTimestamp: string | null = null;
	let name: string | null = null;
	let preview: string | null = null;
	let messageCount = 0;
	let model: ModelRef | null = null;
	let thinkingLevel: string | null = null;
	let leafId: string | null = null;
	let entryCount = 0;
	let lastTimestamp: string | null = null;

	await forEachJsonLine(
		file,
		(entry) => {
			const type = entry.type;
			if (type === "session" && headerId === null && entryCount === 0) {
				if (typeof entry.id === "string" && entry.id.length > 0) headerId = entry.id;
				if (typeof entry.cwd === "string") headerCwd = entry.cwd;
				if (typeof entry.timestamp === "string") headerTimestamp = entry.timestamp;
				return;
			}
			entryCount += 1;
			if (typeof entry.id === "string" && entry.id.length > 0) leafId = entry.id;
			if (typeof entry.timestamp === "string" && !Number.isNaN(Date.parse(entry.timestamp))) {
				lastTimestamp = entry.timestamp;
			}
			switch (type) {
				case "message": {
					const message = entry.message;
					if (isRecord(message)) {
						if (message.role === "system") break;
						messageCount += 1;
						if (message.role === "user" && preview === null) {
							const text = previewText(extractMessageText(message), DEFAULT_TITLE_PREVIEW_CHARS);
							if (text.length > 0) preview = text;
						}
						if (message.role === "assistant" && model === null) {
							if (typeof message.provider === "string" && typeof message.model === "string" && message.model.length > 0) {
								model = { provider: message.provider, id: message.model };
							}
						}
					}
					break;
				}
				case "session_info": {
					const value = entry.name;
					name = typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
					break;
				}
				case "model_change": {
					if (typeof entry.provider === "string" && typeof entry.modelId === "string" && entry.provider && entry.modelId) {
						model = { provider: entry.provider, id: entry.modelId };
					}
					break;
				}
				case "thinking_level_change": {
					if (typeof entry.thinkingLevel === "string" && entry.thinkingLevel.length > 0) thinkingLevel = entry.thinkingLevel;
					break;
				}
				default:
					break;
			}
		},
		{},
	);

	const id = headerId ?? deriveIdFromFilename(file);
	const cwd = headerCwd ?? "";
	const createdAt = normalizeIso(headerTimestamp, statInfo.mtimeMs);
	let updatedAt: string;
	if (lastTimestamp !== null) updatedAt = normalizeIso(lastTimestamp, statInfo.mtimeMs);
	else updatedAt = new Date(statInfo.mtimeMs).toISOString();
	const title = titleFromPreview(preview, name, cwd, file);
	return {
		sessionFile: file,
		id,
		cwd,
		createdAt,
		updatedAt,
		title,
		name,
		preview,
		messageCount,
		model,
		thinkingLevel,
		leafId,
		entryCount,
		size: statInfo.size,
		mtimeMs: statInfo.mtimeMs,
	};
}

/** Reads a whole session file and returns the active branch (raw entries). */
export async function readSessionBranch(file: string, options: { maxBytes?: number } = {}): Promise<SessionBranch> {
	let header: Record<string, unknown> | null = null;
	const rawEntries: unknown[] = [];
	let leafId: string | null = null;
	let total = 0;
	await forEachJsonLine(
		file,
		(entry) => {
			if (entry.type === "session" && header === null && total === 0) {
				header = entry;
				return;
			}
			total += 1;
			if (rawEntries.length >= MAX_BRANCH_ENTRIES) return;
			rawEntries.push(entry);
			if (typeof entry.id === "string" && entry.id.length > 0) leafId = entry.id;
		},
		{ maxBytes: options.maxBytes ?? MAX_SESSION_FILE_BYTES },
	);
	const branch = reconstructBranch(rawEntries, leafId);
	return { header, entries: branch.entries, leafId: branch.leafId, totalEntries: total };
}

async function listJsonlFiles(root: string): Promise<string[]> {
	const out: string[] = [];
	const walk = async (dir: string): Promise<void> => {
		let dirents;
		try {
			dirents = await readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const dirent of dirents) {
			const full = join(dir, dirent.name);
			if (dirent.isDirectory()) {
				if (dirent.isSymbolicLink()) continue;
				await walk(full);
			} else if (dirent.isFile() || dirent.isSymbolicLink()) {
				if (dirent.name.endsWith(".jsonl")) out.push(full);
			}
		}
	};
	await walk(root);
	out.sort();
	return out;
}

function isFresh(entry: SessionIndexEntry): boolean {
	try {
		const st = statSyncSafe(entry.sessionFile);
		return st !== null && st.size === entry.size && st.mtimeMs === entry.mtimeMs;
	} catch {
		return false;
	}
}

function statSyncSafe(path: string): { size: number; mtimeMs: number } | null {
	try {
		const st = statSync(path);
		return { size: st.size, mtimeMs: st.mtimeMs };
	} catch {
		return null;
	}
}

interface CachedBranch {
	size: number;
	mtimeMs: number;
	branch: SessionBranch;
}

export interface HistoryIndexOptions {
	/** Max age of the shared `list()` scan result in ms (default 1000); 0 disables the throttle. */
	listCacheMs?: number;
}

/**
 * Stat-cached history index over a pi sessions root. Changed files are
 * re-parsed incrementally; unchanged files reuse the cached summary.
 */
export class HistoryIndex {
	private readonly root: string;
	private readonly listCacheMs: number;
	private cache = new Map<string, SessionIndexEntry>();
	/** Stat-keyed LRU of reconstructed branches; successive page reads avoid re-parsing JSONL. */
	private branchCache = new Map<string, CachedBranch>();
	private chain: Promise<unknown> = Promise.resolve();
	/** Shared recent scan result for `list()` (polling clients reuse it). */
	private listCache: { at: number; entries: SessionIndexEntry[] } | null = null;
	private listInFlight: Promise<SessionIndexEntry[]> | null = null;

	constructor(root: string, options: HistoryIndexOptions = {}) {
		this.root = resolve(root);
		const given = options.listCacheMs;
		this.listCacheMs = typeof given === "number" && Number.isFinite(given) ? Math.max(0, Math.trunc(given)) : DEFAULT_LIST_CACHE_MS;
	}

	get sessionRoot(): string {
		return this.root;
	}

	/** Incremental rescan of the sessions root. */
	scan(): Promise<SessionIndexEntry[]> {
		const run = this.chain.then(() => this.doScan());
		this.chain = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	private async doScan(): Promise<SessionIndexEntry[]> {
		const files = await listJsonlFiles(this.root);
		const next = new Map<string, SessionIndexEntry>();
		for (const file of files) {
			let st;
			try {
				st = await stat(file);
			} catch {
				continue;
			}
			const abs = resolve(file);
			const cached = this.cache.get(abs);
			if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
				next.set(abs, cached);
				continue;
			}
			try {
				const entry = await indexSessionFile(abs, { size: st.size, mtimeMs: st.mtimeMs });
				entry.sessionFile = abs;
				next.set(abs, entry);
			} catch {
				// Unreadable/vanished file: skip.
			}
		}
		this.cache = next;
		return [...next.values()];
	}

	/** Cached summaries without touching disk (newest mtime first). */
	peekAll(): SessionIndexEntry[] {
		return [...this.cache.values()];
	}

	peek(id: string): SessionIndexEntry | null {
		return this.findBest([...this.cache.values()].filter((entry) => entry.id === id));
	}

	peekByFile(file: string): SessionIndexEntry | null {
		return this.cache.get(resolve(file)) ?? null;
	}

	private findBest(candidates: SessionIndexEntry[]): SessionIndexEntry | null {
		if (candidates.length === 0) return null;
		let best = candidates[0];
		for (const candidate of candidates) {
			if (Date.parse(candidate.updatedAt) > Date.parse(best.updatedAt)) best = candidate;
		}
		return best;
	}

	async list(): Promise<SessionIndexEntry[]> {
		const cached = this.listCache;
		if (cached && this.listCacheMs > 0 && Date.now() - cached.at < this.listCacheMs) return cached.entries.slice();
		let pending = this.listInFlight;
		if (!pending) {
			pending = this.scan().finally(() => {
				if (this.listInFlight === pending) this.listInFlight = null;
			});
			this.listInFlight = pending;
		}
		const entries = await pending;
		this.listCache = { at: Date.now(), entries };
		return entries.slice();
	}

	async getById(id: string): Promise<SessionIndexEntry | null> {
		const cached = this.peek(id);
		if (cached && isFresh(cached)) return cached;
		const entries = await this.scan();
		return this.findBest(entries.filter((entry) => entry.id === id));
	}

	async getByFile(file: string): Promise<SessionIndexEntry | null> {
		const abs = resolve(file);
		const cached = this.cache.get(abs);
		if (cached && isFresh(cached)) return cached;
		const entries = await this.scan();
		return entries.find((entry) => entry.sessionFile === abs) ?? null;
	}

	/**
	 * Reads the active branch for a session file, cached by `(file, size, mtimeMs)`
	 * (small LRU, invalidated by stat) so successive page requests do not re-parse
	 * the whole JSONL each time.
	 */
	async readBranch(file: string): Promise<SessionBranch> {
		const abs = resolve(file);
		let st: { size: number; mtimeMs: number };
		try {
			const statInfo = await stat(abs);
			st = { size: statInfo.size, mtimeMs: statInfo.mtimeMs };
		} catch {
			return readSessionBranch(abs);
		}
		const cached = this.branchCache.get(abs);
		if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
			this.branchCache.delete(abs);
			this.branchCache.set(abs, cached);
			return cached.branch;
		}
		const branch = await readSessionBranch(abs);
		this.branchCache.delete(abs);
		this.branchCache.set(abs, { size: st.size, mtimeMs: st.mtimeMs, branch });
		while (this.branchCache.size > BRANCH_CACHE_MAX_ENTRIES) {
			const oldest = this.branchCache.keys().next().value;
			if (oldest === undefined) break;
			this.branchCache.delete(oldest);
		}
		return branch;
	}

	/** Drops the cached entry for a file so the next scan re-reads it. */
	invalidateFile(file: string): void {
		const abs = resolve(file);
		this.cache.delete(abs);
		this.branchCache.delete(abs);
		this.listCache = null;
	}
}

export { countMessages };
