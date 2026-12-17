# Third-party notices

## OpenCode

- Source: https://github.com/anomalyco/opencode
- Version studied: v2.5.1, commit `d98c6c1`
- License: MIT, Copyright (c) 2025 opencode

OpenCode is used as a design reference for model metadata, request sizing,
compaction and protocol behaviour. In this repository:

- `src/core/gemini.ts` — port of the native Gemini protocol from
  `packages/ai/src/protocols/gemini.ts` and `utils/gemini-*.ts`.
- `src/core/timeouts.ts` — port of request timeout handling from
  `packages/core/src/provider.ts` / `aisdk.ts`.
- `src/core/toolStep.ts` — same tool-step conventions (parallel calls, tool
  failures returned as results).
- `src/core/compaction.ts`, `src/core/contextMath.ts`, `src/core/shrink.ts`,
  `src/core/retryPlan.ts`, `src/core/modelMeta.ts`, `src/core/modelSnapshot.ts`,
  `src/core/modelProbe.ts`, `src/core/modelPrefs.ts`, `src/core/gateway.ts` —
  independently written implementations following the same ideas/scheme;
  OpenCode source code was not copied into these files.
- `src/core/modelSnapshot.data.ts` and `scripts/build-model-snapshot.py` — a
  compact factual extract (model id, context/output limits, reasoning support)
  built from the public OpenCode model catalog at
  https://models.opencode.ai/experimental/v2.0/api.json?type=chat.

### MIT License (OpenCode)

Copyright (c) 2025 opencode

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
