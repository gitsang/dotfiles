import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

const TUI_STUB_SOURCE = "export function setTerminalFocused() {}\n";
const TUI_STUB_URL = "data:text/javascript," + encodeURIComponent(TUI_STUB_SOURCE);
const hooksAvailable = typeof registerHooks === "function";

let extension: ((pi: unknown) => void) | undefined;

if (hooksAvailable) {
	registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "@earendil-works/pi-tui") {
				return { url: TUI_STUB_URL, shortCircuit: true };
			}
			if (specifier === "@earendil-works/pi-coding-agent") {
				return { url: "data:text/javascript,export {}", shortCircuit: true };
			}
			return nextResolve(specifier, context);
		},
	});
	const mod = (await import("./index.ts")) as { default: (pi: unknown) => void };
	extension = mod.default;
}

const noHooks = hooksAvailable ? false : "node:module registerHooks unavailable";

interface Harness {
	emitted: Array<{ focused: boolean }>;
	/** Texts passed to `ctx.ui.notify`. */
	notifications: string[];
	press(data: string): unknown;
	/** Delivers `pi-focus:web` evidence, as the pi-web extension does. */
	web(data: unknown): void;
	lifecycle(name: string, event?: unknown): void;
	sessionStart(): void;
	shutdown(): void;
	command(name: string, args?: string): Promise<unknown>;
}

interface HarnessOptions {
	/** Session id reported by `ctx.sessionManager.getSessionId()`. */
	sessionId?: string;
	mode?: string;
}

function createHarness(options: HarnessOptions = {}): Harness {
	const emitted: Array<{ focused: boolean }> = [];
	const notifications: string[] = [];
	const lifecycle = new Map<string, Array<(event: unknown, ctx: unknown) => void>>();
	const inputHandlers: Array<(data: string) => unknown> = [];
	const channelHandlers = new Map<string, Array<(data: unknown) => void>>();
	const commands = new Map<string, (args: string, ctx: unknown) => unknown>();
	const events = {
		on(name: string, handler: (data: unknown) => void) {
			const list = channelHandlers.get(name) ?? [];
			list.push(handler);
			channelHandlers.set(name, list);
			return () => {
				const current = channelHandlers.get(name);
				if (!current) return;
				const index = current.indexOf(handler);
				if (index >= 0) current.splice(index, 1);
			};
		},
		emit(name: string, data: unknown) {
			if (name === "pi-focus:change") {
				emitted.push(data as { focused: boolean });
				return;
			}
			for (const handler of [...(channelHandlers.get(name) ?? [])]) handler(data);
		},
	};
	const pi = {
		events,
		on(name: string, handler: (event: unknown, ctx: unknown) => void) {
			const list = lifecycle.get(name) ?? [];
			list.push(handler);
			lifecycle.set(name, list);
			return () => {
				const current = lifecycle.get(name);
				if (!current) return;
				const index = current.indexOf(handler);
				if (index >= 0) current.splice(index, 1);
			};
		},
		registerCommand(name: string, spec: { handler: (args: string, ctx: unknown) => unknown }) {
			if (typeof spec?.handler === "function") commands.set(name, spec.handler);
		},
	};
	const ctx = {
		hasUI: true,
		mode: options.mode ?? "tui",
		sessionManager: {
			getSessionId: () => options.sessionId,
		},
		ui: {
			onTerminalInput(handler: (data: string) => unknown) {
				inputHandlers.push(handler);
				return () => {
					const index = inputHandlers.indexOf(handler);
					if (index >= 0) inputHandlers.splice(index, 1);
				};
			},
			notify(text: string) {
				notifications.push(String(text));
			},
		},
	};
	const fire = (name: string, event: unknown): void => {
		for (const handler of [...(lifecycle.get(name) ?? [])]) handler(event, ctx);
	};
	// Silence DEC 1004 enable/disable writes (\x1b[?1004h/l) in test output.
	const realWrite = process.stdout.write.bind(process.stdout);
	process.stdout.write = (() => true) as typeof process.stdout.write;
	extension!(pi);
	const restore = (): void => {
		process.stdout.write = realWrite;
	};
	return {
		emitted,
		press(data: string) {
			let last: unknown;
			for (const handler of [...inputHandlers]) last = handler(data);
			return last;
		},
		web(data: unknown) {
			events.emit("pi-focus:web", data);
		},
		lifecycle: fire,
		sessionStart() {
			fire("session_start", {});
		},
		shutdown() {
			fire("session_shutdown", {});
			restore();
		},
		notifications,
		async command(name: string, args = "") {
			const handler = commands.get(name);
			if (!handler) throw new Error(`command not registered: ${name}`);
			return handler(args, ctx);
		},
	};
}

