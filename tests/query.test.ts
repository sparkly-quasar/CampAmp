import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterItems, parseQuery, sortItems, tagCounts, tagTerm, toggleQueryTerm, type Filterable } from '../src/shared/query.ts';

const items: Filterable[] = [
  { url: 'a', kind: 'album', title: 'Night Drive', artist: 'Kessler', tags: ['dub techno', 'ambient'], releaseDate: '2021-03-01', label: 'Hessle Audio', price: 7 },
  { url: 'b', kind: 'track', title: 'Rain Loop', artist: 'Mara', tags: ['ambient', 'drone'], releaseDate: '2018-06-10', price: 0, nameYourPrice: true },
  { url: 'c', kind: 'album', title: 'Steel Garden', artist: 'Ostgut', tags: ['techno', 'minimal'], releaseDate: '2023-11-20', label: 'Ostgut Ton', location: 'Berlin, Germany', price: 10 },
  { url: 'd', kind: 'album', title: 'Free Thing', artist: 'Nobody', tags: ['technoid'], price: 0 }
];
const ids = (list: Filterable[]) => list.map((i) => i.url).join('');

test('plain words match across fields', () => {
  assert.equal(ids(filterItems(items, 'night')), 'a');
  assert.equal(ids(filterItems(items, 'ambient')), 'ab');
  assert.equal(ids(filterItems(items, 'hessle')), 'a');
  assert.equal(ids(filterItems(items, 'berlin')), 'c');
});

test('negation and phrases', () => {
  assert.equal(ids(filterItems(items, 'ambient -drone')), 'a');
  assert.equal(ids(filterItems(items, '"rain loop"')), 'b');
  assert.equal(ids(filterItems(items, '"loop rain"')), '');
});

test('tag clauses match whole words, with | alternatives', () => {
  assert.equal(ids(filterItems(items, 'tag:techno')), 'ac');
  assert.equal(ids(filterItems(items, 'tag:"dub techno"')), 'a');
  assert.equal(ids(filterItems(items, 'tag:drone|minimal')), 'bc');
  assert.equal(ids(filterItems(items, '-tag:ambient')), 'cd');
  assert.equal(ids(filterItems(items, '-tag:"dub techno"')), 'bcd');
});

test('year and price ranges', () => {
  assert.equal(ids(filterItems(items, 'year:2021')), 'a');
  assert.equal(ids(filterItems(items, 'year:>2020')), 'ac');
  assert.equal(ids(filterItems(items, 'year:<2021')), 'b');
  assert.equal(ids(filterItems(items, 'year:2018-2021')), 'ab');
  assert.equal(ids(filterItems(items, 'price:<8')), 'abd');
  assert.equal(ids(filterItems(items, 'price:>7')), 'c');
  assert.equal(ids(filterItems(items, 'is:nyp')), 'b');
  assert.equal(ids(filterItems(items, 'is:free')), 'd');
  assert.equal(ids(filterItems(items, 'price:free')), 'd');
});

test('fields, type and history flags', () => {
  assert.equal(ids(filterItems(items, 'artist:mara')), 'b');
  assert.equal(ids(filterItems(items, 'label:ostgut')), 'c');
  assert.equal(ids(filterItems(items, 'type:track')), 'b');
  const ctx = { isSeen: (u: string) => u === 'a', isSaved: (u: string) => u === 'c' };
  assert.equal(ids(filterItems(items, '-is:seen', ctx)), 'bcd');
  assert.equal(ids(filterItems(items, 'is:saved', ctx)), 'c');
});

test('unknown field prefixes are plain text', () => {
  const clauses = parseQuery('4:20');
  assert.equal(clauses.length, 1);
  assert.equal(clauses[0].kind, 'text');
});

test('sorting', () => {
  assert.equal(ids(sortItems(items, 'newest')), 'cabd');
  assert.equal(ids(sortItems(items, 'oldest')), 'bacd');
  assert.equal(ids(sortItems(items, 'artist')), 'abdc');
  assert.equal(ids(sortItems(items, 'price')), 'bdac');
});

test('tag counts and toggling query terms', () => {
  assert.deepEqual(tagCounts(items, 1), [{ tag: 'ambient', count: 2 }]);
  const inc = tagTerm('dub techno');
  assert.equal(inc, 'tag:"dub techno"');
  let q = toggleQueryTerm('night', inc);
  assert.equal(q, 'night tag:"dub techno"');
  q = toggleQueryTerm(q, tagTerm('dub techno', true));
  assert.equal(q, 'night -tag:"dub techno"');
  q = toggleQueryTerm(q, tagTerm('dub techno', true));
  assert.equal(q, 'night');
});
