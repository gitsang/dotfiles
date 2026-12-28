/**
 * Shared test helpers for pi-web tests (not a test file itself).
 */

import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export async function waitFor(condition: () => boolean, timeoutMs = 2000, intervalMs = 5): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error("waitFor timed out");
		await delay(intervalMs);
	}
}

export interface RecordedFrame {
	connection: number;
	frame: Record<string, unknown>;
}

export interface FakeDaemonConnection {
	index: number;
	socket: Socket;
	closed: boolean;
}

export interface FakeDaemon {
	dir: string;
	socketPath: string;
	connections: FakeDaemonConnection[];
	recorded: RecordedFrame[];
	listen(): Promise<void>;
	close(): Promise<void>;
	cleanup(): void;
	waitForConnection(count: number, timeoutMs?: number): Promise<FakeDaemonConnection>;
	waitForRecorded(match: (frame: Record<string, unknown>) => boolean, timeoutMs?: number): Promise<Record<string, unknown>>;
	waitForFrameType(
		type: string,
		options?: { since?: number; connection?: number; timeoutMs?: number },
	): Promise<Record<string, unknown>>;
	send(frame: unknown, connectionIndex?: number): void;
	closeConnection(connectionIndex?: number): void;
}

export function createFakeDaemon(existingSocketPath?: string): FakeDaemon {
	const dir = existingSocketPath ? dirname(existingSocketPath) : mkdtempSync(join(tmpdir(), "pi-web-test-"));
	const socketPath = existingSocketPath ?? join(dir, "agent.sock");
	const connections: FakeDaemonConnection[] = [];
	const recorded: RecordedFrame[] = [];

	const server: Server = createServer((socket) => {
		const connection: FakeDaemonConnection = { index: connections.length, socket, closed: false };
		connections.push(connection);
		let buffer = "";
		socket.setEncoding("utf8");
		socket.on("data", (chunk: string) => {
			buffer += chunk;
			let newline = buffer.indexOf("\n");
			while (newline !== -1) {
				const line = (buffer.slice(0, newline).endsWith("\r") ? buffer.slice(0, newline - 1) : buffer.slice(0, newline));
				buffer = buffer.slice(newline + 1);
				newline = buffer.indexOf("\n");
				if (line.trim().length === 0) continue;
				try {
					const parsed: unknown = JSON.parse(line);
					if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
						recorded.push({ connection: connection.index, frame: parsed as Record<string, unknown> });
					}
				} catch {
					// Tests only send valid JSON lines from the extension; ignore noise.
				}
			}
		});
		socket.on("close", () => {
			connection.closed = true;
		});
		socket.on("error", () => {});
	});

	const daemon: FakeDaemon = {
		dir,
		socketPath,
		connections,
		recorded,
		listen: () =>
			new Promise<void>((resolve, reject) => {
				server.once("error", reject);
				server.listen(socketPath, () => {
					server.removeListener("error", reject);
					resolve();
				});
			}),
		close: async () => {
			for (const connection of connections) {
				try {
					connection.socket.destroy();
				} catch {
					// Already closed.
				}
			}
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
		cleanup: () => {
			try {
				rmSync(dir, { recursive: true, force: true });
			} catch {
				// Best effort.
			}
		},
		waitForConnection: async (count, timeoutMs) => {
			await waitFor(() => connections.length >= count, timeoutMs);
			return connections[count - 1] as FakeDaemonConnection;
		},
		waitForRecorded: async (match, timeoutMs) => {
			let found: Record<string, unknown> | undefined;
			await waitFor(() => {
				const hit = recorded.find((entry) => match(entry.frame));
				if (hit) found = hit.frame;
				return hit !== undefined;
			}, timeoutMs);
			return found as Record<string, unknown>;
		},
		waitForFrameType: async (type, options = {}) => {
			let found: Record<string, unknown> | undefined;
			await waitFor(() => {
				const hit = recorded.find(
					(entry, index) =>
						index >= (options.since ?? 0) &&
						(options.connection === undefined || entry.connection === options.connection) &&
						entry.frame.type === type,
				);
				if (hit) found = hit.frame;
				return hit !== undefined;
			}, options.timeoutMs);
			return found as Record<string, unknown>;
		},
		send: (frame, connectionIndex) => {
			const index = connectionIndex ?? connections.length - 1;
			const connection = connections[index];
			if (!connection) throw new Error(`no fake daemon connection ${index}`);
			connection.socket.write(`${JSON.stringify(frame)}\n`);
		},
		closeConnection: (connectionIndex) => {
			const index = connectionIndex ?? connections.length - 1;
			connections[index]?.socket.destroy();
		},
	};

	return daemon;
}

/** Returns all recorded frames (optionally filtered by connection index). */
export function framesOn(daemon: FakeDaemon, connectionIndex: number): Record<string, unknown>[] {
	return daemon.recorded.filter((entry) => entry.connection === connectionIndex).map((entry) => entry.frame);
}
