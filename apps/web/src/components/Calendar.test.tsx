// @vitest-environment jsdom
import type { CalendarPage } from '@crystal-bridge/protocol';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writePref } from '../devicePrefs.js';
import type { HubClient } from '../hub.js';
import { Calendar } from './Calendar.js';

const at = (day: string, clock: string) => new Date(`${day}T${clock}`).getTime();
const NOW = at('2026-12-21', '13:05');
const FOCUS = '11111111-1111-4111-8111-111111111111';
const TRIP = '22222222-2222-4222-8222-222222222222';
const RUN = '33333333-3333-4333-8333-333333333333';
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const made = { notes: '', by: 'you' as const, created: 0, updated: 0 };

const PAGE: CalendarPage = {
  events: [
    {
      id: FOCUS,
      title: 'Focus: my-app',
      project: '/code/my-app',
      when: { start: '2026-12-07T15:00', timezone, minutes: 60, rule: 'FREQ=WEEKLY;INTERVAL=2' },
      ...made,
      notes: 'Issues first',
    },
    { id: TRIP, title: 'Trip', when: { date: '2026-12-23', days: 2 }, ...made },
  ],
  entries: [
    {
      key: 'f',
      source: 'events',
      title: 'Focus: my-app',
      project: '/code/my-app',
      start: at('2026-12-21', '15:00'),
      end: at('2026-12-21', '16:00'),
      event: FOCUS,
      at: '2026-12-21T15:00',
    },
    { key: 't', source: 'events', title: 'Trip', date: '2026-12-23', days: 2, event: TRIP, at: '2026-12-23' },
    {
      key: 'r',
      source: 'patrols',
      title: 'Backup check',
      start: at('2026-12-21', '03:30'),
      patrol: 'backup',
      run: RUN,
      outcome: 'failed',
    },
    { key: 'n', source: 'patrols', title: 'Backup check', start: at('2026-12-22', '03:30'), patrol: 'backup' },
    { key: 'x', source: 'tides', title: 'High tide', start: at('2026-12-22', '06:00') },
  ],
  frequent: [{ patrol: 'queue', title: 'Queue check' }],
};

let calls: { url: string; method: string; body?: unknown }[];
let changed: (frame: { node: string }) => void;
let refuse: string | undefined;
const props = { onStartQuest: vi.fn(), onOpenQuest: vi.fn(), onOpenPatrol: vi.fn(), canOpenQuest: () => false };

beforeEach(() => {
  writePref('crystal-bridge:calendar-view', '');
  writePref('crystal-bridge:calendar-hidden', '');
  calls = [];
  refuse = undefined;
  vi.clearAllMocks();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ url, method, ...(init.body ? { body: JSON.parse(init.body as string) } : {}) });
    if (refuse && method !== 'GET') return Response.json({ error: refuse }, { status: 409 });
    return Response.json(method === 'GET' ? PAGE : {});
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open() {
  const hub = {
    onCalendarChanged: (listener: typeof changed) => {
      changed = listener;
      return () => {};
    },
    onPatrols: () => () => {},
    onReconnect: () => () => {},
  } as unknown as HubClient;
  render(<Calendar hub={hub} node="laptop" projects={[]} clock={() => NOW} language="de-DE" {...props} />);
  await screen.findByRole('button', { name: /^Focus: my-app/ });
}
const reads = () => calls.filter((call) => call.method === 'GET');
const cell = (day: string) => document.querySelector<HTMLElement>(`[data-day="${day}"]`)!;

