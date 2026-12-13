import type { TimedLine } from './types';

function srtTime(t: number): string {
  const ms = Math.round(t * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
}

export function toSrt(lines: TimedLine[], names: Map<string, string>, withSpeaker: boolean): string {
  return lines.map((l, i) => {
    const text = withSpeaker ? `${names.get(l.speaker) ?? l.speaker}: ${l.text}` : l.text;
    return `${i + 1}\n${srtTime(l.start)} --> ${srtTime(l.end)}\n${text}\n`;
  }).join('\n');
}

export function toTimeline(lines: TimedLine[], extra: Record<string, unknown>) {
  return {
    ...extra,
    lines: lines.map(l => ({
      index: l.index, speaker: l.speaker, text: l.text, lang: l.lang,
      expression: l.expression ?? null, motion: l.motion ?? null,
      start: +l.start.toFixed(3), end: +l.end.toFixed(3),
      file: lineFileName(l),
    })),
  };
}

export function lineFileName(l: TimedLine) {
  return `line${String(l.index + 1).padStart(2, '0')}_${l.speaker}.wav`;
}

/** Local-time folder name, e.g. 2026-12-13_20-54-06. */
export function sessionName(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

export async function save(dir: string, name: string, body: BodyInit, extra = ''): Promise<string> {
  const res = await fetch(`/api/save?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(name)}${extra}`, { method: 'POST', body });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error);
  return json.path as string;
}
