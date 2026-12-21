# The theme: words, looks and rules

Crystal Bridge should feel familiar to anyone who uses Claude Code, with game names on top. Every themed name maps
one-to-one onto a Claude concept, and the UI shows the plain term too (a tooltip or subtitle), so the theme adds
flavour and never hides what something is.

## Rules

- **The theme is pluggable.** Themed words live in one module (concept → themed and plain term), visual tokens in one
  stylesheet, and art in a theme pack with its own credits and licence file. A plain "Classic" theme must stay a
  drop-in swap, so forks and workplaces can turn the game names off.

- **A blend, not a costume.** A modern, neutral base with retro touches. The classic blue menu window is an accent for
  things that need attention (approval cards, dialogs), not the whole UI. The side panel's game sections (Party,
  Stats, Expedition) wear it only as a small plate on their titles, each in its own hue (blue, crimson, green), with
  plain bodies, so a full blue window still means "this needs you" (#24).
- **Readability first.** People read a lot in a Quest, so anything read at length stays in a clean UI font and code
  in a monospace font; the pixel display font is for what you glance at or pick. See *Type and controls* below.
- **Plain words where it matters.** Errors say what broke in plain words first; flavour text comes after. Allow and
  Deny stay readable even when the card looks like a battle menu. Fork and worktrees keep their plain names.
- **The prompt box** (#15) is one rounded field: the text box starts one line tall and grows to five before it
  scrolls; under it, a bar of settings for what you send next (Permission Mode and Effort, the CLI's `--effort`; on New Quest also Engine), a **+** to attach files (or paste an
  image) shown as chips above the text, and
  one round button at the end: **Stop** while a turn runs and the box is empty, **Send** otherwise (mid-turn it
  queues), **Run** for a Command Sigil. Selects there wear the theme (icon, display-font value, chevron) over the
  browser's own select, so the phone's native picker still opens. A follow-up shows in the chat as sending, or queued
  while the hub is away, until the Kingdom's echo proves it arrived; if it doesn't arrive it goes back to the box, files
  and all. New Quest keeps its brief the same way, until the Quest has started.
- **Opt-in complexity.** Show what you can act on now (active Quests, things waiting on you). History and detail are
  one or two clicks away and collapsed by default.
- **Sprites are small and tasteful.** They never cost screen space or readability.

## Tone

Written docs wear the same blend as the UI: plain writing in a retro RPG costume. `Voice: retro-rpg` in `CLAUDE.md`
names this tone for anyone writing here, and a tool that doesn't read that line loses nothing.

- **Headings carry the flavour,** with the plain task beside it: `## Gear up: install`. The flavour comes from the
  framing, so it needs no new facts.
- **A page opens with one short framing line** in the same flavour.
- **The working parts stay plain.** Steps, commands, warnings, errors and licensing read the same with the flavour
  skipped.
- **One flourish per section.** Flavour a reader has to decode has failed.
- **Words keep one meaning.** A word from the tables below is only ever used for its concept: Quest always means a
  session.

## Type and controls

Decided in #18. The test for each piece of text: is it read at length, or glanced at and picked?

- **Read at length stays plain.** Chat, the prompt box's text, tool output, diffs, search results, help text and
  anything multi-line use the sans face (Atkinson Hyperlegible). Never the display font.
- **Glanced at or picked wears the theme.** Field labels (`.cb-label`), section titles, select values
  (`ThemedSelect`), plates, badges, Stats labels and the wordmark use the display face (Jersey 15) at sizes where
  it stays crisp (about 1rem and up).
- **A Tome's h1 and h2 are section titles** and wear the display face; its h3 and below and its body stay sans.
- **Mono means a literal value.** Paths, branches, commands and code use JetBrains Mono, the typed value as well as
  its placeholder (the Project field). A Quest's tab shows its project this way under the title, by the repository's
  name for a Quest in a worktree, and so does Split View's picker beside the Kingdom, except for a Discreet Kingdom.
- **Controls are themed; pickers stay native.** A select wears the theme's face (`ThemedSelect`: icon, display-font
  value, chevron) over the browser's own select, which opens the native picker (the better UI on a phone). Build a
  custom list only where it needs icons or rich rows (the project picker, slash suggestions). Short text fields use
  the field frame (`.cb-field`), checkboxes the accent colour (`.cb-check`).
- **One frame per surface.** The prompt box, fields and selects share the `--prompt-*` tokens in theme.css; menu
  windows and plates share the `--color-window-*` ones. No one-off borders or colours for a new control.
- **Short choices sit side by side.** Values that are a word or two (Permission Mode, Engine) go in one row, in the
  prompt box's bar where they set what's sent next.

## Words

| Theme | Claude concept | Notes |
|---|---|---|
| **Crystal Bridge** | the app | The name of the game. |
| **Airship** | the hub, and the app-wide Home | The app-bar logo goes here. |
| **Ship's Log** | the hub's release, health and updates | A section of the Airship. Classic: Hub. |
| **Tavern** | what's waiting on you, across Kingdoms | A room on the Airship; respects hidden and Discreet Kingdoms. Below what needs you ("!"), Quests that finished since you last opened them, with a gold dot (a rose one with a × if they failed), newest first. The Classic theme says For you. |
| **Kingdom** | a node and its Claude account | Its dashboard is the **Castle**. |
| **Crystal** | the agent that runs a Kingdom | Operators see this word; users add and pick Kingdoms. The package is `@crystal-bridge/kingdom`. |
| **Quest** | a session | It names itself once it understands the ask: "The Siege of the Flaky Smoke Test", with a plain name beside it that the Classic theme shows. On a desktop, rename it from its tab's right-click menu; a name you give it stays. |
| **Hero** | an agent | The session's main agent is the **party leader**; subagents are Heroes who join for a task and leave. The party is whoever is active, so it isn't declared. |
| **Class** | agent type | Matched from the agent's name by role; see Hero Classes below. Gives a Hero its look. |
| **Side Quest** | background task or monitor | Runs alongside its Quest. |
| **Chronicle** | history: closed Quests, search | Collapsed by default. |
| **Recruit** | adopt a CLI session found outside the bridge | |
| **Scroll** | a file of the Quest, read-only in the viewer | Opened from Loot, tool cards and file names in replies. |
| **Summon** | a machine reached by SSH, named by you | See [Summons](./SUMMONS.md). The Classic theme says Machine. |
| **Cast** | a job on a Summon | "Shiva is casting Video Upscaler!" It **landed**, **fizzled** or **was dispelled**. The Classic theme says Job. |
| **Summoning Circle** | where a Kingdom's Summons are listed | A panel on the Castle. |
| **Scout** | a scheduled job on a Kingdom that collects items | See [Scouts and Boards](./SCOUTS.md). "Your Scout returned with 4 findings." The Classic theme says Scheduled job, since it already calls a Cast a Job. |
| **Board** | the page showing what a Scout found | Opened from its pinned tab or the Castle's Boards. "3 new postings on the Quest Board." |
| **Counsel** | the Board's pane of suggested actions | Beside the list. The Classic theme says Recommended. |
| **Patrol** | a scheduled Quest or script on a Kingdom | See [Patrols](./PATROLS.md). A run **sets out**, **returns** or **turns back**; a run skipped because the last was still out says **Still out**; a paused Patrol is **stood down**. The Classic theme says Scheduled task, since Scheduled job is a Scout there. |
| **Patrol log** | a Board's reports from the Patrols that post to it | Beside the Board's list, newest first. The Classic theme says Scheduled task runs. |
| **Watchtower** | where a Kingdom's Patrols are listed | A pinned tab beside the Castle's: a card per Patrol with its next run and its latest runs. The Classic theme says Scheduled tasks. |
| **Calendar** | a Kingdom's events, with its Patrols' runs beside them | A pinned tab beside the Watchtower's. The word is the same in both themes. Its colours, and how each source of entries looks, are in `apps/web/src/theme/calendarTones.ts`; a Patrol's run looks as it does in the Watchtower. The chat says "Your Quest marked the Calendar." when a Quest adds an event; the Classic theme says "Added to the Calendar." |
| **Errand** | a step a Quest left for you | The chat says "Your Quest left you 2 Errands." where a turn left some. The Castle's Errands panel comes as a Checklist or as Cards, and each Kingdom's tab shows a teal count of open ones. The Classic theme says Follow-up. |
| **Deed** | a line a Quest wrote about what it achieved | The Castle's Deeds feed lists them with each Quest's turn records, day by day, in gold. The chat says "A new Deed is recorded in the annals of the Kingdom." and, at Close, "Your Quest's Deeds are recorded in the annals of the Kingdom." The Classic theme says Outcome, Work log and "Summary recorded." |
| **Library** | a Kingdom's shared documents | The Kingdom's Library tab lists its folders and files, and its heading says "You open the Library of laptop." The Classic theme keeps the word Library and says "The Library of laptop." |
| **Tome** | a document in the Library | Markdown and HTML files you read and edit in the Library. The Classic theme says Document. |
| **Config** | settings | The app-bar gear menu. |

### Inventory

Grouped by how a thing behaves, not where it came from, so new kinds slot in. An unknown kind lands in Items.

| Category | Behaviour | Today |
|---|---|---|
| **Spells** | Cast, with an optional target or argument; shapes how a Hero acts | Skills |
| **Items** | Use once and it's done | Slash commands (`/compact` is an Ether) |
| **Runes** | Always on; a connection to something outside that shows whether it works | MCP servers |
| **Equipment** | Gear that grants Spells, Items and Abilities; nothing to watch | Plugins |
| **Guild** | Agents you can send out, each drawn as its Hero Class | Agents |
| **Abilities** | Passive triggers that fire by themselves; read-only | Hooks |

Hovering an entry shows its description, when it has one (#212). The CLI's init line carries names alone, so the Kingdom
reads the `description` line from the frontmatter of the file that defines each skill, command and agent (personal,
synced, project and plugin folders) and sends them in a `system/descriptions` line. Only entries this Quest lists are sent. Built-ins
have no file, so no tooltip, and neither do plugin entries on the interactive engine, whose listing has no plugin paths.

The panel ("Inventory Audition", #78) stacks the Belt, a 3×2 grid of large icon-only tiles, and the picked tile's list,
which takes the remaining height. Tiles always show, in this order, so the grid doesn't shift between engines: an
empty one stays in place, dimmed, and a tile with something failed in it wears a red mark. Interactive Quests report
only Spells and Runes. Tiles and slots share one dark socket frame with the colour in the icon, so nothing in the
panel competes with a blue window.

**The Belt** is a Kingdom's eight quick actions, synced across the user's devices with the Kingdom's look, because a
Kingdom's skills are its own. A slot holds prompt text, so it can be a Spell, Item, Rune or Guild member, or
anything typed; Abilities can't go on it. A Kingdom starts with plain prompts that need no plugin, skill or hook
(`apps/web/src/belt.ts`). A click fills the prompt, and a slot set to send at once (the lightning mark) sends instead.
Alt+1 to Alt+8 fire a slot while the panel is open. A slot whose source isn't in this Quest is dimmed and still works.
Classic: "Pinned". The panel is desktop-only; the phone needs its own design.

**On New Quest** (#221) the Inventory, Belt and side panel are all there before anything starts, in the same layout as a
running Quest. No Quest means no init line, so the Kingdom briefly runs the plain CLI in the picked folder (its home until
one is picked), asks what it can use with no prompt, and sends back names, descriptions and statuses only. That costs no
turn and no plan usage, and leaves no transcript. Spells, Items, Runes and Guild fill in, and slash commands suggest as
they do in a follow-up; Equipment and Abilities wait for the Quest. A pick goes in front of the brief, since this box
can hold a long one, and a slot set to send at once fills the prompt too, as there's nothing to send to yet. The side
panel shows what's already true (the leader, HP, the choices so far) and says what's still to come rather than showing
zeros. A Kingdom on an older release lists nothing here until it's updated.

**The Armory** is the only set of icons a slot picks from: 42 Game-icons in eight families, each with one colour, so
nobody has to find an icon per item. Keyword rules give any name a default, so `deploy` gets a rocket, and rows use
the same rules with the category's icon as the fallback. Both are data in `apps/web/src/theme/armory.ts`, like Hero
Class keywords. In the rules, a specific one goes before a broader one.

**Board icons**, for a Board's pinned tab, are a second small set: plain Phosphor icons, since a tab draws them at 18
pixels, named by `scout.json`'s `icon` ([Scouts](./SCOUTS.md#read-the-board-what-it-shows)). The names are data in
`apps/web/src/theme/boardIcons.ts`; a fork adds one there and in `iconSources.ts`.

**Board marks** are the set a projects Board's rows, chips, banner tiles and group bands draw, named by a `look`'s
`icon` in `scout.json`. They are plain Phosphor icons that take a tone's colour. The names are data in `BOARD_MARKS`
(`boardIcons.ts`): `pull-request`, `merge`, `issue`, `issue-closed`, `bug`, `discussion`, `x-circle`, `running`,
`warning`, `seal-check`, `changes`, `hourglass`, `eye`, `chat`, `reply`, `user`, `crown`, `handshake`, `robot`, `hand`,
`lock`, `star`, `tag`, `rocket`, `clock`, `flag`, `lightning`, `shield`, `tray`, `bell`, `users`, `envelope`, `sparkle`,
`lightbulb`, `github`, `gitlab`, plus `draft` and `check-circle`, which share a drawing with the pull request and the
closed issue.

**Board colours** are data in `apps/web/src/theme/boardTones.ts`: ten sender colours, picked by a hash of the sender's
address so one sender always looks the same; a chip colour per kind of action (archive slate, spam red, a Quest violet,
later amber, done green, a link sky); an accent per banner tile; and a band per tone for a list's group headers. Unread
mail is marked in gold, not blue, because blue means something is waiting on you; read mail steps back in grey, its
avatar faded. A fork changes the palette there.

**Mark tones** (`MARK_TONES`) are the colours a `look`'s `tone` can name: `slate`, `red`, `orange`, `violet`, `amber`,
`emerald`, `rose`, `sky`, `blue`, `teal`, `fuchsia`, `lime` and `neutral`. A project gets a colour by a hash of its
name, as a sender does. Every banner tile carries an icon and a tone, the built-in ones by default and a Scout's
`summary` entries by name. The projects Board's Needs-you window is blue and follows the rule above: a blue window means
this needs you. The queue window under it is deliberately not window blue: it holds your own work, which nobody is
waiting on, so it is a plain panel in the `--prompt-*` frame, with priority badges in the mark tones (P0 red, P1
orange, P2 amber, then slate).

When a Hero uses something from the Inventory, the chat says so in one line, with a verb per category: "Paladin
**casts** deploy!" (Spells), "**uses**" (Items), "**invokes**" (Runes). The skill's own text stays folded under
it. Words in `useLine` (`apps/web/src/theme/words.ts`); Classic: "Used skill: deploy".

When a Quest starts a Cast, the chat says "You summoned Shiva!". In the Summoning Circle a Cast reads "Shiva is casting
Video Upscaler! 12/50", then **landed**, **fizzled**, **was dispelled** or "Shiva vanished!", each with the plain words as
its tooltip. Words in `summonLine` and `castLine` (`apps/web/src/theme/words.ts`); Classic: "encode on render: Finished".

When a Quest names itself, the chat says "The Bard names your Quest: The Siege of the Flaky Smoke Test.", with the plain
name folded under it. Only the first name shows, since the hub keeps only that one (and none once you rename the Quest).
The Bard is the party's narrator, heard only here. The voice a Quest is asked to name itself in is the Kingdom's, not
the app's: a fork with another theme changes `TITLE_INSTRUCTION` and the `title` tool's wording in
`apps/crystal/src/permissions.ts`. Words in `titledLine` and `questLabel` (`apps/web/src/theme/words.ts`); Classic:
"Named this session: Fix the flaky smoke test".

A Board says what its Scout's last run brought back: "Your Scout returned with 4 findings.", or "returned empty-handed."
The Castle counts what's new on each Board: "3 new postings on the Quest Board." (a name that doesn't end in Board gets
the word). Words in `scoutReturnLine` and `postingsLine`; Classic: "Found 4 items" and "3 new on Quest Board".

### Stats

HP, Stamina and MP bars drain in five colour steps, green when full through yellow and orange to red near empty
(`--meter-1` to `--meter-5` in theme.css); the percentage stays in text, so colour is never the only signal.

| Theme | Claude concept |
|---|---|
| **HP** | the Kingdom's plan usage left in the shortest limit its plan has, as a draining bar; full again when it resets (*Resting at the Inn*). That's the 5-hour limit on most plans and the weekly one on a plan without it. Shared by the Kingdom's Quests. Its tooltip names the limit |
| **Stamina** | the same for a longer limit, only when the plan has one as well as HP's: the weekly limit on most plans, and if there are several, whichever has the least left. A plan with one limit has no Stamina bar |
| **Bars that warn** | when the plan reports a limit is nearly out or used up, its bar turns orange or red however much it shows left: the tightest limit is what stops you |
| **MP** | context left before compaction, as a draining bar: measured to the configured `autoCompactWindow` when there is one, else to the window's end. The CLI compacts a little before that size, so MP can read a few percent at that moment |
| **Gold** | cost, one coin per US cent (118 Gold is $1.18), grouped by locale; a tiny info icon shows the dollars (hover, focus or tap). Classic: dollars |
| **Command Sigil** | shell mode: a follow-up starting with `!` on an interactive Quest (the prompt box turns rose) |
| **Loot** | files changed |
| **Expedition** | where and how a Quest runs (Kingdom, project, branch, model, mode): the side panel's section under Stats |
| **Resting at the Inn** | plan usage resetting (flavour text, not a label) |

### Battle results

Under each turn's result, a one-line card folded by default: **Battle won**, **Retreat** (you stopped it) or **KO**
(it failed), with time, Gold and files changed; open it for tokens, Loot, Trophies (pull requests a command opened),
the Heroes sent out (as their Classes) and Side Quests started. Time is the whole turn, tools and approvals included.
Loot is what changed: the node compares the working tree with the commit the turn began on, so edits from a shell
count, and a folder that isn't a repository falls back on the file tools. The latest turn of a Quest between turns shows its card open, with the party leader's pose, so
the chat ends on how it went, and a line under it says **The Quest goes on · awaiting your orders**, so a finished
turn never reads as the end; a new message folds it. When a Quest is closed, an open **Quest complete** card sums every turn, with the MP its last
request used and the party leader's victory pose. Classic theme: "Turn finished", "Turn stopped", "Turn failed",
"Session summary". Derived in `apps/web/src/battle.ts` from the events already stored, so a Quest's Gold corrects
itself on old cards too. Stored turns keep the Time and Loot they were recorded with.

### Step words

While the party leader works, the Party card names what it's doing with a word for that kind of step, picked per
step from a small set: Heeding (reading your message), Pondering/Plotting (thinking), Scribing (writing a reply),
Studying/Perusing (reading files), Forging/Inscribing (editing), Casting/Invoking (running a command),
Tracking/Hunting (searching), Scrying (the web), Rallying (sending out a subagent), Parleying (asking you),
Charting (planning), Awaiting orders (waiting for you), Wielding (any other tool). The plain meaning is the tooltip.
They live in `apps/web/src/theme/words.ts` (`stepWord`); the Classic theme uses plain verbs.

### Hero Classes

Picked by the owner on 2026-10-29 from the "Hero Class Audition". Recipes and matching keywords are data in
`tools/sprites/classes.json`, so a fork can change them without code.

| Class | Look | Covers | Working |
|---|---|---|---|
| **Paladin** | Holy Knight: plate, blue cape, sword and shield | the party leader (main agent), security, auth and audit agents | Smite |
| **Wizard** | Classic: navy robe, pointed black hat, shadow face, staff | builder agents | Cast |
| **Cleric** | Hooded: white hooded robe, staff | verifiers, testers, debuggers, bug fixers | Heal |
| **Ranger** | Hooded archer: green hood, leather, bow | research, web and docs agents | Shoot |
| **Rogue** | Shadow: dark hood, tattered cape, dagger | Explore and search agents | Sneak |
| **Sage** | Elder: old man in purple, starry hat, staff | Plan and architect agents | Scan |

**The party leader** is the art pack's `leader` (Paladin) unless the Kingdom picks another: any Class, or *A different
Hero per Quest* (a stable pick from the Quest's id), chosen in Config behind the Kingdom's icon button, with its icon and banner colour, and
synced the same way (#20). Every view of a Quest (its tab, card, Party, skill lines, Battle cards) shows the same
leader.

**Subagents** take their Class from their job first: a "Security review" is a Paladin and a "Correctness review" a
Cleric, whatever the agent's type. Next comes the agent's type. A team sent out together spreads across the Classes
(#201): each helper takes the first Class that suits it and nobody out holds, else a free Class by a stable hash of its
id, and only with every Class held does one share. "Review" alone picks no Class, so reviewers vary by what they review.
The Party is who's out when a helper sets out, built from event order and ids, so a helper keeps its Class in every view,
as others return, and across reloads and devices. A Guild member on the Belt has only a name, so it matches on that, and
an unmatched name is the art pack's `fallback`.

**The party in the chat** (#137): a helper's tool cards carry a small still sprite, with its Class and job as the tooltip;
the leader's stay unmarked, so a solo Quest gets no column of identical sprites. Tool names, commands and paths stay as
they are, since you want to read them. A helper leaving and coming back are one-line entries like a skill's, "Wizard sets
out: Security review!" and "Wizard returns from Security review!", or "Wizard was KO'd on Security review!", with its
prompt and report folded inside. Anything unrecognised stays a plain card.

**Tool chips** say how a call stands. A running one follows the Class doing the work: a spellcaster is **Casting**, anyone
else **Attacking**. Then **Success**, **Miss** (failed) or **Blocked** (denied), with the plain word as the tooltip. These
are a Hero's own actions, so "Casting" on a chip isn't a Cast on a Summon: that stays a job with its own line. Other
states, such as Allow and Deny on a card, keep their plain words.

**Heroes on Side Quests:** a subagent stays in the Party for as long as it works. A background one stays after its
launch and leaves when the CLI reports it finished, however that ends: done, failed or stopped.

**Side Quest companions** (#20, "Quest UI Audition" 2026-10-30): while a background command or a Monitor runs, a
companion joins the Party card with its description: the Owl keeps watch on a Monitor; a background command gets one
of Wisp, Fox, Cat, Bat or Slime, the same one each time for a given task. They are original 16×16 pixel familiars
drawn for Crystal Bridge (no licence strings), bobbing on a two-frame idle, as data in `apps/web/src/theme/companions.ts`.

### Hero states

| State | Meaning | LPC animation |
|---|---|---|
| Resting | idle | walk / idle |
| Casting | working | cast |
| "!" | needs you | emote |
| Battle won | turn done | |
| KO | failed | hurt |

## Art

**Your prompts** in the chat wear a colour you pick in Config, which follows you across devices. It's a short muted list in `apps/web/src/theme/promptColours.ts`, because the bright blue means something needs your attention. A test holds every option to WCAG AA contrast (4.5:1), so a fork can change the list without risking an unreadable one.

**Kingdom banners** ("Kingdom Banner Audition", 2026-10-29): each Kingdom has an icon and a banner colour, and tabs
show the colour as an underline, a tint or a pennant. These are the user's choices in Config, synced to all their
devices, never built-in defaults; a Kingdom with no choice gets a stable look from its id. The eight icons are
original 16×16 pixel art drawn for Crystal Bridge (no licence strings); icons and colours are data in
`apps/web/src/theme/kingdomIcons.ts` (source grids in `tools/sprites/kingdoms/icons.py`), so adding one is a list
entry.

From the "Sprite Party Audition" comparison (2026-10-28):

- **Heroes:** LPC, built with the Universal LPC Spritesheet Generator. 64×64, layered (body, outfit, hat, weapon) with
  palette variants, so Class sets outfit and weapon and each Hero gets its own palette. Licences vary per layer
  (CC-BY-SA, GPL, OGA-BY, CC-BY, CC0), and a layer listing several may be used under any one; the pack uses only
  layers that offer an attribution-only one (OGA-BY, CC-BY or CC0). The generated `CREDITS.csv` ships with the art.
- **The art pack** the app serves is `apps/web/public/heroes`, built from `tools/sprites/classes.json` by
  `tools/sprites/build_pack.py`: one folder per Class, a `manifest.json` the app reads at runtime (Classes, keywords,
  leader, fallback, frame sizes), and `CREDITS.csv` plus `LICENSE-ART.md`. A fork swaps the whole folder to change
  the art; the Classic theme (`VITE_CB_THEME=classic`) draws no Heroes.
- **World map and monsters:** Ninja Adventure (CC0).
- **Icons** ("Quest UI Audition", 2026-10-30): Game-icons (CC BY 3.0, credited per artist) for themed concepts
  (Inventory and its categories, the Armory, Close, Permission Mode, HP, MP, Gold, and Send as a sword on a gold button
  (attack) and Stop as a shield (block)) and Phosphor's filled weight (MIT) for plain UI (Fork, Split, side panel, Attach, Edit). `apps/web/src/theme/iconSources.ts`
  names each icon's pack, icon and artist; `pnpm icons` copies the drawings into `iconData.ts`, so the packs are dev
  dependencies only. Each icon keeps its own colour (`.cb-icon-<name>` in theme.css).
- Time Fantasy was ruled out: its licence forbids redistribution.
- **For open-sourcing:** the art ships as its own pack with `CREDITS.csv` and `LICENSE-ART.md`, separate from the
  code's licence, and the in-app Credits name each layer's licence. `build_pack.py` refuses a layer that is
  share-alike only (CC-BY-SA or GPL with no attribution-only option); pick another. Hero Class matching (agent-name keywords → Class) should be data a user can edit.

## Levels

Pointless on purpose (#23): each Hero Class earns XP from the Quests it leads, across all Kingdoms, for life, a rough
fun measure of use. A battle won is 10 XP, a KO 2 (you learn from defeat), a completed (closed) Quest 50; level L
takes 50 × L × (L−1) XP (Lv 2 at 100, Lv 10 at 4,500). The hub counts each Quest's battles from engine-neutral
`turn.finished` and `session.closed` events (`/api/xp`); the client credits them to the Quest's leader by the same
rule as everywhere else (so changing a Kingdom's leader re-credits its Quests) and keeps the rules in
`apps/web/src/levels.ts`. Shown as "Lv N" beside the party leader and in the Airship's **Roster**. A Castle's
**Garrison** counts only that Kingdom's Quests: it lists the Heroes with XP there, the Kingdom's leader first, and on a
phone it's left out. Classic theme: hidden. Subagents don't earn XP yet: `turn.finished` doesn't say which were sent out.
