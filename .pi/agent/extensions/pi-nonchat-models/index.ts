/**
 * pi-nonchat-models — expose non-chat models (classifiers, image models) to
 * codemode (`models.classify()` / `models.generateImages()`) via a provider
 * extension. models.json cannot declare these: its schema has no `type` /
 * `output` fields and cannot carry call implementations (see the module
 * comments in common.ts for the config shape).
 *
 *   ~/.pi/agent/nonchat-models.json        declarative provider/model metadata
 *   classifier-models.ts                   classifier wire protocols
 *   image-models.ts                        image wire protocols
 *   extend-models.ts                       tool implementations (ASR / TTS, …)
 *
 * The `providers` section registers pi models (classifier / image). The
 * `extendProviders` section registers *tools* instead (pi has no audio model
 * type), see extend-models.ts.
 *
 * Reload after editing the config (`/reload` or restart pi).
 *
 * Usage from a codemode script:
 *   const j = await models.getModelOfType("classifier", "saigw-classifier", "deepseek-flash");
 *   const r = await models.classify(j, { state: {...}, questions: {...} });
 *
 *   const m = await models.getModelOfType("image", "yealink-images", "azure/gpt-image-2.5-flare");
 *   const g = await models.generateImages(m, { input: [{ type: "text", text: "..." }] });
 *
 *   const t = await tools.asr_transcribe({ path: "clip.wav" });
 */

