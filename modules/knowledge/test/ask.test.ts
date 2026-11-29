/** Ask Knowledge's text work (RFC 0038), without a database: the words, the articles as text, the answer read. */
import { expect, test } from 'vitest';
import { articlesText, articleText, MAX_ARTICLE, readAnswer, wordsOf } from '../src/ask.js';

test('the words of a question: no words that say nothing, Bangla too, the longest first', () => {
  expect(wordsOf('How do I claim travel expenses for a tour?')).toEqual([
    'expenses',
    'travel',
    'claim',
    'tour',
  ]);
  expect(wordsOf('ছুটির আবেদন কীভাবে করব?')).toEqual(['ছুটির', 'আবেদন', 'করব']);
  expect(wordsOf('?? !!')).toEqual([]);
  expect(wordsOf('VAT VAT vat')).toEqual(['vat']);
});

test('the articles as text under their numbers, whole ones until the limit, a long one cut', () => {
  const a = { id: 7, name: 'Leave', path: ['HR'], text: 'Ask your manager.' };
  expect(articleText(a)).toBe('## [7] Leave (in HR)\nAsk your manager.');
  const long = { id: 8, name: 'Long', path: [], text: 'x'.repeat(MAX_ARTICLE + 50) };
  expect(articleText(long).endsWith('…')).toBe(true);
  const both = articlesText([a, { ...a, id: 9, text: 'y'.repeat(200) }], 120);
  expect(both.ids).toEqual([7]);
});

test('the answer read: only articles given, each once; none when not found', () => {
  expect(
    readAnswer({ answer: ' Ask HR. ', found: true, sources: [7, 99, 7, 'x'] }, [7, 8]),
  ).toEqual({
    answer: 'Ask HR.',
    found: true,
    sources: [7],
  });
  // Found, but nothing it named was given: not found.
  expect(readAnswer({ answer: 'Yes.', found: true, sources: [99] }, [7])).toEqual({
    answer: 'Yes.',
    found: false,
    sources: [],
  });
  expect(readAnswer({ answer: 'No.', found: false, sources: [7] }, [7])?.sources).toEqual([]);
  expect(readAnswer({ answer: '', found: true, sources: [] }, [7])).toBeNull();
  expect(readAnswer('text', [7])).toBeNull();
});
