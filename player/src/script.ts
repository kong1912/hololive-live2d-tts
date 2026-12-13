import type { AssetRef, CharacterInfo, ScriptLine } from './types';

/**
 * Script format, one line per utterance:
 *   speaker [expression] (motion) @lang +pause: text
 * Everything between the speaker and ':' is optional and order-free.
 *   gura [joy] (happy-01): A! Hello everyone!
 *   mumei [shy] +1.5: Um... hi.
 * Lines starting with # are comments. A line without "speaker:" continues the previous text.
 */
export function parseScript(src: string, defaultLang: string): { lines: ScriptLine[]; errors: string[] } {
  const lines: ScriptLine[] = [];
  const errors: string[] = [];
  src.split(/\r?\n/).forEach((raw, i) => {
    const text = raw.trim();
    if (!text || text.startsWith('#')) return;
    const m = /^([A-Za-z0-9_-]+)((?:\s*(?:\[[^\]]*\]|\([^)]*\)|@[a-z]{2}|\+\d+(?:\.\d+)?))*)\s*:\s*(.+)$/.exec(text);
    if (!m) {
      const prev = lines[lines.length - 1];
      if (prev) prev.text += ' ' + text;
      else errors.push(`Line ${i + 1}: expected "speaker: text"`);
      return;
    }
    const mods = m[2];
    const line: ScriptLine = { index: lines.length, speaker: m[1].toLowerCase(), text: m[3].trim(), lang: defaultLang };
    const exp = /\[([^\]]*)\]/.exec(mods); if (exp) line.expression = exp[1].trim();
    const mot = /\(([^)]*)\)/.exec(mods); if (mot) line.motion = mot[1].trim();
    const lang = /@([a-z]{2})/.exec(mods); if (lang) line.lang = lang[1];
    const pause = /\+(\d+(?:\.\d+)?)/.exec(mods); if (pause) line.pause = parseFloat(pause[1]);
    lines.push(line);
  });
  return { lines, errors };
}

/** "joy" -> joy-01, "happy" -> happy-01_lv03 (prefer mid intensity, skip loops unless asked). */
export function resolveAsset(list: AssetRef[], query: string | undefined): AssetRef | null {
  if (!query) return null;
  const q = query.toLowerCase();
  const exact = list.find(a => a.name === q);
  if (exact) return exact;
  const hits = list.filter(a => a.name.startsWith(q) && (q.includes('_lp') || !a.name.endsWith('_lp')));
  return hits.find(a => a.name.includes('lv03')) ?? hits[0] ?? null;
}

export function validate(lines: ScriptLine[], chars: Map<string, CharacterInfo>): string[] {
  const errors: string[] = [];
  for (const l of lines) {
    const c = chars.get(l.speaker);
    if (!c) { errors.push(`#${l.index + 1}: unknown speaker "${l.speaker}" (have: ${[...chars.keys()].join(', ')})`); continue; }
    if (l.expression && !resolveAsset(c.expressions, l.expression)) errors.push(`#${l.index + 1}: ${c.key} has no expression "${l.expression}"`);
    if (l.motion && !resolveAsset(c.motions, l.motion)) errors.push(`#${l.index + 1}: ${c.key} has no motion "${l.motion}"`);
  }
  return errors;
}
