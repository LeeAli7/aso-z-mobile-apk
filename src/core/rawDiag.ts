/**
 * Диагностика сырого ответа модели: кодовые точки вокруг «пм» и «эВ».
 * Нужна, чтобы отличить подмену символов провайдером от рендера формул.
 * Пишет только окна вокруг совпадений, не весь ответ.
 */
export const RAW_DIAG_NEEDLES = ["пм", "эВ"] as const;
const WINDOW = 16;
const MAX_HITS = 12;

function cpLabel(ch: string): string {
  const cp = ch.codePointAt(0) ?? 0;
  return `U+${cp.toString(16).toUpperCase().padStart(4, "0")}:${JSON.stringify(ch)}`;
}

export function rawCodePointLines(
  text: string,
  label: string,
  needles: readonly string[] = RAW_DIAG_NEEDLES,
): string[] {
  if (!text) return [];
  const cps = Array.from(text);
  const out: string[] = [];
  for (const needle of needles) {
    const nd = Array.from(needle);
    if (!nd.length) continue;
    let hits = 0;
    for (let i = 0; i + nd.length <= cps.length && hits < MAX_HITS; i++) {
      let ok = true;
      for (let k = 0; k < nd.length; k++) {
        if (cps[i + k] !== nd[k]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      hits++;
      const start = Math.max(0, i - WINDOW);
      const end = Math.min(cps.length, i + nd.length + WINDOW);
      const dump: string[] = [];
      for (let j = start; j < end; j++) {
        if (j === i) dump.push("⟦");
        dump.push(cpLabel(cps[j]));
        if (j === i + nd.length - 1) dump.push("⟧");
      }
      out.push(
        `[raw-cp] ${label} «${needle}» #${hits} @cp${i}: ${dump.join(" ")}`,
      );
    }
  }
  return out;
}

export function logRawCodePoints(text: string, label: string): void {
  for (const line of rawCodePointLines(text, label)) {
    // eslint-disable-next-line no-console
    console.log(line);
  }
}
