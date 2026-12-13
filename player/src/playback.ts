import type { AudioEngine } from './audio';
import { resolveAsset } from './script';
import type { Stage } from './stage';
import type { TimedLine } from './types';

export interface PlaybackHooks {
  /** A line starts: return value ignored. Use it to update UI / camera. */
  onLineStart?: (line: TimedLine, index: number) => void;
}

/**
 * Play timed lines on the stage: schedules all audio on the AudioContext clock,
 * then each frame fires expression/motion at line starts and drives the speaker's mouth.
 * `startAt` is the AudioContext time of timeline 0.
 */
export function playTimeline(stage: Stage, audio: AudioEngine, lines: TimedLine[], startAt: number, hooks: PlaybackHooks = {}) {
  const voices = lines.map(l => audio.schedule(l.audio, startAt + l.start));
  const endAt = (lines.at(-1)?.end ?? 0) + 0.8;
  let next = 0; // lines are sorted by start
  let settle!: (completed: boolean) => void;
  const done = new Promise<boolean>(ok => { settle = ok; });

  const finish = (completed: boolean) => {
    stage.offFrame(frame);
    voices.forEach(v => v.stop());
    for (const a of stage.actors.values()) a.lip = null;
    settle(completed);
  };

  function frame() {
    const now = audio.ctx.currentTime - startAt;
    for (; next < lines.length && now >= lines[next].start; next++) {
      const line = lines[next];
      const actor = stage.actors.get(line.speaker);
      if (actor) {
        const exp = resolveAsset(actor.info.expressions, line.expression);
        const mot = resolveAsset(actor.info.motions, line.motion);
        if (exp) void actor.setExpression(exp.file);
        if (mot) void actor.playMotion(mot.file);
      }
      hooks.onLineStart?.(line, next);
    }
    for (const a of stage.actors.values()) a.lip = null;
    const speaking = lines.findIndex(l => now >= l.start && now < l.end);
    const actor = speaking >= 0 ? stage.actors.get(lines[speaking].speaker) : undefined;
    if (actor) actor.lip = voices[speaking].level;
    if (now > endAt) finish(true);
  }

  stage.onFrame(frame);
  return { done, stop: () => finish(false) };
}
