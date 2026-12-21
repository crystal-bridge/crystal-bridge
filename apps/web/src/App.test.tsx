import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Envelope } from '@crystal-bridge/protocol';
import { App } from './App.js';
import type { HubClient } from './hub.js';

const sessions = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    node: 'node-b',
    cwd: '/w',
    label: 'fix the build',
    status: 'running',
    createdAt: 2,
    lastActivity: Date.now(),
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    node: 'node-a',
    cwd: '/m',
    label: 'private work',
    status: 'idle',
    createdAt: 1,
    lastActivity: Date.now(),
  },
];

let attentionListener: ((attention: unknown) => void) | undefined;
let appearanceListener: ((appearance: unknown) => void) | undefined;
let seenListener: ((session: string) => void) | undefined;

const NO_EVENTS: never[] = [];
const LOADED = { received: 0, total: 0, synced: true };

function fakeHub(): HubClient {
  return {
    status: 'open',
    onChange: () => () => {},
    onError: () => () => {},
    onCast: () => () => undefined,
    onBoards: () => () => undefined,
    onPatrols: () => () => undefined,
    onCalendarChanged: () => () => undefined,
    onErrands: () => () => undefined,
    onDeeds: () => () => undefined,
    onReconnect: () => () => undefined,
    onLibraryChanged: () => () => undefined,
    watchLibrary: () => () => undefined,
    onAttention: (listener: (attention: unknown) => void) => {
      attentionListener = listener;
      return () => {};
    },
    onAppearance: (listener: (appearance: unknown) => void) => {
      appearanceListener = listener;
      return () => {};
    },
    onSeen: (listener: (session: string) => void) => {
      seenListener = listener;
      return () => {};
    },
    // A stable snapshot, as the real HubClient gives: useSyncExternalStore loops on a new array every call.
    events: () => NO_EVENTS,
    progress: () => LOADED,
    subscribe: vi.fn(),
    send: vi.fn(),
  } as unknown as HubClient;
}

