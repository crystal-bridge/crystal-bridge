import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ErrorListener, HubClient, ReplayProgress } from './hub.js';
import {
  type Attachment,
  type BoardItemState,
  Effort,
  type Engine,
  type Envelope,
  type ErrandState,
  type ExternalSession,
  type PermissionMode,
  type Project,
  type SelfUpdate,
} from '@crystal-bridge/protocol';
import {
  type Appearance,
  type KingdomLook,
  cacheAppearance,
  fetchAppearance,
  loadCachedAppearance,
  lookFor,
  saveAppearance,
  promptColourFor,
  tabStyle,
  withPromptColour,
  withLook,
  withTabStyle,
} from './appearance.js';
import { type CheckOutcome, type HubStatus, logAttention } from './components/ShipsLog.js';
import { Airship } from './components/Airship.js';
import { Castle } from './components/Castle.js';
import { newChipMemory, QuestDeeds } from './components/Deeds.js';
import { QuestErrands } from './components/Errands.js';
import { ConfigMenu } from './components/ConfigMenu.js';
import type { PushState } from './components/DevicePush.js';
import {
  type HeroManifest,
  type HeroState,
  LeaderContext,
  leaderFor,
  VARIED,
  type QuestOutcome,
  questState,
  useHeroManifest,
  withLeader,
} from './heroes.js';
import { KingdomBar } from './components/KingdomBar.js';
import { NewSession } from './components/NewSession.js';
import { currentActivity } from './activity.js';
import { formatRoute, parseRoute, type Route } from './route.js';
import { classXp, kingdomLevels, LevelContext, levelFor, type QuestXp } from './levels.js';
import type { NodeUsageRow } from './components/NodeUsage.js';
import { QuestStrip } from './components/QuestStrip.js';
import { LibraryRoom } from './components/LibraryRoom.js';
import { Calendar } from './components/Calendar.js';
import { Watchtower } from './components/Watchtower.js';
import type { SearchHit } from './components/SearchResults.js';
import type { SessionSummary } from './components/SessionList.js';
import { FILE_ASIDE, SessionView } from './components/SessionView.js';
import { KingdomIcon } from './components/KingdomIcon.js';
import { Inventory } from './components/Inventory.js';
import { SessionPanel } from './components/SessionPanel.js';
import { FileViewer, type FileViewState } from './components/FileViewer.js';
import { libraryPathIn, readTome } from './library.js';
import { FileOpenContext } from './components/markdown.js';
import { sessionInfo } from './info.js';
import { beltFor, withBelt } from './belt.js';
import { useCircle } from './summons.js';
import {
  actOnItems,
  boardTabs,
  changeBoardItems,
  runScoutNow,
  startBoardQuest,
  useBoard,
  useScouts,
} from './boards.js';
import {
  boardPatrols,
  changePatrol,
  draftPatrol,
  markPatrolRun,
  previewPatrol,
  runPatrolNow,
  savePatrol,
  patrolsAlert,
  usePatrols,
} from './patrols.js';
import { useWide } from './media.js';
import { closeDeedsOffer, useDeeds } from './deeds.js';
import { addErrand, editErrand, errandsBySession, setErrandState, useErrandCounts, useErrands } from './errands.js';
import { BoardPage } from './components/Board.js';
import type { PatrolSeed } from './patrolForm.js';
import { buildInventory } from './inventory.js';
import { usePanel } from './panels.js';
import { HotkeyList } from './components/HotkeyList.js';
import { SplitPicker } from './components/SplitPicker.js';
import { checkLogin, createJoinCode, fetchInventory, refusal, saveHubName, UNREACHABLE } from './api.js';
import { loadDraft, saveDraft } from './drafts.js';
import { type KingdomPrefs, listKingdoms, loadPrefs, notifyLevel, pickActive, savePrefs } from './kingdoms.js';
import { sessionMode } from './model.js';
import { MODES } from './modes.js';
import { isLooking, notificationFor } from './notify.js';
import { disablePush, enablePush, openTarget, prefsForPush, pushSupported, syncPush } from './push.js';
import { applyOrder, moveTo } from './tabOrder.js';
import { type Hotkey, hotkeyFor, keyHint, needsYouNext, pickerOpen, step, typingOption } from './hotkeys.js';
import {
  loadPutAway,
  projectName,
  putAway as withPutAway,
  questTabs,
  savePutAway,
  type UnseenQuest,
  renamed,
} from './quests.js';
import { type ActivityItem, startOfDay, startOfWeek, type TurnStats } from './home.js';
import { BUILD_RELEASE, isOutdated } from './release.js';
import { RemovedKingdom } from './components/RemovedKingdom.js';
import { CLASSIC, hint, questLabel, queuedLine, showHeroes, w, words } from './theme/words.js';

const REFRESH_MS = 5000;
const HOME_REFRESH_MS = 30_000;

async function getJson<T>(url: string, fallback: T): Promise<T> {
  return (await tryJson<T>(url)) ?? fallback;
}

/** The response, or undefined when the hub didn't answer: callers keep what they had rather than blank the page. */
async function removeKingdom(node: string): Promise<void> {
  const response = await fetch(`/api/nodes/${encodeURIComponent(node)}`, { method: 'DELETE' });
  if (!response.ok) throw await refusal(response);
}

/** Runs the CLI's own update on a Kingdom, and resolves to the version it ended on; this can take minutes. */
async function updateKingdomCli(node: string): Promise<string | undefined> {
  const response = await fetch(`/api/nodes/${encodeURIComponent(node)}/cli-update`, { method: 'POST' });
  if (!response.ok) throw await refusal(response);
  return ((await response.json()) as { version?: string }).version;
}

/** Clears this browser's cookie, then reloads into the login page. */
function logOut(): void {
  void fetch('/api/logout', { method: 'POST' }).finally(() => window.location.reload());
}

async function forgetKingdom(node: string): Promise<void> {
  const response = await fetch(`/api/nodes/${encodeURIComponent(node)}/quests`, { method: 'DELETE' });
  if (!response.ok) throw await refusal(response);
}

/** Tells the hub the user has a finished Quest in view, for their other devices. A miss only leaves it marked there. */
function markSeen(session: string): void {
  fetch(`/api/sessions/${session}/seen`, { method: 'POST' }).catch(() => undefined);
}

async function tryJson<T>(url: string): Promise<T | undefined> {
  try {
    const response = await fetch(url);
    if (response.status === 401 || response.status === 403) checkLogin();
    return response.ok ? ((await response.json()) as T) : undefined;
  } catch {
    return undefined;
  }
}

/** Sets state only from a real answer. */
function keep<T>(set: (value: T) => void, value: T | undefined): void {
  if (value !== undefined) set(value);
}

/** How long a Kingdom gets to report a Quest started; making a worktree of a large repository takes a while. */
const START_TIMEOUT_MS = 60_000;

/** A New Quest sent and not yet reported running. */
interface AwaitedStart {
  node: string;
  prompt: string;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/** A Kingdom's row in `/api/engines`. */
interface EngineRow {
  node: string;
  engines: Engine[];
  release?: string;
  cli?: string;
  cliUpdate?: boolean;
  deeds?: boolean;
  library?: { dir: string };
  selfUpdate?: SelfUpdate;
}

export function App({ hub }: { hub: HubClient }) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [nodes, setNodes] = useState<string[]>([]);
  const [usage, setUsage] = useState<NodeUsageRow[]>([]);
  const [servedRelease, setServedRelease] = useState<string | undefined>(undefined);
  const [external, setExternal] = useState<{ node: string; sessions: ExternalSession[] }[]>([]);
  const [projectLists, setProjectLists] = useState<{ node: string; projects: Project[] }[]>([]);
  const [latestCli, setLatestCli] = useState<string | undefined>(undefined);
  const [hubStatus, setHubStatus] = useState<HubStatus | undefined>(undefined);
  const [hubError, setHubError] = useState<string | undefined>(undefined);
  const [removed, setRemoved] = useState<string | null>(null);
  const [canLogOut, setCanLogOut] = useState(false);
  const [hubName, setHubName] = useState<string | null>(null);
  const title = hubName ?? 'Crystal Bridge';
  // Who holds a token; undefined until the hub has said, so a Kingdom never looks removed while the page loads.
  const [enrolled, setEnrolled] = useState<string[] | undefined>(undefined);
  const [engineLists, setEngineLists] = useState<EngineRow[]>([]);
  // Each Kingdom's Library folder, as its last hello said: kept while it is offline, so its Library tab can say so.
  const [libraries, setLibraries] = useState<Record<string, string>>({});
  // Where the address says the user was (a reload, or a link on this device); a hidden Kingdom's is ignored.
  const [startRoute] = useState(() => {
    const route = parseRoute(window.location.hash);
    return route && 'node' in route && loadPrefs().hidden.includes(route.node) ? null : route;
  });
  const [selected, setSelected] = useState<string | null>(() =>
    startRoute?.page === 'quest' ? startRoute.session : null,
  );
  // Split View: the Quest in the second pane, any Kingdom's; kept on this device until its pane is closed.
  const [split, setSplitState] = useState<string | null>(() => loadSplit()?.second ?? null);
  const [picking, setPicking] = useState(false);
  const [errors, setErrors] = useState<{ id: number; message: string }[]>([]);
  const [prefs, setPrefs] = useState<KingdomPrefs>(() => {
    const loaded = loadPrefs();
    return startRoute && 'node' in startRoute ? { ...loaded, active: startRoute.node } : loaded;
  });
  // The user's Kingdom appearance, shared by their devices: drawn from the local copy, then the hub's.
  const [appearance, setAppearance] = useState<Appearance>(() => loadCachedAppearance());
  // The prompt colour sits on the root, where it reaches every pane of every Quest.
  useEffect(() => {
    const { background, text } = promptColourFor(appearance);
    document.documentElement.style.setProperty('--prompt-background', background);
    document.documentElement.style.setProperty('--prompt-text', text);
  }, [appearance]);
  // The main view: the Airship (Home), or inside the active Kingdom its Castle, the New Quest form, or a Quest.
  const [page, setPage] = useState<'airship' | 'castle' | 'new' | 'board' | 'library' | 'watchtower' | 'calendar'>(
    () => (startRoute && startRoute.page !== 'quest' ? startRoute.page : 'castle'),
  );
  // Where the Library is open, when the page is a Library: a Tome or a folder, or its top.
  // Kept with its Kingdom: another Kingdom shown in its place (that one went away) opens at its Library's top.
  const [libraryAt, setLibraryAt] = useState<{ node: string; path?: string | undefined } | null>(() =>
    startRoute?.page === 'library' ? { node: startRoute.node, path: startRoute.path } : null,
  );
  // The Scout whose Board is open, when the page is a Board.
  const [boardScout, setBoardScout] = useState<string | null>(() =>
    startRoute?.page === 'board' ? startRoute.scout : null,
  );
  // A folder New Quest starts with, when it was opened from one (the Castle's most-used folders).
  const [newCwd, setNewCwd] = useState<string | undefined>(undefined);
  // Home-page data: finished-turn totals since local midnight and since Monday, and the recent activity log.
  const [statsToday, setStatsToday] = useState<TurnStats[]>([]);
  // Every Quest's lifetime battles, for each Hero Class's level (#23).
  const [questXp, setQuestXp] = useState<QuestXp[]>([]);
  const [statsWeek, setStatsWeek] = useState<TurnStats[]>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  // Quest tabs put away on this device, per Kingdom.
  const [putAway, setPutAway] = useState(() => loadPutAway());
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  // Sessions waiting on the user (session id -> node), until opened, finished or failed.
  const [waiting, setWaiting] = useState<Record<string, string>>({});
  // Each Quest's latest finished turn or failure, as the hub announced it, for its party leader's pose.
  const [outcomes, setOutcomes] = useState<Record<string, QuestOutcome>>({});
  // Finished Quests the user hasn't viewed since, on any device (the hub keeps it per user), until opened.
  const [unseen, setUnseen] = useState<Record<string, UnseenQuest>>({});
  const unseenNow = useRef(unseen);
  unseenNow.current = unseen;
  // Refreshes in the order they started, and the newest one shown: an older one that answers later is dropped.
  const refreshRuns = useRef(0);
  const refreshShown = useRef(0);
  // Renames sent and not yet answered, by Quest: a poll in that time shows the new name, not the one it read.
  const renaming = useRef(new Map<string, string>());
  const heroManifest = useHeroManifest(showHeroes);
  const [canNotify, setCanNotify] = useState(() =>
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
  );

