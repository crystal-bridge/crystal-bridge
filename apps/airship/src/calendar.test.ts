import type {
  CalendarEvent,
  CalendarEventInput,
  CalendarWhen,
  ListedPatrol,
  ListedPatrolRun,
} from '@crystal-bridge/protocol';
import { MAX_REPEATING_EVENTS } from '@crystal-bridge/protocol';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { eventEntries, openCalendar, patrolEntries } from './calendar.js';
import { migrate } from './migrations.js';

const at = (iso: string) => Date.parse(iso);
const event = (when: CalendarWhen): CalendarEvent => ({
  id: '66666666-6666-4666-8666-666666666666',
  title: 'Focus',
  notes: '',
  when,
  by: 'you',
  created: 0,
  updated: 0,
});
const input = (when: CalendarWhen): CalendarEventInput => ({ title: 'Focus', notes: '', when });

describe('eventEntries', () => {
  it('keeps a repeating event at its wall-clock time across daylight saving', () => {
    const entries = eventEntries(
      event({ start: '2027-03-07T19:00', timezone: 'America/Chicago', minutes: 60, rule: 'FREQ=WEEKLY' }),
      at('2027-03-01T00:00Z'),
      at('2027-03-20T00:00Z'),
    );
    expect(entries.map((entry) => [entry.at, new Date(entry.start!).toISOString()])).toEqual([
      ['2027-03-07T19:00', '2027-03-08T01:00:00.000Z'],
      ['2027-03-14T19:00', '2027-03-15T00:00:00.000Z'],
    ]);
  });

  it('includes one under way as the page starts, and not one that ended just then', () => {
    const late = event({ start: '2027-03-01T23:00', timezone: 'UTC', minutes: 120 });
    expect(eventEntries(late, at('2027-03-02T00:00Z'), at('2027-03-03T00:00Z'))).toHaveLength(1);
    expect(eventEntries(late, at('2027-03-02T01:00Z'), at('2027-03-03T00:00Z'))).toHaveLength(0);
  });

  it('gives an all-day event its days, whatever the zone, and skips the ones taken out', () => {
    const days = event({ date: '2027-03-01', days: 2, rule: 'FREQ=WEEKLY', except: ['2027-03-08'] });
    const entries = eventEntries(days, at('2027-03-01T00:00Z'), at('2027-03-16T00:00Z'));
    expect(entries.map((entry) => [entry.date, entry.days, entry.start])).toEqual([
      ['2027-03-01', 2, undefined],
      ['2027-03-15', 2, undefined],
    ]);
  });
});

describe('patrolEntries', () => {
  const now = at('2027-03-03T12:00Z');
  const patrol = (id: string, cron: string, extra: Partial<ListedPatrol> = {}): ListedPatrol => ({
    id,
    manifest: { name: id, schedule: { cron, timezone: 'UTC' }, quest: { project: '/r/app', promptText: 'Go.' } },
    ...extra,
  });
  const run: ListedPatrolRun = {
    id: '33333333-3333-4333-8333-333333333333',
    startedAt: at('2027-03-02T09:00Z'),
    trigger: 'schedule',
    outcome: 'failed',
  };
  const read = (patrols: ListedPatrol[]) =>
    patrolEntries(patrols, () => [run], at('2027-03-01T00:00Z'), at('2027-03-08T00:00Z'), now);

  it('gives the runs so far with how they ended, then the times to come', () => {
    const { entries, frequent } = read([patrol('sweep', '0 9 * * *')]);
    expect(entries.map((entry) => [new Date(entry.start!).toISOString().slice(0, 13), entry.outcome])).toEqual([
      ['2027-03-02T09', 'failed'],
      ['2027-03-04T09', undefined],
      ['2027-03-05T09', undefined],
      ['2027-03-06T09', undefined],
      ['2027-03-07T09', undefined],
    ]);
    expect(frequent).toEqual([]);
  });

  it('names one that sets out many times a day, instead of listing each', () => {
    const { entries, frequent } = read([patrol('watch', '*/5 * * * *')]);
    expect(entries).toHaveLength(1);
    expect(frequent).toEqual([{ patrol: 'watch', title: 'watch' }]);
  });

  it('has no times to come for a Patrol that is stood down or doesn’t load', () => {
    expect(read([patrol('sweep', '0 9 * * *', { paused: 'by hand' })]).entries).toHaveLength(1);
    expect(read([{ id: 'broken', error: 'no' }]).entries).toHaveLength(1);
  });
});

describe('openCalendar', () => {
  const open = () => {
    const db = new Database(':memory:');
    migrate(db);
    return openCalendar(db);
  };
  const weekly: CalendarWhen = { start: '2027-03-01T19:00', timezone: 'UTC', minutes: 60, rule: 'FREQ=WEEKLY;COUNT=2' };
  const whole = [at('2027-03-01T00:00Z'), at('2027-04-01T00:00Z')] as const;

  it('deletes a series once its last time is taken out', () => {
    const calendar = open();
    const made = calendar.addCalendarEvent('a', input(weekly), 1) as CalendarEvent;
    expect(calendar.changeCalendarOnce('a', made.id, { at: '2027-03-01T19:00' }, 2)).toEqual({ ok: true });
    expect(calendar.changeCalendarOnce('a', made.id, { at: '2027-03-08T19:00' }, 3)).toEqual({ ok: true });
    expect(calendar.changeCalendarOnce('a', made.id, { at: '2027-03-08T19:00' }, 4)).toBeUndefined();
  });

  it('leaves the series whole when what should take a time’s place is refused', () => {
    const calendar = open();
    const made = calendar.addCalendarEvent('a', input(weekly), 1) as CalendarEvent;
    const never = input({ ...weekly, rule: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30' });
    expect(calendar.changeCalendarOnce('a', made.id, { at: '2027-03-01T19:00', event: never }, 2)).toHaveProperty(
      'refused',
    );
    expect(calendar.calendarEvents('a', ...whole).entries).toHaveLength(2);
  });

  it('stops at its limit of repeating events, but still saves one it has', () => {
    const calendar = open();
    let last!: CalendarEvent;
    for (let i = 0; i < MAX_REPEATING_EVENTS; i++)
      last = calendar.addCalendarEvent('a', input(weekly), 1) as CalendarEvent;
    expect(calendar.addCalendarEvent('a', input(weekly), 1)).toHaveProperty('refused');
    expect(calendar.saveCalendarEvent('a', last.id, input(weekly), 2)).toHaveProperty('id', last.id);
    expect(calendar.addCalendarEvent('b', input(weekly), 1)).toHaveProperty('id');
  });

  it('keeps Kingdoms apart: a Quest can’t reach another’s event by its id', () => {
    const calendar = open();
    const made = calendar.addCalendarEvent('a', input(weekly), 1) as CalendarEvent;
    calendar.recordCalendarAdded({ ...input(weekly), title: 'Taken', id: made.id, node: 'b', session: 's', ts: 1 });
    expect(calendar.calendarEvents('a', ...whole).events[0]!.title).toBe('Focus');
    expect(calendar.deleteCalendarEvent('b', made.id)).toBe(true);
    expect(calendar.calendarEvents('a', ...whole).events).toHaveLength(1);
    calendar.forgetCalendar('a');
    expect(calendar.calendarEvents('a', ...whole).events).toHaveLength(0);
  });
});
