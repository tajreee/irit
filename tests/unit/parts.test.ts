import { expect, test } from 'vitest';
import { cutEvery, partNames, removePage, toParts, type EditPage } from '../../src/parts';

const make = (n: number): EditPage[] => Array.from({ length: n }, (_, key) => ({ key, source: 0, index: key, width: 1, height: 1, added: false }));
const keys = (pages: EditPage[], cuts: Iterable<number>) => toParts(pages, new Set(cuts)).map((part) => part.map(({ key }) => key).join(''));

test('cuts divide the pages, and one after the last page does nothing', () => {
  expect(keys(make(5), [])).toEqual(['01234']);
  expect(keys(make(5), [1, 3])).toEqual(['01', '23', '4']);
  expect(keys(make(3), [2])).toEqual(['012']);
});

test('removing a page keeps the split it was next to', () => {
  const after = (cuts: number[], key: number) => {
    const result = removePage(make(5), new Set(cuts), key);
    return keys(result.pages, result.cuts);
  };
  expect(after([2], 2)).toEqual(['01', '34']);
  expect(after([1, 2], 2)).toEqual(['01', '34']);
  expect(after([0], 0)).toEqual(['1234']);
  expect(after([3], 4)).toEqual(['0123']);
});

test('split every n pages', () => {
  expect(keys(make(5), cutEvery(make(5), 1))).toEqual(['0', '1', '2', '3', '4']);
  expect(keys(make(12), cutEvery(make(12), 5)).map((part) => part.length)).toEqual([5, 5, 4]);
  expect(cutEvery(make(10), 5).size).toBe(1);
});

test('names sort in order', () => {
  expect(partNames('Contract.pdf', 1)).toEqual(['Contract-edited.pdf']);
  expect(partNames('a.b.PDF', 2)).toEqual(['a.b-part-1.pdf', 'a.b-part-2.pdf']);
  expect(partNames('x.pdf', 12)[1]).toBe('x-part-02.pdf');
});