async function renderApp() {
  render(<App hub={fakeHub()} />);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('App Kingdom tabs', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '', '/');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body = url === '/api/sessions' ? sessions : url === '/api/nodes' ? ['node-b', 'node-a'] : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    // A test that fails while it fakes the page's poll mustn't take fake timers into the next one.
    vi.useRealTimers();
  });

  it('shows the hub-s name in the app bar and the page title', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body =
          url === '/api/sessions'
            ? sessions
            : url === '/api/nodes'
              ? ['node-b', 'node-a']
              : url === '/api/hub'
                ? { name: 'Home fleet' }
                : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    await renderApp();
    await waitFor(() => expect(document.title).toBe('Home fleet'));
    expect(screen.getAllByText('Home fleet').length).toBeGreaterThan(0);
  });

  it('draws each Kingdom’s Castle afresh, keeping nothing of the one before', async () => {
    await renderApp();
    const tabs = screen.getByRole('tablist', { name: 'Kingdoms' });
    fireEvent.click(within(tabs).getByRole('tab', { name: /node-b/ }));
    const chronicle = () => screen.getByRole('button', { name: /Chronicle/ });
    fireEvent.click(chronicle());
    expect(chronicle().getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(within(tabs).getByRole('tab', { name: /node-a/ }));
    expect(screen.getByRole('heading', { level: 1, name: 'node-a' })).toBeTruthy();
    expect(chronicle().getAttribute('aria-expanded')).toBe('false');
  });

  it('forgets a removed Kingdom: asks the hub, and its tab goes', async () => {
    let held = sessions;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        held = held.filter((session) => session.node !== 'node-a');
        return new Response(null, { status: 204 });
      }
      const body = url === '/api/sessions' ? held : url === '/api/nodes' ? ['node-b'] : [];
      return new Response(JSON.stringify(body), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    await renderApp();
    const tabs = screen.getByRole('tablist', { name: 'Kingdoms' });
    fireEvent.click(within(tabs).getByRole('tab', { name: /node-a/ }));

    fireEvent.click(await screen.findByRole('button', { name: 'Forget node-a' }));
    fireEvent.change(screen.getByRole('textbox', { name: /to confirm/ }), { target: { value: 'node-a' } });
    fireEvent.click(screen.getByRole('button', { name: 'Yes, forget it' }));

    await waitFor(() => expect(within(tabs).queryByRole('tab', { name: /node-a/ })).toBeNull());
    expect(fetchMock).toHaveBeenCalledWith('/api/nodes/node-a/quests', { method: 'DELETE' });
  });

  it('knows what is waiting on load, without having seen it happen', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body =
          url === '/api/sessions'
            ? sessions
            : url === '/api/nodes'
              ? ['node-b', 'node-a']
              : url === '/api/waiting'
                ? [{ session: sessions[0]!.id, node: sessions[0]!.node }]
                : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    await renderApp();
    expect(await screen.findByTitle(/waiting on you/)).toBeTruthy();
  });

  it('keeps showing what it knew when the hub stops answering, and says it is reconnecting', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      await renderApp();
      expect(screen.getByRole('tab', { name: /node-b/ })).toBeTruthy();
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new TypeError('Failed to fetch');
        }),
      );
      await act(async () => {
        vi.advanceTimersByTime(6000);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(screen.getByRole('tab', { name: /node-b/ })).toBeTruthy();
      expect(screen.queryByText('No Kingdoms yet.')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says how many sends are waiting while the link is down', async () => {
    render(<App hub={{ ...fakeHub(), status: 'closed', queued: 2 } as unknown as HubClient} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole('status').textContent).toMatch(/2 sends queued/);
  });

  it('shows a plain banner while the link to the hub is down', async () => {
    const hub = fakeHub();
    (hub as unknown as { status: string }).status = 'closed';
    render(<App hub={hub} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole('status').textContent).toMatch(/Lost the connection to the hub/);
  });

  it('shows only the active Kingdom-s Quests, and switches with the tab', async () => {
    await renderApp();
    // Sorted ids: node-a is first, so its Castle shows by default.
    expect(screen.getByRole('tab', { name: /private work/ })).toBeTruthy();
    expect(screen.queryByText('fix the build')).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: /node-b/ }));
    expect(screen.getByRole('tab', { name: /fix the build/ })).toBeTruthy();
    expect(screen.queryByText('private work')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'New Quest' }));
    expect(screen.getByText('New Quest on node-b')).toBeTruthy();
  });

  it('draws Kingdoms in the user-s synced look, takes changes from other devices live, and saves its own', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/appearance' && init?.method === 'PUT') return new Response(null, { status: 204 });
        const body =
          url === '/api/sessions'
            ? sessions
            : url === '/api/nodes'
              ? ['node-b', 'node-a']
              : url === '/api/appearance'
                ? { tabStyle: 'tinted', looks: { 'node-a': { icon: 'spire', colour: '#8a4fd0' } } }
                : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    await renderApp();
    const tablist = screen.getByRole('tablist', { name: 'Kingdoms' });
    expect(tablist.getAttribute('data-tab-style')).toBe('tinted');
    const icon = () =>
      within(tablist)
        .getByRole('tab', { name: /node-a/ })
        .querySelector('svg')!
        .getAttribute('data-icon');
    expect(icon()).toBe('spire');

    act(() => appearanceListener!({ tabStyle: 'pennant', looks: { 'node-a': { icon: 'ship' } } }));
    expect(tablist.getAttribute('data-tab-style')).toBe('pennant');
    expect(icon()).toBe('ship');

    fireEvent.click(screen.getByRole('button', { name: 'Config' }));
    fireEvent.change(screen.getByLabelText('Tab style'), { target: { value: 'underline' } });
    expect(tablist.getAttribute('data-tab-style')).toBe('underline');
    const put = vi.mocked(fetch).mock.calls.find(([url, init]) => url === '/api/appearance' && init?.method === 'PUT');
    expect(JSON.parse(String(put![1]!.body))).toEqual({ tabStyle: 'underline', looks: { 'node-a': { icon: 'ship' } } });
  });

  it('returns to the Quest a Kingdom was showing when its tab is picked again', async () => {
    await renderApp();
    fireEvent.click(screen.getByRole('tab', { name: /private work/ }));
    expect(screen.getByRole('tab', { name: /private work/, selected: true })).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /node-b/ }));
    expect(screen.queryByRole('tab', { name: /private work/ })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /node-a/ }));
    expect(screen.getByRole('tab', { name: /private work/, selected: true })).toBeTruthy();
  });

  it('draws each Quest-s party leader in its tab once the Hero art pack loads', async () => {
    const manifest = {
      leader: 'paladin',
      fallback: 'paladin',
      classes: { paladin: { name: 'Paladin', match: [], work: 'slash', verb: 'Smite', victory: 'emote', anims: {} } },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body =
          url === '/api/sessions'
            ? sessions
            : url === '/api/nodes'
              ? ['node-b', 'node-a']
              : url === '/heroes/manifest.json'
                ? manifest
                : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    await renderApp();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const tab = screen.getByRole('tab', { name: 'private work' });
    expect(tab.querySelector('canvas[data-class="paladin"]')).not.toBeNull();
  });

  it('keeps where the user is in the address, and returns there on a reload', async () => {
    await renderApp();
    fireEvent.click(screen.getByRole('tab', { name: /private work/ }));
    expect(window.location.hash).toBe(`#/k/node-a/q/${sessions[1]!.id}`);
    cleanup();
    await renderApp();
    expect(screen.getByRole('tab', { name: /private work/, selected: true })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Crystal Bridge/ }));
    expect(window.location.hash).toBe('#/airship');
    cleanup();
    await renderApp();
    expect(screen.getByRole('region', { name: 'Tavern' })).toBeTruthy();
  });

  it('adds each view to the history, so Back returns to the one before (a phone back gesture too)', async () => {
    await renderApp();
    const start = window.history.length;
    fireEvent.click(screen.getByRole('tab', { name: /private work/ }));
    fireEvent.click(screen.getByRole('button', { name: /Crystal Bridge/ }));
    expect(window.history.length).toBe(start + 2);
    expect(window.location.hash).toBe('#/airship');
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(window.location.hash).toBe(`#/k/node-a/q/${sessions[1]!.id}`);
    expect(screen.getByRole('tab', { name: /private work/, selected: true })).toBeTruthy();
  });

  it('follows a change to the address while open (a link, or an edited address)', async () => {
    await renderApp();
    await act(async () => {
      window.location.hash = `#/k/node-a/q/${sessions[1]!.id}`;
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByRole('tab', { name: /private work/, selected: true })).toBeTruthy();
    await act(async () => {
      window.location.hash = '#/airship';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByRole('region', { name: 'Tavern' })).toBeTruthy();
  });

  it('opens a Scout’s Board from the Castle, puts it in the address, and returns to the Castle', async () => {
    const scout = {
      id: 'quest-board',
      fresh: 1,
      manifest: {
        name: 'Quest Board',
        schedule: { cron: '*/15 * * * *', timezone: 'UTC' },
        collect: { command: ['./collect.sh'] },
        view: 'list',
        actions: {},
      },
    };
    const board = {
      scout: 'quest-board',
      runs: [],
      items: [{ id: '1', title: 'Fix the retry loop', state: 'seen', firstSeen: 0, changedAt: 0 }],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body =
          url === '/api/sessions'
            ? sessions
            : url === '/api/nodes'
              ? ['node-b', 'node-a']
              : url === '/api/nodes/node-b/scouts'
                ? { scouts: [scout] }
                : url === '/api/nodes/node-b/scouts/quest-board'
                  ? board
                  : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    window.history.replaceState(null, '', '/#/k/node-b');
    await renderApp();
    const boards = await screen.findByRole('region', { name: 'Boards' });
    fireEvent.click(within(boards).getByRole('button', { name: /Quest Board/ }));
    expect(await screen.findByText('Fix the retry loop')).toBeTruthy();
    expect(window.location.hash).toBe('#/k/node-b/b/quest-board');
    fireEvent.click(screen.getByRole('button', { name: /Back to node-b/ }));
    expect(window.location.hash).toBe('#/k/node-b');
    expect(screen.getByRole('region', { name: 'Boards' })).toBeTruthy();

    cleanup();
    window.history.replaceState(null, '', '/#/k/node-b/b/quest-board');
    await renderApp();
    expect(await screen.findByText('Fix the retry loop')).toBeTruthy();
  });

  it('gives each Board a pinned tab that opens it, and unpins it on this device', async () => {
    const scout = {
      id: 'gmail',
      fresh: 2,
      manifest: {
        name: 'Gmail',
        icon: 'mail',
        schedule: { cron: '*/15 * * * *', timezone: 'UTC' },
        collect: { command: ['./collect.sh'] },
        view: 'list',
        actions: {},
      },
    };
    const board = {
      scout: 'gmail',
      runs: [],
      items: [{ id: '1', title: 'Lunch on Friday?', state: 'seen', firstSeen: 0, changedAt: 0 }],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body =
          url === '/api/sessions'
            ? sessions
            : url === '/api/nodes'
              ? ['node-b', 'node-a']
              : url === '/api/nodes/node-b/scouts'
                ? { scouts: [scout] }
                : url === '/api/nodes/node-b/scouts/gmail'
                  ? board
                  : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    window.history.replaceState(null, '', '/#/k/node-b');
    await renderApp();
    const tab = await screen.findByRole('tab', { name: 'Gmail, 2 new' });
    fireEvent.click(tab);
    expect(await screen.findByText('Lunch on Friday?')).toBeTruthy();
    expect(window.location.hash).toBe('#/k/node-b/b/gmail');
    expect(tab.getAttribute('aria-selected')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Unpin from tab strip' }));
    expect(screen.queryByRole('tab', { name: /^Gmail/ })).toBeNull();
    // Still open, so the Castle's tab stands for it again.
    const strip = screen.getByRole('tablist', { name: 'Quests' });
    expect(within(strip).getAllByRole('tab')[0]!.getAttribute('aria-selected')).toBe('true');
    expect(JSON.parse(localStorage.getItem('crystal-bridge.kingdoms')!).unpinned).toEqual({ 'node-b': ['gmail'] });
    fireEvent.click(screen.getByRole('button', { name: 'Pin to tab strip' }));
    expect(screen.getByRole('tab', { name: /^Gmail/ })).toBeTruthy();
  });

  it('starts a Quest the user wrote from Counsel, through the hub, and opens it', async () => {
    const scout = {
      id: 'gmail',
      fresh: 0,
      manifest: {
        name: 'Gmail',
        schedule: { cron: '*/15 * * * *', timezone: 'UTC' },
        collect: { command: ['./collect.sh'] },
        view: 'list',
        actions: { done: { kind: 'done', label: 'Done' } },
        defaults: ['done'],
      },
    };
    const board = {
      scout: 'gmail',
      runs: [],
      items: [
        { id: '1', title: 'Lunch on Friday?', state: 'seen', firstSeen: 0, changedAt: 0, rank: 1, suggested: 'done' },
      ],
    };
    const asked: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') asked.push({ url, body: JSON.parse(String(init.body)) });
        const body =
          url === '/api/sessions'
            ? sessions
            : url === '/api/nodes'
              ? ['node-b', 'node-a']
              : url === '/api/nodes/node-b/scouts'
                ? { scouts: [scout] }
                : url === '/api/nodes/node-b/scouts/gmail'
                  ? board
                  : url === '/api/nodes/node-b/scouts/gmail/quest'
                    ? { session: 's1' }
                    : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    window.history.replaceState(null, '', '/#/k/node-b/b/gmail');
    await renderApp();
    const pane = await screen.findByRole('region', { name: 'Counsel' });
    fireEvent.click(within(pane).getByRole('button', { name: 'Start a Quest on all 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start Quest' }));
    await waitFor(() => expect(window.location.hash).toBe('#/k/node-b/q/s1'));
    expect(asked.find((one) => one.url.endsWith('/quest'))).toEqual({
      url: '/api/nodes/node-b/scouts/gmail/quest',
      body: { ids: ['1'], prompt: expect.stringContaining('this item'), project: '~', mode: 'auto' },
    });
  });

  it('opens the Board a Quest came from, leaving the Quest', async () => {
    const quest = sessions[0]!.id;
    const started = [
      {
        node: 'node-b',
        session: quest,
        seq: 0,
        ts: 1,
        type: 'session.started',
        payload: {
          cwd: '/w',
          prompt: 'p',
          label: 'p',
          scout: { scout: 'quest-board', item: '1', title: 'Fix the retry loop' },
        },
      },
    ] as Envelope[];
    const scout = {
      id: 'quest-board',
      fresh: 0,
      manifest: {
        name: 'Quest Board',
        schedule: { cron: '*/15 * * * *', timezone: 'UTC' },
        collect: { command: ['./collect.sh'] },
        view: 'list',
        actions: {},
      },
    };
    const board = {
      scout: 'quest-board',
      runs: [],
      items: [{ id: '1', title: 'A row on the Board', state: 'seen', firstSeen: 0, changedAt: 0 }],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body =
          url === '/api/sessions'
            ? sessions
            : url === '/api/nodes'
              ? ['node-b', 'node-a']
              : url === '/api/nodes/node-b/scouts'
                ? { scouts: [scout] }
                : url === '/api/nodes/node-b/scouts/quest-board'
                  ? board
                  : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    window.history.replaceState(null, '', `/#/k/node-b/q/${quest}`);
    render(<App hub={{ ...fakeHub(), events: (id: string) => (id === quest ? started : NO_EVENTS) } as HubClient} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.click(await screen.findByRole('button', { name: 'From Fix the retry loop' }));
    expect(await screen.findByText('A row on the Board')).toBeTruthy();
    expect(window.location.hash).toBe('#/k/node-b/b/quest-board');
  });

  it('reopens New Quest on its Kingdom from the address, not the default one', async () => {
    window.history.replaceState(null, '', '/#/k/node-b/new');
    await renderApp();
    expect(screen.getByRole('heading', { name: /on node-b/ })).toBeTruthy();
  });

  it('goes Home to the Airship from the logo, and into a Castle from its card', async () => {
    await renderApp();
    fireEvent.click(screen.getByRole('button', { name: /Crystal Bridge/ }));
    expect(screen.getByRole('region', { name: 'Tavern' })).toBeTruthy();
    expect(screen.queryByRole('tablist', { name: 'Quests' })).toBeNull();

    fireEvent.click(within(screen.getByRole('region', { name: 'Kingdoms' })).getByRole('button', { name: /^node-b/ }));
    expect(screen.getByRole('tab', { name: /fix the build/ })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Tavern' })).toBeNull();
  });

  it('reorders Kingdom tabs on this device, and remembers the order', async () => {
    await renderApp();
    const kingdoms = () =>
      within(screen.getByRole('tablist', { name: 'Kingdoms' }))
        .getAllByRole('tab')
        .map((tab) => tab.getAttribute('data-kingdom'));
    expect(kingdoms()).toEqual(['node-a', 'node-b']);
    fireEvent.keyDown(screen.getByRole('tab', { name: /node-b/ }), { key: 'ArrowLeft', altKey: true });
    expect(kingdoms()).toEqual(['node-b', 'node-a']);
    cleanup();
    await renderApp();
    expect(kingdoms()).toEqual(['node-b', 'node-a']);
  });

  it('puts a Quest-s tab away on this device, and remembers that', async () => {
    await renderApp();
    fireEvent.click(screen.getByRole('button', { name: 'Put away private work' }));
    expect(screen.queryByRole('tab', { name: /private work/ })).toBeNull();
    cleanup();
    await renderApp();
    expect(screen.queryByRole('tab', { name: /private work/ })).toBeNull();
  });

  describe('a rename while polls are out', () => {
    const opener = () => {
      let open!: () => void;
      const promise = new Promise<void>((resolve) => (open = resolve));
      return { promise, open };
    };
    const flush = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    // The hub: its list as it stands when asked, a rename saved only when its gate opens, and a slow endpoint that
    // holds each poll back on the next gate in line.
    function rig() {
      const hub = {
        label: 'private work',
        put: undefined as Promise<void> | undefined,
        refuse: false,
        slow: [] as Promise<void>[],
      };
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: RequestInit) => {
          if (init?.method === 'PUT') {
            if (hub.put) await hub.put;
            if (hub.refuse) return new Response(JSON.stringify({ error: 'no such Quest' }), { status: 404 });
            hub.label = (JSON.parse(String(init.body)) as { label: string }).label;
            return new Response(null, { status: 204 });
          }
          if (url === '/api/sessions') {
            const snapshot = sessions.map((quest) =>
              quest.label === 'private work' ? { ...quest, label: hub.label } : quest,
            );
            return new Response(JSON.stringify(snapshot), { status: 200 });
          }
          if (url === '/api/cli-latest') {
            const gate = hub.slow.shift();
            if (gate) await gate;
          }
          const body = url === '/api/nodes' ? ['node-b', 'node-a'] : [];
          return new Response(JSON.stringify(body), { status: 200 });
        }),
      );
      return hub;
    }
    // The page's 5s poll runs on fake timers from the render to its one poll, then real ones: waitFor checks on an
    // interval of its own.
    const poll = async () => {
      await act(async () => {
        vi.advanceTimersByTime(5_000);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      vi.useRealTimers();
    };
    const rename = (to: string) => {
      fireEvent.contextMenu(screen.getByRole('tab', { name: /private work/ }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
      const input = screen.getByRole('textbox', { name: 'New name' });
      fireEvent.change(input, { target: { value: to } });
      fireEvent.keyDown(input, { key: 'Enter' });
    };
    const shown = (name: RegExp) => screen.queryByRole('tab', { name }) !== null;

    it('keeps the new name when a poll from before the rename answers while it is on its way', async () => {
      const hub = rig();
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      await renderApp();
      const slow = opener();
      hub.slow.push(slow.promise);
      await poll();
      const put = opener();
      hub.put = put.promise;
      rename('Smoke test, again');
      expect(shown(/Smoke test, again/)).toBe(true);
      slow.open();
      await flush();
      expect(shown(/Smoke test, again/)).toBe(true);
      put.open();
      await waitFor(() => expect(hub.label).toBe('Smoke test, again'));
      await flush();
      expect(shown(/Smoke test, again/)).toBe(true);
    });

    it('follows the hub again once the rename is saved', async () => {
      const hub = rig();
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      await renderApp();
      rename('Smoke test, again');
      await flush();
      await flush();
      expect(hub.label).toBe('Smoke test, again');
      hub.label = 'Renamed elsewhere';
      await poll();
      expect(shown(/Renamed elsewhere/)).toBe(true);
    });

    it('goes back to the old name when the hub refuses the rename, and follows the hub after', async () => {
      const hub = rig();
      hub.refuse = true;
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      await renderApp();
      rename('Smoke test, again');
      await flush();
      await flush();
      expect(shown(/private work/)).toBe(true);
      expect(screen.getByText(/Couldn't rename the Quest: no such Quest/)).toBeTruthy();
      hub.label = 'Renamed elsewhere';
      await poll();
      expect(shown(/Renamed elsewhere/)).toBe(true);
    });

    it('drops a poll that read the list before the hub saved the rename, even after the save', async () => {
      const hub = rig();
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      await renderApp();
      const put = opener();
      hub.put = put.promise;
      rename('Smoke test, again');
      // A poll reads the list while the rename is still on its way, then waits; so does the rename's own refresh.
      const stale = opener();
      const fresh = opener();
      hub.slow.push(stale.promise, fresh.promise);
      await poll();
      put.open();
      await waitFor(() => expect(hub.label).toBe('Smoke test, again'));
      await flush();
      stale.open();
      await flush();
      expect(shown(/Smoke test, again/)).toBe(true);
      fresh.open();
      await flush();
      expect(shown(/Smoke test, again/)).toBe(true);
    });
  });

  it('keeps a new name when a poll that started before the rename answers after it', async () => {
    let serverLabel = 'private work';
    let hold: (() => void) | undefined;
    let held: Promise<void> | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'PUT') {
          serverLabel = (JSON.parse(String(init.body)) as { label: string }).label;
          return new Response(null, { status: 204 });
        }
        if (url === '/api/sessions') {
          const snapshot = sessions.map((quest) =>
            quest.label === 'private work' ? { ...quest, label: serverLabel } : quest,
          );
          return new Response(JSON.stringify(snapshot), { status: 200 });
        }
        // One slow endpoint holds the whole poll back, after its sessions list was already read.
        if (url === '/api/cli-latest' && held) {
          const wait = held;
          held = undefined;
          await wait;
        }
        const body = url === '/api/nodes' ? ['node-b', 'node-a'] : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await renderApp();
    held = new Promise((resolve) => (hold = resolve));
    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    vi.useRealTimers();
    fireEvent.contextMenu(screen.getByRole('tab', { name: /private work/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'New name' });
    fireEvent.change(input, { target: { value: 'Smoke test, again' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(serverLabel).toBe('Smoke test, again'));
    await waitFor(() => expect(screen.getByRole('tab', { name: /Smoke test, again/ })).toBeTruthy());
    await act(async () => {
      hold!();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole('tab', { name: /Smoke test, again/ })).toBeTruthy();
  });

  it('keeps a hidden Kingdom off the page entirely, and remembers that on this device', async () => {
    await renderApp();
    fireEvent.click(screen.getByRole('button', { name: 'Config' }));
    fireEvent.click(screen.getByLabelText('Show node-a on this device'));

    expect(screen.queryByText('private work')).toBeNull();
    expect(screen.queryByRole('tab', { name: /node-a/ })).toBeNull();
    expect(screen.getByRole('tab', { name: /fix the build/ })).toBeTruthy();

    cleanup();
    await renderApp();
    expect(screen.queryByRole('tab', { name: /node-a/ })).toBeNull();
    expect(screen.queryByText('private work')).toBeNull();
  });

  it('picks up Kingdom settings another tab changed, so open tabs never disagree', async () => {
    await renderApp();
    expect(within(screen.getByRole('tablist', { name: 'Kingdoms' })).getByRole('tab', { name: /node-a/ })).toBeTruthy();

    localStorage.setItem('crystal-bridge.kingdoms', JSON.stringify({ names: {}, hidden: ['node-a'] }));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'crystal-bridge.kingdoms' }));
    });
    expect(screen.queryByRole('tab', { name: /node-a/ })).toBeNull();
  });

  it('alerts again when a new notice replaces an unread one for the same Quest', async () => {
    const options: NotificationOptions[] = [];
    class FakeNotification {
      static permission = 'granted';
      onclick: (() => void) | null = null;
      constructor(_title: string, given: NotificationOptions) {
        options.push(given);
      }
      close() {}
    }
    vi.stubGlobal('Notification', FakeNotification);
    await renderApp();
    act(() => {
      attentionListener!({
        kind: 'attention',
        node: 'node-a',
        session: '33333333-3333-4333-8333-333333333333',
        label: 'private work',
        reason: 'needs-you',
        detail: 'Bash',
      });
    });
    expect(options[0]).toMatchObject({ tag: '33333333-3333-4333-8333-333333333333', renotify: true });
  });

  it('keeps the waiting mark of a split pane a narrow screen hides', async () => {
    const [primary, second] = sessions;
    localStorage.setItem('crystal-bridge.split', JSON.stringify({ primary: primary!.id, second: second!.id }));
    window.history.replaceState(null, '', `/#/k/node-b/q/${primary!.id}`);
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body =
          url === '/api/sessions'
            ? sessions
            : url === '/api/nodes'
              ? ['node-b', 'node-a']
              : url === '/api/waiting'
                ? [{ session: second!.id, node: second!.node }]
                : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await renderApp();
    // The first poll has no Quests to go on yet; the next one, with the split open, is where the mark used to drop.
    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    vi.useRealTimers();
    vi.restoreAllMocks();
    expect(screen.getByRole('region', { name: /private work/, hidden: true })).toBeTruthy();
    expect(document.title).toBe('(1) Crystal Bridge');
  });

  describe('a login that stops working', () => {
    const reload = vi.fn();
    const refusing = (me: unknown) =>
      vi.fn(async (url: string) =>
        url === '/api/me'
          ? new Response(JSON.stringify(me), { status: 200 })
          : new Response(JSON.stringify({ error: 'not allowed' }), { status: 403 }),
      );
    beforeEach(() => {
      reload.mockClear();
      vi.stubGlobal('location', { hash: '', search: '', pathname: '/', reload });
    });

    it('goes back to the login page once the hub stops knowing this browser', async () => {
      vi.stubGlobal('fetch', refusing({ login: null, canLogIn: true }));
      await renderApp();
      await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    });

    it('stays put when the hub still knows this browser, or has no login page', async () => {
      vi.stubGlobal('fetch', refusing({ login: 'me', canLogIn: true }));
      await renderApp();
      cleanup();
      vi.stubGlobal('fetch', refusing({ login: null, canLogIn: false }));
      await renderApp();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      expect(reload).not.toHaveBeenCalled();
    });

    it('stays put when the hub is simply down', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
      await renderApp();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
      });
      expect(reload).not.toHaveBeenCalled();
    });
  });

  it('uses the current Discreet setting when a notification fires, even if this tab never heard of the change', async () => {
    const shown: { title: string; body: string }[] = [];
    class FakeNotification {
      static permission = 'granted';
      onclick: (() => void) | null = null;
      constructor(title: string, options: { body: string }) {
        shown.push({ title, body: options.body });
      }
      close() {}
    }
    vi.stubGlobal('Notification', FakeNotification);
    await renderApp();

    // Another tab switches node-a to Discreet; this tab gets no storage event.
    localStorage.setItem(
      'crystal-bridge.kingdoms',
      JSON.stringify({ names: {}, hidden: [], notify: { 'node-a': 'discreet' } }),
    );
    act(() => {
      attentionListener!({
        kind: 'attention',
        node: 'node-a',
        session: '33333333-3333-4333-8333-333333333333',
        label: 'private work',
        reason: 'needs-you',
        detail: 'Bash',
      });
    });

    expect(shown).toEqual([{ title: 'node-a needs you', body: 'Open Crystal Bridge to see it.' }]);
  });

  it('opens the session a notification click asked for, then tidies the address', async () => {
    window.history.replaceState(null, '', `/?node=node-b&session=${sessions[0]!.id}`);
    const hub = fakeHub();
    render(<App hub={hub} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByRole('tab', { name: /fix the build/ }).getAttribute('aria-selected')).toBe('true');
    expect(hub.subscribe).toHaveBeenCalledWith(sessions[0]!.id);
    expect(window.location.search).toBe('');
  });

  it('never opens a hidden Kingdom-s session from a notification click', async () => {
    localStorage.setItem('crystal-bridge.kingdoms', JSON.stringify({ names: {}, hidden: ['node-a'] }));
    window.history.replaceState(null, '', `/?node=node-a&session=${sessions[1]!.id}`);
    const hub = fakeHub();
    render(<App hub={hub} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByText('private work')).toBeNull();
    expect(hub.subscribe).not.toHaveBeenCalledWith(sessions[1]!.id);
  });

  it('searches the active Kingdom only, and opens a session from a result', async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (url) => {
      const u = String(url);
      const body =
        u === '/api/sessions'
          ? sessions
          : u === '/api/nodes'
            ? ['node-b', 'node-a']
            : u.startsWith('/api/search')
              ? [
                  {
                    session: sessions[0]!.id,
                    seq: 4,
                    label: 'fix the build',
                    event: {
                      node: 'node-b',
                      session: sessions[0]!.id,
                      seq: 4,
                      ts: 0,
                      type: 'user.message',
                      payload: { text: 'the flaky step' },
                    },
                  },
                ]
              : [];
      return new Response(JSON.stringify(body), { status: 200 });
    });
    await renderApp();
    fireEvent.click(screen.getByRole('tab', { name: /node-b/ }));
    fireEvent.click(screen.getByRole('button', { name: /Chronicle/ }));
    fireEvent.change(screen.getByPlaceholderText('Search this Kingdom'), { target: { value: 'flaky' } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toContain('/api/search?node=node-b&q=flaky');
    fireEvent.click(await screen.findByText('the flaky step'));
    expect(screen.getByRole('tab', { name: /fix the build/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('splits the view with a Quest from another Kingdom, keeps it across reloads, and closes the pane', async () => {
    await renderApp();
    fireEvent.click(screen.getByRole('tab', { name: /node-b/ }));
    fireEvent.click(screen.getByRole('tab', { name: /fix the build/ }));
    fireEvent.click(screen.getByRole('button', { name: /Split/ }));
    const picker = screen.getByRole('dialog', { name: /Split/ });
    // Any active Quest in any shown Kingdom, but not the one already open.
    expect(within(picker).queryByText('fix the build')).toBeNull();
    fireEvent.click(within(picker).getByRole('button', { name: /private work/ }));

    expect(screen.getByRole('region', { name: /fix the build/ })).toBeTruthy();
    const second = screen.getByRole('region', { name: /private work/ });
    expect(within(second).getByText(/node-a/)).toBeTruthy();

    cleanup();
    await renderApp();
    expect(screen.getByRole('region', { name: /private work/ })).toBeTruthy();

    fireEvent.click(
      within(screen.getByRole('region', { name: /private work/ })).getByRole('button', { name: 'Exit Split Party' }),
    );
    expect(screen.queryByRole('region', { name: /private work/ })).toBeNull();
    expect(screen.getByRole('tab', { name: /fix the build/, selected: true })).toBeTruthy();
  });

  it('shows the shared panels for the focused pane, inserts Inventory picks there, and exits from the toolbar', async () => {
    const init = (session: string, node: string, skill: string) => ({
      node,
      session,
      seq: 1,
      ts: 0,
      type: 'claude.event',
      payload: {
        engine: 'claude',
        raw: { type: 'system', subtype: 'init', cwd: '/w', skills: [skill], slash_commands: [skill] },
      },
    });
    const byId: Record<string, unknown[]> = {
      [sessions[0]!.id]: [init(sessions[0]!.id, 'node-b', 'build-skill')],
      [sessions[1]!.id]: [init(sessions[1]!.id, 'node-a', 'private-skill')],
    };
    render(<App hub={{ ...fakeHub(), events: (id: string) => byId[id] ?? NO_EVENTS } as unknown as HubClient} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.click(screen.getByRole('tab', { name: /node-b/ }));
    fireEvent.click(screen.getByRole('tab', { name: /fix the build/ }));
    fireEvent.click(screen.getByRole('button', { name: /Split/ }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: /Split/ })).getByRole('button', { name: /private work/ }),
    );

    // The main pane is focused at first: the shared panels show its Quest.
    const details = () => screen.getByRole('complementary', { name: 'Session details' });
    const inventory = () => screen.getByRole('complementary', { name: 'Inventory' });
    expect(within(details()).getByText('node-b')).toBeTruthy();
    expect(within(inventory()).getByText('build-skill')).toBeTruthy();

    // Clicking into the second pane moves them to its Quest, and an Inventory pick lands in its follow-up box.
    const second = screen.getByRole('region', { name: /private work/ });
    fireEvent.pointerDown(second);
    expect(within(details()).getByText('node-a')).toBeTruthy();
    fireEvent.click(within(inventory()).getByRole('button', { name: 'private-skill' }));
    expect((within(second).getByPlaceholderText(/follow-up/i) as HTMLTextAreaElement).value).toBe('/private-skill ');
    const main = screen.getByRole('region', { name: /fix the build/ });
    expect((within(main).getByPlaceholderText(/follow-up/i) as HTMLTextAreaElement).value).toBe('');

    // Leaving the split from the main toolbar, with the same words as the second pane's header.
    fireEvent.click(within(main).getByRole('button', { name: 'Exit Split Party' }));
    expect(screen.queryByRole('region', { name: /private work/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Close pane|Unsplit/ })).toBeNull();
  });

  it('gives a split pane on another Kingdom its own Errands in the side panel, ticked on that Kingdom', async () => {
    const errandsListeners = new Set<(frame: unknown) => void>();
    const hub = {
      ...fakeHub(),
      onErrands: (listener: (frame: unknown) => void) => {
        errandsListeners.add(listener);
        return () => errandsListeners.delete(listener);
      },
    } as unknown as HubClient;
    const fetchMock = vi.mocked(fetch);
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) =>
      init?.method === 'PUT' ? new Response(JSON.stringify({ errand: {} }), { status: 200 }) : answer(url, init),
    );
    render(<App hub={hub} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.click(screen.getByRole('tab', { name: /node-b/ }));
    fireEvent.click(screen.getByRole('tab', { name: /fix the build/ }));
    fireEvent.click(screen.getByRole('button', { name: /Split/ }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: /Split/ })).getByRole('button', { name: /private work/ }),
    );
    fireEvent.pointerDown(screen.getByRole('region', { name: /private work/ }));
    // node-a's list comes from node-a: the active Kingdom is node-b.
    await waitFor(() =>
      expect(fetchMock.mock.calls.map((call) => String(call[0]))).toContain('/api/nodes/node-a/errands'),
    );
    const id = '44444444-4444-4444-8444-000000000001';
    const left = {
      id,
      title: 'Rotate the private key',
      body: '',
      state: 'open',
      by: 'quest',
      session: sessions[1]!.id,
      created: 1,
      updated: 1,
    };
    act(() => errandsListeners.forEach((listener) => listener({ kind: 'errands', node: 'node-a', errands: [left] })));
    const details = screen.getByRole('complementary', { name: 'Session details' });
    const block = await within(details).findByRole('region', { name: 'Errands' });
    fireEvent.click(within(block).getByRole('button', { name: 'Mark done: Rotate the private key' }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/nodes/node-a/errands/${id}/state`,
        expect.objectContaining({ method: 'PUT' }),
      ),
    );
    expect(fetchMock.mock.calls.some((call) => String(call[0]).startsWith('/api/nodes/node-b/errands/'))).toBe(false);
  });

  it('aims the shared Belt at the focused pane: its Kingdom-s slots, and its Quest for sending', async () => {
    const appearance = {
      belts: {
        'node-b': [{ label: 'build-slot', text: 'Build it', now: true }],
        'node-a': [{ label: 'private-slot', text: 'Keep it private', now: true }],
      },
    };
    const fetchMock = vi.mocked(fetch);
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url, init) =>
      String(url) === '/api/appearance' && !init?.method
        ? ({ ok: true, json: async () => appearance } as Response)
        : answer(url, init),
    );
    const hub = fakeHub();
    render(<App hub={hub} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.click(screen.getByRole('tab', { name: /node-b/ }));
    fireEvent.click(screen.getByRole('tab', { name: /fix the build/ }));
    fireEvent.click(screen.getByRole('button', { name: /Split/ }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: /Split/ })).getByRole('button', { name: /private work/ }),
    );
    const inventory = () => screen.getByRole('complementary', { name: 'Inventory' });
    const slot = (name: RegExp) => within(inventory()).getByRole('button', { name });

    // The main pane is focused at first. An editor left open must not carry over to the other Kingdom's Belt.
    fireEvent.click(within(inventory()).getByRole('button', { name: 'Edit slots' }));
    fireEvent.click(slot(/^build-slot/));
    expect(within(inventory()).getByLabelText('Prompt text')).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole('region', { name: /private work/ }));
    expect(within(inventory()).queryByLabelText('Prompt text')).toBeNull();

    fireEvent.click(slot(/^private-slot/));
    expect(hub.send).toHaveBeenCalledWith({ type: 'session.send', session: sessions[1]!.id, text: 'Keep it private' });
    expect(within(inventory()).queryByRole('button', { name: /^build-slot/ })).toBeNull();
  });

  it('never offers a hidden Kingdom-s Quests for the split', async () => {
    localStorage.setItem('crystal-bridge.kingdoms', JSON.stringify({ names: {}, hidden: ['node-a'] }));
    await renderApp();
    fireEvent.click(screen.getByRole('tab', { name: /fix the build/ }));
    fireEvent.click(screen.getByRole('button', { name: /Split/ }));
    expect(within(screen.getByRole('dialog', { name: /Split/ })).queryByText('private work')).toBeNull();
  });

  it('shows each Quest-s project beside its Kingdom in the split picker', async () => {
    await renderApp();
    fireEvent.click(screen.getByRole('tab', { name: /node-b/ }));
    fireEvent.click(screen.getByRole('tab', { name: /fix the build/ }));
    fireEvent.click(screen.getByRole('button', { name: /Split/ }));
    const row = within(screen.getByRole('dialog', { name: /Split/ })).getByRole('button', { name: /private work/ });
    expect(row.querySelector('[data-project]')?.textContent).toBe('m');
    expect(row.querySelector('[data-project]')?.parentElement?.textContent).toContain('node-a');
  });

  it('leaves the project out of the split picker for a Discreet Kingdom', async () => {
    localStorage.setItem(
      'crystal-bridge.kingdoms',
      JSON.stringify({ names: {}, hidden: [], notify: { 'node-a': 'discreet' } }),
    );
    await renderApp();
    fireEvent.click(screen.getByRole('tab', { name: /node-b/ }));
    fireEvent.click(screen.getByRole('tab', { name: /fix the build/ }));
    fireEvent.click(screen.getByRole('button', { name: /Split/ }));
    const row = within(screen.getByRole('dialog', { name: /Split/ })).getByRole('button', { name: /private work/ });
    expect(row.querySelector('[data-project]')).toBeNull();
    expect(row.textContent).toContain('node-a');
  });
});

describe('App Split View when a Quest closes', () => {
  const [main, second] = sessions as [(typeof sessions)[0], (typeof sessions)[0]];
  const closedEvent = (session: string) => ({ node: 'node-b', session, seq: 2, ts: 0, type: 'session.closed' });
  let held: typeof sessions;

  function openSplit() {
    localStorage.setItem('crystal-bridge.split', JSON.stringify({ primary: main.id, second: second.id }));
    window.history.replaceState(null, '', `/#/k/node-b/q/${main.id}`);
  }
  function setStatus(id: string, status: string) {
    held = held.map((session) => (session.id === id ? { ...session, status } : session));
  }
  async function nextPoll() {
    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  const savedPair = () => localStorage.getItem('crystal-bridge.split');
  const pane = (name: RegExp) => screen.queryByRole('region', { name });

  beforeEach(() => {
    localStorage.clear();
    held = sessions;
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body =
          url === '/api/sessions'
            ? held
            : url === '/api/nodes'
              ? ['node-b', 'node-a']
              : url === '/api/nodes/node-b/scouts/quest-board'
                ? { scout: 'quest-board', runs: [], items: [] }
                : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('keeps the main Quest when the second pane-s Quest closes', async () => {
    openSplit();
    await renderApp();
    expect(pane(/private work/)).toBeTruthy();

    setStatus(second.id, 'closed');
    await nextPoll();

    expect(pane(/private work/)).toBeNull();
    expect(screen.getByRole('tab', { name: /fix the build/, selected: true })).toBeTruthy();
    expect(savedPair()).toBeNull();
  });

  it('gives the survivor the full view when the main Quest closes, even on another Kingdom', async () => {
    openSplit();
    await renderApp();
    expect(screen.getByRole('tab', { name: /node-b/, selected: true })).toBeTruthy();

    setStatus(main.id, 'closed');
    await nextPoll();

    expect(screen.queryByRole('region', { name: /private work/ })).toBeNull();
    expect(screen.getByRole('tab', { name: /node-a/, selected: true })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /private work/, selected: true })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Split/ })).toBeTruthy();
    expect(savedPair()).toBeNull();
  });

  it('ends the split at once on a session.closed event, before the next poll', async () => {
    openSplit();
    const listeners = new Set<() => void>();
    let events: unknown[] = NO_EVENTS;
    const hub = {
      ...fakeHub(),
      onChange: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      events: (id: string) => (id === second.id ? events : NO_EVENTS),
    } as unknown as HubClient;
    render(<App hub={hub} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(pane(/private work/)).toBeTruthy();

    events = [closedEvent(second.id)];
    act(() => listeners.forEach((listener) => listener()));

    expect(pane(/private work/)).toBeNull();
    expect(savedPair()).toBeNull();
  });

  it.each(['idle', 'ended'])('leaves the split alone when a Quest goes %s', async (status) => {
    openSplit();
    await renderApp();

    setStatus(main.id, status);
    setStatus(second.id, status);
    await nextPoll();

    expect(pane(/private work/)).toBeTruthy();
    expect(savedPair()).not.toBeNull();
  });

  it.each(['main', 'second'])('does not reopen a saved pair whose %s Quest is closed', async (which) => {
    openSplit();
    window.history.replaceState(null, '', '/');
    setStatus(which === 'main' ? main.id : second.id, 'closed');
    await renderApp();

    expect(pane(/private work/)).toBeNull();
    expect(pane(/fix the build/)).toBeNull();
    expect(savedPair()).toBeNull();
  });

  it('clears a saved pair with a closed Quest when a link opens the other one', async () => {
    openSplit();
    setStatus(main.id, 'closed');
    await renderApp();

    expect(pane(/private work/)).toBeNull();
    expect(savedPair()).toBeNull();
  });

  it('does not bounce away from a closed Quest opened in the main pane', async () => {
    const old = { ...sessions[0]!, id: '33333333-3333-4333-8333-333333333333', label: 'old quest', status: 'closed' };
    held = [...sessions, old];
    openSplit();
    await renderApp();
    expect(pane(/private work/)).toBeTruthy();

    window.location.hash = `#/k/node-b/q/${old.id}`;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await nextPoll();
    await nextPoll();

    expect(screen.getByRole('tab', { name: /old quest/, selected: true })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /fix the build/, selected: true })).toBeNull();
  });

  it.each(['#/k/node-b/b/quest-board', '#/k/node-b', '#/k/node-b/new', '#/airship'])(
    'stays on %s when the page loads there with a split saved',
    async (hash) => {
      openSplit();
      window.history.replaceState(null, '', `/${hash}`);
      await renderApp();
      await nextPoll();

      expect(window.location.hash).toBe(hash);
      expect(screen.queryByRole('tab', { name: /fix the build/, selected: true })).toBeNull();
      expect(savedPair()).not.toBeNull();
    },
  );

  it('reopens a saved split when the page loads with no view in the address', async () => {
    openSplit();
    window.history.replaceState(null, '', '/');
    await renderApp();
    await nextPoll();

    expect(screen.getByRole('tab', { name: /fix the build/, selected: true })).toBeTruthy();
    expect(pane(/private work/)).toBeTruthy();
  });

  it('offers no Split on a closed Quest', async () => {
    setStatus(main.id, 'closed');
    window.history.replaceState(null, '', `/#/k/node-b/q/${main.id}`);
    await renderApp();

    expect(screen.queryByRole('button', { name: /Split/ })).toBeNull();
  });
});

describe('App keyboard shortcuts', () => {
  const quest = (id: string, node: string, label: string, status = 'running') => ({
    id,
    node,
    cwd: '/w',
    label,
    status,
    createdAt: 1,
    lastActivity: Date.now(),
  });
  const ids = {
    one: '31111111-1111-4111-8111-111111111111',
    two: '32222222-2222-4222-8222-222222222222',
    three: '33333333-3333-4333-8333-333333333333',
  };
  const held = [
    quest(ids.one, 'node-a', 'first quest'),
    quest(ids.two, 'node-a', 'second quest'),
    quest(ids.three, 'node-b', 'other quest'),
  ];
  let waiting: { session: string; node: string }[];

  const press = (code: string, extra: KeyboardEventInit = {}) =>
    fireEvent.keyDown(window, { code, altKey: true, ...extra });
  const selected = (name: RegExp) => screen.queryByRole('tab', { name, selected: true });

  beforeEach(() => {
    localStorage.clear();
    waiting = [];
    window.history.replaceState(null, '', '/#/k/node-a/q/' + ids.one);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body =
          url === '/api/sessions'
            ? held
            : url === '/api/nodes'
              ? ['node-a', 'node-b']
              : url === '/api/waiting'
                ? waiting
                : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('steps through this Kingdom-s Quests, wrapping at the end', async () => {
    await renderApp();
    expect(selected(/first quest/)).toBeTruthy();
    press('KeyJ');
    expect(selected(/second quest/)).toBeTruthy();
    press('KeyJ');
    expect(selected(/first quest/)).toBeTruthy();
    press('KeyK');
    expect(selected(/second quest/)).toBeTruthy();
  });

  it('steps through Kingdoms, and picks one by number', async () => {
    await renderApp();
    press('KeyJ', { shiftKey: true });
    expect(screen.getAllByRole('tab', { name: /node-b/, selected: true }).length).toBeGreaterThan(0);
    press('Digit1', { shiftKey: true });
    expect(screen.getAllByRole('tab', { name: /node-a/, selected: true }).length).toBeGreaterThan(0);
  });

  it('skips hidden Kingdoms', async () => {
    localStorage.setItem('crystal-bridge.kingdoms', JSON.stringify({ names: {}, hidden: ['node-b'] }));
    await renderApp();
    press('KeyJ', { shiftKey: true });
    expect(selected(/node-a/)).toBeTruthy();
    press('Digit2', { shiftKey: true });
    expect(selected(/node-a/)).toBeTruthy();
  });

  it('goes to the Quest needing you, on any Kingdom', async () => {
    waiting = [{ session: ids.three, node: 'node-b' }];
    await renderApp();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    press('KeyA');
    expect(selected(/node-b/)).toBeTruthy();
    expect(selected(/other quest/)).toBeTruthy();
  });

  it('opens New Quest and the Airship, and each move is a normal navigation', async () => {
    await renderApp();
    press('KeyN');
    expect(window.location.hash).toBe('#/k/node-a/new');
    press('KeyH');
    expect(window.location.hash).toBe('#/airship');
  });

  it('works from the prompt box, and stops the key reaching it', async () => {
    await renderApp();
    const box = screen.getByPlaceholderText(/follow-up/i);
    box.focus();
    const event = new KeyboardEvent('keydown', { code: 'KeyJ', altKey: true, bubbles: true, cancelable: true });
    act(() => {
      box.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(selected(/second quest/)).toBeTruthy();
  });

  it('stands down while a dialog is open', async () => {
    await renderApp();
    fireEvent.click(screen.getByRole('button', { name: /Split/ }));
    expect(screen.getByRole('dialog', { name: /Split/ })).toBeTruthy();
    press('KeyJ');
    expect(selected(/first quest/)).toBeTruthy();
  });

  it('moves the pane last clicked in Split View', async () => {
    localStorage.setItem('crystal-bridge.split', JSON.stringify({ primary: ids.one, second: ids.three }));
    await renderApp();
    press('KeyJ');
    expect(selected(/second quest/)).toBeTruthy();
    expect(screen.getByRole('region', { name: /other quest/ })).toBeTruthy();

    fireEvent.pointerDown(screen.getByRole('region', { name: /second quest/ }));
    press('KeyJ');
    expect(selected(/first quest/)).toBeTruthy();
    expect(screen.getByRole('region', { name: /other quest/ })).toBeTruthy();
  });

  it('never gives the second pane the Quest the main pane holds', async () => {
    localStorage.setItem('crystal-bridge.split', JSON.stringify({ primary: ids.one, second: ids.two }));
    await renderApp();
    fireEvent.pointerDown(screen.getByRole('region', { name: /second quest/ }));
    press('KeyJ');
    expect(screen.getByRole('region', { name: /second quest/ })).toBeTruthy();
    expect(screen.getByRole('region', { name: /first quest/ })).toBeTruthy();
  });

  it('lists the keys, and Escape closes the list', async () => {
    await renderApp();
    press('Slash');
    const list = screen.getByRole('dialog', { name: /Keyboard shortcuts/ });
    expect(within(list).getByText('Alt+J')).toBeTruthy();
    expect(within(list).getByText('Alt+1-8')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /Keyboard shortcuts/ })).toBeNull();
  });

  it('names the key in the New Quest tab-s tooltip', async () => {
    await renderApp();
    expect(screen.getByRole('tab', { name: /New Quest/ }).getAttribute('title')).toContain('Alt+N');
  });
});

describe('App starting a Quest', () => {
  const BRIEF = 'Fix the login test';

  /** A hub that lets a test deliver what the real one would. */
  function liveHub() {
    const changes = new Set<() => void>();
    const errors = new Set<(message: string, notSent?: boolean) => void>();
    const events = new Map<string, Envelope[]>();
    const hub = {
      ...fakeHub(),
      onChange: (listener: () => void) => {
        changes.add(listener);
        return () => changes.delete(listener);
      },
      onError: (listener: (message: string, notSent?: boolean) => void) => {
        errors.add(listener);
        return () => errors.delete(listener);
      },
      events: (session: string) => events.get(session) ?? NO_EVENTS,
    } as unknown as HubClient;
    const started = () =>
      (hub.send as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as { session: string; prompt: string };
    return {
      hub,
      started,
      /** The Kingdom reports the Quest running. */
      reportStarted: () => {
        const { session, prompt } = started();
        const envelope = { node: 'node-b', session, seq: 0, ts: 1, type: 'session.started', payload: { prompt } };
        events.set(session, [envelope as Envelope]);
        act(() => {
          for (const listener of changes) listener();
        });
      },
      fail: (message: string, notSent?: boolean) =>
        act(() => {
          for (const listener of errors) listener(message, notSent);
        }),
    };
  }

  async function atTheForm(hub: HubClient) {
    window.history.replaceState(null, '', '/#/k/node-b/new');
    render(<App hub={hub} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: '/home/me/code/app' } });
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: BRIEF } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
  }
  const prompt = () => screen.getByLabelText('Prompt') as HTMLTextAreaElement;

  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body = url === '/api/nodes' ? ['node-b'] : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('waits on the form, then opens the Quest and clears the brief once it has started', async () => {
    const { hub, reportStarted, started } = liveHub();
    await atTheForm(hub);
    expect(started()).toMatchObject({ type: 'session.start', prompt: BRIEF });
    expect(prompt().value).toBe(BRIEF);
    expect(prompt().disabled).toBe(true);

    reportStarted();
    expect(window.location.hash).toContain(started().session);
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(JSON.stringify(localStorage)).not.toContain(BRIEF);
    expect(JSON.stringify(localStorage)).not.toContain('/home/me/code/app');
  });

  it('stays on the form with the brief intact when the start fails, ready to try again', async () => {
    const { hub, fail } = liveHub();
    await atTheForm(hub);
    fail('could not create a worktree: not a git repository');
    expect(screen.getByText(/could not create a worktree/)).toBeTruthy();
    expect(prompt().value).toBe(BRIEF);
    expect(prompt().disabled).toBe(false);
    expect((screen.getByLabelText('Project') as HTMLInputElement).value).toBe('/home/me/code/app');
    expect(JSON.stringify(localStorage)).toContain(BRIEF);
    expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('gives up after a long silence from the Kingdom, and says so', async () => {
    const { hub } = liveHub();
    window.history.replaceState(null, '', '/#/k/node-b/new');
    render(<App hub={hub} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: '/home/me/code/app' } });
    fireEvent.change(screen.getByLabelText('Prompt'), { target: { value: BRIEF } });
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    act(() => vi.advanceTimersByTime(59_000));
    expect(prompt().disabled).toBe(true);
    act(() => vi.advanceTimersByTime(2_000));
    expect(prompt().disabled).toBe(false);
    expect(prompt().value).toBe(BRIEF);
    expect(screen.getByText(/didn.t answer/)).toBeTruthy();
  });

  it('opens the Quest if it starts after all, when an error was about something else', async () => {
    const { hub, fail, reportStarted, started } = liveHub();
    await atTheForm(hub);
    fail('a Quest elsewhere failed');
    reportStarted();
    expect(window.location.hash).toContain(started().session);
    expect(JSON.stringify(localStorage)).not.toContain(BRIEF);
  });

  it('leaves the start alone when the client only dropped stale commands', async () => {
    const { hub, fail } = liveHub();
    await atTheForm(hub);
    fail('Not sent while the hub was away: Stop', true);
    expect(prompt().disabled).toBe(true);
  });

  it('leaves a newer brief alone when a start lands late', async () => {
    const { hub, fail, reportStarted } = liveHub();
    await atTheForm(hub);
    fail('a Quest elsewhere failed');
    fireEvent.change(prompt(), { target: { value: 'A different brief' } });
    reportStarted();
    expect(prompt().value).toBe('A different brief');
    expect(JSON.stringify(localStorage)).toContain('A different brief');
  });

  it('does not pull the user off another page when the start lands', async () => {
    const { hub, reportStarted, started } = liveHub();
    await atTheForm(hub);
    fireEvent.click(within(screen.getByRole('tablist', { name: 'Kingdoms' })).getByRole('tab', { name: /node-b/ }));
    expect(window.location.hash).not.toContain('new');
    reportStarted();
    expect(window.location.hash).not.toContain(started().session);
    expect(JSON.stringify(localStorage)).not.toContain(BRIEF);
  });
});

describe('App file viewer', () => {
  const QUEST = '22222222-2222-4222-8222-222222222222';
  const REPLY: never[] = [
    {
      node: 'node-a',
      session: QUEST,
      seq: 0,
      ts: 0,
      type: 'claude.event',
      payload: {
        engine: 'claude',
        raw: { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'See `notes.md`.' }] } },
      },
    } as never,
  ];

  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const body = url === '/api/sessions' ? sessions : url === '/api/nodes' ? ['node-b', 'node-a'] : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('asks the Quest-s Kingdom for a file named in a reply and shows it, then closes on Esc', async () => {
    const readFile = vi.fn(async () => ({
      kind: 'file' as const,
      requestId: '33333333-3333-4333-8333-333333333333',
      ok: true,
      path: 'notes.md',
      content: '# Notes',
      size: 7,
    }));
    const hub = { ...fakeHub(), events: (session: string) => (session === QUEST ? REPLY : NO_EVENTS), readFile };
    render(<App hub={hub as unknown as HubClient} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.click(screen.getByRole('tab', { name: /private work/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'notes.md' }));
    });
    expect(readFile).toHaveBeenCalledWith(QUEST, 'notes.md');
    expect(screen.getByRole('heading', { name: 'Notes' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('heading', { name: 'Notes' })).toBeNull();
  });
});

describe('App: done until viewed', () => {
  const [build, work] = sessions;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '', '/#/airship');
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response(null, { status: 204 });
      const body =
        url === '/api/sessions'
          ? sessions
          : url === '/api/nodes'
            ? ['node-b', 'node-a']
            : url === '/api/unseen'
              ? [{ session: work!.id, node: work!.node, reason: 'done', at: 5 }]
              : [];
      return new Response(JSON.stringify(body), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  const tavern = () => within(screen.getByRole('region', { name: 'Tavern' }));
  const seenPosts = () =>
    fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST').map(([url]) => url);

  it('knows on load what finished since you last looked, and opening it tells the hub', async () => {
    await renderApp();
    const row = tavern().getByRole('button', { name: /private work/ });
    expect(row.querySelector('[data-unseen="done"]')).not.toBeNull();
    fireEvent.click(row);
    await waitFor(() => expect(seenPosts()).toEqual([`/api/sessions/${work!.id}/seen`]));
    fireEvent.click(screen.getByRole('button', { name: /Crystal Bridge/ }));
    expect(tavern().queryByRole('button', { name: /private work/ })).toBeNull();
  });

  it('drops it when you view it on another device', async () => {
    await renderApp();
    expect(tavern().getByRole('button', { name: /private work/ })).toBeTruthy();
    act(() => seenListener!(work!.id));
    expect(tavern().queryByRole('button', { name: /private work/ })).toBeNull();
  });

  it('marks a turn that finishes out of view, and marks one in view seen at once', async () => {
    await renderApp();
    act(() => {
      attentionListener!({
        kind: 'attention',
        node: build!.node,
        session: build!.id,
        label: 'fix the build',
        reason: 'failed',
      });
    });
    expect(
      tavern()
        .getByRole('button', { name: /fix the build/ })
        .querySelector('[data-unseen="failed"]'),
    ).not.toBeNull();
    expect(seenPosts()).toEqual([]);

    fireEvent.click(tavern().getByRole('button', { name: /fix the build/ }));
    await waitFor(() => expect(seenPosts()).toEqual([`/api/sessions/${build!.id}/seen`]));
    act(() => {
      attentionListener!({
        kind: 'attention',
        node: build!.node,
        session: build!.id,
        label: 'fix the build',
        reason: 'done',
      });
    });
    await waitFor(() => expect(seenPosts()).toHaveLength(2));
  });
});

describe('App Close offers Record its Deeds', () => {
  const quest = sessions[0]!;
  const envelopes = [
    { node: 'node-b', session: quest.id, seq: 0, ts: 0, type: 'session.started', cwd: '/w', prompt: 'p', label: 'p' },
    { node: 'node-b', session: quest.id, seq: 1, ts: 1, type: 'turn.finished' },
  ] as unknown as Envelope[];
  /** `engines: 'unread'` fails `/api/engines`, so the Kingdom's row hasn't come yet. */
  const open = async (deeds?: boolean, engines: 'listed' | 'unread' = 'listed', offline = false) => {
    localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/engines' && engines === 'unread') return new Response('', { status: 503 });
        const body =
          url === '/api/sessions'
            ? sessions
            : url === '/api/nodes'
              ? offline
                ? ['node-a']
                : ['node-b', 'node-a']
              : url === '/api/engines'
                ? offline
                  ? []
                  : [{ node: 'node-b', engines: [], ...(deeds === undefined ? {} : { deeds }) }]
                : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    const hub = { ...fakeHub(), events: () => envelopes } as unknown as HubClient;
    window.history.replaceState(null, '', `/#/k/node-b/q/${quest.id}`);
    render(<App hub={hub} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    return hub;
  };
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('sends Record its Deeds with Close', async () => {
    const hub = await open(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close session' }));
    expect(hub.send).toHaveBeenCalledWith({ type: 'session.close', session: quest.id, deeds: true });
    cleanup();
    const second = await open(true);
    fireEvent.click(screen.getByLabelText('Record its Deeds'));
    fireEvent.click(screen.getByRole('button', { name: 'Close session' }));
    expect(second.send).toHaveBeenCalledWith({ type: 'session.close', session: quest.id });
  });

  it('greys the choice for a Kingdom that does not offer it', async () => {
    await open();
    expect((screen.getByLabelText('Record its Deeds') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText('This Kingdom is too old to record Deeds at Close.')).toBeTruthy();
  });

  it('offers the choice until the Kingdom’s engines row has come', async () => {
    await open(undefined, 'unread');
    expect((screen.getByLabelText('Record its Deeds') as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByText('This Kingdom is too old to record Deeds at Close.')).toBeNull();
  });

  it('greys the choice while the Quest’s Kingdom is offline, saying so', async () => {
    await open(undefined, 'listed', true);
    expect((screen.getByLabelText('Record its Deeds') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText('node-b is offline: it can’t record Deeds at Close.')).toBeTruthy();
  });
});

describe('App Deeds chips', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('keeps every project chip after a Quest is opened and closed with one chosen', async () => {
    localStorage.clear();
    const quest = sessions[0]!;
    const rows = [
      { id: `turn:${quest.id}:1`, kind: 'turn', at: Date.now() - 1000, session: quest.id, project: '/r/lantern' },
      { id: 'turn:other:1', kind: 'turn', at: Date.now() - 2000, session: 'other', project: '/r/forge' },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const project = /project=([^&]+)/.exec(url)?.[1];
        const body = url.startsWith('/api/nodes/node-b/deeds')
          ? { deeds: project ? rows.filter((r) => r.project === decodeURIComponent(project)) : rows }
          : url === '/api/sessions'
            ? sessions
            : url === '/api/nodes'
              ? ['node-b', 'node-a']
              : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    window.history.replaceState(null, '', '/#/k/node-b');
    await renderApp();
    const chips = async () => {
      const [group] = await screen.findAllByRole('group', { name: 'Filter by project' });
      return within(group!)
        .getAllByRole('button')
        .map((b) => b.title)
        .filter(Boolean)
        .sort();
    };
    expect(await chips()).toEqual(['/r/forge', '/r/lantern']);
    const [group] = screen.getAllByRole('group', { name: 'Filter by project' });
    fireEvent.click(within(group!).getByRole('button', { name: /lantern/ }));
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /lantern/, pressed: true }).length).toBeGreaterThan(0),
    );

    fireEvent.click(screen.getAllByRole('button', { name: 'Open Quest' })[0]!);
    await waitFor(() => expect(screen.queryAllByRole('group', { name: 'Filter by project' })).toHaveLength(0));
    // Back to the Castle, by its tab beside the Quest's.
    const kingdoms = screen.getByRole('tablist', { name: 'Kingdoms' });
    const castle = screen.getAllByRole('tab', { name: /node-b/ }).find((tab) => !kingdoms.contains(tab))!;
    fireEvent.click(castle);
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /lantern/, pressed: true }).length).toBeGreaterThan(0),
    );
    expect(await chips()).toEqual(['/r/forge', '/r/lantern']);
  });
});

describe('App Library (#290)', () => {
  const QUEST = '22222222-2222-4222-8222-222222222222';
  const VERSION = { size: 3, mtimeMs: 1, hash: 'a'.repeat(64) };
  const listing = {
    entries: [
      { path: 'notes', kind: 'folder' },
      { path: 'notes/Ops.md', kind: 'md', mtimeMs: 2 },
    ],
  };
  const opsTome = {
    tome: {
      path: 'notes/Ops.md',
      kind: 'md',
      content: '# Ops runbook',
      encoding: 'utf8',
      truncated: false,
      version: VERSION,
    },
  };

  function serve(withLibrary: boolean, patrols?: object) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const at = new URL(url, 'http://hub');
        const body =
          url === '/api/sessions'
            ? sessions
            : url === '/api/nodes'
              ? ['node-b', 'node-a']
              : url === '/api/engines'
                ? [
                    { node: 'node-a', engines: ['claude'], ...(withLibrary ? { library: { dir: '/m/library' } } : {}) },
                    { node: 'node-b', engines: ['claude'] },
                  ]
                : at.pathname === '/api/nodes/node-a/patrols' && patrols
                  ? patrols
                  : at.pathname === '/api/nodes/node-a/library'
                    ? listing
                    : at.pathname === '/api/nodes/node-a/library/tome'
                      ? opsTome
                      : at.pathname === '/api/nodes/node-a/library/backlinks'
                        ? { backlinks: [] }
                        : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
  }

  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('gives a Kingdom that takes Patrols a Watchtower tab, whose view survives a reload', async () => {
    serve(false, { patrols: [], editable: true });
    window.history.replaceState(null, '', '/#/k/node-a');
    await renderApp();
    const strip = screen.getByRole('tablist', { name: 'Quests' });
    fireEvent.click(await within(strip).findByRole('tab', { name: 'Watchtower' }));
    expect(window.location.hash).toBe('#/k/node-a/w');
    expect(await screen.findByRole('button', { name: /New Patrol/ })).toBeTruthy();

    cleanup();
    await renderApp();
    expect(await screen.findByRole('tab', { name: 'Watchtower', selected: true })).toBeTruthy();
    expect(await screen.findByRole('button', { name: /New Patrol/ })).toBeTruthy();
  });

  it('gives a Kingdom with a Library its tab, whose view survives a reload, and Back returns to the Castle', async () => {
    serve(true);
    window.history.replaceState(null, '', '/#/k/node-a');
    await renderApp();
    const strip = screen.getByRole('tablist', { name: 'Quests' });
    fireEvent.click(await within(strip).findByRole('tab', { name: /Library/ }));
    expect(window.location.hash).toBe('#/k/node-a/l');
    fireEvent.click(await screen.findByRole('treeitem', { name: /Ops/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Ops runbook' })).toBeTruthy();
    expect(window.location.hash).toBe('#/k/node-a/l/notes/Ops.md');

    cleanup();
    await renderApp();
    expect(await screen.findByRole('heading', { level: 1, name: 'Ops runbook' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Library/, selected: true })).toBeTruthy();

    fireEvent.click(within(screen.getByRole('tablist', { name: 'Quests' })).getByRole('tab', { name: 'node-a' }));
    expect(window.location.hash).toBe('#/k/node-a');
    await act(async () => {
      window.history.back();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(window.location.hash).toBe('#/k/node-a/l/notes/Ops.md');
    expect(await screen.findByRole('heading', { level: 1, name: 'Ops runbook' })).toBeTruthy();
  });

  it('has no Library tab for a Kingdom without one', async () => {
    serve(false);
    window.history.replaceState(null, '', '/#/k/node-a');
    await renderApp();
    const strip = screen.getByRole('tablist', { name: 'Quests' });
    expect(within(strip).queryByRole('tab', { name: /Library/ })).toBeNull();
  });

  it('opens a Scroll under the Library folder as a Tome', async () => {
    serve(true);
    const REPLY = [
      {
        node: 'node-a',
        session: QUEST,
        seq: 0,
        ts: 0,
        type: 'claude.event',
        payload: {
          engine: 'claude',
          raw: {
            type: 'assistant',
            message: { id: 'm1', content: [{ type: 'text', text: 'See `library/notes/Ops.md`.' }] },
          },
        },
      },
    ];
    const readFile = vi.fn(async () => ({
      kind: 'file' as const,
      requestId: '33333333-3333-4333-8333-333333333333',
      ok: true,
      path: 'library/notes/Ops.md',
      content: '# Ops runbook',
      size: 13,
    }));
    const hub = { ...fakeHub(), events: (session: string) => (session === QUEST ? REPLY : NO_EVENTS), readFile };
    render(<App hub={hub as unknown as HubClient} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.click(screen.getByRole('tab', { name: /private work/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'library/notes/Ops.md' }));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open in the Library' }));
    expect(window.location.hash).toBe('#/k/node-a/l/notes/Ops.md');
    expect(await screen.findByRole('tab', { name: /Library/, selected: true })).toBeTruthy();
  });

  describe('a file named in a reply', () => {
    const named = async (path: string, answer: object) => {
      serve(true);
      window.history.replaceState(null, '', `/#/k/node-a/q/${QUEST}`);
      const events = [
        {
          node: 'node-a',
          session: QUEST,
          seq: 0,
          ts: 0,
          type: 'claude.event',
          payload: {
            engine: 'claude',
            raw: { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: `See \`${path}\`.` }] } },
          },
        },
      ];
      const readFile = vi.fn(async () => answer);
      const hub = { ...fakeHub(), events: (one: string) => (one === QUEST ? events : NO_EVENTS), readFile };
      render(<App hub={hub as unknown as HubClient} />);
      fireEvent.click(await screen.findByRole('button', { name: path }));
      return readFile;
    };

    it('opens the Library at once for a path written in full under it', async () => {
      const readFile = await named('/m/library/notes/Ops.md', { ok: false });
      expect(await screen.findByRole('heading', { level: 1, name: 'Ops runbook' })).toBeTruthy();
      expect(window.location.hash).toBe('#/k/node-a/l/notes/Ops.md');
      expect(readFile).not.toHaveBeenCalled();
    });

    it('opens a Tome for a relative path the Quest’s folder doesn’t have', async () => {
      await named('notes/Ops.md', { ok: false, reason: 'no such file' });
      expect(await screen.findByRole('heading', { level: 1, name: 'Ops runbook' })).toBeTruthy();
      expect(window.location.hash).toBe('#/k/node-a/l/notes/Ops.md');
    });

    it('keeps to the Quest’s own file when there is one', async () => {
      await named('notes/Ops.md', { ok: true, path: 'notes/Ops.md', content: '# Mine', size: 6 });
      expect(await screen.findByRole('heading', { name: 'Mine' })).toBeTruthy();
      expect(window.location.hash).toBe(`#/k/node-a/q/${QUEST}`);
    });

    it('says why when neither has it', async () => {
      await named('src/gone.ts', { ok: false, reason: 'no such file' });
      expect(await screen.findByText(/Can't open this file: no such file/)).toBeTruthy();
    });
  });
});

describe('App Watchtower', () => {
  const RUN = '33333333-3333-4333-8333-333333333333';
  const EVENT = '55555555-5555-4555-8555-555555555555';
  const schedule = { cron: '0 3 * * *', timezone: 'UTC' };
  const backup = { id: 'backup', manifest: { name: 'Backup check', schedule, script: { command: ['./check.sh'] } } };
  const scout = {
    id: 'quests',
    fresh: 0,
    manifest: {
      name: 'Quest Board',
      schedule,
      collect: { command: ['./collect.sh'] },
      view: 'list',
      actions: { fix: { kind: 'quest', label: 'Fix it', prompt: 'fix.md', project: '~/code/app' } },
      defaults: ['fix'],
    },
  };
  const board = {
    scout: 'quests',
    runs: [],
    items: [{ id: '1', title: 'Flaky retry loop', state: 'seen', firstSeen: 0, changedAt: 0 }],
  };
  const posted: string[] = [];

  function serve(patrols: object) {
    posted.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') posted.push(url);
        const path = new URL(url, 'http://hub').pathname;
        const answers: Record<string, unknown> = {
          '/api/sessions': sessions,
          '/api/nodes': ['node-b', 'node-a'],
          '/api/nodes/node-b/patrols': patrols,
          '/api/nodes/node-b/patrols/backup': {
            runs: [{ id: RUN, startedAt: 1, trigger: 'schedule', outcome: 'failed' }],
          },
          '/api/nodes/node-b/calendar': {
            entries: [
              { key: 'run', source: 'patrols', title: 'Backup check', start: Date.now(), patrol: 'backup', run: RUN },
              {
                key: 'f',
                source: 'events',
                title: 'Focus',
                start: Date.now(),
                end: Date.now() + 1,
                event: EVENT,
                project: '/code/app',
              },
            ],
            events: [
              {
                id: EVENT,
                title: 'Focus',
                project: '/code/app',
                when: { date: '2026-12-21', days: 1 },
                notes: '',
                by: 'you',
                created: 0,
                updated: 0,
              },
            ],
            frequent: [],
          },
          '/api/nodes/node-b/scouts': { scouts: [scout] },
          '/api/nodes/node-b/scouts/quests': board,
          '/api/nodes/node-b/deeds': {
            deeds: [
              { id: `run:${RUN}`, kind: 'run', at: Date.now() - 1000, patrol: 'backup', run: RUN, outcome: 'failed' },
            ],
          },
        };
        const drafted = init?.method === 'POST' && path.endsWith('/draft');
        const body = drafted
          ? { draft: { project: '~/code/app', promptText: 'Fix the loop.' } }
          : (answers[path] ?? []);
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
  }

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '', '/#/k/node-b');
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('runs a Patrol from the wide copy, leaves the phone’s read-only, and marks the tab', async () => {
    serve({ patrols: [{ ...backup, failures: 1 }], editable: false });
    await renderApp();
    fireEvent.click(await screen.findByRole('tab', { name: 'Watchtower, 1 needs a look' }));
    const [wide, phone] = screen.getAllByRole('region', { name: 'Watchtower' });
    expect(wide!.parentElement!.className).toBe('hidden md:block');
    expect(phone!.parentElement!.className).toBe('md:hidden');
    expect(within(phone!).queryByRole('button', { name: /Run now|Pause|Delete/ })).toBeNull();
    fireEvent.click(within(wide!).getByRole('button', { name: /Run now/ }));
    await waitFor(() => expect(posted).toContain('/api/nodes/node-b/patrols/backup/run'));
  });

  it('gives a Kingdom a Calendar tab, whose Patrols open in the Watchtower and which survives a reload', async () => {
    serve({ patrols: [backup], editable: false });
    await renderApp();
    fireEvent.click(await screen.findByRole('tab', { name: 'Calendar' }));
    expect(window.location.hash).toBe('#/k/node-b/c');
    fireEvent.click(await screen.findByRole('button', { name: /^Backup check/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Open run' }));
    expect(window.location.hash).toBe('#/k/node-b/w');
    // On that Patrol's runs, which a Watchtower opened by its tab keeps shut.
    expect((await screen.findAllByRole('button', { name: 'Hide runs' })).length).toBeGreaterThan(0);

    cleanup();
    window.history.replaceState(null, '', '/#/k/node-b/c');
    await renderApp();
    expect(await screen.findByRole('tab', { name: 'Calendar', selected: true })).toBeTruthy();
    expect(await screen.findByRole('button', { name: /^Backup check/ })).toBeTruthy();
  });

  it('starts New Quest in a Calendar event’s folder', async () => {
    serve({ patrols: [], editable: false });
    await renderApp();
    fireEvent.click(await screen.findByRole('tab', { name: 'Calendar' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Focus/ }));
    fireEvent.click(screen.getByRole('button', { name: 'New Quest here' }));
    expect(screen.getByRole<HTMLInputElement>('combobox', { name: 'Project' }).value).toBe('/code/app');
  });

  it('has no Watchtower tab on a Kingdom with no Patrols that takes none from the app', async () => {
    serve({ patrols: [], editable: false });
    await renderApp();
    await screen.findByRole('tab', { name: 'Quest Board' });
    expect(screen.queryByRole('tab', { name: /Watchtower/ })).toBeNull();
  });

  it('opens a run from the Deeds feed, and afterwards still opens a Board’s draft', async () => {
    serve({ patrols: [backup], editable: true });
    await renderApp();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Run log' }))[0]!);
    expect(window.location.hash).toBe('#/k/node-b/w');
    expect((await screen.findAllByRole('region', { name: 'Backup check runs' })).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('tab', { name: 'Quest Board' }));
    fireEvent.click((await screen.findAllByRole('button', { name: 'Patrol this: Fix it' }))[0]!);
    await screen.findByDisplayValue('Fix the loop.');
    // Settled: the form's first render comes before the effects that could close it again.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getByDisplayValue('Fix the loop.')).toBeTruthy();
    expect(window.location.hash).toBe('#/k/node-b/w');
    expect(screen.queryByRole('region', { name: 'Backup check runs' })).toBeNull();
  });
});