  const [push, setPush] = useState<PushState>(() =>
    !pushSupported() ? 'unsupported' : canNotify === 'denied' ? 'blocked' : 'off',
  );
  const [pushError, setPushError] = useState<string | undefined>(undefined);

  const { visible, hidden } = listKingdoms(nodes, sessions, prefs);
  // Each Kingdom's icon and colour on this device: its own choices, else a look derived from its id.
  const looks: Record<string, KingdomLook> = Object.fromEntries(
    [...visible, ...hidden].map((k) => [k.id, lookFor(appearance, k.id)]),
  );
  const active = pickActive(visible, prefs.active);
  const kingdom = visible.find((k) => k.id === active);

  // Who leads each Quest: its Kingdom's chosen Class, a pick per Quest, or the art pack's leader (#20).
  const leaderOf = useCallback(
    (quest: string) => {
      if (!heroManifest) return undefined;
      const node = sessions.find((s) => s.id === quest)?.node;
      return leaderFor(heroManifest, quest, node ? appearance.looks?.[node]?.leader : undefined);
    },
    [heroManifest, sessions, appearance],
  );
  // Each Class's level: the XP of every Quest it led, by the same leader rule as everywhere else.
  const levels = useMemo(() => {
    if (!heroManifest) return {};
    const xp = classXp(questXp, (quest) => {
      const node = questXp.find((q) => q.session === quest)?.node;
      return leaderFor(heroManifest, quest, node ? appearance.looks?.[node]?.leader : undefined);
    });
    return Object.fromEntries(Object.keys(heroManifest.classes).map((id) => [id, levelFor(xp[id] ?? 0)]));
  }, [heroManifest, questXp, appearance]);
  const questHeroes = (quest: string): HeroManifest | null =>
    heroManifest && withLeader(heroManifest, leaderOf(quest) ?? heroManifest.leader);
  const leaderChoices = heroManifest
    ? [
        heroManifest.leader,
        ...Object.keys(heroManifest.classes)
          .filter((id) => id !== heroManifest.leader)
          .sort((a, b) => heroManifest.classes[a]!.name.localeCompare(heroManifest.classes[b]!.name)),
      ].map((id) => ({ value: id, label: heroManifest.classes[id]!.name }))
    : undefined;
  // Only the active Kingdom's sessions and usage render; others, hidden ones included, show nothing.
  const kingdomSessions = sessions.filter((s) => s.node === active);
  const kingdomUsage = usage.filter((row) => row.node === active);
  const kingdomFound = external.find((row) => row.node === active)?.sessions ?? EMPTY_FOUND;
  const kingdomProjects = projectLists.find((row) => row.node === active)?.projects ?? EMPTY_PROJECTS;
  const circle = useCircle(hub, active ?? undefined);
  const scouts = useScouts(hub, active ?? undefined);
  const patrols = usePatrols(hub, active ?? undefined);
  const wide = useWide();
  const errands = useErrands(hub, active ?? undefined);
  // The Deeds feed's project chip, per Kingdom and not stored, so it resets when you switch Kingdom.
  const [deedsProjects, setDeedsProjects] = useState<Record<string, string | undefined>>({});
  const deedsProject = active ? deedsProjects[active] : undefined;
  // Each Kingdom's feed chips as last seen unfiltered, kept beside its chosen project: the Castle comes and goes.
  const deedsChips = useRef(new Map<string, ReturnType<typeof newChipMemory>>());
  const deedsChipsOf = (node: string) => {
    let memory = deedsChips.current.get(node);
    if (!memory) {
      memory = newChipMemory();
      deedsChips.current.set(node, memory);
    }
    return memory;
  };
  const deeds = useDeeds(hub, active ?? undefined, deedsProject);
  const errandsPerQuest = useMemo(() => errandsBySession(errands.errands), [errands.errands]);
  const errandCounts = useErrandCounts(hub);
  // A script run asked for from the Deeds feed: the Watchtower opens that Patrol's runs and scrolls to it.
  const [patrolFocus, setPatrolFocus] = useState<{ node: string; patrol: string; run: string } | null>(null);
  // "Patrol this" on a Board: the draft the Watchtower opens New Patrol from.
  const [patrolSeed, setPatrolSeed] = useState<{ node: string; seed: PatrolSeed } | null>(null);
  const dropPatrolSeed = useCallback(() => setPatrolSeed(null), []);
  // Where you are now, so an answer that arrives after you've left can tell.
  const viewNow = useRef('');
  viewNow.current = `${active ?? ''}:${page}:${boardScout ?? ''}`;
  const openBoard = useBoard(hub, active ?? undefined, page === 'board' ? (boardScout ?? undefined) : undefined);
  const changeItems = useCallback(
    (ids: string[], state: BoardItemState, until?: number) =>
      active && boardScout ? changeBoardItems(active, boardScout, ids, state, until) : Promise.resolve(),
    [active, boardScout],
  );
  // A session from another Kingdom (after a switch, or one just hidden) is never shown, nor any on the Airship.
  const shown =
    page === 'airship' || (selected !== null && sessions.some((s) => s.id === selected && s.node !== active))
      ? null
      : selected;

  // The second pane shows only beside an open Quest, and only a Quest this device can see (never a hidden Kingdom's).
  const visibleIds = new Set(visible.map((k) => k.id));
  const splitShown =
    shown && split && split !== shown && sessions.some((s) => s.id === split && visibleIds.has(s.node)) ? split : null;
  function setSplit(session: string | null) {
    setSplitState(session);
    saveSplit(session && shown ? { primary: shown, second: session } : null);
  }
  // Keep the saved pair current as the main pane changes, so a reload reopens what was on screen.
  useEffect(() => {
    if (split && shown && split !== shown) saveSplit({ primary: shown, second: split });
  }, [split, shown]);
  // After a load with no view in the address, once the Quests are known, reopen a saved split's main Quest (if both
  // still exist and show here).
  const splitRestored = useRef(false);
  useEffect(() => {
    if (splitRestored.current || sessions.length === 0) return;
    splitRestored.current = true;
    const saved = loadSplit();
    if (!saved) return;
    const primary = sessions.find((s) => s.id === saved.primary);
    const second = sessions.find((s) => s.id === saved.second);
    // A Quest closed for good while nothing was watching ends the pair, even when a link opened the other one.
    if (primary?.status === 'closed' || second?.status === 'closed') {
      setSplitState(null);
      saveSplit(null);
      return;
    }
    // The address wins: a page loaded on a Board, a Castle, New Quest or the Airship stays there, the pair kept.
    if (selected !== null || startRoute) return;
    if (!primary || !second || !visibleIds.has(primary.node) || !visibleIds.has(second.node)) return;
    setPrefs((prev) => ({ ...prev, active: primary.node }));
    setPage('castle');
    setSelected(primary.id);
  }, [sessions, selected, visibleIds, startRoute]);

  const waitingByKingdom: Record<string, number> = {};
  for (const node of Object.values(waiting)) waitingByKingdom[node] = (waitingByKingdom[node] ?? 0) + 1;
  const waitingShown = visible.reduce((total, k) => total + (waitingByKingdom[k.id] ?? 0), 0);
  const waitingIds = new Set(Object.keys(waiting));

  useEffect(() => {
    document.title = waitingShown > 0 ? `(${waitingShown}) ${title}` : title;
  }, [waitingShown, title]);

