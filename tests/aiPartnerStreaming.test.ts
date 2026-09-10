import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { takeCompleteSentences, isStruggling } from '../src/services/aiPartnerService.js';

describe('takeCompleteSentences', () => {
  test('holds a sentence back until something follows its punctuation', () => {
    // Mid-generation the model has produced the full stop but not the next word, so
    // the sentence is not yet known to have ended.
    assert.deepEqual(takeCompleteSentences('I agree.'), {
      sentences: [],
      rest: 'I agree.',
    });

    assert.deepEqual(takeCompleteSentences('I agree. And '), {
      sentences: ['I agree.'],
      rest: 'And ',
    });
  });

  test('does not split an abbreviation or a decimal', () => {
    const { sentences, rest } = takeCompleteSentences('Mr. Smith paid 3.5 dollars for it. Then ');
    assert.deepEqual(sentences, ['Mr. Smith paid 3.5 dollars for it.']);
    assert.equal(rest, 'Then ');
  });

  test('keeps closing quotes and brackets with the sentence they end', () => {
    const { sentences } = takeCompleteSentences('She said "hello there." Then she left. ');
    assert.deepEqual(sentences, ['She said "hello there."', 'Then she left.']);
  });

  test('an initial is not a sentence boundary', () => {
    const { sentences, rest } = takeCompleteSentences('I read J. K. Rowling last year. Then ');
    assert.deepEqual(sentences, ['I read J. K. Rowling last year.']);
    assert.equal(rest, 'Then ');
  });

  test('takes several sentences from one chunk', () => {
    const { sentences, rest } = takeCompleteSentences('Really? Yes! Of course. Now ');
    assert.deepEqual(sentences, ['Really?', 'Yes!', 'Of course.']);
    assert.equal(rest, 'Now ');
  });

  test('reassembles a sentence split across chunks', () => {
    // The shape the streaming loop actually uses: whatever is left over is carried
    // into the next delta.
    let rest = '';
    const spoken: string[] = [];

    for (const delta of ['Tell me ', 'more about', ' that. What ', 'happened next? ']) {
      const step = takeCompleteSentences(rest + delta);
      rest = step.rest;
      spoken.push(...step.sentences);
    }

    assert.deepEqual(spoken, ['Tell me more about that.', 'What happened next?']);
    assert.equal(rest, '');
  });

  test('passes plain text through with nothing to split', () => {
    assert.deepEqual(takeCompleteSentences('still thinking'), {
      sentences: [],
      rest: 'still thinking',
    });
  });
});

describe('isStruggling', () => {
  const short = (content: string) => ({ role: 'user' as const, content });
  const reply = { role: 'assistant' as const, content: 'And what did you think of it?' };

  test('is false until three short answers in a row', () => {
    assert.equal(isStruggling([], 'yes'), false);
    assert.equal(isStruggling([short('yes'), reply], 'no'), false);
  });

  test('is true on the third consecutive very short answer', () => {
    const history = [short('yes'), reply, short('no'), reply];
    assert.equal(isStruggling(history, 'maybe'), true);
  });

  test('one long answer among them clears it', () => {
    const history = [short('yes'), reply, short('I went to the market with my sister yesterday'), reply];
    assert.equal(isStruggling(history, 'ok'), false);
  });

  test("only the user's own turns count towards it", () => {
    // The assistant's turns are long by nature; counting them would make the signal
    // impossible to trigger.
    const history = [short('yes'), reply, short('no')];
    assert.equal(isStruggling(history, 'sure'), true);
  });
});
