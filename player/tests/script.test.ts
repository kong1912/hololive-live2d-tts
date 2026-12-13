import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseScript, resolveAsset } from '../src/script.ts';
import { toSrt } from '../src/exporters.ts';
import type { TimedLine } from '../src/types.ts';

test('parses speaker, modifiers in any order, comments and continuations', () => {
  const { lines, errors } = parseScript(`# comment
gura [joy] (happy-01): Hello!
mumei +1.5 @ja (no-01) [shy]: Um...
  continued text`, 'en');
  assert.deepEqual(errors, []);
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0], { index: 0, speaker: 'gura', text: 'Hello!', lang: 'en', expression: 'joy', motion: 'happy-01' });
  assert.deepEqual(lines[1], { index: 1, speaker: 'mumei', text: 'Um... continued text', lang: 'ja', expression: 'shy', motion: 'no-01', pause: 1.5 });
});

test('reports text before any speaker', () => {
  assert.equal(parseScript('no speaker here', 'en').errors.length, 1);
});

test('resolveAsset prefers exact, then lv03, and skips loops', () => {
  const list = ['happy-01_lv01', 'happy-01_lv03', 'idle-01_lv01_lp', 'joy-01'].map(name => ({ name, file: `${name}.json` }));
  assert.equal(resolveAsset(list, 'joy-01')?.name, 'joy-01');
  assert.equal(resolveAsset(list, 'happy')?.name, 'happy-01_lv03');
  assert.equal(resolveAsset(list, 'idle'), null);
  assert.equal(resolveAsset(list, 'idle-01_lv01_lp')?.name, 'idle-01_lv01_lp');
  assert.equal(resolveAsset(list, undefined), null);
});

test('toSrt formats timestamps and optional speaker names', () => {
  const line = { index: 0, speaker: 'gura', text: 'Hi', lang: 'en', start: 3661.5, end: 3662.25 } as TimedLine;
  assert.equal(toSrt([line], new Map([['gura', 'Gawr Gura']]), true), '1\n01:01:01,500 --> 01:01:02,250\nGawr Gura: Hi\n');
});