import type { ExtensionAPI, ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import {
	authKey,
	readExtendProviders,
	readProviders,
	type ExtendProviderEntry,
	type ProviderEntry,
} from "./common";
import { classifiers } from "./classifier-models";
import { images } from "./image-models";
import { buildExtendTarget, extendImplementations, type ExtendModelTarget } from "./extend-models";

export default function (pi: ExtensionAPI) {
	for (const entry of readProviders()) {
		pi.registerProvider(entry.id, buildProviderConfig(entry));
	}

	// `extendProviders` models become tools, not pi models. Config errors fail
	// the extension here; registration waits for session_start because
	// pi.getAllTools() throws during extension loading and we want to check for
	// tool-name clashes with other extensions before registering.
	const extendTargets = collectExtendTargets(readExtendProviders());
	if (extendTargets.size > 0) {
		const registeredExtendTools = new Set<string>();
		pi.on("session_start", () => registerExtendTools(pi, extendTargets, registeredExtendTools));
	}
}

// -----------------------------------------------------------------------------
// providers → pi models
// -----------------------------------------------------------------------------

function buildProviderConfig(entry: ProviderEntry) {
	const models: ProviderModelConfig[] = [];
	const classifierImpls: Record<string, { classify: unknown }> = {};
	const imageImpls: Record<string, { generateImages: unknown }> = {};

	for (const model of entry.models) {
		if (model.type === "classifier") {
			const implementation = classifiers[model.implementation as keyof typeof classifiers];
			if (!implementation) {
				throw new Error(
					`nonchat-models.json: provider "${entry.id}" model "${model.id}" uses unknown classifier implementation "${model.implementation}" (available: ${Object.keys(classifiers).join(", ")})`,
				);
			}
			models.push({
				type: "classifier",
				id: model.id,
				name: model.name ?? model.id,
				api: model.implementation,
				baseUrl: entry.baseUrl,
				input: model.input ?? ["text"],
				cost: model.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: model.contextWindow ?? 128000,
			});
			classifierImpls[model.implementation] = implementation;
		} else {
			const implementation = images[model.implementation as keyof typeof images];
			if (!implementation) {
				throw new Error(
					`nonchat-models.json: provider "${entry.id}" model "${model.id}" uses unknown image implementation "${model.implementation}" (available: ${Object.keys(images).join(", ")})`,
				);
			}
			models.push({
				type: "image",
				id: model.id,
				name: model.name ?? model.id,
				api: model.implementation,
				baseUrl: entry.baseUrl,
				input: model.input ?? ["text"],
				output: model.output ?? ["image"],
				cost: model.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			});
			imageImpls[model.implementation] = implementation;
		}
	}

	return {
		name: entry.name,
		baseUrl: entry.baseUrl,
		apiKey: authKey(entry.auth, entry.id),
		models,
		...(Object.keys(classifierImpls).length > 0 ? { classifiers: classifierImpls } : {}),
		...(Object.keys(imageImpls).length > 0 ? { images: imageImpls } : {}),
	};
}

// -----------------------------------------------------------------------------
// extendProviders → pi tools
// -----------------------------------------------------------------------------

/** Group extend targets by implementation, validating the config against the registry. */
function collectExtendTargets(entries: ExtendProviderEntry[]): Map<string, ExtendModelTarget[]> {
	const targetsByImplementation = new Map<string, ExtendModelTarget[]>();
	for (const entry of entries) {
		for (const model of entry.models) {
			const implementation = extendImplementations[model.implementation];
			if (!implementation) {
				throw new Error(
					`nonchat-models.json: extendProviders "${entry.id}" model "${model.id}" uses unknown implementation "${model.implementation}" (available: ${Object.keys(extendImplementations).join(", ")})`,
				);
			}
			if (model.capability && model.capability !== implementation.capability) {
				throw new Error(
					`nonchat-models.json: extendProviders "${entry.id}" model "${model.id}" declares capability "${model.capability}" but implementation "${model.implementation}" serves "${implementation.capability}"`,
				);
			}
			const targets = targetsByImplementation.get(model.implementation) ?? [];
			const duplicate = targets.find((target) => target.model.id === model.id);
			if (duplicate) {
				throw new Error(
					`nonchat-models.json: extendProviders model id "${model.id}" is declared twice for implementation "${model.implementation}" (providers "${duplicate.provider.id}" and "${entry.id}"); the tools' \`model\` parameter matches by id and would be ambiguous`,
				);
			}
			targets.push(buildExtendTarget(entry, model));
			targetsByImplementation.set(model.implementation, targets);
		}
	}
	return targetsByImplementation;
}

/** Append the configured models (with resolved URLs) to a tool description. */
function describeTargets(targets: ExtendModelTarget[]): string {
	const lines = targets.map(
		(target) =>
			`- ${target.model.id}${target.model.name ? ` (${target.model.name})` : ""}: provider ${target.provider.id}${target.provider.name ? ` "${target.provider.name}"` : ""} → ${target.baseUrl}`,
	);
	return `\n\nConfigured models for this tool (pass the id as \`model\`; default is the first):\n${lines.join("\n")}`;
}

/** Register the tools of every configured extend implementation. Called on session_start. */
function registerExtendTools(
	pi: ExtensionAPI,
	targetsByImplementation: Map<string, ExtendModelTarget[]>,
	registeredByUs: Set<string>,
): void {
	const existing = new Map(pi.getAllTools().map((tool) => [tool.name, tool]));
	const clashes: string[] = [];
	for (const [implementationName, targets] of targetsByImplementation) {
		for (const spec of extendImplementations[implementationName].tools) {
			const clash = existing.get(spec.name);
			// pi keeps the first registration per tool name; a repeated session_start
			// in this instance finds our own earlier registration under the name.
			if (clash && !registeredByUs.has(spec.name)) {
				clashes.push(
					`"${spec.name}" is already provided by ${clash.sourceInfo?.path ?? "another extension"}; extendProviders "${targets[0].provider.id}" wants it`,
				);
				continue;
			}
			pi.registerTool({
				name: spec.name,
				label: spec.label,
				description: spec.description + describeTargets(targets),
				promptSnippet: spec.promptSnippet,
				promptGuidelines: spec.promptGuidelines,
				parameters: spec.parameters,
				execute(_toolCallId, params, signal, _onUpdate, ctx) {
					return spec.execute(params, targets, { cwd: ctx.cwd, signal });
				},
			});
			registeredByUs.add(spec.name);
		}
	}
	if (clashes.length > 0) {
		throw new Error(`nonchat-models.json: tool name clash, conflicting tools not registered: ${clashes.join("; ")}`);
	}
}
