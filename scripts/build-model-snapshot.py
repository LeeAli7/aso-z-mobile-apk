#!/usr/bin/env python3
"""Обновить src/core/modelSnapshot.data.ts из публичного каталога OpenCode.

Источник: https://models.opencode.ai/experimental/v2.0/api.json?type=chat
(OpenCode, MIT). В файл попадают только провайдеры из PROVIDER_CATALOG и только
выжимка id/limit/reasoning — без описаний, цен и модальностей.
"""
import gzip
import json
import os
import sys
import urllib.request
from datetime import datetime, timezone

URL = "https://models.opencode.ai/experimental/v2.0/api.json?type=chat"
MAP_ID = {
    "google": "google",
    "together": "togetherai",
    "fireworks": "fireworks-ai",
    "moonshot": "moonshotai",
    "qwen": "alibaba",
    "zhipu": "zhipuai",
    "novita": "novita-ai",
}
HOSTS = {
    "openai": "api.openai.com",
    "anthropic": "api.anthropic.com",
    "google": "generativelanguage.googleapis.com",
    "openrouter": "openrouter.ai",
    "groq": "api.groq.com",
    "deepseek": "api.deepseek.com",
    "mistral": "api.mistral.ai",
    "xai": "api.x.ai",
    "together": "api.together.xyz",
    "fireworks": "api.fireworks.ai",
    "cerebras": "api.cerebras.ai",
    "deepinfra": "api.deepinfra.com",
    "moonshot": "api.moonshot.ai",
    "qwen": "dashscope-intl.aliyuncs.com",
    "zhipu": "open.bigmodel.cn",
    "nvidia": "integrate.api.nvidia.com",
    "sambanova": "api.sambanova.ai",
    "perplexity": "api.perplexity.ai",
    "novita": "api.novita.ai",
    "cohere": "api.cohere.ai",
}


def main() -> int:
    req = urllib.request.Request(URL, headers={"Accept-Encoding": "gzip", "User-Agent": "aso-z-mobile-snapshot/1"})
    with urllib.request.urlopen(req, timeout=60) as r:
        raw = r.read()
        if r.headers.get("Content-Encoding") == "gzip" or raw[:2] == b"\x1f\x8b":
            raw = gzip.decompress(raw)
    api = json.loads(raw)
    out = {}
    for our, host in HOSTS.items():
        p = api.get(MAP_ID.get(our, our))
        if not p:
            continue
        d = {}
        for mid, model in (p.get("models") or {}).items():
            if model.get("type") not in (None, "chat"):
                continue
            lim = model.get("limit") or {}
            ctx = int(lim.get("context") or 0)
            out_lim = int(lim.get("output") or 0)
            reasoning = (model.get("capabilities") or {}).get("reasoning") or {}
            rea = 1 if reasoning.get("supported") else 0
            if ctx or out_lim or rea:
                d[mid] = [ctx, out_lim, rea]
        if d:
            out[host] = d
    if not out:
        print("пустой каталог — снимок не меняем", file=sys.stderr)
        return 1
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    lines = [
        "/**",
        " * Встроенный снимок каталога моделей (выжимка: id, limit, reasoning).",
        " *",
        " * Источник: https://models.opencode.ai/experimental/v2.0/api.json?type=chat",
        " * (OpenCode, MIT, Copyright (c) 2025 opencode). Здесь только провайдеры",
        " * из PROVIDER_CATALOG; полный каталог не храним. Снимок работает офлайн,",
        " * фоновое обновление — modelSnapshot.ts. Пересборка: scripts/build-model-snapshot.py.",
        " * Формат значения: [limit.context, limit.output, reasoning.supported ? 1 : 0].",
        " */",
        "",
        f'export const MODEL_SNAPSHOT_AT = "{now}";',
        "",
        "export type SnapshotEntry = readonly [ctx: number, maxOut: number, reasoning: 0 | 1];",
        "",
        "export const MODEL_SNAPSHOT: Record<string, Record<string, SnapshotEntry>> = {",
    ]
    for host, models in out.items():
        lines.append(f'  "{host}": {{')
        for mid, val in models.items():
            lines.append(f"    {json.dumps(mid, ensure_ascii=False)}: [{val[0]}, {val[1]}, {val[2]}],")
        lines.append("  },")
    lines += ["};", ""]
    path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "src/core/modelSnapshot.data.ts")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    print(f"обновлено: {path} ({sum(len(v) for v in out.values())} моделей, {len(out)} провайдеров)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
