/**
 * The web card model's validator must never let one advisory field kill a card
 * (and with it the store record that carries it): `WebCardItem.state` follows
 * the same lenient rule as `record.renderState` — an unknown value is dropped,
 * the card and the item survive. These tests pin that, plus the model's basic
 * shape/round-trip guarantees.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { parseStatusRecord } from "./store.ts";
import {
	WEB_CARD_VERSION,
	cloneWebCard,
	isWebCard,
	type WebCard,
	type WebCardItem,
} from "./web-card.ts";

function stateItem(state?: unknown): WebCardItem {
	return {
		key: "piState",
		source: "state",
		text: "⠹",
		color: "125;207;255",
		group: 0,
		priority: 115,
		...(state !== undefined ? { state: state as WebCardItem["state"] } : {}),
	};
}

function cardWith(item: WebCardItem): WebCard {
	return {
		version: WEB_CARD_VERSION,
		lines: [
			{
				left: [
					item,
					{ key: "title", source: "session.name", text: "sess", color: "224;175;104", group: 0, priority: 30 },
				],
			},
		],
	};
}

test("isWebCard accepts a piState item whose state is unknown or not even a string", () => {
	for (const state of ["waiting", "gen", undefined, "future-state", "" , 42, null]) {
		const card = cardWith(stateItem(state));
		assert.equal(isWebCard(card), true, `state=${JSON.stringify(state)} must not invalidate the card`);
	}
	// The rest of the item contract is still enforced.
	const broken = cardWith({ ...stateItem("gen"), text: 7 as unknown as string });
	assert.equal(isWebCard(broken), false, "a non-string text still rejects the item");
	assert.equal(isWebCard({ version: 2, lines: [] }), false, "an unknown version is still rejected");
});

test("cloneWebCard keeps a known state and drops an unknown one, leaving the item intact", () => {
	const known = cloneWebCard(cardWith(stateItem("waiting")));
	const keptItem = known.lines[0]?.left?.[0];
	assert.equal(keptItem?.state, "waiting");
	assert.equal(keptItem?.text, "⠹");
	assert.equal(keptItem?.color, "125;207;255");
	assert.deepEqual(known, cardWith(stateItem("waiting")), "a valid card round-trips unchanged");

	for (const state of ["future-state", "", 42, null]) {
		const cloned = cloneWebCard(cardWith(stateItem(state)));
		const item = cloned.lines[0]?.left?.[0];
		assert.equal(item?.key, "piState", "the item itself survives");
		assert.equal("state" in (item ?? {}), false, `an unknown state (${JSON.stringify(state)}) is dropped`);
		assert.equal(item?.text, "⠹");
	}
	// Items without a state stay without one (older cards).
	const plain = cloneWebCard(cardWith(stateItem(undefined)));
	assert.equal("state" in (plain.lines[0]?.left?.[0] ?? {}), false);
});

test("a bogus item state never costs the store record its card", () => {
	const record = {
		version: 1,
		pid: 4242,
		sessionId: "sess-web-card",
		state: "done",
		renderState: "waiting",
		updatedAt: 1_700_000_000_000,
		card: {
			width: 40,
			lines: ["⠐ sess"],
			web: cardWith(stateItem("future-state")),
		},
	};
	const parsed = parseStatusRecord(record);
	assert.ok(parsed, "the record survives an unknown item state (only the field is advisory)");
	assert.equal(parsed?.renderState, "waiting");
	const items = parsed?.card?.web?.lines[0]?.left ?? [];
	assert.equal(items[0]?.key, "piState");
	assert.equal(items[1]?.key, "title", "the rest of the card is untouched");
});
