import assert from "node:assert/strict";
import {
  contextCeiling,
  measuredPrompt,
  shrinkTarget,
  tokensFromChars,
  CHARS_PER_TOKEN_RU,
} from "./contextMath.ts";

assert.equal(CHARS_PER_TOKEN_RU, 2.7);
assert.equal(contextCeiling(1_000_000), 850_000);
assert.equal(contextCeiling(200_000), 170_000);
assert.equal(contextCeiling(32_000), 16_000);
assert.equal(contextCeiling(20_000), 17_000);
assert.equal(contextCeiling(0), Number.POSITIVE_INFINITY);

assert.equal(measuredPrompt(100_000, 1_000), 116_150);
assert.equal(measuredPrompt(0, 1_000), 0);

assert.deepEqual(
  [0, 1, 2, 3, 4].map((i) => shrinkTarget(100_000, i)),
  [85_000, 70_000, 50_000, 35_000, 0],
);
assert.equal(tokensFromChars(2_700), 1_000);
assert.equal(tokensFromChars(2_700, 4), 675);

console.log("ok: contextMath");
