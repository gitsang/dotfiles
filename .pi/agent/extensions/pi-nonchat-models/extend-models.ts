/**
 * Extend implementations for the pi-nonchat-models extension.
 *
 * pi's ProviderModelConfig only knows classifier / image models, so services
 * that should become *tools* (ASR, TTS, …) are declared under the
 * `extendProviders` section of ~/.pi/agent/nonchat-models.json. Each model
 * names an `implementation` from the registry at the bottom of this file;
 * index.ts registers the tools an implementation exposes with
 * pi.registerTool(), so the agent can call them directly or through codemode
 * (`tools.<name>(args)`).
 *
 * Add a new protocol by adding an entry to `extendImplementations`.
 */

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { Type, type Static, type TSchema } from "typebox";
import {
	isRecord,
	optionalAuthKey,
	requestRaw,
	type ExtendModelEntry,
	type ExtendProviderEntry,
	type RawResponse,
} from "./common";

// -----------------------------------------------------------------------------
// Targets (config → resolved endpoint)
// -----------------------------------------------------------------------------

/** One configured extend model, resolved to the URL and headers its implementation calls. */
export interface ExtendModelTarget {
	provider: ExtendProviderEntry;
	model: ExtendModelEntry;
	/** Service base URL for this model, no trailing slash. */
	baseUrl: string;
	/** Authorization headers from the provider's optional `auth`; empty when unset. */
	headers: Record<string, string>;
}

/**
 * Resolve a model's base URL: `model.baseUrl` wins outright, otherwise the
 * provider's baseUrl is used as written (scheme, host and port included).
 */
export function resolveModelBaseUrl(provider: ExtendProviderEntry, model: ExtendModelEntry): string {
	const raw = model.baseUrl ?? provider.baseUrl;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`Invalid baseUrl "${raw}" (extendProviders "${provider.id}" model "${model.id}")`);
	}
	return url.toString().replace(/\/+$/u, "");
}

/** Build a target. Extend providers are often unauthenticated: a missing key is not an error. */
export function buildExtendTarget(provider: ExtendProviderEntry, model: ExtendModelEntry): ExtendModelTarget {
	const baseUrl = resolveModelBaseUrl(provider, model);
	const apiKey = optionalAuthKey(provider.auth, provider.id);
	return {
		provider,
		model,
		baseUrl,
		headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
	};
}

// -----------------------------------------------------------------------------
// Tool plumbing
// -----------------------------------------------------------------------------

export interface ExtendToolRunContext {
	/** Session cwd, used to resolve relative file paths. */
	cwd: string;
	signal?: AbortSignal;
}

export interface ExtendToolSpec<TParams extends TSchema = TSchema> {
	name: string;
	label: string;
	description: string;
	promptSnippet: string;
	promptGuidelines: string[];
	parameters: TParams;
	execute(
		params: Static<TParams>,
		targets: ExtendModelTarget[],
		run: ExtendToolRunContext,
	): Promise<AgentToolResult<unknown>>;
}

function textResult(text: string, details?: unknown, isError = false): AgentToolResult<unknown> {
	return isError ? { content: [{ type: "text", text }], details, isError: true } : { content: [{ type: "text", text }], details };
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Pick the target named by `model`, or the first configured one when omitted. */
function selectTarget(toolName: string, targets: ExtendModelTarget[], modelId?: string): ExtendModelTarget {
	const wanted = modelId?.trim();
	if (!wanted) return targets[0];
	const hit = targets.find((target) => target.model.id === wanted);
	if (hit) return hit;
	throw new Error(
		`${toolName}: unknown model "${wanted}". Configured: ${targets
			.map((target) => `${target.model.id} (${target.provider.id} → ${target.baseUrl})`)
			.join(", ")}`,
	);
}

/** Best part of a failed response body: `error.message` for OpenAI-style JSON, else raw text. */
function errorDetail(response: RawResponse, limit = 500): string {
	const raw = response.bytes.toString("utf8").trim();
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (isRecord(parsed)) {
			const err = parsed.error;
			if (isRecord(err) && typeof err.message === "string") {
				return typeof err.type === "string" ? `${err.message} (${err.type})` : err.message;
			}
			if (typeof parsed.detail === "string") return parsed.detail;
			if (typeof parsed.message === "string") return parsed.message;
		}
	} catch {
		// Not JSON; fall through to the raw text.
	}
	if (!raw) return "(empty body)";
	return raw.length > limit ? `${raw.slice(0, limit)}…` : raw;
}

