# What Crystal Bridge stores

The hub keeps every Quest's full history, for as long as the hub exists. That includes everything typed or pasted
into a chat, every reply, and every tool's input and output. Plan for it like you would for a password store.

## Where data lives

| Where | What | Kept for |
| --- | --- | --- |
| Hub database (`AIRSHIP_DB`, SQLite) | `events`: every event of every Quest (prompts, replies, tool calls and results, approvals); `sessions`: each Quest's id, Kingdom, folder, title (with the plain form of a title it gave itself, and whether you renamed it) and status; `push_subscriptions`: each browser's push endpoint and notification levels; `appearance`: each user's Kingdom icons and colours, and each Kingdom's Belt, including any prompt text typed into a slot; `relay`: bytes sent to browsers per Quest; `casts`: each job on a Summon, with its command and the end of its log; `seen`: per user, how far into each Quest they've looked, so a finished Quest stays marked until opened | Until deleted by hand. Nothing expires. |
| Hub database: Scouts ([Scouts and Boards](./SCOUTS.md)) | `scouts`: each Kingdom's Scouts as it reports them, with each `scout.json`; `scout_runs`: each run's outcome, timing, cost and the end of its collector's stderr; `scout_items`: each item a collector printed (its title, link and fields, which can hold text from email or pull requests) and what you did with it | Runs: the newest 50 per Scout. Items: while the collector lists them, then 14 days, cleared as the Scout runs. A Scout taken off its Kingdom no longer runs, so its runs and items stay until you delete them (below) or forget the Kingdom, which deletes all three. |
| Hub database: Patrols ([Patrols](./PATROLS.md)) | `patrols`: each Kingdom's Patrols as it reports them, with each `patrol.json` (a Quest Patrol's prompt text included when it's kept there); `patrol_runs`: each run's times, trigger, outcome and reason, its summary line, its Quest's session id, a script's exit code with the end of its stdout and stderr, and when it was marked done on a Board | Runs: the newest 50 per Patrol. A Patrol taken off its Kingdom keeps its runs until you delete them (below) or forget the Kingdom, which deletes both. |
| Hub database: Errands ([Errands](./ERRANDS.md)) | `errands`: each Errand's title and Markdown body (text a Quest wrote, which can quote what it read), its project folder, its state, who left it (a Quest, with that Quest's session id and event, or you), and when it was made, changed and closed | Open ones until you close them. Done and dismissed ones 30 days after they closed, checked hourly. Closing a Quest keeps its Errands; forgetting the Kingdom deletes them. The original text of one a Quest left also stays in that Quest's `errand.left` event in `events` (and in backups), and goes with the Quest's events. |
| Hub database: Deeds ([Deeds](./DEEDS.md)) | `deeds`: a row for each finished turn (when, its outcome, cost and time, how many files it changed and the pull request links it opened, and the start of its reply), each Deed a Quest wrote (its line and detail: text a Quest wrote, which can quote what it read), each call at Close (its outcome, cost and why it wrote none), and each finished or failed script Patrol run (its summary line), with its Kingdom, Quest, Patrol and project folder | Until you forget the Kingdom, which deletes them. Closing a Quest keeps them. A Kingdom running a few hundred turns a day adds roughly 30 MB a year (an estimate). |
| Hub database: the Calendar ([The Calendar](./CALENDAR.md)) | `calendar_events`: each event's title, notes, project folder, colour and times, who added it (you, or a Quest with its session id), and when it was made and changed. Patrol times shown beside them aren't stored | Until you delete the event or forget the Kingdom. Closing a Quest keeps the events it added. The original text of one a Quest added also stays in that Quest's `calendar.added` event in `events` (and in backups), and goes with the Quest's events. |
| Hub backups (`AIRSHIP_BACKUP_DIR`) | A full copy of the database, taken nightly and before each schema migration | The newest `AIRSHIP_BACKUP_KEEP` (default 14). |
| Off-box backup mirror (optional, `AIRSHIP_BACKUP_SSH`) | The same backup folder, mirrored | The same count as the hub's folder. |
| Hub keys | `nodes.json` (only SHA-256 hashes of node tokens), `access-tokens.json` (only SHA-256 hashes of login tokens, on token login), `vapid.json` (Web Push keys) | Until replaced. |
| Hub settings | `hub.json`: the hub's name, and `kingdomUpdates`, which holds whether Kingdoms update on their own or wait for approval, and the version approved | Until changed. |
| Each Kingdom: settings | `crystal.env`: its settings and node token, mode 0600. Unsent events wait in memory | Until `leave`. |
| Each Kingdom: Casts | `~/.crystal-bridge/casts.json`: the record of its Casts, each with its command | Until the Cast's folder is removed, a week after it ends ([Summons](./SUMMONS.md#who-holds-what)). |
| Each Kingdom: attached files | `<tmp>/crystal-bridge/attachments/<session>/`: files sent with a prompt, mode 0700 | Until the Quest is closed, or the OS cleans its temp folder. |
| Each Kingdom: Claude Code | Its own session files under `~/.claude` | Claude Code's own retention setting. |
| Each browser | Unsent drafts, the current view, notification levels, in local storage | Until cleared in the browser. |

Web Push messages pass through each browser vendor's push service, encrypted end to end; at the Discreet and Off
levels they carry no Quest titles or text.

## Deleting data

- **One Quest:** there's no delete button yet. With the hub stopped, delete that Quest's rows from `events`, `relay`,
  `casts`, `seen`, `errands` and `deeds` (by the `session` column) and `sessions` (by `id`) with any SQLite tool, then start the hub. Its copies in the backups expire as the
  backups rotate.
- **One Scout,** such as one you took off its Kingdom: with the hub stopped, delete its rows from `scouts`, `scout_runs` and `scout_items` (by the `node`
  and `id` or `scout` columns), then start the hub. A Kingdom that still has the Scout reports it again.
- **One Patrol:** the same, with `patrols` and `patrol_runs` (by `node`, and `id` or `patrol`).
- **One Errand:** dismiss it, and it goes 30 days later. To delete it now, with the hub stopped, delete its row from `errands` (by `node` and `id`). The text of one a Quest left also stays in that Quest's `errand.left` event in `events` (and in backups) until you delete the Quest's events.
- **Everything:** stop the hub, then delete the database file (and its `-wal` and `-shm` files), the backup folder
  and the off-box mirror.
- **A secret pasted into a chat:** rotate the secret. Deleting the Quest still leaves it in backups until they
  rotate out, and in Claude Code's own session files on the Kingdom.

## Backups and restore

The procedure is in [Operations](./OPERATIONS.md#backups-and-restore). A restore loses only what happened after that
backup; Kingdoms resend events the hub never acknowledged.
