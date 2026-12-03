/**
 * pi-command-enhance
 *
 * 两个增强，合并在一个自定义编辑器里（无命令面板）：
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
 * 2. 快捷键打开 pi 原生命令补全菜单，默认 ctrl+p
 *    可在 ~/.pi/agent/keybindings.json 里配置：
 *      { "app.commandComplete.open": "ctrl+shift+p" }   // 改键（支持数组多键）
 *      { "app.commandComplete.open": [] }               // 禁用
 *    改完 /reload 生效。行为：
 *      - 编辑器为空 → 插入 "/" 并弹出命令列表（等同于输入 /）
 *      - 正在敲命令名（"/mo"）→ 强制刷新命令列表
 *      - 已输入 "/cmd 参数" → 触发原生参数/路径补全
 *    菜单本身是 pi 原生的：↑↓ 选择、tab/enter 补全、esc 取消，全部走你的 keybindings。
 */

import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { matchesKey, type KeyId } from "@earendil-works/pi-tui";

const COMPLETE_KEYBINDING_ID = "app.commandComplete.open";
const COMPLETE_DEFAULT_KEY: KeyId = "ctrl+p";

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

class CommandEnhanceEditor extends CustomEditor {
	private completeKeys: KeyId[] = [];

	constructor(tui: any, theme: any, keybindings: any, base?: CustomEditor) {
		super(tui, theme, keybindings);
		// 如果别的扩展已经替换过编辑器，就继承它的原型，保留其行为
		if (base && base.constructor !== CustomEditor) {
			Object.setPrototypeOf(this, Object.getPrototypeOf(base));
		}
		this.completeKeys = completeKeysFrom(keybindings);
	}

	handleInput(data: string): void {
		// confirmAutocomplete/submitValue/requestAutocomplete 等是基类的
		// protected/private 成员，运行时可直接访问
		const self = this as any;

		// 1. 快捷键 → 打开原生命令补全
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

	/** Trigger pi's native autocomplete menu for the current editor state. */
	private openNativeCompletion(): void {
		const self = this as any;
		if (!self.autocompleteProvider) return;

		if (this.getText().length === 0) {
			// 空编辑器：走 "/" 的正常输入路径（插入 + 弹出命令列表）
			super.handleInput("/");
			return;
		}

		const lines: string[] = self.getLines();
		const cursor = self.getCursor();
		const before = (lines[cursor.line] ?? "").slice(0, cursor.col);
		if (cursor.line === 0 && /^\s*\/\S*$/.test(before)) {
			// 正在敲命令名：强制刷新命令列表
			self.requestAutocomplete({ force: false, explicitTab: false });
		} else {
			// 其他文本（含 "/cmd 参数"）：原生强制补全（参数/文件路径）
			self.forceFileAutocomplete(false);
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