function httpFailure(toolName: string, method: string, url: string, response: RawResponse): string {
	return `${toolName}: HTTP ${response.status} ${response.statusText} from ${method} ${url} — ${errorDetail(response)}`;
}

/** Parse a JSON response body, echoing the URL on failure. */
function parseJsonBody(toolName: string, url: string, response: RawResponse): unknown {
	const raw = response.bytes.toString("utf8");
	try {
		return JSON.parse(raw) as unknown;
	} catch {
		throw new Error(`${toolName}: expected JSON from ${url}, got: ${raw.slice(0, 300)}`);
	}
}

function resolveLocalFile(run: ExtendToolRunContext, rawPath: string): { filePath: string; size: number } {
	const filePath = path.resolve(run.cwd, rawPath);
	if (!existsSync(filePath)) throw new Error(`file not found: ${filePath}`);
	const stat = statSync(filePath);
	if (!stat.isFile()) throw new Error(`not a regular file: ${filePath}`);
	if (stat.size === 0) throw new Error(`file is empty: ${filePath}`);
	return { filePath, size: stat.size };
}

// -----------------------------------------------------------------------------
// "openai-transcriptions" — ASR
//
// OpenAI-compatible transcription: multipart POST <baseUrl>/v1/audio/transcriptions
// with fields file, model, language, response_format=json → {"text": "…"}.
// -----------------------------------------------------------------------------

/** ASR rejects files over 25MB / 30s. */
const ASR_MAX_BYTES = 25 * 1024 * 1024;
const ASR_TIMEOUT_MS = 120_000;

const asrParameters = Type.Object({
	path: Type.String({
		description:
			"本地音频文件路径（相对路径按当前工作目录解析）。wav/flac 直解，mp3/m4a/ogg 由服务端 ffmpeg 解容器；单文件 ≤30 秒、≤25MB。",
	}),
	language: Type.Optional(
		Type.Union(
			[
				Type.Literal("auto"),
				Type.Literal("zh"),
				Type.Literal("en"),
				Type.Literal("ja"),
				Type.Literal("yue"),
				Type.Literal("ko"),
			],
			{ description: "音频语言，默认 auto。" },
		),
	),
	model: Type.Optional(Type.String({ description: "要调用的 ASR 模型 id；省略则用第一个已配置的 ASR 模型。" })),
});

function parseTranscript(response: RawResponse): string {
	const raw = response.bytes.toString("utf8").trim();
	let parsed: unknown;
	let isJson = true;
	try {
		parsed = JSON.parse(raw) as unknown;
	} catch {
		isJson = false;
	}
	if (!isJson) return raw; // response_format=text would land here; we ask for json, so this is a fallback.
	if (isRecord(parsed) && typeof parsed.text === "string") return parsed.text;
	throw new Error(`unexpected ASR response (no "text" field): ${raw.slice(0, 300)}`);
}

async function executeAsrTranscribe(
	params: Static<typeof asrParameters>,
	targets: ExtendModelTarget[],
	run: ExtendToolRunContext,
): Promise<AgentToolResult<unknown>> {
	const toolName = "asr_transcribe";
	const startedAt = Date.now();
	const language = params.language ?? "auto";
	let url: string | undefined;
	let modelId: string | undefined;
	let bytes: number | undefined;
	let filePath: string | undefined;
	try {
		const rawPath = params.path.trim();
		if (!rawPath) throw new Error(`${toolName}: "path" must be a non-empty string`);
		const target = selectTarget(toolName, targets, params.model);
		modelId = target.model.id;
		url = `${target.baseUrl}/v1/audio/transcriptions`;

		const file = resolveLocalFile(run, rawPath);
		filePath = file.filePath;
		bytes = file.size;
		if (file.size > ASR_MAX_BYTES) {
			throw new Error(
				`${toolName}: file is too large: ${file.size} bytes at ${file.filePath}; the ASR service limit is 25MB (${ASR_MAX_BYTES} bytes)`,
			);
		}

		const form = new FormData();
		form.set("file", new Blob([readFileSync(file.filePath)]), path.basename(file.filePath));
		form.set("model", target.model.id);
		form.set("language", language);
		form.set("response_format", "json");

		const response = await requestRaw(url, {
			method: "POST",
			headers: target.headers,
			body: form,
			timeoutMs: ASR_TIMEOUT_MS,
			signal: run.signal,
		});
		if (!response.ok) throw new Error(httpFailure(toolName, "POST", url, response));

		const text = parseTranscript(response);
		const details = {
			url,
			provider: target.provider.id,
			model: target.model.id,
			language,
			bytes,
			file: file.filePath,
			elapsedMs: Date.now() - startedAt,
		};
		return textResult(text, details);
	} catch (error) {
		return textResult(errorMessage(error), { url, model: modelId, language, bytes, file: filePath, elapsedMs: Date.now() - startedAt }, true);
	}
}