test("keyboard input in this pane broadcasts focus (and is not consumed)", { skip: noHooks }, () => {
	const h = createHarness();
	h.sessionStart();
	h.emitted.length = 0;
	assert.equal(h.press("a"), undefined);
	assert.deepEqual(h.emitted, [{ focused: true }]);
	h.press("\r");
	assert.equal(h.emitted.length, 2);
	h.shutdown();
});

test("attending input is rebroadcast every time even when already focused", { skip: noHooks }, () => {
	const h = createHarness();
	h.sessionStart();
	h.emitted.length = 0;
	h.press("x");
	h.press("y");
	h.lifecycle("input", { source: "interactive", text: "hi" });
	assert.equal(h.emitted.length, 3);
	assert.ok(h.emitted.every((event) => event.focused));
	h.shutdown();
});

test("mouse events delivered to this pane are attention", { skip: noHooks }, () => {
	const h = createHarness();
	h.sessionStart();
	h.emitted.length = 0;
	h.press("\x1b[<64;10;5M");
	assert.deepEqual(h.emitted, [{ focused: true }]);
	h.shutdown();
});

test("terminal-generated replies are not user actions", { skip: noHooks }, () => {
	const h = createHarness();
	h.sessionStart();
	h.emitted.length = 0;
	for (const reply of [
		"\x1b[?62;22c",
		"\x1b[>1;2c",
		"\x1b[?2004;1$y",
		"\x1b[12;40R",
		"\x1b]11;rgb:1111/2222/3333\x07",
	]) {
		h.press(reply);
	}
	assert.deepEqual(h.emitted, []);
	h.shutdown();
});

test("DEC 1004 focus-out is the only blur signal; focus-in is attention", { skip: noHooks }, () => {
	const h = createHarness();
	h.sessionStart();
	h.emitted.length = 0;
	assert.deepEqual(h.press("\x1b[O"), { consume: true });
	assert.deepEqual(h.emitted, [{ focused: false }]);
	// repeated blur is not rebroadcast
	h.press("\x1b[O");
	assert.equal(h.emitted.length, 1);
	assert.deepEqual(h.press("\x1b[I"), { consume: true });
	assert.deepEqual(h.emitted[1], { focused: true });
	// focus-in is rebroadcast on every occurrence
	h.press("\x1b[I");
	assert.equal(h.emitted.length, 3);
	h.shutdown();
});

test("extension-sourced and rpc input is not user attention", { skip: noHooks }, () => {
	const h = createHarness();
	h.sessionStart();
	h.emitted.length = 0;
	h.lifecycle("input", { source: "extension", text: "queued" });
	h.lifecycle("input", { source: "rpc", text: "queued" });
	assert.deepEqual(h.emitted, []);
	h.lifecycle("user_bash", { command: "ls" });
	assert.deepEqual(h.emitted, [{ focused: true }]);
	h.shutdown();
});

test("web focus is rebroadcast on every click", { skip: noHooks }, () => {
	const h = createHarness({ sessionId: "S1" });
	h.sessionStart();
	h.emitted.length = 0;
	h.web({ focused: true, sessionId: "S1" });
	assert.deepEqual(h.emitted, [{ focused: true }]);
	// clicking the same session again is another sign of attention
	h.web({ focused: true, sessionId: "S1" });
	assert.equal(h.emitted.length, 2);
	assert.ok(h.emitted.every((event) => event.focused));
	h.shutdown();
});

