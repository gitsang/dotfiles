import assert from "node:assert/strict";
import test from "node:test";
import { LEAD_GROUP_LABEL, cardHasLeadItem, itemHasLeadMark, recordHasLeadCard } from "./lead.ts";
import type { LeadCardModelLike } from "./lead.ts";

test("itemHasLeadMark: only a `lead` item that actually shows text carries the mark", () => {
	assert.equal(itemHasLeadMark({ lead: true, text: "pi-bot:admin" }), true);
	assert.equal(itemHasLeadMark({ lead: true, text: "" }), false);
	assert.equal(itemHasLeadMark({ lead: true }), false);
	assert.equal(itemHasLeadMark({ text: "pi-bot:admin" }), false);
	assert.equal(itemHasLeadMark({ lead: false, text: "pi-bot:admin" }), false);
	assert.equal(itemHasLeadMark({ lead: true, text: 7 as unknown as string }), false);
	assert.equal(itemHasLeadMark(undefined), false);
	assert.equal(itemHasLeadMark(null), false);
});

test("cardHasLeadItem: scans left, right and full of every line", () => {
	const lead = { lead: true, text: "pi-bot:admin" };
	const plain = { text: "priority" };
	assert.equal(cardHasLeadItem({ lines: [{ left: [plain, lead] }] }), true);
	assert.equal(cardHasLeadItem({ lines: [{ right: [lead] }] }), true);
	assert.equal(cardHasLeadItem({ lines: [{ left: [plain] }, { full: [lead] }] }), true);
	assert.equal(cardHasLeadItem({ lines: [{ left: [plain], right: [plain] }] }), false);
	// unusable shapes are skipped instead of throwing
	assert.equal(cardHasLeadItem(undefined), false);
	assert.equal(cardHasLeadItem({}), false);
	assert.equal(cardHasLeadItem({ lines: [] }), false);
	assert.equal(
		cardHasLeadItem({ lines: [null as unknown as { left: [] }, { left: "nope" as unknown as [] }] }),
		false,
	);
	assert.equal(cardHasLeadItem({ lines: [{ left: [null as unknown as { lead?: boolean }] }] }), false);
});

test("recordHasLeadCard: reads the structured card model only", () => {
	const web: LeadCardModelLike = { lines: [{ left: [{ lead: true, text: "pi-bot:admin" }] }] };
	assert.equal(recordHasLeadCard({ card: { web } }), true);
	// legacy records publish terminal lines only: no structured mark, no lead group
	assert.equal(recordHasLeadCard({ card: { web: { lines: [] } } }), false);
	assert.equal(recordHasLeadCard({ card: {} }), false);
	assert.equal(recordHasLeadCard({}), false);
	assert.equal(recordHasLeadCard(undefined), false);
});

test("LEAD_GROUP_LABEL is the shared group copy", () => {
	assert.equal(LEAD_GROUP_LABEL, "Bots");
});