const asrTranscribeTool: ExtendToolSpec<typeof asrParameters> = {
	name: "asr_transcribe",
	label: "ASR: Transcribe audio file",
	description:
		"用已配置的 ASR 服务（OpenAI 兼容 multipart POST /v1/audio/transcriptions）转写本地音频文件，返回转录文本；details 里带 model/language/bytes/elapsedMs 和实际请求的 URL。服务限制：≤30 秒、≤25MB；wav/flac 直解，mp3/m4a/ogg 由服务端 ffmpeg 解容器。输出文本不逐字确定（ITN 数字规范化会抖），比对时用相似度。",
	promptSnippet: "Transcribe a local audio file with the configured ASR service",
	promptGuidelines: [
		"Use asr_transcribe when the user asks to transcribe or recognize speech in a local audio file.",
		"asr_transcribe returns the raw transcript text; quote it as-is rather than reformatting it.",
	],
	parameters: asrParameters,
	execute: executeAsrTranscribe,
};

// -----------------------------------------------------------------------------
// "openai-speech" — TTS + voice management
//
// POST <baseUrl>/v1/audio/speech with a JSON body returns audio bytes; the
// service speaks the OpenAI-compatible subset { model, input, voice,
// response_format, language }. Voices are managed over JSON on
// /v1/audio/voices (wav as base64, not multipart) and live in service memory.
// -----------------------------------------------------------------------------

/**
 * TTS runs at RTF ≈ 2.3, so a 5–20s sentence routinely takes 10–60s. 240s is
 * well above that while staying under pi's default 300s HTTP idle timeout.
 */
const TTS_TIMEOUT_MS = 240_000;
/** Voice registration uploads a reference wav and runs the service's encoder. */
const VOICES_TIMEOUT_MS = 180_000;
/** Reference audio is supposed to be 3–6s; guard against accidentally sending a huge file. */
const VOICES_MAX_BYTES = 20 * 1024 * 1024;
/** Headerless pcm from the TTS service is s16le 24kHz mono. */
const PCM_BYTES_PER_SECOND = 24_000 * 2;

const ttsSpeakParameters = Type.Object({
	input: Type.String({ description: "要合成的文本（非空）。" }),
	out: Type.Optional(
		Type.String({
			description:
				"输出文件路径；省略则写到系统临时目录下的 pi-tts-<时间戳>.<format>。相对路径按当前工作目录解析；父目录自动创建。",
		}),
	),
	voice: Type.Optional(
		Type.String({
			description:
				"音色名（需先通过 tts_voices register 注册）。⚠️ Base 版模型没有内置音色：不传 = 默认音色；传未注册的名字服务端会返回 400 unknown voice（错误原样透出）。",
		}),
	),
	format: Type.Optional(
		Type.Union([Type.Literal("wav"), Type.Literal("pcm")], {
			description: "输出格式：wav（RIFF 24kHz mono 16-bit 文件，默认）或 pcm（裸 s16le 24kHz mono 流，无头）。",
		}),
	),
	language: Type.Optional(Type.String({ description: "语言，默认 Chinese（服务端默认，不传则不发送）。" })),
	model: Type.Optional(Type.String({ description: "要调用的 TTS 模型 id；省略则用第一个已配置的 TTS 模型。" })),
});