test("terminal blur stays silent while web evidence keeps the session focused", { skip: noHooks }, () => {
	const h = createHarness({ sessionId: "S1" });
	h.sessionStart();
	h.emitted.length = 0;
	h.web({ focused: true, sessionId: "S1" });
	assert.deepEqual(h.emitted, [{ focused: true }]);
	// terminal loses focus, but the browser still shows this session
	assert.deepEqual(h.press("\x1b[O"), { consume: true });
	assert.equal(h.emitted.length, 1);
	// only the web blur clears the composite state
	h.web({ focused: false, sessionId: "S1" });
	assert.deepEqual(h.emitted, [{ focused: true }, { focused: false }]);
	// the terminal evidence was already cleared: another web blur is silent
	h.web({ focused: false, sessionId: "S1" });
	assert.equal(h.emitted.length, 2);
	h.shutdown();
});

test("web blur stays silent while the terminal keeps focus", { skip: noHooks }, () => {
	const h = createHarness({ sessionId: "S1" });
	h.sessionStart();
	h.emitted.length = 0;
	assert.deepEqual(h.press("\x1b[O"), { consume: true });
	assert.deepEqual(h.emitted, [{ focused: false }]);
	h.web({ focused: true, sessionId: "S1" });
	assert.deepEqual(h.emitted[1], { focused: true });
	// terminal input is attention again, and keeps the state focused
	h.press("k");
	assert.equal(h.emitted.length, 3);
	h.web({ focused: false, sessionId: "S1" });
	assert.equal(h.emitted.length, 3);
	h.shutdown();
});

test("web blur without any earlier web focus emits nothing", { skip: noHooks }, () => {
	const h = createHarness({ sessionId: "S1" });
	h.sessionStart();
	h.emitted.length = 0;
	h.web({ focused: false, sessionId: "S1" });
	h.web({ focused: false });
	assert.deepEqual(h.emitted, []);
	// terminal focus is untouched by web blur
	h.press("a");
	assert.deepEqual(h.emitted, [{ focused: true }]);
	h.shutdown();
});

test("web evidence is ignored unless this extension is active (TUI)", { skip: noHooks }, () => {
	const nonTui = createHarness({ sessionId: "S1", mode: "print" });
	// before session_start (no active listener yet): ignored
	nonTui.web({ focused: true, sessionId: "S1" });
	nonTui.sessionStart();
	nonTui.emitted.length = 0;
	nonTui.web({ focused: true, sessionId: "S1" });
	assert.deepEqual(nonTui.emitted, []);
	nonTui.shutdown();

	// after session_shutdown: ignored as well
	const tui = createHarness({ sessionId: "S1" });
	tui.sessionStart();
	tui.emitted.length = 0;
	tui.shutdown();
	tui.web({ focused: true, sessionId: "S1" });
	assert.deepEqual(tui.emitted, []);
});

test("web evidence for another session id is ignored; matching or absent id is accepted", { skip: noHooks }, () => {
	const h = createHarness({ sessionId: "S1" });
	h.sessionStart();
	h.emitted.length = 0;
	h.web({ focused: true, sessionId: "OTHER" });
	assert.deepEqual(h.emitted, []);
	h.web({ focused: true, sessionId: "S1" });
	assert.deepEqual(h.emitted, [{ focused: true }]);
	h.web({ focused: true });
	assert.equal(h.emitted.length, 2);
	h.shutdown();
});

test("malformed web evidence is ignored", { skip: noHooks }, () => {
	const h = createHarness({ sessionId: "S1" });
	h.sessionStart();
	h.emitted.length = 0;
	h.web(undefined);
	h.web(null);
	h.web("focused");
	h.web({});
	h.web({ focused: "true" });
	h.web({ focused: 1 });
	assert.deepEqual(h.emitted, []);
	h.shutdown();
});

test("/pi-focus reports terminal and web evidence separately", { skip: noHooks }, async () => {
	const h = createHarness({ sessionId: "S1" });
	h.sessionStart();
	h.emitted.length = 0;
	h.web({ focused: true, sessionId: "S1" });
	h.press("\x1b[O");
	assert.equal(h.emitted.length, 1);
	await h.command("pi-focus");
	const shown = h.notifications.at(-1) ?? "";
	assert.match(shown, /^focused: true$/m);
	assert.match(shown, /^terminal: false/m);
	assert.match(shown, /^web: true/m);
	assert.match(shown, /^channel: pi-focus:change$/m);
	h.shutdown();
});