describe('Calendar', () => {
  it('opens on this month, asking for just its weeks, with each entry on its day', async () => {
    await open();
    expect(screen.getByRole('heading', { name: 'December 2026' })).toBeTruthy();
    const asked = new URL(reads()[0]!.url, 'http://hub').searchParams;
    expect([Number(asked.get('from')), Number(asked.get('to'))]).toEqual([
      at('2026-11-30', '00:00'),
      at('2027-01-04', '00:00'),
    ]);
    expect(
      within(cell('2026-12-21')).getByRole('button', { name: /Backup check.*Turned back|Backup check.*Failed/i }),
    ).toBeTruthy();
    expect(within(cell('2026-12-23')).getByRole('button', { name: /^Trip/ })).toBeTruthy();
    expect(within(cell('2026-12-24')).getByRole('button', { name: /^Trip/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Queue check' })).toBeTruthy();
  });

  it('folds what a crowded day has no room for into a link to that day', async () => {
    const extra = [1, 2, 3, 4].map((n) => ({
      ...PAGE.entries[4]!,
      key: `tide-${n}`,
      title: `Tide ${n}`,
      start: at('2026-12-22', `0${n}:00`),
    }));
    PAGE.entries.push(...extra);
    try {
      await open();
      fireEvent.click(within(cell('2026-12-22')).getByRole('button', { name: /^3 more/ }));
    } finally {
      PAGE.entries.splice(-extra.length);
    }
    expect(screen.getByRole('button', { name: 'Day' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /^Tide 4/ })).toBeTruthy();
  });

  it('asks again for what the hub hadn’t worked out in time, until it has', async () => {
    PAGE.partial = true;
    try {
      await open();
    } finally {
      delete PAGE.partial;
    }
    await waitFor(() => expect(reads()).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(reads()).toHaveLength(2);
  });

  it('hides a source, one it doesn’t know too, and remembers that and the view', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Patrols' }));
    fireEvent.click(screen.getByRole('button', { name: 'tides' }));
    fireEvent.click(screen.getByRole('button', { name: 'Week' }));
    expect(screen.queryByRole('button', { name: /Backup check|High tide|Queue check/ })).toBeNull();
    cleanup();
    await open();
    expect(screen.getByRole('button', { name: 'Week' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('button', { name: /Backup check|High tide/ })).toBeNull();
    expect(document.querySelector('[data-now]')).toBeTruthy();
  });

  it('adds an event at the slot pressed, and reads the page again', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Week' }));
    // Half past nine, at 48 pixels an hour.
    fireEvent.click(cell('2026-12-22'), { clientY: 9.6 * 48 });
    const form = screen.getByRole('dialog', { name: 'New event' });
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'Call' } });
    const before = reads().length;
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((call) => call.method === 'POST')).toMatchObject({
      url: '/api/nodes/laptop/calendar/events',
      body: { title: 'Call', when: { start: '2026-12-22T09:30', timezone, minutes: 60 } },
    });
    await waitFor(() => expect(reads().length).toBeGreaterThan(before));
  });

  it('keeps the form open with the hub’s reason when it refuses', async () => {
    await open();
    refuse = 'that never comes round';
    fireEvent.click(cell('2026-12-10'));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Never' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('that never comes round');
    expect(screen.getByLabelText<HTMLInputElement>('Title').value).toBe('Never');
  });

  it('changes or skips one time of a repeat, and deletes it all only once asked again', async () => {
    await open();
    const focus = () => fireEvent.click(screen.getByRole('button', { name: /^Focus: my-app/ }));
    const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    focus();
    expect(screen.getByText('Every 2 weeks')).toBeTruthy();
    press('Edit this one');
    fireEvent.change(screen.getByLabelText('Starts at'), { target: { value: '16:00' } });
    press('Save');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((call) => call.method === 'POST')?.body).toMatchObject({
      at: '2026-12-21T15:00',
      event: { title: 'Focus: my-app', when: { start: '2026-12-21T16:00', minutes: 60 } },
    });
    focus();
    press('Skip this one');
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && !(c.body as { event?: unknown }).event)).toBe(true),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    focus();
    press('Delete all');
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    press('Delete every one');
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'DELETE')?.url).toBe(`/api/nodes/laptop/calendar/events/${FOCUS}`),
    );
  });

  it('starts a Quest in an event’s folder and opens a run in the Watchtower', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: /^Focus: my-app/ }));
    fireEvent.click(screen.getByRole('button', { name: 'New Quest here' }));
    expect(props.onStartQuest).toHaveBeenCalledWith('/code/my-app');
    fireEvent.click(within(cell('2026-12-21')).getByRole('button', { name: /^Backup check/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open run' }));
    expect(props.onOpenPatrol).toHaveBeenCalledWith('backup', RUN);
  });

  it('reads again when this Kingdom’s events change, not another’s', async () => {
    await open();
    const before = reads().length;
    act(() => changed({ node: 'other' }));
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(reads()).toHaveLength(before);
    act(() => changed({ node: 'laptop' }));
    await waitFor(() => expect(reads()).toHaveLength(before + 1));
  });

  it('closes an entry’s details on Escape and gives the focus back', async () => {
    await open();
    const focus = screen.getByRole('button', { name: /^Focus: my-app/ });
    fireEvent.click(focus);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(focus);
  });
});
