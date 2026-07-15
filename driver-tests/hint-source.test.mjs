// ③ Hint source labeling. pending_hints entries carry {source:'human'|'auto'}.
// Human hints (a reviewer's decide reason, or a deterministic framework rule) are
// authoritative; auto-diagnoses are a read-only window's GUESS that is often wrong
// (the us040 mobile-CSS red herring). They must render under distinct preambles —
// human as authoritative, auto as "may be wrong, follow the human on conflict" —
// with the human hint FIRST, so a wrong machine guess no longer masquerades as a
// human-authoritative instruction.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  partitionHints,
  hintSections,
  renderHintsBlock,
  renderHintContent,
  HINT_PREAMBLE,
  AUTO_HINT_PREAMBLE,
} from "../driver/stations/p4-build.mjs";

const mixed = [
  { source: "auto", text: "change the mobile CSS" },
  { source: "human", text: "fix formatShare rounding" },
  { source: "auto", text: "switch to Antd Row/Col" },
];

test("partitionHints splits by source; untagged strings default to human (never downgraded)", () => {
  assert.deepEqual(partitionHints(mixed), {
    human: ["fix formatShare rounding"],
    auto: ["change the mobile CSS", "switch to Antd Row/Col"],
  });
  assert.deepEqual(partitionHints(["legacy bare string"]), { human: ["legacy bare string"], auto: [] });
  assert.deepEqual(partitionHints([]), { human: [], auto: [] });
  assert.deepEqual(partitionHints(undefined), { human: [], auto: [] });
});

test("hintSections: distinct sections, human uses authoritative preamble, auto uses the weak one", () => {
  const secs = hintSections(mixed);
  assert.deepEqual(secs.map((s) => s.name), ["human-hint", "auto-diagnosis"], "human section first");
  assert.match(secs[0].content, /authoritative/i);
  assert.ok(secs[0].content.includes("fix formatShare rounding"));
  assert.equal(secs[1].content.startsWith(AUTO_HINT_PREAMBLE), true, "auto section carries the may-be-wrong preamble");
  assert.ok(secs[1].content.includes("change the mobile CSS"));
  // no auto text is ever wrapped by the human/authoritative preamble
  assert.ok(!secs[0].content.includes("change the mobile CSS"));
});

test("hintSections omits an empty source entirely", () => {
  assert.deepEqual(hintSections([{ source: "human", text: "only human" }]).map((s) => s.name), ["human-hint"]);
  assert.deepEqual(hintSections([{ source: "auto", text: "only auto" }]).map((s) => s.name), ["auto-diagnosis"]);
  assert.deepEqual(hintSections([]), []);
});

test("renderHintsBlock: human block precedes auto block; preambles differ", () => {
  const block = renderHintsBlock(mixed);
  const hi = block.indexOf("<human-hint>");
  const ai = block.indexOf("<auto-diagnosis>");
  assert.ok(hi >= 0 && ai >= 0 && hi < ai, "human-hint block comes before auto-diagnosis block");
  assert.ok(block.includes(HINT_PREAMBLE) && block.includes(AUTO_HINT_PREAMBLE));
  assert.equal(renderHintsBlock([]), "", "no hints ⇒ empty block");
});

test("the two preambles are actually different (auto is not the human badge)", () => {
  assert.notEqual(HINT_PREAMBLE, AUTO_HINT_PREAMBLE);
  assert.match(AUTO_HINT_PREAMBLE, /guess|may be wrong/i);
  assert.doesNotMatch(AUTO_HINT_PREAMBLE, /a human reviewer/i);
});

test("renderHintContent stays backward-compatible on bare strings (gates.test contract) and reads .text on objects", () => {
  assert.equal(renderHintContent(["a", "b"]), "1. a\n2. b");
  assert.equal(renderHintContent([{ source: "auto", text: "x" }]), "1. x");
});
