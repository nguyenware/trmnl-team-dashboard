import assert from 'node:assert/strict';
import { test } from 'node:test';
import { similar } from '../src/espn.js';
import { pickFocus } from '../src/football.js';
import { shortName } from '../src/mlb.js';
import { countdown, ordinal, standingsWindow, whenLabel } from '../src/util.js';

const TZ = 'America/Los_Angeles';

test('countdown', () => {
  assert.equal(countdown(2 * 864e5 + 3 * 36e5), '2d 3h');
  assert.equal(countdown(3 * 36e5 + 20 * 6e4), '3h 20m');
  assert.equal(countdown(45 * 6e4), '45m');
  assert.equal(countdown(-1), 'now');
});

test('whenLabel is relative to the local calendar day', () => {
  const now = Date.parse('2026-09-24T20:00:00Z'); // Thu 1 PM Pacific
  assert.equal(whenLabel(new Date('2026-09-25T01:40:00Z'), now, TZ), 'Today 6:40 PM');
  assert.equal(whenLabel(new Date('2026-09-26T02:10:00Z'), now, TZ), 'Tomorrow 7:10 PM');
  assert.equal(whenLabel(new Date('2026-09-27T17:00:00Z'), now, TZ), 'Sun 10:00 AM');
  assert.equal(whenLabel(new Date('2026-10-11T20:25:00Z'), now, TZ), 'Oct 11 1:25 PM');
});

test('ordinal', () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd']);
});

test('standingsWindow keeps our row', () => {
  const rows = Array.from({ length: 18 }, (_, i) => ({ team: `T${i}`, is_us: i === 14 }));
  const w = standingsWindow(rows, 8);
  assert.equal(w.length, 8);
  assert.ok(w.some((r) => r.is_us));
  assert.deepEqual(standingsWindow(rows.slice(0, 5)), rows.slice(0, 5));
});

test('similar headlines', () => {
  assert.ok(similar('Mike Macdonald apologizes to Sean Payton for comments', "Seahawks' Macdonald apologizes to Broncos' Payton for comments"));
  assert.ok(!similar("Seahawks' Darnold 'on a good track' to play vs. Commanders", 'Macdonald says Payton accused Seahawks of cheating'));
});

test('shortName', () => {
  assert.equal(shortName('Julio Rodríguez'), 'J. Rodríguez');
  assert.equal(shortName('Vladimir Guerrero Jr.'), 'V. Guerrero Jr.');
});

test('pickFocus prefers a close upcoming game over yesterday\'s final', () => {
  const ev = (id, date, state) => ({ id, date, state, completed: state === 'post', competitors: [] });
  const events = [ev('a', '2026-09-20T20:00:00Z', 'post'), ev('b', '2026-09-21T17:00:00Z', 'pre')];
  assert.equal(pickFocus(events, Date.parse('2026-09-21T02:00:00Z')).mode, 'final');
  assert.equal(pickFocus(events, Date.parse('2026-09-21T10:00:00Z')).mode, 'upcoming');
});
