import { CalendarEventInput, type CalendarEvent, type CalendarWhen } from '@crystal-bridge/protocol';
import { describe, expect, it } from 'vitest';
import {
  draftProblem,
  eventDraftOf,
  eventOf,
  moveStart,
  newEventDraft,
  repeatText,
  setAllDay,
} from './calendarForm.js';

const event = (when: CalendarWhen, more: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Focus',
  notes: '',
  by: 'you',
  created: 0,
  updated: 0,
  when,
  ...more,
});
const timezone = 'America/Chicago';

describe('the event draft', () => {
  it('gives back the event it was made from', () => {
    for (const when of [
      { start: '2026-12-21T22:30', timezone, minutes: 120 },
      { start: '2026-12-21T09:00', timezone, minutes: 45, rule: 'FREQ=WEEKLY;INTERVAL=4;BYDAY=MO,WE;COUNT=6' },
      {
        start: '2026-12-21T09:00',
        timezone,
        minutes: 45,
        rule: 'FREQ=DAILY;UNTIL=20270301',
        except: ['2026-12-25T09:00'],
      },
      { start: '2026-12-21T09:00', timezone, minutes: 45, rule: 'FREQ=MONTHLY;BYDAY=2TU' },
      { date: '2026-12-30', days: 4, rule: 'FREQ=YEARLY' },
      { date: '2026-12-30', days: 1 },
    ] satisfies CalendarWhen[]) {
      const saved = eventOf(eventDraftOf(event(when), undefined, 'UTC'));
      expect(CalendarEventInput.parse(saved).when).toEqual(when);
    }
  });

  it('takes one time of a repeat as an event of its own, on that day', () => {
    const weekly = event({ start: '2026-12-21T09:00', timezone, minutes: 45, rule: 'FREQ=WEEKLY' });
    expect(eventOf(eventDraftOf(weekly, '2027-01-04T09:00', 'UTC')).when).toEqual({
      start: '2027-01-04T09:00',
      timezone,
      minutes: 45,
    });
  });

  it('moves the days taken out along with a new time of day', () => {
    const daily = event({
      start: '2026-12-21T09:00',
      timezone,
      minutes: 60,
      rule: 'FREQ=DAILY',
      except: ['2026-12-25T09:00'],
    });
    const moved = moveStart(eventDraftOf(daily, undefined, 'UTC'), '2026-12-21', '10:00');
    expect(eventOf(moved).when).toMatchObject({ start: '2026-12-21T10:00', minutes: 60, except: ['2026-12-25T10:00'] });
  });

  it('keeps an event’s length when its start moves, past midnight too', () => {
    const draft = newEventDraft('2026-12-21', '09:00', timezone);
    expect(moveStart(draft, '2026-12-31', '23:30')).toMatchObject({ endDate: '2027-01-01', endTime: '00:30' });
    const trip = { ...newEventDraft('2026-12-21', undefined, timezone), endDate: '2026-12-23' };
    expect(moveStart(trip, '2026-12-30', '09:00').endDate).toBe('2027-01-01');
  });

  it('stays on its own days when made all day, and gets an hour when given times', () => {
    const late = newEventDraft('2026-12-21', '23:00', timezone);
    expect(late).toMatchObject({ endDate: '2026-12-22', endTime: '00:00' });
    expect(eventOf({ ...setAllDay(late, true), title: 'x' }).when).toEqual({ date: '2026-12-21', days: 1 });
    const back = setAllDay({ ...late, allDay: true, endDate: '2026-12-21' }, false);
    expect(draftProblem({ ...back, title: 'x' })).toBeUndefined();
  });

  it('moves the days taken out of a weekly event with its weekday', () => {
    const weekly = event({
      start: '2027-01-04T09:00',
      timezone,
      minutes: 60,
      rule: 'FREQ=WEEKLY',
      except: ['2027-01-11T09:00'],
    });
    const except = (date: string) =>
      eventOf(moveStart(eventDraftOf(weekly, undefined, 'UTC'), date, '09:00')).when.except;
    expect(except('2027-01-05')).toEqual(['2027-01-12T09:00']);
    expect(except('2027-01-03')).toEqual(['2027-01-10T09:00']);
    expect(except('2027-01-18')).toEqual(['2027-01-11T09:00']);
  });

  it('says why a draft can’t be saved', () => {
    const draft = newEventDraft('2026-12-21', '09:00', timezone);
    expect(draftProblem(draft)).toMatch(/title/);
    expect(draftProblem({ ...draft, title: 'x', endTime: '08:00' })).toMatch(/ends before/);
    expect(draftProblem({ ...draft, title: 'x', endTime: '09:00' })).toMatch(/ends before/);
    expect(draftProblem({ ...draft, title: 'x', allDay: true, endDate: '2026-12-20' })).toMatch(/ends before/);
    expect(draftProblem({ ...draft, title: 'x', endDate: '2027-01-10' })).toMatch(/14 days/);
    expect(draftProblem({ ...draft, title: 'x', allDay: true, endDate: '2027-01-10' })).toBeUndefined();
    expect(draftProblem({ ...draft, title: 'x' })).toBeUndefined();
  });
});

it('says a repeat in words', () => {
  const words = (rule: string) => repeatText({ date: '2026-12-21', days: 1, rule });
  expect(words('FREQ=WEEKLY;INTERVAL=4')).toBe('Every 4 weeks');
  expect(words('FREQ=WEEKLY;BYDAY=WE,MO;UNTIL=20270301')).toBe('Every week on Mon, Wed, until 2027-03-01');
  expect(words('FREQ=MONTHLY;BYDAY=2TU')).toBe('Repeats by FREQ=MONTHLY;BYDAY=2TU');
  expect(repeatText({ date: '2026-12-21', days: 1 })).toBeUndefined();
});
