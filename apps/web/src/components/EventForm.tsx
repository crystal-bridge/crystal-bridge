import {
  CalendarColour,
  type CalendarEvent,
  type CalendarEventInput,
  MAX_EVENT_NOTES,
  MAX_QUEST_TITLE,
  MAX_REPEAT_COUNT,
  type Project,
} from '@crystal-bridge/protocol';
import { type SyntheticEvent, useEffect, useId, useRef, useState } from 'react';
import type { EventTarget } from '../calendar.js';
import {
  draftProblem,
  type EventDraft,
  eventDraftOf,
  eventOf,
  type EventRepeat,
  moveStart,
  setAllDay,
  newEventDraft,
} from '../calendarForm.js';
import { weekdayOf } from '../patrolForm.js';
import { CALENDAR_TONE, DEFAULT_COLOUR, EVENT_TONES } from '../theme/calendarTones.js';
import { Icon } from '../theme/icons.js';
import { ProjectPicker } from './ProjectPicker.js';
import { focusRing, NumberField, WeekdayPicks } from './ScheduleFields.js';
import { ThemedSelect } from './ThemedSelect.js';

export type EventFormStart =
  /** A new event, all day without a time. */
  | { date: string; time?: string | undefined }
  /** An event to change: every time of it, or the one at `at`. */
  | { event: CalendarEvent; at?: string | undefined };

export interface EventFormProps {
  start: EventFormStart;
  /** The browser's time zone, for a new event. */
  zone: string;
  projects: Project[];
  onSave: (target: EventTarget | undefined, event: CalendarEventInput) => Promise<void>;
  onClose: () => void;
}

const REPEATS: { value: EventRepeat; label: string }[] = [
  { value: 'never', label: "Doesn't repeat" },
  { value: 'DAILY', label: 'Daily' },
  { value: 'WEEKLY', label: 'Weekly' },
  { value: 'MONTHLY', label: 'Monthly' },
  { value: 'YEARLY', label: 'Yearly' },
];
const UNITS: Partial<Record<EventRepeat, string>> = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' };
const ENDS = [
  { value: 'never', label: 'you delete it' },
  { value: 'on', label: 'a date' },
  { value: 'after', label: 'a number of times' },
];
const small = 'cb-field py-0.5 text-sm';