interface WavInfo {
	sampleRate: number;
	channels: number;
	bitsPerSample: number;
	byteRate: number;
	dataBytes: number;
}

/** Walk the RIFF chunks of a WAV buffer; undefined when it is not a parseable WAV. */
function parseWav(buf: Buffer): WavInfo | undefined {
	if (buf.length < 12 || buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WAVE") return undefined;
	let offset = 12;
	let fmt: { sampleRate: number; channels: number; bitsPerSample: number; byteRate: number } | undefined;
	let dataBytes: number | undefined;
	while (offset + 8 <= buf.length) {
		const id = buf.toString("latin1", offset, offset + 4);
		const size = buf.readUInt32LE(offset + 4);
		const body = offset + 8;
		if (id === "fmt " && size >= 16 && body + 16 <= buf.length) {
			const channels = buf.readUInt16LE(body + 2);
			const sampleRate = buf.readUInt32LE(body + 4);
			const byteRate = buf.readUInt32LE(body + 8);
			const bitsPerSample = buf.readUInt16LE(body + 14);
			fmt = { sampleRate, channels, bitsPerSample, byteRate: byteRate || sampleRate * channels * (bitsPerSample / 8) };
		} else if (id === "data") {
			const available = buf.length - body;
			// Streaming writers leave the size as 0 or 0xFFFFFFFF; trust what is actually there.
			dataBytes = size === 0 || size > available ? available : size;
		}
		offset = body + size + (size % 2);
	}
	if (!fmt || dataBytes === undefined || fmt.byteRate <= 0) return undefined;
	return { ...fmt, dataBytes };
}

function formatDuration(seconds: number | undefined): string {
	return seconds === undefined ? "unknown (unparseable header)" : `${seconds.toFixed(2)}s`;
}

async function executeTtsSpeak(
	params: Static<typeof ttsSpeakParameters>,
	targets: ExtendModelTarget[],
	run: ExtendToolRunContext,
): Promise<AgentToolResult<unknown>> {
	const toolName = "tts_speak";
	const startedAt = Date.now();
	const format = params.format ?? "wav";
	let url: string | undefined;
	let modelId: string | undefined;
	try {
		const input = params.input.trim();
		if (!input) throw new Error(`${toolName}: "input" must be a non-empty string`);
		const target = selectTarget(toolName, targets, params.model);
		modelId = target.model.id;
		url = `${target.baseUrl}/v1/audio/speech`;

		// Only send fields the caller set: the Base voice model has no built-in
		// voices, so omitting `voice` selects the service default, while sending
		// an unregistered name is a 400.
		const payload: Record<string, unknown> = {
			model: target.model.id,
			input: params.input,
			response_format: format,
		};
		const voice = params.voice?.trim();
		if (voice) payload.voice = voice;
		const language = params.language?.trim();
		if (language) payload.language = language;

		const response = await requestRaw(url, {
			method: "POST",
			headers: { "Content-Type": "application/json", ...target.headers },
			body: JSON.stringify(payload),
			timeoutMs: TTS_TIMEOUT_MS,
			signal: run.signal,
		});
		if (!response.ok) throw new Error(httpFailure(toolName, "POST", url, response));
		if (response.bytes.length === 0) throw new Error(`${toolName}: service returned 0 bytes from POST ${url}`);

		const outPath = params.out?.trim()
			? path.resolve(run.cwd, params.out.trim())
			: path.join(tmpdir(), `pi-tts-${Date.now()}.${format}`);
		mkdirSync(path.dirname(outPath), { recursive: true });
		writeFileSync(outPath, response.bytes);

		let durationSeconds: number | undefined;
		let audio: { sampleRate: number; channels: number; bitsPerSample: number } | undefined;
		if (format === "wav") {
			const wav = parseWav(response.bytes);
			if (wav) {
				durationSeconds = wav.dataBytes / wav.byteRate;
				audio = { sampleRate: wav.sampleRate, channels: wav.channels, bitsPerSample: wav.bitsPerSample };
			}
		} else {
			durationSeconds = response.bytes.length / PCM_BYTES_PER_SECOND;
			audio = { sampleRate: 24_000, channels: 1, bitsPerSample: 16 };
		}
		const elapsedMs = Date.now() - startedAt;
		const details = {
			url,
			provider: target.provider.id,
			model: target.model.id,
			path: outPath,
			format,
			bytes: response.bytes.length,
			durationSeconds,
			...(audio ? { sampleRate: audio.sampleRate, channels: audio.channels, bitsPerSample: audio.bitsPerSample } : {}),
			...(voice ? { voice } : {}),
			...(language ? { language } : {}),
			elapsedMs,
		};
		const shape = audio ? `${audio.sampleRate} Hz, ${audio.channels} ch, ${audio.bitsPerSample}-bit` : "unknown format";
		const text = [
			outPath,
			`bytes: ${response.bytes.length}`,
			`duration: ${formatDuration(durationSeconds)}`,
			`format: ${format}${format === "pcm" ? " (s16le)" : ""} (${shape})`,
			`model: ${target.model.id} (provider ${target.provider.id})`,
			`POST ${url} (${elapsedMs} ms)`,
		].join("\n");
		return textResult(text, details);
	} catch (error) {
		return textResult(errorMessage(error), { url, model: modelId, format, elapsedMs: Date.now() - startedAt }, true);
	}
}

const ttsVoicesParameters = Type.Object({
	action: Type.Union([Type.Literal("list"), Type.Literal("register"), Type.Literal("delete")], {
		description: 'list = GET /v1/audio/voices；register = 上传参考音频注册音色；delete = 删除已注册音色。',
	}),
	name: Type.Optional(Type.String({ description: "音色名（register / delete 必填）。" })),
	ref_text: Type.Optional(Type.String({ description: "register：参考音频对应的文本内容。" })),
	wav_path: Type.Optional(
		Type.String({
			description: "register：参考音频 wav 路径（建议 3–6 秒；相对路径按当前工作目录解析）。",
		}),
	),
	model: Type.Optional(Type.String({ description: "要调用的 TTS 模型 id；省略则用第一个已配置的 TTS 模型。" })),
});

async function executeTtsVoices(
	params: Static<typeof ttsVoicesParameters>,
	targets: ExtendModelTarget[],
	run: ExtendToolRunContext,
): Promise<AgentToolResult<unknown>> {
	const toolName = "tts_voices";
	const startedAt = Date.now();
	let url: string | undefined;
	let modelId: string | undefined;
	try {
		const target = selectTarget(toolName, targets, params.model);
		modelId = target.model.id;
		const voicesUrl = `${target.baseUrl}/v1/audio/voices`;

		if (params.action === "list") {
			url = voicesUrl;
			const response = await requestRaw(url, {
				method: "GET",
				headers: target.headers,
				timeoutMs: VOICES_TIMEOUT_MS,
				signal: run.signal,
			});
			if (!response.ok) throw new Error(httpFailure(toolName, "GET", url, response));
			const body = parseJsonBody(toolName, url, response);
			const voices = isRecord(body) && Array.isArray(body.voices) ? body.voices : [];
			return textResult(JSON.stringify({ voices }, null, 2), {
				url,
				provider: target.provider.id,
				model: target.model.id,
				action: "list",
				voices,
				elapsedMs: Date.now() - startedAt,
			});
		}

		if (params.action === "register") {
			const name = params.name?.trim();
			if (!name) throw new Error(`${toolName} register: "name" is required`);
			const rawWavPath = params.wav_path?.trim();
			if (!rawWavPath) throw new Error(`${toolName} register: "wav_path" is required`);
			const file = resolveLocalFile(run, rawWavPath);
			if (file.size > VOICES_MAX_BYTES) {
				throw new Error(`${toolName} register: reference wav is too large: ${file.size} bytes at ${file.filePath}`);
			}
			const wavB64 = readFileSync(file.filePath).toString("base64");
			url = voicesUrl;
			// JSON on purpose: the service takes the reference wav as base64, not multipart.
			const response = await requestRaw(url, {
				method: "POST",
				headers: { "Content-Type": "application/json", ...target.headers },
				body: JSON.stringify({ name, ref_text: params.ref_text ?? "", wav_b64: wavB64 }),
				timeoutMs: VOICES_TIMEOUT_MS,
				signal: run.signal,
			});
			if (!response.ok) throw new Error(httpFailure(toolName, "POST", url, response));
			const body = parseJsonBody(toolName, url, response);
			return textResult(JSON.stringify(body, null, 2), {
				url,
				provider: target.provider.id,
				model: target.model.id,
				action: "register",
				name,
				wavPath: file.filePath,
				bytes: file.size,
				elapsedMs: Date.now() - startedAt,
			});
		}

		if (params.action === "delete") {
			const name = params.name?.trim();
			if (!name) throw new Error(`${toolName} delete: "name" is required`);
			url = `${voicesUrl}/${encodeURIComponent(name)}`;
			const response = await requestRaw(url, {
				method: "DELETE",
				headers: target.headers,
				timeoutMs: VOICES_TIMEOUT_MS,
				signal: run.signal,
			});
			if (!response.ok) throw new Error(httpFailure(toolName, "DELETE", url, response));
			const body = parseJsonBody(toolName, url, response);
			return textResult(JSON.stringify(body, null, 2), {
				url,
				provider: target.provider.id,
				model: target.model.id,
				action: "delete",
				name,
				elapsedMs: Date.now() - startedAt,
			});
		}

		throw new Error(`${toolName}: unknown action "${String((params as { action?: unknown }).action)}"`);
	} catch (error) {
		return textResult(errorMessage(error), { url, model: modelId, action: params.action, elapsedMs: Date.now() - startedAt }, true);
	}
}

const ttsSpeakTool: ExtendToolSpec<typeof ttsSpeakParameters> = {
	name: "tts_speak",
	label: "TTS: Speak text to audio file",
	description:
		"用已配置的 TTS 服务（POST /v1/audio/speech，JSON body）合成语音并写入文件，返回文件绝对路径、字节数和音频时长（wav 解析 RIFF 头；pcm 按 24kHz s16le mono 计算）。默认输出 wav（RIFF 24kHz mono 16-bit）；pcm 是无头裸流。⚠️ Base 版模型没有内置音色：不传 voice = 服务默认音色；传未注册的名字服务端返回 400 unknown voice，错误信息原样透出。TTS 约 RTF 2.3（一句 5–20 秒文本常需 10–60 秒），本工具超时 240 秒。",
	promptSnippet: "Synthesize speech to an audio file with the configured TTS service",
	promptGuidelines: [
		"Use tts_speak when the user asks to turn text into speech or to produce an audio file.",
		"Omit `voice` unless the user named a voice that was registered with tts_voices; the Base model has no built-in voices and unknown names fail with HTTP 400.",
		"tts_speak can take tens of seconds; do not abort early.",
	],
	parameters: ttsSpeakParameters,
	execute: executeTtsSpeak,
};

const ttsVoicesTool: ExtendToolSpec<typeof ttsVoicesParameters> = {
	name: "tts_voices",
	label: "TTS: Manage voices",
	description:
		'管理 TTS 服务的音色：list = GET /v1/audio/voices 返回 {"voices":[...]}；register = 读 wav_path 文件 base64 后 JSON POST /v1/audio/voices {name, ref_text, wav_b64}（JSON，不是 multipart；参考音频建议 3–6 秒）；delete = DELETE /v1/audio/voices/<name>。⚠️ 注册的音色只存在服务端内存里，容器重启即丢失，需要重新注册。',
	promptSnippet: "List, register, or delete TTS voices",
	promptGuidelines: [
		"Use tts_voices to inspect or change the TTS service's voices before passing `voice` to tts_speak.",
		"Registered voices are memory-only on the service; tell the user they are lost when the service restarts.",
	],
	parameters: ttsVoicesParameters,
	execute: executeTtsVoices,
};

// -----------------------------------------------------------------------------
// Registry: implementation name → tools it exposes
// -----------------------------------------------------------------------------

export interface ExtendImplementation {
	/** Capability this implementation serves; a model declaring a different `capability` is a config error. */
	capability: string;
	tools: ExtendToolSpec<any>[];
}

export const extendImplementations: Record<string, ExtendImplementation> = {
	"openai-transcriptions": { capability: "asr", tools: [asrTranscribeTool] },
	"openai-speech": { capability: "tts", tools: [ttsSpeakTool, ttsVoicesTool] },
};
