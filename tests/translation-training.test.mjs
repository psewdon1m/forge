import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesTranslation, translationDocument, translationExercises } from '../ui/src/translation-training.ts';

test('both directions offer contextual expressions and complete sentences', () => {
  for (const category of ['expressions', 'sentences']) {
    const fromRussian = translationExercises({ direction: 'ruEn', category });
    const fromEnglish = translationExercises({ direction: 'enRu', category });
    assert.equal(fromRussian.length, 20);
    for (let index = 0; index < fromRussian.length; index++) {
      const ru = fromRussian[index];
      const en = fromEnglish[index];
      assert.match(ru.source, /\p{Script=Cyrillic}+\s/u);
      assert.match(en.source, /\p{Script=Latin}+\s/u);
      assert.equal(ru.answers[0], en.source);
      assert.equal(en.answers[0], ru.source);
      assert(ru.answers.length > 1 && en.answers.length > 1);
      assert([...ru.answers, ...en.answers].every(answer => answer.split(/\s+/).length > 1));
      if (category === 'sentences') {
        assert.match(ru.source, /[.!?]$/u);
        assert.match(en.source, /[.!?]$/u);
      }
    }
  }
});

test('reference matching accepts formatting variations and keeps unmatched words for review', () => {
  assert.equal(matchesTranslation(' ВСЕ   ЕЩЕ ВПЕРЕДИ! ', ['Всё ещё впереди.']), true);
  assert.equal(matchesTranslation("I'LL call you.", ['I’ll call you.']), true);
  assert.equal(matchesTranslation('I will not call you.', ['I will call you.']), false);
  assert.equal(matchesTranslation('...', ['...']), false);
  assert.deepEqual(translationDocument('{}'), { direction: 'ruEn', category: 'expressions' });
  assert.deepEqual(translationDocument('{"direction":"enRu","category":"sentences","lastResult":{"total":0}}'),
    { direction: 'enRu', category: 'sentences' });
});
