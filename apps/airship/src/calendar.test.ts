import type {
  CalendarEvent,
  CalendarEventInput,
  CalendarWhen,
  ListedPatrol,
  ListedPatrolRun,
} from '@crystal-bridge/protocol';
import { MAX_CALENDAR_EVENTS, MAX_REPEATING_EVENTS } from '@crystal-bridge/protocol';
import { type Recurrence, recurrenceOf } from '@crystal-bridge/schedule';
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

  it('names a time daylight saving skips by the time the rule gives, though it’s shown an hour on', () => {
    const early = event({ start: '2027-03-13T02:30', timezone: 'America/Chicago', minutes: 30, rule: 'FREQ=DAILY' });
    const entries = eventEntries(early, at('2027-03-14T00:00Z'), at('2027-03-15T00:00Z'));
    expect(entries.map((entry) => [entry.at, new Date(entry.start!).toISOString()])).toEqual([
      ['2027-03-14T02:30', '2027-03-14T08:30:00.000Z'],
    ]);
  });

  it('includes an all-day event on the page’s first and last day for readers either side of UTC', () => {
    const day = event({ date: '2027-03-01', days: 1 });
    // The first of March in Auckland is over by noon in UTC; in Honolulu it starts at ten.
    expect(eventEntries(day, at('2027-02-28T11:00Z'), at('2027-03-01T11:00Z'))).toHaveLength(1);
    expect(eventEntries(day, at('2027-03-01T10:00Z'), at('2027-03-02T10:00Z'))).toHaveLength(1);
  });

  it('ends one at the time on the clock it was given, on the nights the clocks change too', () => {
    const night = event({ start: '2027-03-12T22:00', timezone: 'America/Chicago', minutes: 480, rule: 'FREQ=DAILY' });
    const ends = (from: string, to: string) =>
      eventEntries(night, at(from), at(to)).map((entry) => [entry.at, new Date(entry.end!).toISOString()]);
    expect(ends('2027-03-13T12:00Z', '2027-03-15T04:00Z')).toEqual([
      ['2027-03-13T22:00', '2027-03-14T11:00:00.000Z'],
      ['2027-03-14T22:00', '2027-03-15T11:00:00.000Z'],
    ]);
    const short = event({ start: '2027-03-14T02:30', timezone: 'America/Chicago', minutes: 30 });
    const [entry] = eventEntries(short, at('2027-03-14T00:00Z'), at('2027-03-15T00:00Z'));
    expect(entry!.end! - entry!.start!).toBe(30 * 60_000);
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
  const read = (patrols: ListedPatrol[], from = '2027-03-01', to = '2027-03-08', time = now) =>
    patrolEntries(patrols, () => [run], at(`${from}T00:00Z`), at(`${to}T00:00Z`), time);
  const byRule = (rule: string, extra: Partial<ListedPatrol> = {}): ListedPatrol => ({
    id: 'ruled',
    manifest: {
      name: 'ruled',
      schedule: { rule, start: '2027-03-01T09:00', timezone: 'UTC' },
      quest: { project: '/r/app', promptText: 'Go.' },
    },
    ...extra,
  });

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

  it('names one that is busy only on some days, whenever the page is read', () => {
    const office = patrol('office', '*/15 8-20 * * 1-5');
    for (const time of ['2027-03-03T12:00Z', '2027-03-05T20:10Z', '2027-03-06T09:00Z'])
      expect(read([office], '2027-03-01', '2027-04-12', at(time)).frequent).toHaveLength(1);
  });

  it('lists one just short of that to the end of the longest page', () => {
    const { entries, frequent } = read([patrol('seven', '0 8-14 * * *')], '2027-03-10', '2027-05-11');
    expect(frequent).toEqual([]);
    expect(entries).toHaveLength(62 * 7);
    const local = patrol('seven', '');
    local.manifest!.schedule = { cron: '0 8-14 * * *', timezone: 'America/Chicago' };
    expect(read([local], '2027-03-10', '2027-05-11').frequent).toEqual([]);
  });

  it('lists only days ahead on a page longer than eight days, and leaves out runs and times outside it', () => {
    expect(read([patrol('sweep', '0 9 * * *')], '2027-03-10', '2027-03-30').entries).toHaveLength(20);
    expect(read([patrol('sweep', '0 9 * * *')], '2027-02-01', '2027-02-08').entries).toHaveLength(0);
  });

  it('agrees with the Kingdom’s own library on the rules it works out', () => {
    for (const rule of [
      'FREQ=DAILY;BYHOUR=9,17',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,TH;BYHOUR=7;BYMINUTE=15,45',
      'FREQ=HOURLY;INTERVAL=7',
      'FREQ=MINUTELY;INTERVAL=400',
      'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1,-1',
      'FREQ=DAILY;COUNT=9',
      'FREQ=WEEKLY;UNTIL=20270318',
    ]) {
      // Across a change of clocks, with a day skipped.
      const schedule = { rule, start: '2027-03-01T02:30', timezone: 'America/Chicago', except: ['2027-03-08'] };
      const recurrence = recurrenceOf(schedule) as Recurrence;
      const own: number[] = [];
      const until = at('2027-03-25T00:00Z');
      for (let next = recurrence.next(now - 1); next !== undefined && next < until; next = recurrence.next(next))
        own.push(next);
      const listed = { id: 'ruled', manifest: { name: 'ruled', schedule, script: { command: ['true'] } } };
      const { entries } = patrolEntries([listed], () => [], at('2027-03-01T00:00Z'), until, now);
      expect([rule, entries.map((entry) => entry.start)]).toEqual([rule, own]);
    }
    expect(read([byRule('FREQ=MINUTELY;INTERVAL=5')], '2027-03-04', '2027-03-06').frequent).toHaveLength(1);
  });

  it('names one that runs every minute or two, in any zone', () => {
    for (const timezone of ['UTC', 'America/New_York', 'Asia/Tokyo', 'Pacific/Kiritimati'])
      for (const rule of ['FREQ=MINUTELY', 'FREQ=MINUTELY;INTERVAL=2', 'FREQ=MINUTELY;INTERVAL=3']) {
        const listed = byRule(rule);
        listed.manifest!.schedule = { rule, start: '2026-01-01T00:00', timezone };
        expect([timezone, rule, read([listed]).frequent]).toEqual([
          timezone,
          rule,
          [{ patrol: 'ruled', title: 'ruled' }],
        ]);
      }
  });

  it('shows just the next run where a start has seconds, is before 1900 or is in a zone it can’t place', () => {
    const next = { nextRunAt: at('2027-03-05T09:00Z') };
    for (const [start, timezone] of [
      ['2027-01-01T09:00:30', 'UTC'],
      ['0100-01-01T09:00', 'UTC'],
      ['2027-01-01T09:00', 'PST'],
    ] as const) {
      const listed = byRule('FREQ=DAILY', next);
      listed.manifest!.schedule = { rule: 'FREQ=DAILY', start, timezone };
      const ahead = read([listed]).entries.filter((entry) => !entry.run);
      expect([start, timezone, ahead.map((entry) => entry.start)]).toEqual([start, timezone, [next.nextRunAt]]);
    }
    const once = byRule('');
    once.manifest!.schedule = { once: '2027-03-05T09:00', timezone: 'PST' };
    expect(() => read([once])).not.toThrow();
  });

  it('shows just the next run of a rule it doesn’t work out, without spending the time', () => {
    const days = (count: number) => Array.from({ length: count }, (_, index) => index + 1).join();
    const next = { nextRunAt: at('2027-03-05T09:00Z') };
    const began = performance.now();
    for (const rule of [
      `RSCALE=CHINESE;FREQ=YEARLY;BYMONTH=${days(12)};BYMONTHDAY=${days(31)};BYDAY=MO,TU,WE,TH,FR,SA,SU;BYHOUR=9`,
      `FREQ=YEARLY;BYWEEKNO=${days(53)};BYDAY=MO,TU;BYHOUR=9`,
      'FREQ=MINUTELY;BYMONTH=12;BYMONTHDAY=31',
      `FREQ=DAILY;BYHOUR=${days(23)};BYMINUTE=${days(59)}`,
      `FREQ=WEEKLY;COUNT=1000;BYMONTHDAY=${days(31)}`,
      'FREQ=DAILY;COUNT=9;BYHOUR=1,2',
      'FREQ=DAILY;FREQ=MINUTELY',
    ])
      expect([rule, read([byRule(rule, next)]).entries.filter((entry) => !entry.run)]).toEqual([
        rule,
        [expect.objectContaining({ start: next.nextRunAt })],
      ]);
    expect(performance.now() - began).toBeLessThan(200);
  });

  it('leaves out ordinary runs where many fall in a day, and keeps what went wrong and the times to come', () => {
    const runs = Array.from({ length: 10 }, (_, index): ListedPatrolRun => ({
      ...run,
      id: `33333333-3333-4333-8333-33333333333${index}`,
      startedAt: at('2027-03-02T09:00Z') - index * 60_000,
      outcome: (['finished', 'skipped', 'failed'] as const)[Math.min(index, 2)]!,
    })).slice(0, 8);
    const page = [at('2027-03-01T00:00Z'), at('2027-03-06T00:00Z'), now] as const;
    const { entries, frequent } = patrolEntries([patrol('sweep', '0 9 * * *')], () => runs, ...page);
    expect(entries.map((entry) => entry.outcome)).toEqual([...Array<string>(6).fill('failed'), undefined, undefined]);
    expect(frequent).toHaveLength(1);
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

  it('takes out or moves only a time the event has now, so a second press adds nothing', () => {
    const calendar = open();
    const made = calendar.addCalendarEvent('a', input(weekly), 1) as CalendarEvent;
    const instead = { ...input({ start: '2027-03-02T10:00', timezone: 'UTC', minutes: 30 }), title: 'Moved' };
    const first = { at: '2027-03-01T19:00', event: instead };
    expect(calendar.changeCalendarOnce('a', made.id, first, 2)).toEqual({ ok: true });
    for (const at of ['2027-03-01T19:00', '2027-03-03T19:00', '2027-03-08T18:00', '2027-03-08'])
      expect(calendar.changeCalendarOnce('a', made.id, { at, event: instead }, 3)).toHaveProperty('refused');
    expect(calendar.calendarEvents('a', ...whole).entries.map((entry) => entry.title)).toEqual(['Focus', 'Moved']);
  });

  it('refuses to take out a day that doesn’t exist, rather than look for it for ever', () => {
    const calendar = open();
    const made = calendar.addCalendarEvent(
      'a',
      input({ start: '2027-01-04T09:00', timezone: 'UTC', minutes: 60, rule: 'FREQ=WEEKLY' }),
      1,
    ) as CalendarEvent;
    for (const at of ['2027-02-30T09:00', '2027-13-01T09:00', '2027-02-30'])
      expect(calendar.changeCalendarOnce('a', made.id, { at }, 2)).toHaveProperty('refused');
  });

  it('keeps a series with times to come, however many are taken out', () => {
    const calendar = open();
    const made = calendar.addCalendarEvent(
      'a',
      input({ date: '1980-02-29', days: 1, rule: 'FREQ=YEARLY' }),
      1,
    ) as CalendarEvent;
    for (let year = 1980; year <= 2024; year += 4)
      expect(calendar.changeCalendarOnce('a', made.id, { at: `${year}-02-29` }, 2)).toEqual({ ok: true });
    const { entries } = calendar.calendarEvents('a', at('2028-02-01T00:00Z'), at('2028-03-10T00:00Z'));
    expect(entries.map((entry) => entry.at)).toEqual(['2028-02-29']);
  });

  it('takes out a time that daylight saving skips', () => {
    const calendar = open();
    const when = { start: '2027-03-13T02:30', timezone: 'America/Chicago', minutes: 30, rule: 'FREQ=DAILY;COUNT=3' };
    const made = calendar.addCalendarEvent('a', input(when), 1) as CalendarEvent;
    expect(calendar.changeCalendarOnce('a', made.id, { at: '2027-03-14T02:30' }, 2)).toEqual({ ok: true });
    expect(calendar.calendarEvents('a', ...whole).entries.map((entry) => entry.at)).toEqual([
      '2027-03-13T02:30',
      '2027-03-15T02:30',
    ]);
  });

  it('refuses to change one time of an event that has only one', () => {
    const calendar = open();
    const once = input({ start: '2027-03-01T19:00', timezone: 'UTC', minutes: 60 });
    const made = calendar.addCalendarEvent('a', once, 1) as CalendarEvent;
    expect(calendar.changeCalendarOnce('a', made.id, { at: '2027-03-01T19:00' }, 2)).toHaveProperty('refused');
  });

  it('stops at its limit of events, a Quest’s too, saying so', () => {
    const calendar = open();
    const once = input({ date: '2027-03-01', days: 1 });
    for (let i = 0; i < MAX_CALENDAR_EVENTS; i++) calendar.addCalendarEvent('a', once, 1);
    expect(calendar.addCalendarEvent('a', once, 1)).toHaveProperty('refused');
    const id = '77777777-7777-4777-8777-777777777777';
    expect(calendar.recordCalendarAdded({ ...once, id, node: 'a', session: 's', ts: 1 })).toHaveProperty('refused');
    expect(calendar.recordCalendarAdded({ ...once, id, node: 'b', session: 's', ts: 1 })).toBeUndefined();
  });

  it('stays quick with a full set of the slowest repeats it takes', () => {
    const calendar = open();
    const slow = { start: '1900-01-01T09:00', timezone: 'America/Chicago', minutes: 60 };
    const rules = [
      'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR,SA,SU',
      'FREQ=DAILY;COUNT=1000;BYMONTH=2;BYMONTHDAY=29',
      'FREQ=WEEKLY;COUNT=1000;BYMONTH=2',
      'FREQ=MONTHLY;COUNT=1000;BYDAY=5MO',
    ];
    for (const rule of rules)
      for (let i = 0; i < MAX_REPEATING_EVENTS / rules.length; i++)
        expect(calendar.addCalendarEvent('a', input({ ...slow, rule }), 1)).not.toHaveProperty('refused');
    // The processor's time and not the clock's, which a busy machine stretches. Measured at about 150 ms.
    const began = process.cpuUsage();
    calendar.calendarEvents('a', at('2027-03-01T00:00Z'), at('2027-05-01T00:00Z'));
    const { user, system } = process.cpuUsage(began);
    expect((user + system) / 1000).toBeLessThan(2000);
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
