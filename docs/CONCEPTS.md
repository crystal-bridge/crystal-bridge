# How it fits together

Crystal Bridge has one hub and any number of machines. You talk to the hub, and the hub passes your messages to the
machine doing the work. This page explains those parts and the words the app uses for them, which the rest of these
guides assume.

![Browsers on a laptop and a phone connect to the Airship hub. Each Kingdom's Crystal agent connects out to the hub, and runs the claude CLI on its machine.](./images/how-it-fits.svg)

## The parts

- **The Airship** is the hub. It's one small server, on your own computer or on an always-on host. It serves the web app, stores what every
  session does, and relays messages. It doesn't run Claude itself, and it holds no Claude credentials.
- **A Kingdom** is a machine you run Claude Code on, together with the Claude account signed in there. Two machines can
  use one account or separate ones.
- **The Crystal** is the small agent on each Kingdom. It runs the real `claude` CLI, and connects out to the Airship, so
  a Kingdom needs no open ports.
- **The web app** works in any current browser, on a laptop or a phone. You can
  [install it as an app](./INSTALL-APP.md).

To try it, all of these can run on one computer. See [Getting started](./GETTING-STARTED.md).

## What happens in a session

The app calls a session a **Quest**. A Quest names itself once it understands what you asked, through a tool the
Crystal gives every Quest, so its tab says what it's about rather than the first words of your prompt. To name one
yourself on a desktop, right-click its tab and pick Rename. A name you give it stays, on every device.

1. You start a Quest on a Kingdom from the web app. The Airship passes that on to the Kingdom's Crystal.
2. The Crystal runs `claude` in the project you picked, under that machine's own login.
3. Everything Claude does streams back through the Airship to your browser, and the Airship keeps a copy, so you can
   close the tab and pick the session up later from another device.
4. When Claude needs permission, or has a question, a card appears in the app and a notification goes to your devices.
   Your answer goes back the same way, and Claude carries on.

When a turn ends with steps only you can take, the Quest can leave them as **Errands**: a checklist on the Castle that
stays until you tick it off, from any device. See [Errands](ERRANDS.md).

Each Kingdom has a **Calendar** for what you plan to work on, with the times its Patrols set out shown beside your
events. Ask a Quest to put something on it and it does. See [The Calendar](CALENDAR.md).

Every finished turn also leaves a turn record on the hub, and a Quest can write **Deeds**, lines about what it achieved,
during a turn and when you close it. The Castle's Deeds feed lists them day by day. See [Deeds](DEEDS.md).

Each Claude agent in a Quest is a **Hero**. The leader runs the Quest, and subagents join the party for a task. Heroes
gain pointless levels as you use them.

## Keyboard shortcuts

On a desktop, these work anywhere in the app, including with a prompt box focused. On a Mac, Option types letters, so the
keys wait until a box with text in it loses focus or is empty. Press `Alt+/` (`⌥/` on a Mac) to
see them in the app. On a Mac, Option stands in for Alt.

| Keys                          | What they do                                         |
| ----------------------------- | ---------------------------------------------------- |
| `Alt+J` / `Alt+K`             | Next / previous Quest in this Kingdom, in tab order  |
| `Alt+Shift+J` / `Alt+Shift+K` | Next / previous Kingdom, skipping hidden ones        |
| `Alt+Shift+1`-`9`             | That Kingdom                                         |
| `Alt+A`                       | Next Quest needing you, on any shown Kingdom, oldest first |
| `Alt+N`                       | New Quest                                            |
| `Alt+H`                       | Home, the Airship                                    |
| `Alt+/`                       | List the keys                                        |
| `Alt+1`-`8`                   | Fire a Belt slot, with the Inventory open            |
| `Alt+Left` / `Alt+Right`      | Move the focused tab                                 |

In Split View, the Quest keys move the pane you last clicked. The keys stop working while a dialog or picker is open.
Each move is an ordinary navigation, so the browser's Back returns from it. `Alt+Left` on its own is the browser's Back on
Windows and Linux; it only moves a tab while that tab has focus.

## The words

The default theme has its own word for everything, and a tooltip gives the plain term. If you'd rather not have any of
this, the Classic theme uses plain words throughout. It's a build choice, so it means running from a checkout: see
[Themes and art packs](./THEME.md).

<!--@include: ../README.md#the-world-->

## Next

- [Try it on one machine](./GETTING-STARTED.md), which takes a couple of minutes.
- See what the hub keeps in [the security model](./SECURITY-MODEL.md) and [what it stores](./HUB-DATA.md).
- Read [how a Kingdom runs Claude Code](./ENGINES.md) for the protocol underneath.
