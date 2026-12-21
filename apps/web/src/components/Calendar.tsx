import type { CalendarEntry, CalendarEvent, Project } from '@crystal-bridge/protocol';
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  type Bar,
  barsFor,
  type Block,
  blocksOn,
  CALENDAR_VIEWS,
  type CalendarView,
  clockText,
  DAY_MINUTES,
  dateOf,
  dayOf,
  daysShown,
  dayText,
  deleteEvent,
  heightEnd,
  moveDay,
  saveEvent,
  useCalendar,
  viewTitle,
  weekStartOf,
} from '../calendar.js';
import { repeatText } from '../calendarForm.js';
import { readPref, subscribePrefs, writePref } from '../devicePrefs.js';
import type { HubClient } from '../hub.js';
import { browserZone } from '../patrols.js';
import { CALENDAR_TONE, DEFAULT_COLOUR, EVENT_TONES, OTHER_SOURCE, SOURCES } from '../theme/calendarTones.js';
import { Icon } from '../theme/icons.js';
import { patrolOutcomeWord, w } from '../theme/words.js';
import { EventForm, type EventFormStart } from './EventForm.js';
import { outcomeLook } from './Watchtower.js';

export interface CalendarProps {
  hub: HubClient;
  node: string;
  projects: Project[];
  /** Opens New Quest in an event's folder. */
  onStartQuest: (project: string) => void;
  /** Opens a Quest, if this page still has it. */
  onOpenQuest: (session: string) => void;
  canOpenQuest: (session: string) => boolean;
  /** Opens the Watchtower, at a run when there is one. */
  onOpenPatrol: (patrol: string, run?: string) => void;
  /** The clock and language, for tests. */
  clock?: () => number;
  language?: string;
}

const VIEW_KEY = 'crystal-bridge:calendar-view';
const HIDDEN_KEY = 'crystal-bridge:calendar-hidden';
const VIEW_LABEL: Record<CalendarView, string> = { month: 'Month', week: 'Week', day: 'Day' };
/** An hour's height in the week and day views, in pixels. */
const HOUR = 48;
/** How many lines a day in the month view shows before "more". */
const MONTH_LINES = 4;
const LINE = 'border-neutral-200 dark:border-neutral-800';
const button =
  'inline-flex items-center gap-1 rounded border border-neutral-300 px-2.5 py-1 text-sm hover:bg-neutral-100 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800';

const sourceLook = (source: string) => SOURCES[source] ?? OTHER_SOURCE;
/** A source's name: the theme's for one it knows, and its own otherwise. */
function sourceName(source: string): string {
  if (source === 'events') return 'Events';
  if (source === 'patrols') return w('patrols');
  return source;
}

function savedView(): CalendarView {
  const saved = readPref(VIEW_KEY);
  return CALENDAR_VIEWS.find((view) => view === saved) ?? 'month';
}

/** Entries within a day: your events first, then the rest, each by time. */
const inOrder = (a: CalendarEntry, b: CalendarEntry) =>
  Number(a.source !== 'events') - Number(b.source !== 'events') || (a.start ?? 0) - (b.start ?? 0);

interface Open {
  entry: CalendarEntry;
  x: number;
  y: number;
}

