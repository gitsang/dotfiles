/**
 * pi-command-enhance
 *
 * 两个增强，合并在一个自定义编辑器里（无命令面板，全部用 pi 原生补全菜单）：
 *
 * 1. `/` 命令回车直接执行（slash-enter）
 *    当你把 `tui.input.newLine` 绑定到 enter（回车换行、ctrl+enter 提交）时，
 *    pi 内置编辑器对命令名菜单的"回车确认"走 tui.select.confirm（默认 enter），
 *    你的 enter 被 newLine 抢占后，命令名菜单里的回车就只会换行。
 *    这里拦截回车：仅当文本是单行、以 "/" 开头、还没输入空格（正在敲命令名）时，
 *    按"提交"处理 —— 命令名补全菜单开着就先应用选中项再提交（与默认行为一致）；
 *    菜单没开（已敲全名）也直接提交。
 *    行尾 `\` + 回车 仍然强制换行（保留内置逃生口）。
 *
 * 2. 快捷键在光标处打开原生命令补全菜单，默认 ctrl+p
 *    可在 ~/.pi/agent/keybindings.json 里配置：
 *      { "app.commandComplete.open": "ctrl+shift+p" }   // 改键（支持数组多键）
 *      { "app.commandComplete.open": [] }               // 禁用
 *    改完 /reload 生效。任何光标位置都可用：
 *      - 空编辑器 / 文本中间 → 弹出完整命令列表，选中后在光标处插入 "/命令 "，
 *        原有文本不动（实现：包装补全 provider，强制请求返回命令项、prefix 为空）
 *      - 正在敲命令名（"/mo"）→ 原生模糊过滤命令列表
 *    菜单本身是 pi 原生的：↑↓ 选择、tab/enter 补全、esc 取消，全部走你的 keybindings。
 *    已知限制：菜单打开后继续输入会回到原生过滤（文本中间的插入模式不保留过滤）。
 */

import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	matchesKey,
	type AutocompleteProvider,
	type AutocompleteSuggestions,
	type KeyId,
} from "@earendil-works/pi-tui";

const COMPLETE_KEYBINDING_ID = "app.commandComplete.open";
const COMPLETE_DEFAULT_KEY: KeyId = "ctrl+p";
/** Private marker prefix: never a real editor prefix, survives applyCompletion. */
const COMMAND_INSERT_MARKER = "\u0000pi-command-enhance:insert-command";

/** Resolve the completion keys from the injected keybindings manager. */
function completeKeysFrom(kb: { getUserBindings: () => Record<string, unknown> }): KeyId[] {
	try {
		const raw = kb.getUserBindings()[COMPLETE_KEYBINDING_ID];
		const list = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
		const keys = list.filter((k): k is KeyId => typeof k === "string" && k.length > 0);
		// Unconfigured → default; explicitly set to [] → disabled.
		return raw === undefined ? [COMPLETE_DEFAULT_KEY] : keys;
	} catch {
		return [COMPLETE_DEFAULT_KEY];
	}
}

/**
 * Wrap pi's native provider: a forced request flagged by the editor returns
 * the command list with an empty (marker) prefix, so applying a completion
 * inserts `/name ` at the cursor without touching the surrounding text.
 * Everything else delegates unchanged.
 */
function wrapCommandProvider(inner: AutocompleteProvider, editor: CommandEnhanceEditor): AutocompleteProvider {
	return {
		get triggerCharacters() {
			return inner.triggerCharacters;
		},
		async getSuggestions(lines, cursorLine, cursorCol, options): Promise<AutocompleteSuggestions | null> {
			if (options.force && editor.takeInsertRequest()) {
				// Native provider lists commands for a bare "/" at line start.
				const suggestions = await inner.getSuggestions(["/"], 0, 1, { ...options, force: false });
				if (!suggestions || suggestions.items.length === 0) return null;
				return { items: suggestions.items, prefix: COMMAND_INSERT_MARKER };
			}
			return inner.getSuggestions(lines, cursorLine, cursorCol, options);
		},
		applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
			if (prefix === COMMAND_INSERT_MARKER) {
				const line = lines[cursorLine] ?? "";
				const insert = `/${item.value} `;
				const newLines = [...lines];
				newLines[cursorLine] = line.slice(0, cursorCol) + insert + line.slice(cursorCol);
				return { lines: newLines, cursorLine, cursorCol: cursorCol + insert.length };
			}
			return inner.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
		},
		shouldTriggerFileCompletion: inner.shouldTriggerFileCompletion?.bind(inner),
	};
}