/** Adds or changes an event, in a dialog over the Calendar. */
export function EventForm({ start, zone, projects, onSave, onClose }: EventFormProps) {
  const id = useId();
  const [draft, setDraft] = useState<EventDraft>(() =>
    'event' in start ? eventDraftOf(start.event, start.at, zone) : newEventDraft(start.date, start.time, zone),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const panel = useRef<HTMLDivElement>(null);
  const set = (patch: Partial<EventDraft>) => setDraft((known) => ({ ...known, ...patch }));

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function save(event: SyntheticEvent) {
    event.preventDefault();
    const problem = draftProblem(draft);
    if (problem) return setError(problem);
    setSaving(true);
    setError(undefined);
    try {
      await onSave('event' in start ? { id: start.event.id, at: start.at } : undefined, eventOf(draft));
      onClose();
    } catch (failed) {
      setError(failed instanceof Error ? failed.message : String(failed));
      setSaving(false);
    }
  }

  const once = 'event' in start && start.at !== undefined;
  const heading = !('event' in start)
    ? 'New event'
    : once
      ? 'Change this one'
      : start.event.when.rule
        ? 'Change every one'
        : 'Change event';
  const unit = UNITS[draft.repeat];

  return (
    <div
      className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-16"
      // Only a press that starts on the backdrop: a selection dragged out of a field mustn't lose the draft.
      onPointerDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={heading}
        onKeyDown={(event) => {
          if (event.key !== 'Tab') return;
          const stops = panel.current!.querySelectorAll<HTMLElement>('input, select, textarea, button:not(:disabled)');
          const [first, last] = [stops[0], stops[stops.length - 1]];
          const leaving = event.shiftKey ? first : last;
          if (document.activeElement !== leaving) return;
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }}
        className="w-full max-w-lg rounded-lg border border-neutral-300 bg-white p-4 shadow-xl dark:border-neutral-700 dark:bg-neutral-950"
      >
        <form onSubmit={(event) => void save(event)} className="space-y-3 text-sm">
          <h3 className="cb-display text-xl leading-none">{heading}</h3>
          <input
            aria-label="Title"
            placeholder="Title"
            autoFocus
            maxLength={MAX_QUEST_TITLE}
            className="cb-field w-full text-base"
            value={draft.title}
            onChange={(event) => set({ title: event.target.value })}
          />
          <div role="radiogroup" aria-label="Colour" className="flex flex-wrap gap-1.5">
            {CalendarColour.options.map((colour) => (
              <label key={colour} title={colour} className={`cursor-pointer rounded-full ${focusRing}`}>
                <input
                  type="radio"
                  name={`${id}-colour`}
                  aria-label={colour}
                  className="sr-only"
                  checked={(draft.colour ?? DEFAULT_COLOUR) === colour}
                  onChange={() => set({ colour })}
                />
                <span
                  className={`block size-5 rounded-full ${EVENT_TONES[colour].swatch} ${(draft.colour ?? DEFAULT_COLOUR) === colour ? 'ring-2 ring-neutral-900 ring-offset-2 dark:ring-white dark:ring-offset-neutral-950' : ''}`}
                />
              </label>
            ))}
          </div>

          <div className="grid grid-cols-[auto_1fr] items-center gap-2">
            <span>Starts</span>
            <span className="flex flex-wrap items-center gap-2">
              <input
                aria-label="First day"
                type="date"
                className={small}
                value={draft.date}
                onChange={(event) => event.target.value && setDraft(moveStart(draft, event.target.value, draft.time))}
              />
              {!draft.allDay && (
                <input
                  aria-label="Starts at"
                  type="time"
                  className={small}
                  value={draft.time}
                  onChange={(event) =>
                    event.target.value && setDraft(moveStart(draft, draft.date, event.target.value.slice(0, 5)))
                  }
                />
              )}
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  className="cb-check"
                  checked={draft.allDay}
                  onChange={(event) => setDraft(setAllDay(draft, event.target.checked))}
                />
                All day
              </label>
            </span>
            <span>Ends</span>
            <span className="flex flex-wrap items-center gap-2">
              <input
                aria-label="Last day"
                type="date"
                className={small}
                value={draft.endDate}
                onChange={(event) => event.target.value && set({ endDate: event.target.value })}
              />
              {!draft.allDay && (
                <input
                  aria-label="Ends at"
                  type="time"
                  className={small}
                  value={draft.endTime}
                  onChange={(event) => event.target.value && set({ endTime: event.target.value.slice(0, 5) })}
                />
              )}
            </span>
          </div>
          {!draft.allDay && draft.timezone !== zone && (
            <p className="text-xs text-neutral-500">{`Times are in ${draft.timezone}.`}</p>
          )}

          {!once && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <ThemedSelect
                  label="Repeat"
                  icon="cycle"
                  value={draft.repeat}
                  options={
                    draft.repeat === 'keep' ? [...REPEATS, { value: 'keep', label: 'By its own rule' }] : REPEATS
                  }
                  onChange={(repeat) => set({ repeat: repeat as EventRepeat })}
                />
                {draft.repeat === 'keep' && <code className="text-xs break-all">{draft.rule}</code>}
                {unit && (
                  <>
                    <label htmlFor={`${id}-n`}>every</label>
                    <NumberField
                      id={`${id}-n`}
                      max={999}
                      className={`${small} w-16`}
                      value={draft.interval}
                      onChange={(interval) => set({ interval })}
                    />
                    <span>{draft.interval === 1 ? unit : `${unit}s`}</span>
                  </>
                )}
              </div>
              {draft.repeat === 'WEEKLY' && (
                <WeekdayPicks
                  // None picked means the start's own day, so that one shows.
                  days={draft.days.length > 0 ? draft.days : [weekdayOf(draft.date)]}
                  onChange={(days) => set({ days })}
                />
              )}
              {draft.repeat === 'MONTHLY' && Number(draft.date.slice(8)) > 28 && (
                <p className="text-xs text-neutral-500">{`A month without a day ${Number(draft.date.slice(8))} is skipped.`}</p>
              )}
              {unit && (
                <div className="flex flex-wrap items-center gap-2">
                  <span>Repeats until</span>
                  <ThemedSelect
                    label="Repeats until"
                    size="sm"
                    value={draft.end}
                    options={ENDS}
                    onChange={(end) => set({ end: end as EventDraft['end'] })}
                  />
                  {draft.end === 'on' && (
                    <input
                      aria-label="Last repeat"
                      type="date"
                      className={small}
                      value={draft.until}
                      onChange={(event) => event.target.value && set({ until: event.target.value })}
                    />
                  )}
                  {draft.end === 'after' && (
                    <NumberField
                      label="Times"
                      max={MAX_REPEAT_COUNT}
                      className={`${small} w-20`}
                      value={draft.count}
                      onChange={(count) => set({ count })}
                    />
                  )}
                </div>
              )}
              {draft.repeat !== 'never' && draft.skipped.length > 0 && (
                <p className="flex flex-wrap items-center gap-1 text-xs text-neutral-500">
                  Taken out:
                  {draft.skipped.map((day) => (
                    <button
                      key={day}
                      type="button"
                      title="Put it back"
                      aria-label={`Put back ${day}`}
                      className="rounded-full border border-neutral-300 px-2 hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                      onClick={() => set({ skipped: draft.skipped.filter((one) => one !== day) })}
                    >
                      {day} ×
                    </button>
                  ))}
                </p>
              )}
            </div>
          )}

          <div className="space-y-1">
            <span className="cb-label block">Project (optional)</span>
            <ProjectPicker projects={projects} value={draft.project} onChange={(project) => set({ project })} />
          </div>
          <textarea
            aria-label="Notes"
            placeholder="Notes"
            maxLength={MAX_EVENT_NOTES}
            className="cb-field min-h-20 w-full text-sm"
            value={draft.notes}
            onChange={(event) => set({ notes: event.target.value })}
          />
          {error && (
            <p role="alert" className="text-red-600 dark:text-red-400">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="rounded border border-neutral-300 px-3 py-1 dark:border-neutral-700"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className={`inline-flex items-center gap-1 rounded ${CALENDAR_TONE.action} px-3 py-1 disabled:opacity-50`}
            >
              <Icon name="calendar" size={14} />
              {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
