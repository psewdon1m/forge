import assert from 'node:assert/strict';
import test from 'node:test';
import corpus from '../ui/src/typing-corpus.json' with { type: 'json' };
import { suggestedCategories, suggestionSource, TypingRun, typingDocument, typingMetrics } from '../ui/src/typing-training.ts';

test('suggested text combines multiple categories and both languages at one selected case', () => {
  const source = suggestionSource({
    categories: ['letters', 'words', 'phrases', 'digits'],
    languages: ['ru', 'en'], cases: ['lower'],
  }, corpus, () => .3);
  const first = source();
  const text = first + Array.from({ length: 14 }, () => source()).join('');
  assert.notEqual(first, source());
  assert.match(text, /[a-z]/u);
  assert.match(text, /[а-яё]/u);
  assert.match(text, /\d/u);
  assert.match(text, /(?:^|\s)[a-zа-яё](?:\s|$)/u);
  assert.match(text, /[a-zа-яё]{3,}/u);
  assert.doesNotMatch(text, /\p{Lu}|[^\p{L}\d ]/u);
});

test('the selected language and upper or both cases apply to sentences with punctuation', () => {
  const filters = { categories: ['sentences'], languages: ['ru'], cases: ['upper'] };
  const source = suggestionSource(filters, corpus, () => .3);
  const text = source();
  assert.match(text, /[А-ЯЁ]+/u);
  assert.match(text, /[!?.]/u);
  assert.doesNotMatch(text, /[A-Za-zа-яё]/u);
  const both = suggestionSource({ ...filters, cases: ['upper', 'lower'] }, corpus, () => .3);
  const mixed = both() + both();
  assert.match(mixed, /[А-ЯЁ]/u);
  assert.match(mixed, /[а-яё]/u);
});

test('numbers and signs work independently of language and case', () => {
  for (const [category, pattern] of [['digits', /^[\d ]+$/u], ['punctuation', /^[\p{P} ]+$/u], ['symbols', /^[\p{P}\p{S}№ ]+$/u]]) {
    const filters = { categories: [category], languages: [], cases: [] };
    assert.deepEqual(suggestedCategories(filters), [category]);
    assert.match(suggestionSource(filters, corpus)(), pattern);
  }
  assert.equal(suggestionSource({ categories: ['words'], languages: [], cases: ['lower'] }, corpus), undefined);
  assert.equal(suggestionSource({ categories: ['words'], languages: ['en'], cases: [] }, corpus), undefined);
  assert.deepEqual(typingDocument('{"categories":[],"languages":[],"cases":[]}').languages, []);
});

test('corrections, composition, timing and metrics use actual typed characters', () => {
  const run = new TypingRun('а e\u0301\n');
  assert.equal(run.elapsed(500), 0);
  run.enter('а ', 600);
  run.enter('x', 900);
  assert.equal(run.backspace(), true);
  run.pause(1600);
  assert.equal(run.elapsed(5000), 1000);
  run.resume(5000);
  run.enter('é\n', 6000);
  assert.equal(run.complete, true);
  const result = run.result(6000);
  assert.deepEqual(result, {
    durationMs: 2000, attempts: 5, correctAttempts: 4, correct: 4,
    errors: [{ expected: 'é', entered: 'x', count: 1 }],
  });
  assert.deepEqual(typingMetrics(result), { wpm: 24, cpm: 120, accuracy: 80 });
  const last = new TypingRun('я');
  last.enter('а', 100);
  assert.equal(last.complete, false);
  last.backspace();
  last.enter('я', 900);
  assert.equal(last.complete, true);
});

test('suggested practice keeps supplying blocks and Backspace can cross the current boundary', () => {
  let blocks = 0;
  const run = new TypingRun(() => String(++blocks) + ' ');
  run.enter('1x', 100);
  assert.equal(run.current.target.join(''), '1 ');
  assert.equal(run.backspace(), true);
  run.backspace();
  for (let i = 1; i <= 160; i++) {
    assert.equal(run.current.target.join(''), String(i) + ' ');
    run.enter(String(i) + ' ', i * 100);
    assert.equal(run.complete, false);
  }
  assert.equal(run.backspace(), true);
  assert.equal(run.current.target.join(''), '160 ');
  assert.equal(run.current.entered.join(''), '160');
  assert.equal(run.result(17_000).correct, run.result(17_000).correctAttempts - 2);
});

test('the ribbon retains stable glyph indexes across a generated block boundary', () => {
  const run = new TypingRun(() => 'abc ');
  const before = run.ribbon.map(({ index }) => index);
  run.enter('abc ', 100);
  assert.equal(run.cursor, 4);
  const after = run.ribbon;
  assert.deepEqual(after.slice(0, before.length).map(({ index }) => index), before);
  assert.deepEqual(after.find(glyph => glyph.state === 'current'), { index: 4, expected: 'a', state: 'current' });
  assert.equal(run.backspace(), true);
  assert.deepEqual(run.ribbon.find(glyph => glyph.state === 'current'), { index: 3, expected: ' ', state: 'current' });
});

test('timed practice starts with the first character, excludes pauses, and stops at its limit', () => {
  const run = new TypingRun(() => 'abc ', 120_000);
  assert.equal(run.remaining(2000), 120_000);
  run.enter('a', 2000);
  run.pause(32_000);
  assert.equal(run.remaining(100_000), 90_000);
  run.resume(100_000);
  assert.equal(run.remaining(180_000), 10_000);
  assert.equal(run.enter('b', 191_000), 0);
  assert.equal(run.result(191_000).durationMs, 120_000);
  assert.equal(run.result(191_000).attempts, 1);
  assert.equal(typingDocument('{"durationMinutes":2}').durationMinutes, 2);
  assert.equal(typingDocument('{"durationMinutes":0}').durationMinutes, undefined);
});