class CommandEnhanceEditor extends CustomEditor {
	private completeKeys: KeyId[] = [];
	private insertCommandRequested = false;

	constructor(tui: any, theme: any, keybindings: any, base?: CustomEditor) {
		super(tui, theme, keybindings);
		// 如果别的扩展已经替换过编辑器，就继承它的原型，保留其行为
		if (base && base.constructor !== CustomEditor) {
			Object.setPrototypeOf(this, Object.getPrototypeOf(base));
		}
		this.completeKeys = completeKeysFrom(keybindings);
	}

	override setAutocompleteProvider(provider: AutocompleteProvider): void {
		super.setAutocompleteProvider(wrapCommandProvider(provider, this));
	}

	/** Consume the one-shot "insert command at cursor" flag (called by the wrapper). */
	takeInsertRequest(): boolean {
		const requested = this.insertCommandRequested;
		this.insertCommandRequested = false;
		return requested;
	}

	handleInput(data: string): void {
		// confirmAutocomplete/submitValue/requestAutocomplete 等是基类的
		// protected/private 成员，运行时可直接访问
		const self = this as any;

		// 1. 快捷键 → 在光标处打开原生命令补全
		if (!this.isShowingAutocomplete()) {
			for (const key of this.completeKeys) {
				if (matchesKey(data, key)) {
					this.openNativeCompletion();
					return;
				}
			}
		}

		// 2. `/命令名` 回车直接执行
		if (matchesKey(data, "enter") && !self.disableSubmit) {
			const lines: string[] = self.getLines();
			const cursor = self.getCursor();
			const before = (lines[cursor.line] ?? "").slice(0, cursor.col);
			const inCommandName =
				lines.length === 1 && cursor.line === 0 && /^\s*\/\S*$/.test(before);

			if (inCommandName && !before.endsWith("\\")) {
				if (self.isShowingAutocomplete()) {
					// 与默认 enter 行为一致：命令名菜单 → 应用选中项并提交；
					// 参数/路径菜单 → 只应用补全，不提交。
					if (self.confirmAutocomplete() === "applied") return;
				}
				self.submitValue();
				return;
			}
		}

		super.handleInput(data);
	}

	/** Open pi's native command menu at the cursor, wherever the cursor is. */
	private openNativeCompletion(): void {
		const self = this as any;
		if (!self.autocompleteProvider) return;

		const lines: string[] = self.getLines();
		const cursor = self.getCursor();
		const before = (lines[cursor.line] ?? "").slice(0, cursor.col);
		if (cursor.line === 0 && /^\s*\/\S*$/.test(before)) {
			// 行首正在敲命令名：原生模糊过滤（"/mo" → model…）
			self.requestAutocomplete({ force: false, explicitTab: false });
		} else {
			// 空编辑器 / 文本中间：命令列表 + 光标处插入模式
			this.insertCommandRequested = true;
			self.requestAutocomplete({ force: true, explicitTab: false });
		}
	}
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		const previous = ctx.ui.getEditorComponent();
		ctx.ui.setEditorComponent((tui, theme, keybindings) => {
			const base = previous?.(tui, theme, keybindings) as CustomEditor | undefined;
			return new CommandEnhanceEditor(tui, theme, keybindings, base);
		});
	});
}
