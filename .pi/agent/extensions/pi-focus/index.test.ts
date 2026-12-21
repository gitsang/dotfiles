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
	press(data: string): unknown;
	lifecycle(name: string, event?: unknown): void;
	sessionStart(): void;
	shutdown(): void;
}

function createHarness(): Harness {
	const emitted: Array<{ focused: boolean }> = [];
	const lifecycle = new Map<string, Array<(event: unknown, ctx: unknown) => void>>();
	const inputHandlers: Array<(data: string) => unknown> = [];
	const events = {
		on(name: string, handler: (data: unknown) => void) {
			if (name !== "pi-focus:change") return () => {};
			return () => {};
		},
		emit(name: string, data: unknown) {
			if (name === "pi-focus:change") emitted.push(data as { focused: boolean });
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
		registerCommand() {},
	};
	const ctx = {
		hasUI: true,
		mode: "tui",
		ui: {
			onTerminalInput(handler: (data: string) => unknown) {
				inputHandlers.push(handler);
				return () => {
					const index = inputHandlers.indexOf(handler);
					if (index >= 0) inputHandlers.splice(index, 1);
				};
			},
			notify() {},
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
		lifecycle: fire,
		sessionStart() {
			fire("session_start", {});
		},
		shutdown() {
			fire("session_shutdown", {});
			restore();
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
