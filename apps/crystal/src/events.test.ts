import { describe, expect, it } from 'vitest';
import { eventFrom } from './events.js';

const from = (args: Parameters<typeof eventFrom>[0]) => eventFrom(args, 'America/Chicago');

describe('what a Quest asks the event tool for', () => {
  it('takes a time as one in the Kingdom’s zone, for an hour, unless it says otherwise', () => {
    expect(from({ title: 'Dentist', start: '2027-01-05T09:30' })).toEqual({
      ok: true,
      event: {
        title: 'Dentist',
        notes: '',
        when: { start: '2027-01-05T09:30', timezone: 'America/Chicago', minutes: 60 },
      },
      first: 'Tuesday 2027-01-05 at 09:30 (America/Chicago), for 60 minutes, once',
    });
    expect(from({ title: 'x', start: '2027-01-05T09:30', timezone: 'Europe/Oslo', minutes: 15 })).toMatchObject({
      event: { when: { timezone: 'Europe/Oslo', minutes: 15 } },
    });
  });

  it('takes a space between the day and the time, as people write it', () => {
    expect(from({ title: 'x', start: '2027-01-05 09:30' })).toMatchObject({
      event: { when: { start: '2027-01-05T09:30' } },
    });
  });

  it('takes a day alone as a whole-day event', () => {
    expect(
      from({ title: 'Trip', start: '2027-03-02', days: 3, notes: 'Pack.', colour: 'teal', project: '~/a' }),
    ).toEqual({
      ok: true,
      event: { title: 'Trip', notes: 'Pack.', colour: 'teal', project: '~/a', when: { date: '2027-03-02', days: 3 } },
      first: 'Tuesday 2027-03-02, for 3 days, once',
    });
  });

  it('says the first day a repeat falls on, which need not be the start', () => {
    expect(from({ title: 'x', start: '2027-01-05T09:00', repeat: 'FREQ=WEEKLY;BYDAY=FR' })).toMatchObject({
      ok: true,
      event: { when: { rule: 'FREQ=WEEKLY;BYDAY=FR' } },
      first: 'Friday 2027-01-08 at 09:00 (America/Chicago), for 60 minutes, repeating FREQ=WEEKLY;BYDAY=FR',
    });
  });

  it.each([
    ['a time it can’t read', { start: 'tomorrow' }, /^`start`: write a day like/],
    ['a day no month has', { start: '2027-02-30' }, /write a day like/],
    ['a time on a day no month has', { start: '2027-02-30T09:00' }, /write a date and time like/],
    ['a short zone name', { start: '2027-01-05T09:00', timezone: 'PST' }, /use a full name/],
    ['a time with an offset', { start: '2027-01-05T09:30:00Z' }, /^`start`: write a date and time like/],
    ['a zone that isn’t one', { start: '2027-01-05T09:00', timezone: 'Mars/Base' }, /not a time zone/],
    [
      'a repeat the Calendar doesn’t take',
      { start: '2027-01-05', repeat: 'FREQ=HOURLY' },
      /daily, weekly, monthly or yearly/,
    ],
    ['a repeat with its prefix', { start: '2027-01-05', repeat: 'RRULE:FREQ=DAILY' }, /^`repeat`: .*RRULE parts/],
    [
      'a repeat that never falls',
      { start: '2027-01-05', repeat: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30' },
      /never comes round/,
    ],
    ['minutes for whole days', { start: '2027-01-05', minutes: 30 }, /`minutes`.*`start` with a time/],
    ['whole days for a time', { start: '2027-01-05T09:00', days: 2 }, /`days`.*`start` that is a day/],
    ['a zone for whole days', { start: '2027-01-05', timezone: 'UTC' }, /`timezone`.*`start` with a time/],
  ])('says what is wrong with %s', (_name, args, reason) => {
    expect(from({ title: 'x', ...args })).toEqual({ ok: false, reason: expect.stringMatching(reason) });
  });
});