/** A Kingdom's Calendar (docs/CALENDAR.md): Month, Week and Day, with a filter per source and an event's details in place. */
export function Calendar({
  hub,
  node,
  projects,
  onStartQuest,
  onOpenQuest,
  canOpenQuest,
  onOpenPatrol,
  clock = Date.now,
  language = navigator.language,
}: CalendarProps) {
  const zone = browserZone();
  const weekStart = useMemo(() => weekStartOf(language), [language]);
  const view = useSyncExternalStore(subscribePrefs, savedView);
  const hiddenText = useSyncExternalStore(subscribePrefs, () => readPref(HIDDEN_KEY) ?? '');
  const hidden = useMemo(() => new Set(hiddenText.split(',').filter(Boolean)), [hiddenText]);
  const now = useMinute(clock);
  const today = dayOf(now);
  const [day, setDay] = useState(today);
  const days = useMemo(() => daysShown(view, day, weekStart), [view, day, weekStart]);
  const { page, loaded, error, reload } = useCalendar(hub, node, days);
  const [open, setOpen] = useState<Open | null>(null);
  const [form, setForm] = useState<EventFormStart | null>(null);
  const root = useRef<HTMLElement>(null);
  // What was pressed to open the details or the form, which gets the focus back when they close.
  const opener = useRef<Element | null>(null);
  // A press outside the details closes them, and the click that follows it mustn't start an event too.
  const closing = useRef(false);

  const setView = (next: CalendarView) => writePref(VIEW_KEY, next);
  const show = (next: string, nextView?: CalendarView) => {
    setDay(next);
    if (nextView) setView(nextView);
  };
  const toggle = (source: string) => {
    const next = new Set(hidden);
    if (!next.delete(source)) next.add(source);
    writePref(HIDDEN_KEY, [...next].join(','));
  };

  const sources = [...new Set([...Object.keys(SOURCES), ...page.entries.map((entry) => entry.source)])];
  const entries = useMemo(() => page.entries.filter((entry) => !hidden.has(entry.source)), [page, hidden]);
  const openEntry = (entry: CalendarEntry, from: HTMLElement) => {
    const box = from.getBoundingClientRect();
    opener.current = from;
    setOpen({ entry, x: box.left, y: box.bottom });
  };
  const newEvent = (start: EventFormStart) => {
    if (closing.current) return;
    opener.current = document.activeElement;
    setForm(start);
  };
  /** Gives the focus back, or to the page when what had it has gone, as a deleted event's button has. */
  const giveBack = () => {
    const to = opener.current;
    if (to instanceof HTMLElement && to.isConnected && to !== document.body) to.focus();
    else root.current?.focus();
  };
  const shared = { entries, days, today, now, onOpen: openEntry, onDay: (one: string) => show(one, 'day') };

  return (
    <section
      ref={root}
      tabIndex={-1}
      aria-label={w('calendar')}
      onPointerDownCapture={() => {
        closing.current = open !== null;
      }}
      onKeyDownCapture={() => {
        closing.current = false;
      }}
      className="flex h-full min-h-0 flex-col outline-none"
    >
      <div className={`flex flex-wrap items-center gap-2 border-b px-4 py-2.5 ${LINE}`}>
        <button
          type="button"
          className={button}
          aria-label={`Previous ${view}`}
          onClick={() => setDay(moveDay(view, day, -1))}
        >
          ‹
        </button>
        <button type="button" className={button} onClick={() => setDay(today)}>
          Today
        </button>
        <button
          type="button"
          className={button}
          aria-label={`Next ${view}`}
          onClick={() => setDay(moveDay(view, day, 1))}
        >
          ›
        </button>
        <h2 aria-live="polite" className="cb-display mr-3 min-w-44 text-2xl leading-none">
          {viewTitle(view, day, days)}
        </h2>
        <div role="group" aria-label="Show" className="flex flex-wrap gap-1.5">
          {sources.map((source) => (
            <button
              key={source}
              type="button"
              aria-pressed={!hidden.has(source)}
              onClick={() => toggle(source)}
              className={`inline-flex items-center gap-1.5 rounded-full border border-neutral-300 px-2.5 py-0.5 text-xs hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800 ${hidden.has(source) ? 'text-neutral-500 dark:text-neutral-400 line-through' : ''}`}
            >
              <span
                aria-hidden
                className={`size-2.5 rounded-sm ${hidden.has(source) ? 'bg-neutral-300 dark:bg-neutral-700' : sourceLook(source).swatch}`}
              />
              {sourceName(source)}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        <div
          role="group"
          aria-label="View"
          className="flex overflow-hidden rounded border border-neutral-300 dark:border-neutral-700"
        >
          {CALENDAR_VIEWS.map((one) => (
            <button
              key={one}
              type="button"
              aria-pressed={view === one}
              onClick={() => setView(one)}
              className={`px-3 py-1 text-sm ${view === one ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-950' : 'hover:bg-neutral-100 dark:hover:bg-neutral-800'}`}
            >
              {VIEW_LABEL[one]}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => newEvent(newOn(days.includes(today) && view !== 'day' ? today : day, now))}
          className={`inline-flex items-center gap-1 rounded px-3 py-1 text-sm ${CALENDAR_TONE.action}`}
        >
          <span aria-hidden>+</span> New event
        </button>
      </div>

      {error && (
        <p role="alert" className="flex items-center gap-2 px-4 py-2 text-sm text-red-700 dark:text-red-400">
          {error}
          <button type="button" className="underline" onClick={reload}>
            Try again
          </button>
        </p>
      )}
      {!loaded && !error && <p className="px-4 py-2 text-sm text-neutral-500 dark:text-neutral-400">Loading…</p>}
      {page.frequent.length > 0 && !hidden.has('patrols') && (
        <p className="px-4 py-1.5 text-xs text-neutral-600 dark:text-neutral-400">
          {'Too many runs to show them all: '}
          {page.frequent.map((one, index) => (
            <span key={one.patrol}>
              {index > 0 && ', '}
              <button type="button" className="underline" onClick={() => onOpenPatrol(one.patrol)}>
                {one.title}
              </button>
            </span>
          ))}
        </p>
      )}

      {view === 'month' ? (
        <MonthGrid {...shared} month={day.slice(0, 7)} onNew={(date) => newEvent({ date })} />
      ) : (
        <HourGrid {...shared} onNew={(date, time) => newEvent({ date, time })} />
      )}

      {open && (
        <Details
          open={open}
          event={page.events.find((event) => event.id === open.entry.event)}
          onClose={(back) => {
            setOpen(null);
            if (back) giveBack();
          }}
          onEdit={(event, at) => {
            setOpen(null);
            setForm({ event, at });
          }}
          onDelete={async (id, at) => {
            await deleteEvent(node, { id, at });
            setOpen(null);
            root.current?.focus();
            reload();
          }}
          onStartQuest={onStartQuest}
          onOpenQuest={(session) => (canOpenQuest(session) ? () => onOpenQuest(session) : undefined)}
          onOpenPatrol={onOpenPatrol}
        />
      )}
      {form && (
        <EventForm
          start={form}
          zone={zone}
          projects={projects}
          onSave={async (target, event) => {
            await saveEvent(node, target, event);
            reload();
          }}
          onClose={() => {
            setForm(null);
            giveBack();
          }}
        />
      )}
    </section>
  );
}

/** A new event's start on a day: the next whole hour today, and nine o'clock on another. */
function newOn(day: string, now: number): EventFormStart {
  const hour = dayOf(now) === day ? Math.min(23, new Date(now).getHours() + 1) : 9;
  return { date: day, time: `${String(hour).padStart(2, '0')}:00` };
}

/** The time, again each minute, for the now line and for today to move on at midnight. */
function useMinute(clock: () => number): number {
  const [now, setNow] = useState(clock);
  const read = useRef(clock);
  read.current = clock;
  useEffect(() => {
    const timer = setInterval(() => setNow(read.current()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

interface GridProps {
  entries: CalendarEntry[];
  days: string[];
  today: string;
  now: number;
  onOpen: (entry: CalendarEntry, from: HTMLElement) => void;
  onDay: (day: string) => void;
}

const longDay = (day: string) => dayText(day, { weekday: 'long', day: 'numeric', month: 'long' });

/** A day's number, in the page's colour today, which opens the day. */
function DayNumber({
  day,
  today,
  onDay,
  big,
}: {
  day: string;
  today: string;
  onDay: GridProps['onDay'];
  big?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={`Open ${longDay(day)}`}
      aria-current={day === today ? 'date' : undefined}
      onClick={(event) => {
        event.stopPropagation();
        onDay(day);
      }}
      className={`inline-flex items-center justify-center rounded-md px-1.5 ${big ? 'cb-display h-7 min-w-7 text-xl' : 'h-6 min-w-6 text-xs'} ${day === today ? `${CALENDAR_TONE.today} font-bold` : 'hover:bg-neutral-200 dark:hover:bg-neutral-800'}`}
    >
      {dateOf(day).getDate()}
    </button>
  );
}

function MonthGrid({
  entries,
  days,
  today,
  onOpen,
  onDay,
  month,
  onNew,
}: GridProps & { month: string; onNew: (day: string) => void }) {
  const weeks = Array.from({ length: days.length / 7 }, (_, index) => days.slice(index * 7, index * 7 + 7));
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <div className={`grid min-w-[44rem] grid-cols-7 border-b ${LINE}`}>
        {weeks[0]!.map((day) => (
          <div key={day} className="px-2 py-1.5 text-xs text-neutral-500 dark:text-neutral-400">
            {dayText(day, { weekday: 'short' })}
          </div>
        ))}
      </div>
      {weeks.map((week) => {
        const bars = barsFor(entries, week);
        return (
          <div key={week[0]} className="grid min-h-32 min-w-[44rem] flex-1 grid-cols-7">
            {week.map((day, index) => {
              const timed = blocksOn(entries, day).sort((a, b) => inOrder(a.entry, b.entry));
              const lines = bars[index]!.length + timed.length;
              // "More" takes a line of its own, so it stands for two or more.
              const room = lines > MONTH_LINES ? MONTH_LINES - 1 : MONTH_LINES;
              const shownBars = bars[index]!.slice(0, room);
              const shownTimed = timed.slice(0, room - shownBars.length);
              const more = [...bars[index]!.slice(room)].filter(Boolean).length + timed.length - shownTimed.length;
              return (
                <div
                  key={day}
                  data-day={day}
                  onClick={(event) => event.target === event.currentTarget && onNew(day)}
                  className={`flex min-w-0 cursor-pointer flex-col gap-0.5 border-b border-r p-1 ${LINE} ${day.startsWith(month) ? '' : 'bg-neutral-50 text-neutral-500 dark:text-neutral-400 dark:bg-neutral-900/50'}`}
                >
                  <span className="pointer-events-none *:pointer-events-auto">
                    <DayNumber day={day} today={today} onDay={onDay} />
                  </span>
                  {shownBars.map((bar, lane) => (
                    <BarLine key={bar?.entry.key ?? `lane-${lane}`} bar={bar} opensWeek={index === 0} onOpen={onOpen} />
                  ))}
                  {shownTimed.map((block) => (
                    <EntryLine key={block.entry.key} block={block} onOpen={onOpen} />
                  ))}
                  {more > 0 && (
                    <button
                      type="button"
                      aria-label={`${more} more on ${longDay(day)}`}
                      className="self-start rounded px-1.5 text-xs text-neutral-600 hover:bg-neutral-200 dark:text-neutral-400 dark:hover:bg-neutral-800"
                      onClick={() => onDay(day)}
                    >
                      {`+${more} more`}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

/** How an entry looks: an event in its colour, a run by its outcome, anything else by its source. */
function look(entry: CalendarEntry) {
  if (entry.outcome) {
    const { icon, text } = outcomeLook(entry.outcome);
    return { icon, text };
  }
  const { icon, text } = sourceLook(entry.source);
  return { icon, text };
}

function whenText(entry: CalendarEntry): string {
  if (entry.date) {
    const last = (entry.days ?? 1) - 1;
    if (last === 0) return `${longDay(entry.date)}, all day`;
    const end = dateOf(entry.date);
    end.setDate(end.getDate() + last);
    return `${longDay(entry.date)} to ${longDay(dayOf(end))}`;
  }
  if (entry.start === undefined) return '';
  const start = `${longDay(dayOf(entry.start))}, ${clockText(entry.start)}`;
  if (entry.end === undefined) return start;
  const sameDay = dayOf(entry.end) === dayOf(entry.start);
  return `${start} to ${sameDay ? '' : `${longDay(dayOf(entry.end))}, `}${clockText(entry.end)}`;
}

/** What an entry's button says to a screen reader, and as its tooltip. */
const spoken = (entry: CalendarEntry) =>
  [entry.title, whenText(entry), entry.outcome && patrolOutcomeWord(entry.outcome).themed].filter(Boolean).join(', ');

function BarLine({
  bar,
  opensWeek,
  onOpen,
}: {
  bar: Bar | undefined;
  opensWeek: boolean;
  onOpen: GridProps['onOpen'];
}) {
  if (!bar) return <span aria-hidden className="h-5 shrink-0" />;
  const { entry, first, last } = bar;
  const titled = first || opensWeek;
  return (
    <button
      type="button"
      aria-label={spoken(entry)}
      title={spoken(entry)}
      onClick={(event) => onOpen(entry, event.currentTarget)}
      // A bar that goes on reaches over the gap and the line between days.
      className={`relative z-[1] h-5 shrink-0 truncate px-1.5 text-left text-xs ${EVENT_TONES[entry.colour ?? DEFAULT_COLOUR].solid} ${first ? 'rounded-l' : '-ml-1'} ${last ? 'rounded-r' : '-mr-[5px]'}`}
    >
      {titled ? entry.title : ' '}
    </button>
  );
}

/** The time a block shows on its day: when it starts, or on a day it goes on into, when it ends. */
const blockTime = ({ entry, continued }: Block) =>
  continued && entry.end !== undefined ? `to ${clockText(entry.end)}` : clockText(entry.start!);

function EntryLine({ block, onOpen }: { block: Block; onOpen: GridProps['onOpen'] }) {
  const { entry } = block;
  const event = entry.source === 'events';
  const { icon, text } = look(entry);
  return (
    <button
      type="button"
      aria-label={spoken(entry)}
      title={spoken(entry)}
      onClick={(press) => onOpen(entry, press.currentTarget)}
      className={`flex h-5 w-full shrink-0 items-center gap-1 rounded px-1 text-left text-xs ${event ? `border-l-[3px] ${EVENT_TONES[entry.colour ?? DEFAULT_COLOUR].soft}` : `${text} hover:bg-neutral-100 dark:hover:bg-neutral-800`}`}
    >
      {!event && (
        <span className="shrink-0">
          <Icon name={icon} size={12} />
        </span>
      )}
      <span className="shrink-0">{blockTime(block)}</span>
      <span className="truncate">{entry.title}</span>
    </button>
  );
}

function HourGrid({
  entries,
  days,
  today,
  now,
  onOpen,
  onDay,
  onNew,
}: GridProps & { onNew: (day: string, time: string) => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  // Opens a little before now, or at eight on days without it, once: moving between weeks keeps the place.
  const opening = useRef(days.includes(today) ? Math.max(0, new Date(now).getHours() - 2) : 8);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = opening.current * HOUR;
  }, []);
  const bars = barsFor(entries, days);
  const columns = {
    gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(${days.length > 1 ? '6rem' : '0'}, 1fr))`,
  };
  const clock = new Date(now);
  const nowTop = ((clock.getHours() * 60 + clock.getMinutes()) / 60) * HOUR;
  return (
    <div ref={scroller} data-hours className="min-h-0 flex-1 overflow-auto">
      <div className={`sticky top-0 z-20 w-full min-w-fit border-b bg-white dark:bg-neutral-950 ${LINE}`}>
        <div className="grid" style={columns}>
          <div />
          {days.map((day) => (
            <div
              key={day}
              className={`flex items-center gap-1.5 border-l px-2 py-1.5 text-xs text-neutral-500 dark:text-neutral-400 ${LINE}`}
            >
              <DayNumber day={day} today={today} onDay={onDay} big />
              {dayText(day, { weekday: days.length > 1 ? 'short' : 'long' })}
            </div>
          ))}
        </div>
        {bars.some((row) => row.length > 0) && (
          <div className="grid" style={columns}>
            <div className="px-1 py-1 text-right text-[10px] text-neutral-500 dark:text-neutral-400">all day</div>
            {days.map((day, index) => (
              <div key={day} className={`flex min-w-0 flex-col gap-0.5 border-l p-1 ${LINE}`}>
                {bars[index]!.map((bar, lane) => (
                  <BarLine key={bar?.entry.key ?? `lane-${lane}`} bar={bar} opensWeek={index === 0} onOpen={onOpen} />
                ))}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="grid w-full min-w-fit" style={columns}>
        <div className="relative" style={{ height: 24 * HOUR }}>
          {Array.from({ length: 23 }, (_, index) => (
            <span
              key={index}
              className="absolute right-1.5 -translate-y-1/2 text-[10px] text-neutral-500 dark:text-neutral-400"
              style={{ top: (index + 1) * HOUR }}
            >
              {new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).format(new Date(2026, 0, 1, index + 1))}
            </span>
          ))}
        </div>
        {days.map((day) => (
          <div
            key={day}
            data-day={day}
            onClick={(event) => {
              if (event.target !== event.currentTarget) return;
              const half = Math.floor((event.clientY - event.currentTarget.getBoundingClientRect().top) / (HOUR / 2));
              const at = Math.min(47, Math.max(0, half));
              onNew(day, `${String(Math.floor(at / 2)).padStart(2, '0')}:${at % 2 ? '30' : '00'}`);
            }}
            className={`relative cursor-pointer border-l ${LINE}`}
            style={{
              height: 24 * HOUR,
              backgroundImage: `repeating-linear-gradient(to bottom, transparent 0 ${HOUR - 1}px, rgb(128 128 128 / 0.2) ${HOUR - 1}px ${HOUR}px)`,
            }}
          >
            {blocksOn(entries, day).map((block) => (
              <HourBlock key={block.entry.key} block={block} onOpen={onOpen} />
            ))}
            {day === today && (
              <span
                data-now
                aria-hidden
                className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-red-500 before:absolute before:-top-[5px] before:-left-1 before:size-2 before:rounded-full before:bg-red-500"
                style={{ top: nowTop }}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function HourBlock({ block, onOpen }: { block: Block; onOpen: GridProps['onOpen'] }) {
  const { entry, from, left, width } = block;
  const event = entry.source === 'events';
  const { icon, text } = look(entry);
  const to = Math.min(DAY_MINUTES, heightEnd(block));
  const tall = to - from >= 60;
  // Several runs beside an event leave room for their icons alone; the tooltip has the rest.
  const slim = !event && width < 0.25;
  return (
    <button
      type="button"
      aria-label={spoken(entry)}
      title={spoken(entry)}
      onClick={(press) => onOpen(entry, press.currentTarget)}
      style={{
        top: (from / 60) * HOUR,
        height: ((to - from) / 60) * HOUR - 2,
        left: `calc(${left * 100}% + 2px)`,
        width: `calc(${width * 100}% - 4px)`,
      }}
      className={`absolute flex overflow-hidden rounded text-left text-xs ${slim ? 'items-center justify-center' : tall ? 'flex-col px-1.5 py-1' : 'items-center gap-1 px-1.5'} ${event ? `border-l-[3px] ${EVENT_TONES[entry.colour ?? DEFAULT_COLOUR].soft}` : `bg-white ring-1 ring-inset ring-neutral-200 dark:bg-neutral-900 dark:ring-neutral-700 ${text}`}`}
    >
      {!event && (
        <span className="shrink-0">
          <Icon name={icon} size={12} />
        </span>
      )}
      {!slim && <span className={`truncate ${event ? 'font-semibold' : ''}`}>{entry.title}</span>}
      {/* Too narrow for both, the name goes first: the time is where the block is. */}
      {(tall || width > 0.5) && <span className="truncate">{blockTime(block)}</span>}
    </button>
  );
}

/** One entry's details and what can be done about it, beside it. */
function Details({
  open: { entry, x, y },
  event,
  onClose,
  onEdit,
  onDelete,
  onStartQuest,
  onOpenQuest,
  onOpenPatrol,
}: {
  open: Open;
  event: CalendarEvent | undefined;
  /** `back` when the focus should return to the entry: not when a press or Tab has moved it on. */
  onClose: (back: boolean) => void;
  onEdit: (event: CalendarEvent, at?: string) => void;
  onDelete: (id: string, at?: string) => Promise<void>;
  onStartQuest: (project: string) => void;
  onOpenQuest: (session: string) => (() => void) | undefined;
  onOpenPatrol: CalendarProps['onOpenPatrol'];
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [place, setPlace] = useState({ left: x, top: y + 4 });
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const box = ref.current!.getBoundingClientRect();
    setPlace({
      left: Math.max(8, Math.min(x, window.innerWidth - box.width - 8)),
      top: Math.max(8, Math.min(y + 4, window.innerHeight - box.height - 8)),
    });
    ref.current!.focus();
    const away = (press: PointerEvent) => {
      if (!ref.current?.contains(press.target as Node)) close.current(false);
    };
    const onKey = (key: KeyboardEvent) => {
      if (key.key === 'Escape') close.current(true);
    };
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', away);
      window.removeEventListener('keydown', onKey);
    };
  }, [x, y]);
  // The button pressed goes when the question takes its place, and the focus would go with it.
  const asked = useRef(false);
  useEffect(() => {
    if (confirming || asked.current) ref.current?.focus();
    asked.current = confirming;
  }, [confirming]);

  const remove = async (at?: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await onDelete(event!.id, at);
    } catch (failed) {
      setError(failed instanceof Error ? failed.message : String(failed));
      setBusy(false);
    }
  };
  const { icon, text } = look(entry);
  const repeats = event && repeatText(event.when);
  const session = entry.session ?? event?.session;
  const openQuest = session ? onOpenQuest(session) : undefined;
  const act = (label: string, icon: Parameters<typeof Icon>[0]['name'], run: () => void, red = false): ReactNode => (
    <button
      type="button"
      disabled={busy}
      onClick={run}
      className={`${button} text-xs ${red ? 'border-red-400 text-red-700 dark:border-red-700 dark:text-red-300' : ''}`}
    >
      <Icon name={icon} size={14} /> {label}
    </button>
  );
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={entry.title}
      tabIndex={-1}
      onBlur={(event) => {
        const to = event.relatedTarget;
        if (to && !event.currentTarget.contains(to)) onClose(false);
      }}
      style={place}
      className="fixed z-30 w-80 max-w-[calc(100vw-1rem)] space-y-2 rounded-lg border border-neutral-300 bg-white p-3 text-sm shadow-xl outline-none dark:border-neutral-700 dark:bg-neutral-950"
    >
      <h3 className="flex items-start gap-2 font-semibold">
        {event ? (
          <span
            aria-hidden
            className={`mt-1 size-3 shrink-0 rounded-sm ${EVENT_TONES[event.colour ?? DEFAULT_COLOUR].swatch}`}
          />
        ) : (
          <span className={`mt-0.5 ${text}`}>
            <Icon name={icon} size={16} />
          </span>
        )}
        <span className="min-w-0 break-words">{entry.title}</span>
      </h3>
      <p className="text-neutral-600 dark:text-neutral-400">{whenText(entry)}</p>
      {repeats && <p className="text-xs text-neutral-500 dark:text-neutral-400">{repeats}</p>}
      {entry.outcome && <p className={text}>{patrolOutcomeWord(entry.outcome).themed}</p>}
      {entry.project && (
        <p className="max-h-24 overflow-y-auto break-all font-mono text-xs text-neutral-500 dark:text-neutral-400">
          {entry.project}
        </p>
      )}
      {event?.notes && <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words">{event.notes}</p>}
      {event?.by === 'quest' && (
        <p className="text-xs text-neutral-500 dark:text-neutral-400">{`Added by a ${w('quest')}`}</p>
      )}
      {error && (
        <p role="alert" className="text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {event && entry.project && act(`${w('newQuest')} here`, 'rocket', () => onStartQuest(entry.project!))}
        {openQuest && act(`Open ${w('quest')}`, 'openBook', openQuest)}
        {entry.patrol &&
          act(entry.run ? 'Open run' : `Open ${w('patrol')}`, 'errandPatrol', () =>
            onOpenPatrol(entry.patrol!, entry.run),
          )}
        {event && confirming ? (
          <>
            {act(repeats ? 'Delete every one' : 'Delete it', 'trashCan', () => void remove(), true)}
            {act('Keep it', 'close', () => setConfirming(false))}
          </>
        ) : (
          event && (
            <>
              {repeats && act('Edit this one', 'quillInk', () => onEdit(event, entry.at))}
              {act(repeats ? 'Edit all' : 'Edit', 'quillInk', () => onEdit(event))}
              {repeats && act('Skip this one', 'markClock', () => void remove(entry.at))}
              {act(repeats ? 'Delete all' : 'Delete', 'trashCan', () => setConfirming(true))}
            </>
          )
        )}
      </div>
    </div>
  );
}
