/**
 * pi-command-enhance
 *
 * `/` 命令回车直接执行（slash-enter）。
 *
 * 当你把 `tui.input.newLine` 绑定到 enter（回车换行、ctrl+enter 提交）时，
 * pi 内置编辑器对命令名菜单的"回车确认"走 tui.select.confirm（默认 enter），
 * 你的 enter 被 newLine 抢占后，命令名菜单里的回车就只会换行。
 *
 * 这里拦截回车：仅当文本是单行、以 "/" 开头、还没输入空格（正在敲命令名）时，
 * 按"提交"处理 —— 命令名补全菜单开着就先应用选中项再提交（与默认行为一致）；
 * 菜单没开（已敲全名）也直接提交。
 * 行尾 `\` + 回车 仍然强制换行（保留内置逃生口）。
 * 其他一切按键原样透传：普通文本回车换行，ctrl+enter / ctrl+s 提交。
 */

import { CustomEditor, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { matchesKey } from "@earendil-works/pi-tui";

class CommandEnhanceEditor extends CustomEditor {
	constructor(tui: any, theme: any, keybindings: any, base?: CustomEditor) {
		super(tui, theme, keybindings);
		// 如果别的扩展已经替换过编辑器，就继承它的原型，保留其行为
		if (base && base.constructor !== CustomEditor) {
			Object.setPrototypeOf(this, Object.getPrototypeOf(base));
		}
	}

	handleInput(data: string): void {
		// confirmAutocomplete/submitValue 是基类的 protected/private 成员，运行时可直接访问
		const self = this as any;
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
