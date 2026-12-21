import { useEffect, useState } from 'react';
import { WEEKDAYS, type Weekday } from '../patrolForm.js';

/** A visible ring on a styled label whose input is hidden, as ProjectsView's pickers do. */
export const focusRing = 'has-focus-visible:ring-2 has-focus-visible:ring-sky-500';

/** A count that can be cleared and retyped: the draft takes each whole number typed, and a blank goes back on blur. */
export function NumberField({
  id,
  label,
  value,
  max,
  className,
  onChange,
}: {
  id?: string;
  label?: string;
  value: number;
  max: number;
  className: string;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText((typed) => (Number(typed) === value ? typed : String(value)));
  }, [value]);
  return (
    <input
      id={id}
      aria-label={label}
      type="number"
      min={1}
      max={max}
      className={className}
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        const typed = Number(event.target.value);
        if (Number.isInteger(typed) && typed >= 1 && typed <= max) onChange(typed);
      }}
      onBlur={() => setText(String(value))}
    />
  );
}

/** The days of the week a weekly repeat is on, as chips. */
export function WeekdayPicks({ days, onChange }: { days: Weekday[]; onChange: (days: Weekday[]) => void }) {
  return (
    <fieldset className="flex flex-wrap gap-1">
      <legend className="sr-only">Days</legend>
      {WEEKDAYS.map((day) => {
        const on = days.includes(day.value);
        return (
          <label
            key={day.value}
            className={`cursor-pointer rounded border px-2 py-0.5 text-xs ${focusRing} ${on ? 'border-violet-500 bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200' : 'border-neutral-300 dark:border-neutral-700'}`}
          >
            <input
              type="checkbox"
              className="sr-only"
              checked={on}
              onChange={() => onChange(on ? days.filter((one) => one !== day.value) : [...days, day.value])}
            />
            {day.label}
          </label>
        );
      })}
    </fieldset>
  );
}
