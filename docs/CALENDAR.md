# The Calendar

Each Kingdom has a Calendar: events you or a Quest put there, with the Kingdom's Patrols beside them. The hub keeps it,
so it answers while the Kingdom is offline.

## The Calendar tab

On a computer or tablet, the calendar icon beside the Watchtower's opens it, in Month, Week or Day.

- **Add an event** with New event, or by clicking an empty day (for an all-day event) or a time (for an hour from
  there).
- **Click an event** for its notes and what you can do with it. On one that repeats, you can change or skip just that
  time, or change or delete them all. In the form, a time you skipped can be put back.
- **New Quest here** opens New Quest in the event's project folder.
- **Click a Patrol's run** to see how it ended and open it in the Watchtower.
- **Events** and **Patrols** in the toolbar hide or show each kind. This device remembers that and the view.

Times show in your browser's time zone, and weeks start on the day your browser's language says. The phone has no
Calendar tab yet.

## Asking a Quest

Ask any Quest to put something on the Calendar: "add the certificate's expiry to my Calendar", or "block two hours every
Tuesday morning for the release". It uses Crystal's `event` tool, which takes a title and a start, and if you want them a
length, a repeat, notes, a project folder and a colour. A time without a zone is in the Kingdom's own. The chat then shows
a line with the event's title, and when it's first on inside.

- Adding an event never asks for approval, as with an Errand. A Quest is told to add only when you ask, and can add at
  most 10 a turn.
- A Quest can't read, change or remove events. You do that on the Calendar tab.
- An event the Calendar can't show, such as a repeat it doesn't take, is refused with the reason, so the Quest can fix it.
- When the Calendar is full (the limits are below), the event is left out though the Quest says it added one. The hub's log
  has the reason.
- A Quest started before this release, adopted, or forked from either, doesn't know to use the tool unless you name it: `mcp__crystal__event`.

A [Patrol](PATROLS.md)'s Quest can add events too. As it can't see what's there already, have it add only what's new since
its last run, or a repeating Patrol adds the same event each time.

## What's on it

| Source | What it shows | Where it comes from |
| --- | --- | --- |
| `events` | Events at a time or for whole days, once or repeating | The hub's own, changed through the API below |
| `patrols` | Runs that set out (or were skipped), with their outcome, and the times each Patrol will set out from now on | Worked out from the Kingdom's [Patrols](PATROLS.md) each time a page asks |

Nothing about a Patrol is copied, so its times are always the ones in its `patrol.json`. A paused Patrol shows only its
past runs. When a Patrol sets out eight or more times in a day, its times to come and that day's ordinary runs are left
out, and `frequent` names it; runs that didn't go well are always there. The hub works out crons, plain hourly and
minutely rules, and rules made of the parts an event takes (below) with a few times a day. For any other rule it shows
just the next run the Kingdom reports, as it does for a rule whose `start` has seconds or is before 1900.

`source` is an open name, so another one can be added without a new protocol version. A page that doesn't know a source
shows the entry's title and time.

## An event

```json
{
  "title": "Focus: my-app",
  "notes": "Issues first, then the release notes.",
  "project": "~/code/my-app",
  "colour": "teal",
  "when": {
    "start": "2027-01-04T09:00",
    "timezone": "America/Chicago",
    "minutes": 180,
    "rule": "FREQ=WEEKLY;INTERVAL=4"
  }
}
```

- **`when`** is either a time (`start`, `timezone`, `minutes`) or whole days (`date`, `days`). A time is the wall clock
  in its zone, so 09:00 stays 09:00 across a daylight-saving change, and `minutes`
  is time on that clock too: eight hours from 22:00 end at 06:00 every night. Whole days are the same days wherever you read them.
- **`rule`** is an RFC 5545 recurrence rule, daily at the finest. The time of day always comes from `start`. It takes
  `FREQ`, `INTERVAL`, `COUNT` (up to 1,000), `UNTIL`, `WKST`, `BYDAY`, `BYMONTHDAY`, `BYMONTH` and `BYSETPOS`, each once.
  Rarer parts aren't taken, so that following a repeat is always quick.
- **`except`** lists starts (or days) the rule gives that are skipped. On the day daylight saving skips the event's time,
  it shows an hour later but keeps the time the rule gives here and in `at`.
- **`project`** is a folder on the Kingdom. An event never starts anything by itself; to have work start on a schedule,
  use a [Patrol](PATROLS.md).
- **`colour`** is one of `slate`, `red`, `orange`, `amber`, `green`, `teal`, `sky`, `violet` and `pink`.

The exact schema is `CalendarEventInput` in `packages/protocol/src/calendar.ts`.

A Calendar keeps up to 2,000 events, of which 200 may repeat.

### Example: a different project each week

A rotation needs nothing special. Give each project its own event with the same `rule`, starting a week apart: with four
projects, four events with `FREQ=WEEKLY;INTERVAL=4` starting on four Mondays in a row.

## The API

The API sits behind the hub's login, like the rest of it.

| Call | What it does |
| --- | --- |
| `GET /api/nodes/<kingdom>/calendar?from=<ms>&to=<ms>` | What's on between two times in epoch milliseconds, at most 62 days apart: `entries`, the `events` they came from, and `frequent` |
| `POST /api/nodes/<kingdom>/calendar/events` | Adds an event |
| `PUT /api/nodes/<kingdom>/calendar/events/<id>` | Saves over an event, every time of it |
| `POST /api/nodes/<kingdom>/calendar/events/<id>/once` | Changes one time of a repeating event: `at` is the entry's `at`, and `event` takes its place. Without `event`, that time is only taken out. Refused if the event is no longer at that time |
| `DELETE /api/nodes/<kingdom>/calendar/events/<id>` | Deletes an event, every time of it |

After any change the hub sends every open tab a `calendar-changed` frame naming the Kingdom, and a page showing that
Calendar reads it again.