  // Opening a session, in either pane, clears its waiting mark, and its unseen one on every device.
  useEffect(() => {
    const open = [shown, splitShown && splitPaneVisible() ? splitShown : null].filter(
      (id): id is string => id !== null,
    );
    const viewed = open.filter((id) => id in unseenNow.current);
    if (viewed.length > 0) {
      for (const id of viewed) markSeen(id);
      setUnseen((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => !viewed.includes(id))));
    }
    if (open.length > 0)
      setWaiting((prev) =>
        open.some((id) => id in prev)
          ? Object.fromEntries(Object.entries(prev).filter(([id]) => !open.includes(id)))
          : prev,
      );
  }, [shown, splitShown]);

  // Another tab changed this device's Kingdom settings: take them, so open tabs never disagree.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === 'crystal-bridge.kingdoms') setPrefs(loadPrefs());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Shows a session a notification pointed at: switch to its Kingdom, unless this device hides it.
  const openSession = useCallback((node: string, session: string) => {
    if (loadPrefs().hidden.includes(node)) return;
    setPrefs((prev) => {
      const next = { ...prev, active: node };
      savePrefs(next);
      return next;
    });
    setPage('castle');
    setSelected(session);
  }, []);

  // The attention listener outlives renders, so it reads current state through a ref.
  const current = useRef({ shown, splitShown });
  current.current = { shown, splitShown };

  useEffect(
    () =>
      hub.onAttention((attention) => {
        // Privacy settings are read fresh from storage, never from what this tab loaded earlier: a Kingdom made
        // Discreet or hidden in another tab must be honoured even if this tab missed the change.
        const p = loadPrefs();
        const { shown: open, splitShown: openBeside } = current.current;
        if (p.hidden.includes(attention.node)) return; // A hidden Kingdom never notifies.
        const looking =
          isLooking(open, attention.session) || (splitPaneVisible() && isLooking(openBeside, attention.session));
        // A Cast ending says nothing about its Quest's own turn, or whether the Quest is waiting on the user.
        const { reason } = attention;
        if (reason === 'done' || reason === 'failed') {
          setOutcomes((prev) => ({ ...prev, [attention.session]: { reason, at: Date.now() } }));
          if (looking) markSeen(attention.session);
          else
            setUnseen((prev) => ({ ...prev, [attention.session]: { node: attention.node, reason, at: Date.now() } }));
        }
        if (reason !== 'cast-done' && reason !== 'cast-failed') {
          setWaiting((prev) => {
            const next = { ...prev };
            if (reason === 'needs-you' && !looking) next[attention.session] = attention.node;
            else delete next[attention.session];
            return next;
          });
        }
        if (looking || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
        const shownText = notificationFor(
          { ...attention, label: questLabel(attention) },
          p.names[attention.node] || attention.node,
          notifyLevel(p, attention.node),
          words === CLASSIC,
        );
        if (!shownText) return;
        // Alerts again when it replaces an unread notice for the same Quest, instead of swapping it silently.
        const notification = new Notification(shownText.title, {
          body: shownText.body,
          tag: attention.session,
          renotify: true,
        } as NotificationOptions);
        notification.onclick = () => {
          window.focus();
          openSession(attention.node, attention.session);
          notification.close();
        };
      }),
    [hub, openSession],
  );

  // A push notification's click opens the app at `?node=&session=`, or messages a window that's already open.
  useEffect(() => {
    const target = openTarget(window.location.search);
    if (!target) return;
    window.history.replaceState(null, '', window.location.pathname);
    openSession(target.node, target.session);
  }, [openSession]);
  useEffect(() => {
    if (!pushSupported()) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { kind?: unknown; node?: unknown; session?: unknown } | null;
      if (data?.kind === 'open' && typeof data.node === 'string' && typeof data.session === 'string')
        openSession(data.node, data.session);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [openSession]);

  // While this device is subscribed, the hub words its pushes from these prefs: resend them whenever they change.
  const pushPrefs = JSON.stringify(prefsForPush(prefs));
  useEffect(() => {
    if (!pushSupported()) return;
    let cancelled = false;
    void navigator.serviceWorker.ready
      .then((registration) => syncPush(registration, JSON.parse(pushPrefs) as KingdomPrefs))
      .then((on) => {
        if (!cancelled) setPush((prev) => (prev === 'busy' || prev === 'blocked' ? prev : on ? 'on' : 'off'));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pushPrefs]);

  async function togglePush(on: boolean) {
    setPush('busy');
    setPushError(undefined);
    try {
      if (on && Notification.permission === 'default') setCanNotify(await Notification.requestPermission());
      const registration = await navigator.serviceWorker.ready;
      if (on) await enablePush(registration, loadPrefs());
      else await disablePush(registration);
      setPush(on ? 'on' : 'off');
    } catch (error) {
      const permission = Notification.permission;
      setCanNotify(permission);
      setPush(permission === 'denied' ? 'blocked' : on ? 'off' : 'on');
      setPushError(error instanceof Error ? error.message : String(error));
    }
  }

  // Search the active Kingdom only, a moment after typing stops.
  const searching = query.trim().length >= 2 && active !== null;
  useEffect(() => {
    if (!searching || !active) return;
    const timer = setTimeout(() => {
      void getJson<SearchHit[]>(
        `/api/search?node=${encodeURIComponent(active)}&q=${encodeURIComponent(query.trim())}`,
        [],
      ).then((found) => setHits(found.map((hit) => ({ ...hit, label: questLabel(hit) }))));
    }, 250);
    return () => clearTimeout(timer);
  }, [searching, active, query]);

  function updatePrefs(change: (prev: KingdomPrefs) => KingdomPrefs) {
    setPrefs((prev) => {
      const next = change(prev);
      savePrefs(next);
      return next;
    });
  }

  // The Quest each Kingdom last showed, so switching Kingdoms and back returns to it rather than to the Castle.
  const lastQuest = useRef<Record<string, string | null>>({});
  function selectKingdom(id: string) {
    if (active) lastQuest.current[active] = shown;
    updatePrefs((prev) => ({ ...prev, active: id }));
    setPage('castle');
    const back = lastQuest.current[id];
    setSelected(back && sessions.some((s) => s.id === back && s.node === id) ? back : null);
  }

  /** Shows a Quest of the active Kingdom. */
  function openQuest(id: string) {
    setPage('castle');
    setSelected(id);
  }

  /** Gives a Board a tab in the strip on this device, or takes it away; the Castle lists it either way. */
  function pinBoard(node: string, scout: string, pin: boolean) {
    updatePrefs((prev) => {
      const off = (prev.unpinned?.[node] ?? []).filter((id) => id !== scout);
      return { ...prev, unpinned: { ...prev.unpinned, [node]: pin ? off : [...off, scout] } };
    });
  }

  /** Shows a Scout's Board on its Kingdom, leaving any open Quest, which would otherwise stay in front of it. */
  function showBoard(node: string, scout: string) {
    if (node !== active) {
      if (loadPrefs().hidden.includes(node)) return;
      setPrefs((prev) => {
        const next = { ...prev, active: node };
        savePrefs(next);
        return next;
      });
    }
    setSelected(null);
    setBoardScout(scout);
    setPage('board');
  }

  /** Shows a Kingdom's Library, at a Tome or folder or its top, leaving any open Quest. */
  function showLibrary(node: string, path?: string) {
    if (node !== active) {
      if (loadPrefs().hidden.includes(node)) return;
      updatePrefs((prev) => ({ ...prev, active: node }));
    }
    setSelected(null);
    setLibraryAt({ node, path });
    setPage('library');
  }

  /** Names a Quest by hand (#287): shown here at once, and on every device from the hub's next list. */
  async function renameQuest(id: string, label: string) {
    const before = sessions.find((quest) => quest.id === id)?.label;
    // Any poll that answers while the rename is on its way read the list before the hub saved it.
    renaming.current.set(id, label);
    setSessions((prev) => renamed(prev, id, label));
    try {
      const response = await fetch(`/api/sessions/${id}/label`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ label }),
      });
      if (!response.ok) throw await refusal(response);
    } catch (error) {
      // Back to the old name, which a hub that can't be reached wouldn't send again until it can.
      if (before !== undefined) setSessions((prev) => renamed(prev, id, before, label));
      const reason = error instanceof TypeError ? UNREACHABLE : error instanceof Error ? error.message : String(error);
      setErrors((prev) => [
        ...prev,
        { id: Date.now() + Math.random(), message: `Couldn't rename the ${w('quest')}: ${reason}` },
      ]);
    } finally {
      // A newer rename of the same Quest still holds its name. Every poll out now may have read the list before the
      // hub answered, so only a refresh from here on is shown.
      if (renaming.current.get(id) === label) renaming.current.delete(id);
      refreshShown.current = ++refreshRuns.current;
    }
    await refresh();
  }

  /** Takes a Quest's tab away on this device until it has new activity; the Castle shows instead if it was open. */
  function putAwayQuest(id: string) {
    const session = sessions.find((s) => s.id === id);
    if (!session || !active) return;
    const next = withPutAway(putAway, active, id, session.lastActivity ?? session.createdAt);
    setPutAway(next);
    savePutAway(next);
    if (id === shown) setSelected(null);
  }

  const status = useSyncExternalStore(hub.onChange, () => hub.status);
  const queuedSends = useSyncExternalStore(hub.onChange, () => hub.queued);
  // The link starts out connecting on every load; only a link that dropped is worth a banner.
  const everOpen = useRef(false);
  if (status === 'open') everOpen.current = true;
  const envelopes = useSyncExternalStore(hub.onChange, () => (shown ? hub.events(shown) : EMPTY));
  // Its own snapshot: the replay's end changes no events, but must still swap the loading screen for the chat.
  const progress = useSyncExternalStore(hub.onChange, () => (shown ? hub.progress(shown) : undefined));
  const splitEnvelopes = useSyncExternalStore(hub.onChange, () => (splitShown ? hub.events(splitShown) : EMPTY));
  const splitProgress = useSyncExternalStore(hub.onChange, () => (splitShown ? hub.progress(splitShown) : undefined));

  // Split View ends when one of its Quests closes for good, wherever that was done; the other takes the full view. The
  // event is the fast path, the poll covers a Quest whose events haven't arrived. A finished turn or an idle stop can
  // carry on, so those stay. Only a main Quest seen open in the split counts: a closed one opened there to read stays.
  const closedFor = (id: string, events: Envelope[]) =>
    sessions.some((s) => s.id === id && s.status === 'closed') || events.some((e) => e.type === 'session.closed');
  const mainClosed = shown !== null && closedFor(shown, envelopes);
  const secondClosed = splitShown !== null && closedFor(splitShown, splitEnvelopes);
  const openMain = useRef<string | null>(null);
  useEffect(() => {
    if (!splitShown) return;
    if (secondClosed) {
      setSplit(null);
    } else if (mainClosed && openMain.current === shown) {
      // The survivor can be on another Kingdom, so this moves there too, and the pair goes first: it stays gone.
      const node = sessions.find((s) => s.id === splitShown)?.node;
      setSplit(null);
      if (node) openSession(node, splitShown);
    }
    openMain.current = mainClosed ? null : shown;
  }, [shown, splitShown, mainClosed, secondClosed]);

  // In a split, one Inventory and one side panel serve both panes: they follow the pane last clicked or typed in.
  const [focusedPane, setFocusedPane] = useState<string | null>(null);
  const focused = splitShown && focusedPane === splitShown ? splitShown : shown;
  const focusedEvents = useDeferredValue(focused === splitShown && splitShown ? splitEnvelopes : envelopes);
  const focusedInfo = useMemo(() => sessionInfo(focusedEvents), [focusedEvents]);
  const focusedActivity = useMemo(() => currentActivity(focusedEvents), [focusedEvents]);
  const focusedInventory = useMemo(() => buildInventory(focusedEvents), [focusedEvents]);
  const [detailsOpen] = usePanel('details');
  const [inventoryOpen] = usePanel('inventory');
  // An Inventory pick for the focused pane's follow-up box; `seq` makes picking the same entry twice count.
  const [insertion, setInsertion] = useState<{ session: string; text: string; seq: number } | null>(null);
  function pick(text: string) {
    if (focused) setInsertion((prev) => ({ session: focused, text, seq: (prev?.seq ?? 0) + 1 }));
  }
  // The same pane's Belt: its Kingdom's, and a slot set to send at once goes to its Quest.
  const focusedNode = sessions.find((s) => s.id === focused)?.node ?? '';
  const focusedClosed = focusedEvents.some((event) => event.type === 'session.closed');
  function sendToFocused(text: string) {
    if (focused) hub.send({ type: 'session.send', session: focused, text });
  }
  // The side panel's Errands come from the Quest's own Kingdom: the Castle's list, or, for a split pane on another
  // Kingdom, that Kingdom's.
  const otherErrands = useErrands(hub, focusedNode && focusedNode !== active ? focusedNode : undefined);
  const focusedErrands = focusedNode === active ? errands : otherErrands;
  function changeErrandState(node: string, id: string, state: ErrandState) {
    setErrandState(node, id, state).catch((error: unknown) =>
      setErrors((errs) => [
        ...errs,
        {
          id: Date.now() + Math.random(),
          message: `Couldn't change the ${w('errand')}: ${error instanceof Error ? error.message : String(error)}`,
        },
      ]),
    );
  }
  /** The side panel's Errands block for the Quest it follows, once its Kingdom's list is in. */
  function questErrands(id: string): ReactNode {
    if (id !== focused || !focusedNode || !focusedErrands.loaded) return undefined;
    return (
      <QuestErrands
        session={id}
        errands={focusedErrands.errands}
        onState={(errand, state) => changeErrandState(focusedNode, errand, state)}
      />
    );
  }

  // The read-only file viewer: one file at a time, of a Quest on screen; its Kingdom reads it through the hub.
  const [fileView, setFileView] = useState<FileViewState | null>(null);
  /** The file last asked for, so an answer that comes after it was closed or replaced doesn't move the page. */
  const fileAsked = useRef<FileViewState | null>(null);
  /** A Quest's Library as of the last draw, for the openers, which outlive it. */
  const questLibrary = useRef<(session: string) => ReturnType<typeof scrollLibrary>>(() => undefined);
  // One stable opener per Quest: it's context for every message, and a new function each render would redraw them all.
  const openers = useRef(new Map<string, (path: string) => void>());
  const openFileFor = useCallback(
    (session: string) => {
      let opener = openers.current.get(session);
      if (!opener) {
        opener = (path: string) => {
          setFocusedPane(session);
          const library = questLibrary.current(session);
          const inLibrary = library && libraryPathIn(library.dir, path);
          if (library && inLibrary?.sure) {
            library.onOpen(inLibrary.path);
            return;
          }
          const asked: FileViewState = { session, requested: path };
          fileAsked.current = asked;
          setFileView(asked);
          void hub.readFile(session, path).then(async (reply) => {
            // Not the Quest's file: a reply may have named a Tome by its path in the Library.
            if (!reply.ok && library && inLibrary) {
              const found = await readTome(library.node, inLibrary.path).then(
                () => true,
                () => false,
              );
              if (fileAsked.current !== asked) return;
              if (found) {
                library.onOpen(inLibrary.path);
                return;
              }
            }
            setFileView((current) => (current === asked ? { ...asked, reply } : current));
          });
        };
        openers.current.set(session, opener);
      }
      return opener;
    },
    [hub],
  );
  const closeFile = useCallback(() => {
    fileAsked.current = null;
    setFileView(null);
  }, []);
  /** A Quest's Library, for its Scrolls: open one that lies in the Library as a Tome there. */
  const scrollLibrary = (session: string) => {
    const quest = sessions.find((one) => one.id === session);
    const dir = quest && libraries[quest.node];
    if (!quest || dir === undefined) return undefined;
    return {
      node: quest.node,
      dir,
      cwd: quest.cwd,
      onOpen: (path: string) => {
        closeFile();
        showLibrary(quest.node, path);
      },
    };
  };
  questLibrary.current = scrollLibrary;
  const viewing = fileView && (fileView.session === shown || fileView.session === splitShown) ? fileView : null;
  const fileViewer = viewing ? (
    <FileViewer
      key={`${viewing.session}:${viewing.requested}`}
      file={viewing}
      onClose={closeFile}
      onOpen={openFileFor(viewing.session)}
      library={scrollLibrary(viewing.session)}
    />
  ) : null;

  useEffect(() => {
    void tryJson<{ canLogIn?: boolean }>('/api/me').then((me) => setCanLogOut(me?.canLogIn === true));
  }, []);

  const refresh = useCallback(async () => {
    const run = ++refreshRuns.current;
    // A hub that's down or restarting fails these; the page keeps its last picture instead of going blank.
    const [s, n, u, x, h, p, e, l, a, t, b, g, f] = await Promise.all([
      tryJson<SessionSummary[]>('/api/sessions'),
      tryJson<string[]>('/api/nodes'),
      tryJson<NodeUsageRow[]>('/api/usage'),
      tryJson<{ node: string; sessions: ExternalSession[] }[]>('/api/external'),
      tryJson<{ release?: string }>('/api/health'),
      tryJson<{ node: string; projects: Project[] }[]>('/api/projects'),
      tryJson<EngineRow[]>('/api/engines'),
      tryJson<{ latest?: string }>('/api/cli-latest'),
      tryJson<{ session: string; node: string }[]>('/api/waiting'),
      tryJson<string[]>('/api/nodes/enrolled'),
      tryJson<{ name?: string | null }>('/api/hub'),
      tryJson<HubStatus>('/api/hub/status'),
      tryJson<({ session: string } & UnseenQuest)[]>('/api/unseen'),
    ]);
    // One slow endpoint can hold a poll back past a newer refresh (one after a rename, say): its older picture would
    // undo what that one showed.
    if (run < refreshShown.current) return;
    refreshShown.current = run;
    // Each Quest under its name in this theme (`questLabel`), so every view shows the same one.
    keep(
      setSessions,
      s?.map((quest) => ({ ...quest, label: renaming.current.get(quest.id) ?? questLabel(quest) })),
    );
    keep(setNodes, n);
    if (t) setEnrolled(t);
    if (b) setHubName(b.name ?? null);
    if (g) setHubStatus(g);
    keep(setUsage, u);
    keep(setExternal, x);
    if (h) setServedRelease(h.release);
    keep(setProjectLists, p);
    keep(setEngineLists, e);
    if (e) {
      setLibraries((prev) => {
        const next = { ...prev };
        for (const row of e) {
          if (row.library) next[row.node] = row.library.dir;
          else delete next[row.node];
        }
        const same =
          Object.keys(next).length === Object.keys(prev).length &&
          Object.entries(next).every(([node, dir]) => prev[node] === dir);
        return same ? prev : next;
      });
    }
    if (l) setLatestCli(l.latest);
    // The hub's word, so a reload or a new device knows too. Not for a Quest in view, or on a hidden Kingdom.
    if (a) {
      const hidden = loadPrefs().hidden;
      const { shown: open, splitShown: beside } = current.current;
      setWaiting(
        Object.fromEntries(
          a
            .filter(
              ({ session, node }) =>
                !hidden.includes(node) &&
                !isLooking(open, session) &&
                !(splitPaneVisible() && isLooking(beside, session)),
            )
            .map(({ session, node }) => [session, node]),
        ),
      );
    }
    // Finished out of view, by the hub's word. One in view now counts as seen.
    if (f) {
      const hidden = loadPrefs().hidden;
      const { shown: open, splitShown: beside } = current.current;
      const next: Record<string, UnseenQuest> = {};
      for (const { session, node, reason, at } of f) {
        if (hidden.includes(node)) continue;
        if (isLooking(open, session) || (splitPaneVisible() && isLooking(beside, session))) markSeen(session);
        else next[session] = { node, reason, at };
      }
      setUnseen(next);
    }
  }, []);

  /** Check for updates: the hub asks GitHub now and says how it went; a refusal says why, like any change. */
  const checkUpdates = async (): Promise<CheckOutcome | undefined> => {
    setHubError(undefined);
    let outcome: CheckOutcome | undefined;
    try {
      const response = await fetch('/api/hub/check', { method: 'POST' });
      if (response.ok) outcome = ((await response.json()) as { outcome?: CheckOutcome }).outcome;
      else setHubError((await refusal(response)).message);
    } catch {
      setHubError(UNREACHABLE);
    }
    await refresh();
    return outcome;
  };

  /** A change asked of the hub from the Ship's Log; a refusal says why there. */
  const changeHub = async (method: string, url: string, body?: unknown): Promise<void> => {
    setHubError(undefined);
    try {
      const response = await fetch(url, {
        method,
        ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) setHubError((await refusal(response)).message);
    } catch {
      setHubError(UNREACHABLE);
    }
    await refresh();
  };

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  // The home pages' totals and log change slowly; the boundaries are this device's own midnight and Monday.
  const refreshHome = useCallback(async () => {
    const now = Date.now();
    const [today, week, log, xp] = await Promise.all([
      tryJson<TurnStats[]>(`/api/stats?since=${startOfDay(now)}`),
      tryJson<TurnStats[]>(`/api/stats?since=${startOfWeek(now)}`),
      tryJson<ActivityItem[]>('/api/activity?limit=30'),
      showHeroes ? tryJson<QuestXp[]>('/api/xp') : Promise.resolve(undefined),
    ]);
    keep(setStatsToday, today);
    keep(setStatsWeek, week);
    keep(
      setActivity,
      log?.map((item) => ({ ...item, label: questLabel(item) })),
    );
    keep(setQuestXp, xp);
  }, []);
  useEffect(() => {
    void refreshHome();
    const timer = setInterval(() => void refreshHome(), HOME_REFRESH_MS);
    return () => clearInterval(timer);
  }, [refreshHome]);

  // Starts waiting for `session.started`, by session. Kept after a failure: errors name no Quest, so one may be about
  // something else, and the start can still land.
  const awaited = useRef(new Map<string, AwaitedStart>());
  // The Kingdoms whose New Quest form is waiting on a start.
  const [startingOn, setStartingOn] = useState<string[]>([]);

  useEffect(
    () =>
      hub.onError((message, notSent) => {
        setErrors((prev) => [...prev, { id: Date.now() + Math.random(), message }]);
        if (notSent) return;
        for (const start of awaited.current.values()) clearTimeout(start.timer);
        setStartingOn([]);
      }),
    [hub],
  );

  const started = useRef<(session: string, start: AwaitedStart) => void>(() => {});
  started.current = (session, { node, prompt, timer }) => {
    clearTimeout(timer);
    awaited.current.delete(session);
    setStartingOn((nodes) => nodes.filter((id) => id !== node));
    // A brief edited since a failure is a new one, and stays.
    if (loadDraft(`new:${node}`).trim() === prompt) {
      saveDraft(`new:${node}`, '');
      saveDraft(`new-cwd:${node}`, '');
      if (page === 'new' && shown === null && active === node) openQuest(session);
    }
    void refresh();
  };
  useEffect(
    () =>
      hub.onChange(() => {
        for (const [session, start] of [...awaited.current]) {
          if (hub.events(session).some((event) => event.type === 'session.started')) started.current(session, start);
        }
      }),
    [hub],
  );

  // The hub's appearance replaces the local copy once it answers; a change on another device arrives live.
  useEffect(() => {
    let cancelled = false;
    void fetchAppearance().then((fresh) => {
      if (fresh && !cancelled) {
        setAppearance(fresh);
        cacheAppearance(fresh);
      }
    });
    const off = hub.onAppearance((fresh) => {
      setAppearance(fresh);
      cacheAppearance(fresh);
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [hub]);

  // Viewed on another tab or device: no longer unseen here.
  useEffect(
    () =>
      hub.onSeen((session) =>
        setUnseen((prev) => {
          if (!(session in prev)) return prev;
          const { [session]: _viewed, ...rest } = prev;
          return rest;
        }),
      ),
    [hub],
  );

  /** Applies an appearance change here at once and saves it for the user's other devices. */
  function changeAppearance(change: (prev: Appearance) => Appearance) {
    const next = change(appearance);
    setAppearance(next);
    saveAppearance(next).catch((error: unknown) =>
      setErrors((errs) => [
        ...errs,
        {
          id: Date.now() + Math.random(),
          message: `Couldn't save the ${w('kingdom')} look: ${error instanceof Error ? error.message : String(error)}`,
        },
      ]),
    );
  }

  const subscribeErrors = useCallback((listener: ErrorListener) => hub.onError(listener), [hub]);

  useEffect(() => {
    if (shown) hub.subscribe(shown);
  }, [hub, shown]);
  useEffect(() => {
    if (splitShown) hub.subscribe(splitShown);
  }, [hub, splitShown]);

  function start({
    node,
    cwd,
    prompt,
    mode,
    worktree,
    engine,
    effort,
    attachments,
  }: {
    node: string;
    cwd: string;
    prompt: string;
    mode: PermissionMode;
    worktree: boolean;
    engine?: Engine;
    effort?: Effort;
    attachments?: Attachment[];
  }) {
    const session = crypto.randomUUID();
    hub.subscribe(session);
    hub.send({
      type: 'session.start',
      node,
      session,
      cwd,
      prompt,
      mode,
      ...(worktree ? { worktree } : {}),
      ...(engine ? { engine } : {}),
      ...(effort ? { effort } : {}),
      ...(attachments?.length ? { attachments } : {}),
    });
    // Nothing is sure until the Kingdom reports `session.started`: a worktree can fail, or the Kingdom be gone.
    awaitStart(session, node, prompt);
  }

  function awaitStart(session: string, node: string, prompt: string) {
    for (const [id, earlier] of awaited.current) if (earlier.node === node) awaited.current.delete(id);
    const start: AwaitedStart = { node, prompt, timer: undefined };
    const watch = () => {
      start.timer = setTimeout(() => {
        // Still in the outbox: the Kingdom hasn't been asked yet.
        if (hub.queued > 0) return watch();
        setStartingOn((nodes) => nodes.filter((id) => id !== node));
        const name = loadPrefs().names[node] || node;
        setErrors((prev) => [
          ...prev,
          {
            id: Date.now() + Math.random(),
            message: `${name} didn't answer, so the ${w('quest')} may not have started.`,
          },
        ]);
      }, START_TIMEOUT_MS);
    };
    watch();
    awaited.current.set(session, start);
    setStartingOn((nodes) => [...nodes, node]);
  }

  /** Forks the shown session; the hub runs the fork on the source's node and in its folder. */
  function fork(prompt: string) {
    const source = sessions.find((s) => s.id === shown);
    if (!source) return;
    const session = crypto.randomUUID();
    // Carry the source's mode over; a mode this client can't pick (unlikely) falls back to the node's default.
    const mode = MODES.find((m) => m.value === sessionMode(envelopes))?.value;
    // And its effort, so the fork thinks as hard as the Quest it came from.
    const effort = Effort.safeParse(sessionInfo(envelopes).effort);
    hub.subscribe(session);
    hub.send({
      type: 'session.start',
      node: source.node,
      session,
      cwd: source.cwd,
      prompt,
      forkFrom: source.id,
      ...(mode ? { mode } : {}),
      ...(effort.success ? { effort: effort.data } : {}),
    });
    openQuest(session);
    setTimeout(() => void refresh(), 500);
  }

  function adopt(session: string, engine?: Engine) {
    if (!active) return;
    hub.subscribe(session);
    hub.send({ type: 'session.adopt', node: active, session, ...(engine ? { engine } : {}) });
    openQuest(session);
    setTimeout(() => void refresh(), 500);
  }

  /** One Quest's view: the main one, or either pane of a split. */
  function questView(id: string, events: Envelope[], loaded: ReplayProgress | undefined, primary: boolean) {
    const node = sessions.find((s) => s.id === id)?.node;
    return (
      <SessionView
        key={id}
        session={id}
        relayedBytes={sessions.find((s) => s.id === id)?.relayedBytes}
        envelopes={events}
        progress={loaded}
        onAnswer={(requestId, behavior, answers) =>
          hub.send({ type: 'permission.answer', session: id, requestId, behavior, ...(answers ? { answers } : {}) })
        }
        onKeys={(input) => hub.send({ type: 'session.keys', session: id, ...input })}
        onEffort={(effort) => hub.send({ type: 'session.effort', session: id, ...(effort ? { effort } : {}) })}
        onSend={(text, attachments) =>
          hub.send({ type: 'session.send', session: id, text, ...(attachments?.length ? { attachments } : {}) })
        }
        onInterrupt={() => hub.send({ type: 'session.interrupt', session: id })}
        onMode={(mode) => hub.send({ type: 'session.mode', session: id, mode })}
        kingdom={visible.find((k) => k.id === node)?.name ?? node ?? ''}
        party={heroManifest ? { manifest: questHeroes(id)!, leaderState: heroStates[id] ?? 'resting' } : undefined}
        onClose={({ removeWorktree, deeds }) =>
          hub.send({
            type: 'session.close',
            session: id,
            ...(removeWorktree ? { removeWorktree } : {}),
            ...(deeds ? { deeds: true } : {}),
          })
        }
        closeDeeds={closeDeedsOffer(node, [...visible, ...hidden], engineLists)}
        onFork={primary ? fork : undefined}
        onOpen={openQuest}
        onOpenBoard={node ? (scout) => showBoard(node, scout) : undefined}
        labelOf={(other) => sessions.find((s) => s.id === other)?.label}
        subscribeErrors={subscribeErrors}
        linkDown={status !== 'open'}
        compact={splitShown !== null}
        onSplit={
          primary && splitShown === null && !sessions.some((s) => s.id === id && s.status === 'closed')
            ? () => setPicking(true)
            : undefined
        }
        onExitSplit={primary && splitShown !== null ? () => setSplit(null) : undefined}
        insertion={insertion?.session === id ? insertion : undefined}
        belt={node ? beltFor(appearance, node) : undefined}
        onBeltChange={node ? (belt) => changeAppearance((prev) => withBelt(prev, node, belt)) : undefined}
        plan={usage.find((u) => u.node === node)?.windows}
        planAt={usage.find((u) => u.node === node)?.ts}
        onOpenFile={openFileFor(id)}
        fileViewer={primary && splitShown === null ? fileViewer : undefined}
        errands={questErrands(id)}
      />
    );
  }

  /**
   * A pane of a split: which Kingdom and Quest it shows, a highlight when the shared panels follow it, and for the
   * second pane, the way back to one Quest. Clicking or typing anywhere in it focuses it.
   */
  function pane(id: string, body: ReactNode, onExitSplit?: () => void) {
    const session = sessions.find((s) => s.id === id);
    const node = session?.node ?? '';
    const look = looks[node];
    const label = session?.label || id;
    const isFocused = focused === id;
    return (
      <section
        aria-label={`${w('quest')}: ${label}`}
        data-focused={isFocused}
        onPointerDownCapture={() => setFocusedPane(id)}
        onFocusCapture={() => setFocusedPane(id)}
        style={look ? ({ '--k': look.colour } as CSSProperties) : undefined}
        className={`cb-pane min-w-0 flex-1 flex-col ${onExitSplit ? 'hidden border-l border-neutral-300 lg:flex dark:border-neutral-700' : 'flex'}`}
      >
        <div className="hidden items-center gap-2 border-b border-neutral-300 bg-neutral-100 px-3 py-1 text-sm lg:flex dark:border-neutral-700 dark:bg-neutral-900">
          {look && <KingdomIcon icon={look.icon} colour={look.colour} size={16} />}
          <span className="text-neutral-500">{visible.find((k) => k.id === node)?.name ?? node}</span>
          <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
          {onExitSplit && (
            <button
              type="button"
              onClick={onExitSplit}
              title={hint('exitSplit')}
              className="flex items-center gap-1 rounded border border-neutral-300 px-2 py-0.5 text-xs text-neutral-600 hover:bg-neutral-200 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              <span aria-hidden>⇤</span>
              {w('exitSplit')}
            </button>
          )}
        </div>
        <div className="min-h-0 flex-1">{body}</div>
      </section>
    );
  }

  const tabs = active
    ? applyOrder(
        questTabs(kingdomSessions, { now: Date.now(), shown, waiting: waitingIds, putAway: putAway[active] ?? {} }),
        prefs.questOrder?.[active],
      )
    : [];
  const view = page === 'airship' ? 'airship' : shown ? 'quest' : page;
  // One visit's worth: kept, it would open those runs again on Back, and over a Board's draft.
  useEffect(() => {
    if (view !== 'watchtower') setPatrolFocus(null);
  }, [view]);
  const libraryPath = libraryAt?.node === active ? libraryAt.path : undefined;
  const pinnedBoards = active ? boardTabs(scouts, prefs.unpinned?.[active] ?? [], prefs.boardOrder?.[active]) : [];

  // One listener; the keys call the same navigation as the tabs, so Back returns from each move.
  const [keysOpen, setKeysOpen] = useState(false);
  const closeKeys = useCallback(() => setKeysOpen(false), []);
  function moveQuest(by: 1 | -1) {
    // In a split the keys move the pane last clicked, among its own Kingdom's tabs, and never onto the other pane.
    const second = splitShown !== null && focused === splitShown ? splitShown : null;
    const node = second ? sessions.find((s) => s.id === second)?.node : active;
    if (!node) return;
    const held = second ? shown : splitShown;
    const ids = (
      node === active
        ? tabs
        : applyOrder(
            questTabs(
              sessions.filter((s) => s.node === node),
              { now: Date.now(), shown: second, waiting: waitingIds, putAway: putAway[node] ?? {} },
            ),
            prefs.questOrder?.[node],
          )
    )
      .map((tab) => tab.id)
      .filter((id) => id !== held);
    const next = step(ids, second ?? shown, by);
    if (!next || next === (second ?? shown)) return;
    if (second) {
      hub.subscribe(next);
      setSplit(next);
      setFocusedPane(next);
    } else {
      openQuest(next);
    }
  }
  function moveKingdom(by: 1 | -1) {
    const next = step(
      visible.map((k) => k.id),
      active,
      by,
    );
    if (next) selectKingdom(next);
  }
  const runHotkey = useRef<(key: Hotkey) => void>(() => {});
  runHotkey.current = (key) => {
    if (key.action === 'next-quest') moveQuest(1);
    else if (key.action === 'prev-quest') moveQuest(-1);
    else if (key.action === 'next-kingdom') moveKingdom(1);
    else if (key.action === 'prev-kingdom') moveKingdom(-1);
    else if (key.action === 'keys') setKeysOpen(true);
    else if (key.action === 'home') setPage('airship');
    else if (key.action === 'new-quest') {
      if (!active) return;
      setPage('new');
      setSelected(null);
    } else if (key.action === 'kingdom') {
      const target = visible[key.index ?? 0];
      if (target) selectKingdom(target.id);
    } else {
      const next = needsYouNext(waiting, sessions, visibleIds);
      if (next) openSession(next.node, next.session);
    }
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = hotkeyFor(event);
      if (!key || pickerOpen() || typingOption(event.target)) return;
      event.preventDefault();
      runHotkey.current(key);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // The address follows the view, so a reload comes back here, and each new view is a history entry, so Back (a
  // phone's back gesture too) returns to the one before; the hashchange listener below follows it. The first write
  // after loading replaces, so settling on a view at startup doesn't add a step.
  const addressSet = useRef(false);
  useEffect(() => {
    let route: Route | null = null;
    if (view === 'airship') route = { page: 'airship' };
    else if (active && view === 'quest' && shown) route = { page: 'quest', node: active, session: shown };
    else if (active && view === 'new') route = { page: 'new', node: active };
    else if (active && view === 'watchtower') route = { page: 'watchtower', node: active };
    else if (active && view === 'calendar') route = { page: 'calendar', node: active };
    else if (active && view === 'castle') route = { page: 'castle', node: active };
    else if (active && view === 'board' && boardScout) route = { page: 'board', node: active, scout: boardScout };
    else if (active && view === 'library')
      route = libraryPath ? { page: 'library', node: active, path: libraryPath } : { page: 'library', node: active };
    if (!route) return;
    const hash = formatRoute(route);
    if (window.location.hash !== hash) {
      const url = `${window.location.pathname}${window.location.search}${hash}`;
      if (addressSet.current) window.history.pushState(null, '', url);
      else window.history.replaceState(null, '', url);
    }
    addressSet.current = true;
  }, [view, active, shown, boardScout, libraryPath]);
  // And the view follows the address when something else changes it (a link, an edited address), as on a reload.
  const followRoute = useRef<(route: Route) => void>(() => {});
  followRoute.current = (route) => {
    if (route.page === 'airship') {
      setPage('airship');
      return;
    }
    if (prefs.hidden.includes(route.node)) return;
    updatePrefs((prev) => ({ ...prev, active: route.node }));
    setPage(route.page === 'quest' ? 'castle' : route.page);
    if (route.page === 'board') setBoardScout(route.scout);
    if (route.page === 'library') setLibraryAt({ node: route.node, path: route.path });
    setSelected(route.page === 'quest' ? route.session : null);
  };
  useEffect(() => {
    const onHash = () => {
      const route = parseRoute(window.location.hash);
      if (route) followRoute.current(route);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const now = Date.now();
  const heroStates: Record<string, HeroState> = {};
  // Every Quest's, not just this Kingdom's: a split can show another Kingdom's Quest.
  for (const session of sessions) {
    heroStates[session.id] = questState({
      status: session.status,
      waiting: waitingIds.has(session.id),
      lastActivity: session.lastActivity ?? session.createdAt,
      outcome: outcomes[session.id],
      now,
    });
  }

  return (
    <LeaderContext.Provider value={leaderOf}>
      <LevelContext.Provider value={levels}>
        <div className="flex h-dvh flex-col bg-white text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100">
          <header className="flex items-end gap-3 border-b border-neutral-300 bg-neutral-200 px-3 pt-2 sm:gap-6 sm:px-4 dark:border-neutral-700 dark:bg-neutral-800">
            <button
              type="button"
              onClick={() => setPage('airship')}
              title={`${hint('home')}${keyHint('home')}`}
              className="mb-1.5 flex shrink-0 items-center gap-2 rounded-md px-1 py-1 hover:bg-neutral-300 dark:hover:bg-neutral-700"
            >
              <img src="/favicon.svg" alt="" width={32} height={32} className="[image-rendering:pixelated]" />
              <span className="cb-display hidden text-3xl leading-none sm:inline">{title}</span>
              <span className="sr-only sm:hidden">{title}</span>
              {logAttention(hubStatus) > 0 && (
                <span
                  data-update-badge
                  title={`An update is out: see the ${w('shipsLog')}`}
                  className="rounded-full bg-amber-500 px-1.5 font-sans text-xs font-bold leading-4 text-white"
                >
                  {logAttention(hubStatus)}
                  <span className="sr-only">{`, an update waits in the ${w('shipsLog')}`}</span>
                </span>
              )}
            </button>
            <div className="min-w-0 flex-1 pt-2">
              <KingdomBar
                visible={visible}
                active={page === 'airship' ? null : active}
                onSelect={selectKingdom}
                waiting={waitingByKingdom}
                errands={errandCounts}
                looks={looks}
                tabStyle={tabStyle(appearance)}
                onMove={(id, index) =>
                  updatePrefs((prev) => ({
                    ...prev,
                    order: moveTo(
                      visible.map((k) => k.id),
                      id,
                      index,
                    ),
                  }))
                }
              />
            </div>
            <div className="mb-1.5">
              <ConfigMenu
                leaders={leaderChoices}
                onCreateJoinCode={createJoinCode}
                hubName={hubName ?? ''}
                onHubName={async (name) => {
                  await saveHubName(name);
                  setHubName(name.trim() || null);
                }}
                {...(canLogOut ? { onLogOut: logOut } : {})}
                visible={visible}
                hidden={hidden}
                onRename={(id, name) =>
                  updatePrefs((prev) => {
                    const names = { ...prev.names };
                    if (name.trim()) names[id] = name;
                    else delete names[id];
                    return { ...prev, names };
                  })
                }
                onToggleHidden={(id) =>
                  updatePrefs((prev) => ({
                    ...prev,
                    hidden: prev.hidden.includes(id) ? prev.hidden.filter((h) => h !== id) : [...prev.hidden, id],
                  }))
                }
                notify={prefs.notify ?? {}}
                onNotify={(id, level) => updatePrefs((prev) => ({ ...prev, notify: { ...prev.notify, [id]: level } }))}
                looks={looks}
                onLook={(id, change) => changeAppearance((prev) => withLook(prev, id, change))}
                tabStyle={tabStyle(appearance)}
                onTabStyle={(style) => changeAppearance((prev) => withTabStyle(prev, style))}
                promptColour={promptColourFor(appearance).id}
                onPromptColour={(id) => changeAppearance((prev) => withPromptColour(prev, id))}
                status={status}
                canNotify={canNotify}
                onEnableNotifications={() => void Notification.requestPermission().then(setCanNotify)}
                push={push}
                pushError={pushError}
                onPush={(on) => void togglePush(on)}
              />
            </div>
          </header>
          {(status === 'closed' || (status === 'connecting' && everOpen.current)) && (
            <div
              role="status"
              className="flex items-center gap-2 bg-amber-100 px-4 py-1.5 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200"
            >
              Lost the connection to the hub. Reconnecting… What you see may be out of date until it's back.
              {queuedSends > 0 && ` ${queuedLine(queuedSends)}`}
            </div>
          )}
          {isOutdated(BUILD_RELEASE, servedRelease) && (
            <div className="flex items-center gap-3 bg-blue-600 px-4 py-1.5 text-sm text-white">
              <span>Crystal Bridge was updated.</span>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded bg-white/20 px-2 font-medium hover:bg-white/30"
              >
                Reload
              </button>
            </div>
          )}
          {removed && <RemovedKingdom name={removed} onDismiss={() => setRemoved(null)} />}
          {view !== 'airship' && kingdom && (
            <QuestStrip
              castleName={kingdom.name}
              look={looks[kingdom.id]}
              quests={tabs}
              current={shown ?? (page === 'board' ? 'castle' : page)}
              waiting={waitingIds}
              heroes={heroManifest ? { manifest: heroManifest, states: heroStates } : undefined}
              onCastle={() => {
                setPage('castle');
                setSelected(null);
              }}
              // Kept while the Library shows: an offline Kingdom's hello isn't in this page's list after a reload.
              onLibrary={
                libraries[kingdom.id] !== undefined || view === 'library' ? () => showLibrary(kingdom.id) : undefined
              }
              // As with the Library, kept while it shows.
              onWatchtower={
                view === 'watchtower' || (patrols.loaded && (patrols.patrols.length > 0 || (patrols.editable && wide)))
                  ? () => {
                      setPatrolFocus(null);
                      setSelected(null);
                      setPage('watchtower');
                    }
                  : undefined
              }
              watchtowerAlert={patrolsAlert(patrols)}
              // Not offered on the phone; an open one keeps its tab on a turned tablet.
              onCalendar={
                wide || view === 'calendar'
                  ? () => {
                      setSelected(null);
                      setPage('calendar');
                    }
                  : undefined
              }
              onSelect={openQuest}
              onPutAway={putAwayQuest}
              onRename={(id, label) => void renameQuest(id, label)}
              boards={pinnedBoards}
              // An open Board without a pinned tab leaves the Castle's tab standing for it, as before pinning.
              currentBoard={
                view === 'board' && pinnedBoards.some((tab) => tab.id === boardScout)
                  ? (boardScout ?? undefined)
                  : undefined
              }
              onBoard={(scout) => showBoard(kingdom.id, scout)}
              onUnpin={(scout) => pinBoard(kingdom.id, scout, false)}
              onMoveBoard={(id, index) =>
                updatePrefs((prev) => ({
                  ...prev,
                  boardOrder: {
                    ...prev.boardOrder,
                    [kingdom.id]: moveTo(
                      pinnedBoards.map((tab) => tab.id),
                      id,
                      index,
                    ),
                  },
                }))
              }
              onMove={(id, index) =>
                updatePrefs((prev) => ({
                  ...prev,
                  questOrder: {
                    ...prev.questOrder,
                    [kingdom.id]: moveTo(
                      tabs.map((t) => t.id),
                      id,
                      index,
                    ),
                  },
                }))
              }
              onNew={() => {
                setPage('new');
                setSelected(null);
              }}
            />
          )}
          {errors.map((error) => (
            <div
              key={error.id}
              className="flex items-center gap-2 bg-red-100 px-4 py-2 text-sm text-red-800 dark:bg-red-950 dark:text-red-300"
            >
              <span className="flex-1">{error.message}</span>
              <button
                type="button"
                aria-label="Dismiss"
                onClick={() => setErrors((prev) => prev.filter((e) => e.id !== error.id))}
                className="px-2 font-bold"
              >
                ×
              </button>
            </div>
          ))}
          <main className="min-h-0 flex-1">
            {view === 'airship' ? (
              <Airship
                kingdoms={visible}
                sessions={sessions}
                waiting={waiting}
                unseen={unseen}
                usage={usage}
                notify={prefs.notify ?? {}}
                looks={looks}
                onKingdom={selectKingdom}
                onQuest={openSession}
                today={statsToday}
                activity={activity}
                heroes={heroManifest}
                heroStates={heroStates}
                levels={levels}
                hubStatus={hubStatus}
                hubError={hubError}
                fleet={visible.map(({ id, name, connected }) => {
                  const row = engineLists.find((engines) => engines.node === id);
                  return { id, name, connected, release: row?.release, selfUpdate: row?.selfUpdate };
                })}
                onKingdomUpdates={(mode) => {
                  void changeHub('PUT', '/api/hub/kingdom-updates', { mode });
                }}
                onApproveKingdomUpdate={() => {
                  void changeHub('POST', '/api/hub/kingdom-updates/approve');
                }}
                onInstallUpdate={(version) => {
                  void changeHub('POST', '/api/hub/update', { version });
                }}
                onReleaseChannel={(channel) => {
                  void changeHub('PUT', '/api/hub/channel', { channel });
                }}
                onCheckUpdates={checkUpdates}
                onNewQuest={(node) => {
                  selectKingdom(node);
                  setSelected(null);
                  setNewCwd(undefined);
                  setPage('new');
                }}
              />
            ) : !kingdom ? (
              <p className="p-6 text-sm text-neutral-500">
                {hidden.length > 0
                  ? `Every ${w('kingdom')} is hidden on this device. Show one from ${w('config')}.`
                  : `No ${w('kingdoms')} yet.`}
              </p>
            ) : view === 'quest' && shown ? (
              splitShown ? (
                <div className="flex h-full">
                  {inventoryOpen && (
                    // Shared by both panes, so only where three columns fit beside two chats.
                    <aside
                      aria-label={w('inventory')}
                      className="hidden w-60 shrink-0 overflow-y-auto border-r border-neutral-300 p-3 xl:block dark:border-neutral-700"
                    >
                      {/* Keyed by Kingdom: an open slot editor must not save to the next pane's Belt. */}
                      <Inventory
                        key={focusedNode}
                        inventory={focusedInventory}
                        onUse={pick}
                        onSend={focusedClosed ? undefined : sendToFocused}
                        belt={beltFor(appearance, focusedNode)}
                        onBeltChange={(belt) => changeAppearance((prev) => withBelt(prev, focusedNode, belt))}
                        manifest={heroManifest ?? undefined}
                      />
                    </aside>
                  )}
                  {pane(shown, questView(shown, envelopes, progress, true))}
                  {pane(splitShown, questView(splitShown, splitEnvelopes, splitProgress, false), () => setSplit(null))}
                  {fileViewer ? (
                    <aside aria-label={w('scroll')} className={FILE_ASIDE}>
                      {fileViewer}
                    </aside>
                  ) : (
                    detailsOpen &&
                    focused && (
                      <aside
                        aria-label="Session details"
                        className="hidden w-80 shrink-0 overflow-y-auto border-l border-neutral-300 p-3 lg:block dark:border-neutral-700"
                      >
                        <FileOpenContext.Provider value={openFileFor(focused)}>
                          <SessionPanel
                            info={focusedInfo}
                            plan={usage.find((u) => u.node === sessions.find((s) => s.id === focused)?.node)?.windows}
                            planAt={usage.find((u) => u.node === sessions.find((s) => s.id === focused)?.node)?.ts}
                            kingdom={(() => {
                              const node = sessions.find((s) => s.id === focused)?.node ?? '';
                              return visible.find((k) => k.id === node)?.name ?? node;
                            })()}
                            party={
                              heroManifest
                                ? { manifest: questHeroes(focused)!, leaderState: heroStates[focused] ?? 'resting' }
                                : undefined
                            }
                            relayedBytes={sessions.find((s) => s.id === focused)?.relayedBytes}
                            activity={focusedActivity}
                            errands={questErrands(focused)}
                            deeds={<QuestDeeds envelopes={focusedEvents} />}
                          />
                        </FileOpenContext.Provider>
                      </aside>
                    )
                  )}
                </div>
              ) : (
                questView(shown, envelopes, progress, true)
              )
            ) : view === 'board' && boardScout ? (
              <BoardPage
                key={`${kingdom.id}:${boardScout}`}
                kingdom={kingdom.name}
                node={kingdom.id}
                scout={scouts.find((scout) => scout.id === boardScout)}
                board={openBoard.board}
                missing={openBoard.missing}
                failed={openBoard.failed}
                now={now}
                onChange={changeItems}
                onRunNow={() => runScoutNow(kingdom.id, boardScout)}
                onAct={(action, ids) => actOnItems(kingdom.id, boardScout, action, ids)}
                onQuest={(ask) => startBoardQuest(kingdom.id, boardScout, ask)}
                onOpenQuest={(session) => {
                  openQuest(session);
                  // The Kingdom stored the Quest before answering, so the list has it now.
                  void refresh();
                }}
                onBack={() => setPage('castle')}
                pinned={pinnedBoards.some((tab) => tab.id === boardScout)}
                onPin={(pin) => pinBoard(kingdom.id, boardScout, pin)}
                onPatrolThis={
                  patrols.editable
                    ? async (action, item) => {
                        const from = viewNow.current;
                        const draft = await draftPatrol(kingdom.id, boardScout, action, item.id);
                        // A slow Kingdom answering after you've moved on doesn't pull you back.
                        if (viewNow.current !== from) return;
                        const boardName = scouts.find((scout) => scout.id === boardScout)?.manifest?.name;
                        setPatrolSeed({
                          node: kingdom.id,
                          seed: { ...draft, name: item.title, board: boardScout, ...(boardName ? { boardName } : {}) },
                        });
                        setPage('watchtower');
                      }
                    : undefined
                }
                patrols={{
                  ...boardPatrols(patrols, boardScout),
                  errandsBySession: errandsPerQuest,
                  onRun: (patrol) => runPatrolNow(kingdom.id, patrol),
                  onMark: (patrol, run, done) => markPatrolRun(kingdom.id, patrol, run, done),
                }}
              />
            ) : view === 'library' ? (
              <LibraryRoom
                key={kingdom.id}
                hub={hub}
                node={kingdom.id}
                kingdom={kingdom.name}
                online={kingdom.connected}
                dir={libraries[kingdom.id]}
                path={libraryPath}
                onPath={(path) => setLibraryAt({ node: kingdom.id, path })}
              />
            ) : view === 'watchtower' ? (
              <div className="h-full overflow-y-auto py-4">
                {/* Hidden rather than unmounted on a narrow screen, so a half-written form survives a turned tablet. */}
                <div className="hidden md:block">
                  <Watchtower
                    key={kingdom.id}
                    page
                    state={patrols}
                    now={now}
                    onRun={(patrol) => runPatrolNow(kingdom.id, patrol)}
                    onChange={(patrol, op) => changePatrol(kingdom.id, patrol, op)}
                    onSave={(patrol, manifest) => savePatrol(kingdom.id, patrol, manifest)}
                    onPreview={(schedule, signal) => previewPatrol(kingdom.id, schedule, signal)}
                    onOpenQuest={openQuest}
                    seed={patrolSeed?.node === kingdom.id ? patrolSeed.seed : undefined}
                    onSeedUsed={dropPatrolSeed}
                    projects={kingdomProjects}
                    engines={engineLists.find((row) => row.node === kingdom.id)?.engines}
                    focus={patrolFocus?.node === kingdom.id ? patrolFocus : undefined}
                  />
                </div>
                {/* The phone shows Patrols read-only: its actions need their own design there. */}
                <div className="md:hidden">
                  <Watchtower
                    key={kingdom.id}
                    page
                    state={patrols}
                    now={now}
                    onOpenQuest={openQuest}
                    focus={patrolFocus?.node === kingdom.id ? patrolFocus : undefined}
                  />
                </div>
              </div>
            ) : view === 'calendar' ? (
              <>
                {/* Hidden rather than unmounted on a narrow screen, so a half-written event survives a turned tablet. */}
                <div className="hidden h-full md:block">
                  <Calendar
                    key={kingdom.id}
                    hub={hub}
                    node={kingdom.id}
                    projects={kingdomProjects}
                    onStartQuest={(project) => {
                      setNewCwd(project);
                      setPage('new');
                    }}
                    canOpenQuest={(session) => kingdomSessions.some((quest) => quest.id === session)}
                    onOpenQuest={openQuest}
                    onOpenPatrol={(patrol, run) => {
                      setPatrolFocus(run ? { node: kingdom.id, patrol, run } : null);
                      setPage('watchtower');
                    }}
                  />
                </div>
                {/* An address opened on a phone, which has no tab for it: its Calendar needs its own design. */}
                <p className="p-4 text-sm md:hidden">{`The ${w('calendar')} needs a wider screen for now.`}</p>
              </>
            ) : view === 'new' ? (
              <NewSession
                key={`${kingdom.id}:${newCwd ?? ''}`}
                node={kingdom.id}
                name={kingdom.name}
                connected={kingdom.connected}
                projects={kingdomProjects}
                engines={engineLists.find((row) => row.node === kingdom.id)?.engines}
                initialCwd={newCwd}
                starting={startingOn.includes(kingdom.id)}
                belt={beltFor(appearance, kingdom.id)}
                onBeltChange={(belt) => changeAppearance((prev) => withBelt(prev, kingdom.id, belt))}
                listInventory={(cwd, signal) => fetchInventory(kingdom.id, cwd, signal)}
                manifest={
                  heroManifest
                    ? withLeader(heroManifest, leaderFor(heroManifest, kingdom.id, looks[kingdom.id]?.leader))
                    : undefined
                }
                variedLeader={looks[kingdom.id]?.leader === VARIED}
                plan={kingdomUsage[0]?.windows}
                planAt={kingdomUsage[0]?.ts}
                onStart={start}
              />
            ) : (
              <Castle
                // One Castle per Kingdom: a switch never shows the last one's rows, chips or open panels for a render.
                key={kingdom.id}
                kingdom={kingdom}
                look={looks[kingdom.id]}
                sessions={kingdomSessions}
                waiting={waitingIds}
                unseen={unseen}
                usage={kingdomUsage}
                found={kingdomFound}
                engines={engineLists.find((row) => row.node === kingdom.id)?.engines}
                release={engineLists.find((row) => row.node === kingdom.id)?.release}
                hubRelease={servedRelease}
                circle={circle}
                scouts={scouts}
                patrols={patrols}
                onOpenRun={(patrol, run) => {
                  setPatrolFocus({ node: kingdom.id, patrol, run });
                  setPage('watchtower');
                }}
                projects={kingdomProjects}
                errands={errands}
                deeds={deeds}
                deedsProject={deedsProject}
                deedsChips={deedsChipsOf(kingdom.id)}
                onDeedsProject={(project) => setDeedsProjects((all) => ({ ...all, [kingdom.id]: project }))}
                onErrandState={(id, state) => changeErrandState(kingdom.id, id, state)}
                onAddErrand={async (draft) => {
                  await addErrand(kingdom.id, draft);
                }}
                onEditErrand={async (id, edit) => {
                  await editErrand(kingdom.id, id, edit);
                }}
                pinnedBoards={new Set(pinnedBoards.map((tab) => tab.id))}
                onPinBoard={(scout) => pinBoard(kingdom.id, scout, true)}
                onOpenBoard={(scout) => {
                  setBoardScout(scout);
                  setPage('board');
                }}
                garrison={
                  heroManifest
                    ? {
                        manifest: heroManifest,
                        levels: kingdomLevels(questXp, kingdom.id, leaderOf),
                        leader: looks[kingdom.id]?.leader ?? heroManifest.leader,
                      }
                    : undefined
                }
                onRemove={async (id) => {
                  await removeKingdom(id);
                  setRemoved(kingdom.name);
                }}
                removed={!kingdom.connected && enrolled !== undefined && !enrolled.includes(kingdom.id)}
                onForget={async (id) => {
                  await forgetKingdom(id);
                  setRemoved(null);
                  await refresh();
                }}
                selfUpdate={engineLists.find((row) => row.node === kingdom.id)?.selfUpdate}
                cli={engineLists.find((row) => row.node === kingdom.id)?.cli}
                latestCli={latestCli}
                onUpdateCli={
                  engineLists.find((row) => row.node === kingdom.id)?.cliUpdate
                    ? async (id) => {
                        const version = await updateKingdomCli(id);
                        await refresh();
                        return version;
                      }
                    : undefined
                }
                today={statsToday.find((row) => row.node === kingdom.id) ?? null}
                week={statsWeek.find((row) => row.node === kingdom.id) ?? null}
                heroes={heroManifest}
                heroStates={heroStates}
                onNewIn={(cwd) => {
                  setNewCwd(cwd);
                  setPage('new');
                }}
                library={
                  libraries[kingdom.id] !== undefined
                    ? {
                        hub,
                        dir: libraries[kingdom.id]!,
                        onOpen: (path?: string) => showLibrary(kingdom.id, path),
                      }
                    : undefined
                }
                onAdopt={adopt}
                onSelect={openQuest}
                onNew={() => {
                  setNewCwd(undefined);
                  setPage('new');
                }}
                query={query}
                onQuery={setQuery}
                hits={searching ? hits : []}
                onOpenHit={(id) => {
                  openQuest(id);
                  setQuery('');
                }}
              />
            )}
          </main>
          {picking && shown && (
            <SplitPicker
              candidates={sessions
                .filter((s) => s.status !== 'closed' && s.id !== shown && visibleIds.has(s.node))
                .sort((a, b) => (b.lastActivity ?? b.createdAt) - (a.lastActivity ?? a.createdAt))
                .map((s) => ({
                  id: s.id,
                  label: s.label || s.id,
                  kingdom: visible.find((k) => k.id === s.node)?.name ?? s.node,
                  project: notifyLevel(prefs, s.node) === 'discreet' ? undefined : projectName(s.cwd),
                  look: looks[s.node] ?? lookFor(appearance, s.node),
                  state: heroStates[s.id],
                }))}
              heroes={heroManifest ?? undefined}
              onPick={(session) => {
                hub.subscribe(session);
                setSplit(session);
                setPicking(false);
              }}
              onCancel={() => setPicking(false)}
            />
          )}
          {keysOpen && <HotkeyList onClose={closeKeys} />}
        </div>
      </LevelContext.Provider>
    </LeaderContext.Provider>
  );
}

const EMPTY: never[] = [];

const SPLIT_KEY = 'crystal-bridge.split';

/** The second pane only shows on wide screens (Tailwind's lg); on a phone its Quest isn't on screen. */
function splitPaneVisible(): boolean {
  return typeof window.matchMedia !== 'function' || window.matchMedia('(min-width: 1024px)').matches;
}

/** This device's Split View, if one is open: the main pane's Quest and the second pane's. */
function loadSplit(): { primary: string; second: string } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(SPLIT_KEY) ?? 'null') as {
      primary?: unknown;
      second?: unknown;
    } | null;
    return typeof saved?.primary === 'string' && typeof saved.second === 'string'
      ? { primary: saved.primary, second: saved.second }
      : null;
  } catch {
    return null;
  }
}

function saveSplit(split: { primary: string; second: string } | null): void {
  try {
    if (split) localStorage.setItem(SPLIT_KEY, JSON.stringify(split));
    else localStorage.removeItem(SPLIT_KEY);
  } catch {
    // Storage refused (private window): the split just won't survive a reload.
  }
}
const EMPTY_FOUND: ExternalSession[] = [];
const EMPTY_PROJECTS: Project[] = [];
