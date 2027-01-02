import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dailyDateFromPath,
  dailyNotePathFor,
  isoDay,
  mapNotesAndTasksByDay,
  monthGrid,
  shiftIsoDay,
} from './calendar-model.js';

test('calendar-model builds Monday-first 6x7 grids and resolves Daily note paths', () => {
  const cells = monthGrid(2027, 0, '2027-01-01'); // Jan 1 2027 is Friday
  assert.equal(cells.length, 42);
  assert.equal(cells[0].iso, '2026-12-28'); // Monday
  assert.equal(cells[4].iso, '2027-01-01');
  assert.equal(cells[4].isToday, true);
  assert.equal(cells[5].isWeekend, true);

  assert.equal(shiftIsoDay('2027-01-01', -1), '2026-12-31');
  assert.equal(shiftIsoDay('2027-01-01', 1), '2027-01-02');
  assert.match(shiftIsoDay('invalid', 1), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(shiftIsoDay('2027-01-05'), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(isoDay(new Date(2027, 0, 5)), '2027-01-05');
  assert.equal(isoDay('2027-01-05T12:00:00Z'), isoDay(new Date('2027-01-05T12:00:00Z')));
  assert.equal(dailyNotePathFor('2027-01-01'), 'Daily/2027-01-01.md');
  assert.equal(dailyNotePathFor(''), `Daily/${isoDay()}.md`);
  assert.equal(dailyDateFromPath('notes/Daily/2027-01-01.md'), '2027-01-01');
  assert.equal(dailyDateFromPath('Work/Plan.md'), '');
  assert.equal(dailyDateFromPath(''), '');

  const map = mapNotesAndTasksByDay(
    [
      { id: 'd1', path: 'notes/Daily/2027-01-01.md' },
      { id: 'd2', portablePath: 'Daily/2027-01-02.md' },
      { id: 'd3', path: '' },
      null,
    ],
    [
      { id: 't1', title: 'Pay rent', due: '2027-01-01 10:00', dueStatus: 'overdue', todoCompleted: false },
      { id: 't2', title: 'Done task', due: '2027-01-01', dueStatus: 'overdue', todoCompleted: true },
      { id: 't3', title: 'No due', due: '' },
      null,
    ],
  );
  assert.equal(map.get('2027-01-01').dailyNote.id, 'd1');
  assert.equal(map.get('2027-01-02').dailyNote.id, 'd2');
  assert.equal(map.get('2027-01-01').dueItems.length, 2);
  assert.equal(map.get('2027-01-01').hasOverdue, true);
  assert.equal(mapNotesAndTasksByDay().size, 0);

  const allChecked = mapNotesAndTasksByDay([], [
    { id: 't4', title: 'Checklist', due: '2027-01-02', dueStatus: 'overdue', todoCompleted: false, tasks: [{ checked: true }, { checked: true }] },
  ]);
  assert.equal(allChecked.get('2027-01-02').hasOverdue, false);
});
