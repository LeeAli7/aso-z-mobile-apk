import { parseContextWindowFromError } from "./modelProbe.ts";

const cases = [
  ["This model's maximum context length is 131072 tokens. However, you requested 11001000 tokens (11000000 in the messages, 1 in the completion).", 131072],
  ["prompt is too long: 208000 tokens > 200000 maximum", 200000],
  ["The input token count (2097152) exceeds the maximum number of tokens allowed (1048575).", 1048575],
  ["input length and `max_tokens` exceed context limit: 199000 + 1000 > 200000", 200000],
  ["This model's maximum context length is 32768 tokens. However, you requested 33000 tokens.", 32768],
  ["input length exceeds context window (8192)", 8192],
  ["max_tokens: 1 is too large", null],
  ["maximum context length is 1000 tokens", null],
  ["maximum context length is 20000000 tokens", null],
  ["unrelated error", null],
];
let failed = 0;
for (const [text, want] of cases) {
  const got = parseContextWindowFromError(text);
  if (got !== want) {
    failed++;
    console.error("FAIL", JSON.stringify(text), "got", got, "want", want);
  }
}
if (failed) process.exit(1);
console.log(`ok: ${cases.length} cases`);
