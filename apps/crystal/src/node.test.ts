import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import { createServer as createNetServer, type AddressInfo, type Socket } from 'node:net';
import {
  MAX_CLI_UPDATE_REASON,
  MAX_TALLY_LINK,
  NodeError,
  type Effort,
  type HubScoutAction,
  type HubScoutQuest,
} from '@crystal-bridge/protocol';
import { WebSocketServer } from 'ws';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionDecision, PermissionRequest } from './permissions.js';
import { createLibrary, type Library } from './library.js';
import { startNode, surviveRejections, type CrystalNode, type SessionFactory, type SessionLike } from './node.js';
import type { ActResult, QuestStart } from './scouts.js';

// One temp root per run, removed at the end, so the suite leaves nothing behind (#323).
const testRoot = mkdtempSync(join(tmpdir(), 'cb-node-tests-'));
afterAll(() => rmSync(testRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

// Captured before any test fakes the global timers, so test-side waits for real socket I/O
// keep working even while a test is driving reconnection with `vi.useFakeTimers()`.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realClearTimeout = globalThis.clearTimeout.bind(globalThis);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => realSetTimeout(resolve, ms));
}

class FakeSession extends EventEmitter implements SessionLike {
  start = vi.fn((_prompt: string) => {});
  send = vi.fn((_text: string) => {});
  interrupt = vi.fn(() => {});
  close = vi.fn(() => {});
  stopped = vi.fn(() => this.stoppedPromise);
  stoppedPromise: Promise<void> = Promise.resolve();
  busy = false;
  busyReason: string | undefined = undefined;
  setMode = vi.fn((_mode: string) => {});
}

interface ConnRecorder {
  socket: import('ws').WebSocket;
  frames: Record<string, unknown>[];
  emitter: EventEmitter;
  authorization: string | undefined;
}

interface ServerHarness {
  httpServer: HttpServer;
  wss: WebSocketServer;
  url: string;
  connections: ConnRecorder[];
  connectionEmitter: EventEmitter;
  rejectNextConnections: number;
}

function startHarness(): Promise<ServerHarness> {
  return new Promise((resolve) => {
    const httpServer = createServer();
    const wss = new WebSocketServer({ server: httpServer, path: '/node' });
    const connections: ConnRecorder[] = [];
    const connectionEmitter = new EventEmitter();
    const harness: ServerHarness = {
      httpServer,
      wss,
      url: '',
      connections,
      connectionEmitter,
      rejectNextConnections: 0,
    };

    // Raw TCP connections, before any WebSocket handshake: used to simulate a node whose
    // reconnect attempt fails outright (destroyed before `open` could ever fire).
    httpServer.on('connection', (socket) => {
      if (harness.rejectNextConnections > 0) {
        harness.rejectNextConnections--;
        socket.destroy();
      }
    });

    wss.on('connection', (socket, req) => {
      const frames: Record<string, unknown>[] = [];
      const emitter = new EventEmitter();
      socket.on('message', (data) => {
        const frame = JSON.parse(data.toString()) as Record<string, unknown>;
        frames.push(frame);
        emitter.emit('frame', frame);
      });
      const recorder: ConnRecorder = { socket, frames, emitter, authorization: req.headers.authorization };
      connections.push(recorder);
      connectionEmitter.emit('connection');
    });

    httpServer.listen(0, '127.0.0.1', () => {
      const address = httpServer.address() as AddressInfo;
      harness.url = `ws://127.0.0.1:${address.port}/node`;
      resolve(harness);
    });
  });
}

function nextConnection(harness: ServerHarness, afterIndex: number): Promise<ConnRecorder> {
  const existing = harness.connections[afterIndex];
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve) => {
    harness.connectionEmitter.once('connection', () => {
      resolve(harness.connections[afterIndex]!);
    });
  });
}

/** Waits for a frame matching `predicate`, starting the search at `fromIndex` in `conn.frames`. */
function waitForNewFrame(
  conn: ConnRecorder,
  fromIndex: number,
  predicate: (frame: Record<string, unknown>) => boolean,
  timeoutMs = 2000,
): Promise<Record<string, unknown>> {
  for (let i = fromIndex; i < conn.frames.length; i++) {
    const frame = conn.frames[i]!;
    if (predicate(frame)) return Promise.resolve(frame);
  }
  return new Promise((resolve, reject) => {
    const timer = realSetTimeout(() => {
      conn.emitter.off('frame', handler);
      reject(new Error('timed out waiting for frame'));
    }, timeoutMs);
    function handler(frame: Record<string, unknown>): void {
      if (predicate(frame)) {
        realClearTimeout(timer);
        conn.emitter.off('frame', handler);
        resolve(frame);
      }
    }
    conn.emitter.on('frame', handler);
  });
}

function waitForFrame(
  conn: ConnRecorder,
  predicate: (frame: Record<string, unknown>) => boolean,
  timeoutMs = 2000,
): Promise<Record<string, unknown>> {
  return waitForNewFrame(conn, 0, predicate, timeoutMs);
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  for (let waited = 0; !predicate(); waited += 10) {
    if (waited > timeoutMs) throw new Error('timed out waiting for condition');
    await delay(10);
  }
}

async function closeHarness(harness: ServerHarness): Promise<void> {
  for (const conn of harness.connections) conn.socket.terminate();
  await new Promise<void>((resolve) => harness.wss.close(() => resolve()));
  await new Promise<void>((resolve) => harness.httpServer.close(() => resolve()));
}

const PERMISSION_URL_BASE = 'http://127.0.0.1:9999';

describe('startNode', () => {
  let harness: ServerHarness;
  let sessionFactory: SessionFactory;
  let created: Array<{
    opts: {
      session: string;
      cwd: string;
      permissionUrl: string;
      permissionMode?: string;
      forkFrom?: string;
      engine?: string;
    };
    fake: FakeSession;
  }>;
  let permissionServer: { url(session: string): string };
  let node: CrystalNode | undefined;

  beforeEach(async () => {
    harness = await startHarness();
    created = [];
    sessionFactory = vi.fn((opts) => {
      const fake = new FakeSession();
      created.push({ opts, fake });
      return fake;
    });
    permissionServer = { url: (session: string) => `${PERMISSION_URL_BASE}/mcp/${session}` };
  });

  afterEach(async () => {
    node?.close();
    node = undefined;
    await closeHarness(harness);
  });

  it('logs reaching the hub, so a slow connection doesn’t look like a late rebuild', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    createNode();
    await nextConnection(harness, 0);
    await vi.waitFor(() => expect(errors).toHaveBeenCalledWith('[crystal:node] connected to the hub'));
    errors.mockRestore();
  });

  it('tells the hub its agent CLI version on connecting', async () => {
    createNode({ cliVersion: async () => '2.1.314' });
    const conn = await nextConnection(harness, 0);
    expect(await waitForFrame(conn, (frame) => frame.kind === 'cli')).toEqual({ kind: 'cli', version: '2.1.314' });
  });

  describe('changing effort', () => {
    const SESSION = '44444444-4444-4444-8444-444444444444';
    const fakeWith = (setEffort: (effort?: Effort) => void): SessionLike => ({
      start() {},
      send() {},
      interrupt() {},
      setMode() {},
      close() {},
      busy: false,
      on() {},
      setEffort,
    });
    const hello = async () => {
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      return conn;
    };

    it('applies it to the session and records it, so the hub and every device follow', async () => {
      const setEffort = vi.fn();
      createNode({ sessionFactory: () => fakeWith(setEffort) });
      const conn = await hello();
      conn.socket.send(
        JSON.stringify({ type: 'session.start', node: 'test', session: SESSION, cwd: tmpdir(), prompt: 'p' }),
      );
      await waitForFrame(conn, (frame) => frame.type === 'session.started');
      conn.socket.send(JSON.stringify({ type: 'session.effort', session: SESSION, effort: 'low' }));
      expect(await waitForFrame(conn, (frame) => frame.type === 'session.effort')).toMatchObject({
        session: SESSION,
        payload: { effort: 'low' },
      });
      expect(setEffort).toHaveBeenCalledWith('low');
    });

    it('rebuilds a session it lost to a restart, numbering on from what the hub holds', async () => {
      const setEffort = vi.fn();
      const factory = vi.fn(() => fakeWith(setEffort));
      createNode({ sessionFactory: factory });
      const conn = await hello();
      conn.socket.send(
        JSON.stringify({
          type: 'session.effort',
          session: SESSION,
          resume: { cwd: tmpdir(), nextSeq: 7, effort: 'high' },
        }),
      );
      expect(await waitForFrame(conn, (frame) => frame.type === 'session.effort')).toMatchObject({
        seq: 7,
        payload: {},
      });
      expect(factory).toHaveBeenCalledWith(expect.objectContaining({ effort: 'high' }));
      expect(setEffort).toHaveBeenCalledWith(undefined);
    });

    it('says so for a session it can’t find', async () => {
      createNode();
      const conn = await hello();
      conn.socket.send(JSON.stringify({ type: 'session.effort', session: SESSION, effort: 'low' }));
      expect(await waitForFrame(conn, (frame) => frame.kind === 'node-error')).toMatchObject({
        message: expect.stringContaining('unknown session'),
      });
    });
  });

  describe('answering a terminal', () => {
    const SESSION = '22222222-2222-4222-8222-222222222222';

    it('passes keys to the session, and says so for one with no terminal', async () => {
      const keys = vi.fn();
      const fake: SessionLike = {
        start() {},
        send() {},
        interrupt() {},
        setMode() {},
        close() {},
        busy: false,
        on() {},
        keys,
      };
      createNode({ sessionFactory: () => fake });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      conn.socket.send(
        JSON.stringify({ type: 'session.start', node: 'test', session: SESSION, cwd: tmpdir(), prompt: 'hi' }),
      );
      await delay(20);
      conn.socket.send(JSON.stringify({ type: 'session.keys', session: SESSION, keys: '1' }));
      await waitUntil(() => keys.mock.calls.length > 0);
      expect(keys).toHaveBeenCalledWith({ keys: '1' });

      conn.socket.send(
        JSON.stringify({ type: 'session.keys', session: '33333333-3333-4333-8333-333333333333', retype: true }),
      );
      expect(await waitForFrame(conn, (frame) => frame.kind === 'node-error')).toMatchObject({
        message: expect.stringContaining('no terminal'),
      });
    });
  });

  describe('updating this Kingdom', () => {
    it('offers it in hello only when it can, and passes on the version the hub names', async () => {
      const onKingdomVersion = vi.fn();
      createNode({ onKingdomVersion });
      const conn = await nextConnection(harness, 0);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'hello')).toMatchObject({ selfUpdate: true });
      conn.socket.send(JSON.stringify({ kind: 'kingdom-version', version: '1.2.3' }));
      await waitUntil(() => onKingdomVersion.mock.calls.length > 0);
      expect(onKingdomVersion).toHaveBeenCalledWith('1.2.3');
    });

    it('passes on that the hub names nothing', async () => {
      const onKingdomVersion = vi.fn();
      createNode({ onKingdomVersion });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      conn.socket.send(JSON.stringify({ kind: 'kingdom-version' }));
      await waitUntil(() => onKingdomVersion.mock.calls.length > 0);
      expect(onKingdomVersion).toHaveBeenCalledWith(undefined);
    });

    it('stays quiet about it when it cannot, as a deployed or npm-installed Kingdom does', async () => {
      createNode();
      const conn = await nextConnection(harness, 0);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'hello')).not.toHaveProperty('selfUpdate');
    });

    it('ignores a version it can’t make a safe path from', async () => {
      const onKingdomVersion = vi.fn();
      createNode({ onKingdomVersion });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      conn.socket.send(JSON.stringify({ kind: 'kingdom-version', version: '../../evil' }));
      conn.socket.send(JSON.stringify({ kind: 'kingdom-version', version: '1.0.0' }));
      await waitUntil(() => onKingdomVersion.mock.calls.length > 0);
      expect(onKingdomVersion.mock.calls).toEqual([['1.0.0']]);
    });

    it('tells the hub how it’s going', async () => {
      const crystal = createNode({ onKingdomVersion: () => undefined });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      crystal.reportSelfUpdate({ version: '1.2.3', state: 'failed', reason: 'x'.repeat(5000) });
      const frame = await waitForFrame(conn, (f) => f.kind === 'self-update');
      expect(frame).toMatchObject({ version: '1.2.3', state: 'failed' });
      expect((frame as { reason: string }).reason).toHaveLength(MAX_CLI_UPDATE_REASON);
    });
  });

  describe('Summons', () => {
    const cast = {
      id: '11111111-1111-4111-8111-111111111111',
      session: '22222222-2222-4222-8222-222222222222',
      summon: 'render',
      name: 'encode',
      command: 'encode all',
      onFinish: 'notify' as const,
      state: 'running' as const,
      startedAt: 1,
      logTail: '',
    };

    it('tells the hub its Summons and every Cast on each connect, so nothing is lost to a drop', async () => {
      createNode({ summons: { list: () => [{ name: 'here', local: true }, { name: 'render' }], casts: () => [cast] } });
      const conn = await nextConnection(harness, 0);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'summons')).toMatchObject({
        summons: [{ name: 'here', local: true }, { name: 'render' }],
      });
      expect(await waitForFrame(conn, (frame) => frame.kind === 'cast')).toMatchObject({ cast });
    });

    it('passes on a Cast that changed', async () => {
      const crystal = createNode({});
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      crystal.reportCast({ ...cast, state: 'succeeded', exitCode: 0 });
      expect(await waitForFrame(conn, (frame) => frame.kind === 'cast')).toMatchObject({ cast: { exitCode: 0 } });
    });

    it('passes on a changed machine list', async () => {
      const crystal = createNode({});
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      crystal.reportSummons([{ name: 'here', local: true }]);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'summons')).toMatchObject({
        summons: [{ name: 'here', local: true }],
      });
    });
  });

  describe('Patrols', () => {
    const patrol = {
      id: 'sweep',
      nextRunAt: 1,
      manifest: {
        name: 'Sweep',
        schedule: { cron: '0 * * * *', timezone: 'UTC' },
        quest: { project: '/repo', promptText: 'Sweep.' },
      },
    };
    const RUN = '55555555-5555-4555-8555-555555555555';
    const run = { id: RUN, startedAt: 1, trigger: 'schedule', outcome: 'running' };
    const fakePatrols = (fromApp = true) => ({
      list: () => [patrol],
      recent: () => [{ kind: 'patrol-run' as const, patrol: 'sweep', run }],
      runNow: vi.fn(),
      change: vi.fn(async (): Promise<{ ok: true } | { ok: false; reason: string }> => ({ ok: true })),
      questEnded: vi.fn(),
      fromApp: () => fromApp,
    });
    const hello = async (index = 0) => {
      const conn = await nextConnection(harness, index);
      return { conn, hello: await waitForFrame(conn, (frame) => frame.kind === 'hello') };
    };
    const start = {
      cwd: '/repo',
      prompt: 'Sweep the deps.',
      mode: 'auto' as const,
      effort: 'high' as const,
      session: randomUUID(),
      link: { patrol: 'sweep', run: RUN },
      waitForYouMs: 60_000,
    };

    it('says in hello that it runs Patrols, and whether it takes them from the app', async () => {
      createNode({});
      expect((await hello(0)).hello.patrols).toBeUndefined();
      await node!.close();
      createNode({ patrols: fakePatrols(false) });
      const { hello: second } = await hello(1);
      expect(second.patrols).toBe(true);
      expect(second.patrolsFromApp).toBe(false);
    });

    it('tells the hub its Patrols, then their latest runs, on each connect', async () => {
      createNode({ patrols: fakePatrols() });
      const conn = await nextConnection(harness, 0);
      const list = await waitForFrame(conn, (frame) => frame.kind === 'patrols');
      expect(list).toEqual({ kind: 'patrols', patrols: [patrol] });
      expect(await waitForFrame(conn, (frame) => frame.kind === 'patrol-run')).toEqual({
        kind: 'patrol-run',
        patrol: 'sweep',
        run,
      });
      // The hub keeps runs only for Patrols it has listed.
      expect(conn.frames.findIndex((frame) => frame.kind === 'patrols')).toBeLessThan(
        conn.frames.findIndex((frame) => frame.kind === 'patrol-run'),
      );
    });

    it('runs a Patrol on Run now, and answers a change with its result', async () => {
      const patrols = fakePatrols();
      patrols.change.mockResolvedValueOnce({ ok: false, reason: 'a script Patrol is changed only in its file' });
      createNode({ patrols });
      const { conn } = await hello();
      conn.socket.send(JSON.stringify({ kind: 'patrol-run-now', patrol: 'sweep' }));
      await vi.waitFor(() => expect(patrols.runNow).toHaveBeenCalledWith('sweep'));
      const requestId = randomUUID();
      conn.socket.send(JSON.stringify({ kind: 'patrol-change', requestId, patrol: 'sweep', change: { op: 'pause' } }));
      expect(await waitForFrame(conn, (frame) => frame.kind === 'patrol-changed')).toEqual({
        kind: 'patrol-changed',
        requestId,
        ok: false,
        reason: 'a script Patrol is changed only in its file',
      });
      expect(patrols.change).toHaveBeenCalledWith('sweep', { op: 'pause' });
    });

    it('says in hello that it previews schedules, and answers a preview with times or why not', async () => {
      createNode({ patrols: fakePatrols() });
      const { conn, hello: said } = await hello();
      expect(said.patrolPreview).toBe(true);
      const requestId = randomUUID();
      const schedule = { once: '2999-01-01T09:00', timezone: 'UTC' };
      conn.socket.send(JSON.stringify({ kind: 'patrol-preview', requestId, schedule, count: 3 }));
      expect(await waitForFrame(conn, (frame) => frame.kind === 'patrol-previewed')).toEqual({
        kind: 'patrol-previewed',
        requestId,
        times: [Date.parse('2999-01-01T09:00:00Z')],
      });
      const second = randomUUID();
      const bad = { cron: '0 9 * * *', timezone: 'Mars/Base' };
      conn.socket.send(JSON.stringify({ kind: 'patrol-preview', requestId: second, schedule: bad, count: 3 }));
      expect(
        await waitForFrame(conn, (frame) => frame.kind === 'patrol-previewed' && frame.requestId === second),
      ).toEqual({ kind: 'patrol-previewed', requestId: second, reason: expect.stringMatching(/no time zone/) });
    });

    it('answers a change that threw, with why', async () => {
      const patrols = fakePatrols();
      patrols.change.mockRejectedValueOnce(new Error('disk full'));
      createNode({ patrols });
      const { conn } = await hello();
      const requestId = randomUUID();
      conn.socket.send(JSON.stringify({ kind: 'patrol-change', requestId, patrol: 'sweep', change: { op: 'delete' } }));
      expect(await waitForFrame(conn, (frame) => frame.kind === 'patrol-changed')).toEqual({
        kind: 'patrol-changed',
        requestId,
        ok: false,
        reason: 'the change failed: disk full',
      });
    });

    it('starts a Patrol’s Quest marked with its run, and reports how its first turn ended, once', async () => {
      const patrols = fakePatrols();
      const crystal = createNode({ patrols });
      const { conn } = await hello();
      const started = await crystal.startPatrolQuest({ ...start, session: randomUUID() });
      expect(started.ok).toBe(true);
      const session = started.ok ? started.session : '';
      const frame = await waitForFrame(conn, (f) => f.type === 'session.started');
      expect(frame.session).toBe(session);
      expect(frame.payload).toMatchObject({ cwd: '/repo', prompt: 'Sweep the deps.', mode: 'auto', effort: 'high' });
      expect((frame.payload as { patrol: unknown }).patrol).toEqual({ patrol: 'sweep', run: RUN });
      const fake = created.at(-1)!.fake;
      expect(fake.start).toHaveBeenCalledWith('Sweep the deps.');
      fake.emit('event', {
        type: 'turn.finished',
        payload: { outcome: 'success', summary: 'Bumped 3 packages.\n\nAll tests pass.' },
      });
      // The reply's start, on one line, so the run's Board can say what the work came to.
      expect(patrols.questEnded).toHaveBeenCalledWith(session, {
        outcome: 'finished',
        summary: 'Bumped 3 packages. All tests pass.',
      });
      fake.emit('event', { type: 'turn.finished', payload: { outcome: 'error' } });
      expect(patrols.questEnded).toHaveBeenCalledTimes(1);
    });

    it('fails the run when its Quest’s turn errs, or the Quest ends before a turn does', async () => {
      const patrols = fakePatrols();
      const crystal = createNode({ patrols });
      await hello();
      const first = await crystal.startPatrolQuest({ ...start, session: randomUUID() });
      created.at(-1)!.fake.emit('event', { type: 'turn.finished', payload: { outcome: 'error' } });
      const second = await crystal.startPatrolQuest({ ...start, session: randomUUID() });
      created
        .at(-1)!
        .fake.emit('event', { type: 'session.ended', payload: { exitCode: 1, signal: null, reason: 'error' } });
      expect(patrols.questEnded.mock.calls).toEqual([
        [first.ok && first.session, { outcome: 'failed', reason: 'the Quest’s turn ended in an error' }],
        [second.ok && second.session, { outcome: 'failed', reason: 'the Quest ended before its turn did' }],
      ]);
    });

    it('denies a prompt nobody answers in time, ends the turn, and records the run as needing you', async () => {
      const patrols = fakePatrols();
      const crystal = createNode({ patrols });
      const { conn } = await hello();
      const started = await crystal.startPatrolQuest({ ...start, session: randomUUID(), waitForYouMs: 50 });
      const session = started.ok ? started.session : '';
      const fake = created.at(-1)!.fake;
      const decision = node!.handlePermissionRequest({
        session,
        requestId: randomUUID(),
        toolName: 'Bash',
        input: { command: 'touch x' },
      });
      await waitForFrame(conn, (f) => f.type === 'permission.request');
      const answer = await decision;
      expect(answer.behavior).toBe('deny');
      expect(answer.behavior === 'deny' && answer.message).toMatch(/nobody answered/i);
      expect(fake.interrupt).toHaveBeenCalled();
      // The interactive engine reports the reply on a turn that didn't succeed too; the run keeps it.
      fake.emit('event', {
        type: 'turn.finished',
        payload: { outcome: 'interrupted', summary: 'I need to run touch.' },
      });
      expect(patrols.questEnded).toHaveBeenCalledWith(session, {
        outcome: 'needs-you',
        reason: expect.stringMatching(/nobody to answer it; send the Quest a message to carry on$/),
        summary: 'I need to run touch.',
      });
    });

    it('still records needing you when a turn it ended stops without a result', async () => {
      const patrols = fakePatrols();
      const crystal = createNode({ patrols });
      const { conn } = await hello();
      const started = await crystal.startPatrolQuest({ ...start, session: randomUUID(), waitForYouMs: 30 });
      const session = started.ok ? started.session : '';
      void node!.handlePermissionRequest({ session, requestId: randomUUID(), toolName: 'Bash', input: {} });
      await waitForFrame(conn, (f) => f.type === 'permission.request');
      await vi.waitFor(() => expect(created.at(-1)!.fake.interrupt).toHaveBeenCalled());
      created
        .at(-1)!
        .fake.emit('event', { type: 'session.ended', payload: { exitCode: null, signal: 'SIGINT', reason: 'exit' } });
      expect(patrols.questEnded).toHaveBeenCalledWith(session, expect.objectContaining({ outcome: 'needs-you' }));
    });

    it('waits a long waitForYou out rather than denying at once', async () => {
      const patrols = fakePatrols();
      const crystal = createNode({ patrols });
      const { conn } = await hello();
      const started = await crystal.startPatrolQuest({
        ...start,
        session: randomUUID(),
        waitForYouMs: 30 * 86_400_000,
      });
      const session = started.ok ? started.session : '';
      let settled = false;
      void node!.handlePermissionRequest({ session, requestId: randomUUID(), toolName: 'Bash', input: {} }).then(() => {
        settled = true;
      });
      await waitForFrame(conn, (f) => f.type === 'permission.request');
      await delay(100);
      expect(settled).toBe(false);
      expect(created.at(-1)!.fake.interrupt).not.toHaveBeenCalled();
    });

    it('stops timing a Patrol Quest’s prompts once the Patrol lets it go', async () => {
      const patrols = fakePatrols();
      const crystal = createNode({ patrols });
      const { conn } = await hello();
      const started = await crystal.startPatrolQuest({ ...start, session: randomUUID(), waitForYouMs: 40 });
      const session = started.ok ? started.session : '';
      crystal.forgetPatrolQuest(session);
      let settled = false;
      void node!.handlePermissionRequest({ session, requestId: randomUUID(), toolName: 'Bash', input: {} }).then(() => {
        settled = true;
      });
      await waitForFrame(conn, (f) => f.type === 'permission.request');
      await delay(120);
      expect(settled).toBe(false);
      created.at(-1)!.fake.emit('event', { type: 'turn.finished', payload: { outcome: 'success' } });
      expect(patrols.questEnded).not.toHaveBeenCalled();
    });

    it('lets a Quest go that its Patrol forgot while its worktree was being made', async () => {
      const patrols = fakePatrols();
      let made: (() => void) | undefined;
      const crystal = createNode({
        patrols,
        worktrees: (cwd) => new Promise((resolve) => (made = () => resolve({ path: cwd, root: cwd, branch: 'b' }))),
      });
      const { conn } = await hello();
      const session = randomUUID();
      const starting = crystal.startPatrolQuest({ ...start, session, worktree: true, waitForYouMs: 40 });
      await vi.waitFor(() => expect(made).toBeDefined());
      crystal.forgetPatrolQuest(session);
      made!();
      await starting;
      let settled = false;
      void node!.handlePermissionRequest({ session, requestId: randomUUID(), toolName: 'Bash', input: {} }).then(() => {
        settled = true;
      });
      await waitForFrame(conn, (f) => f.type === 'permission.request');
      await delay(120);
      expect(settled).toBe(false);
    });

    it('says how long a prompt waited as the Patrol wrote it', async () => {
      const patrols = fakePatrols();
      const crystal = createNode({ patrols });
      const { conn } = await hello();
      const started = await crystal.startPatrolQuest({ ...start, session: randomUUID(), waitForYouMs: 1500 });
      const session = started.ok ? started.session : '';
      const answer = node!.handlePermissionRequest({ session, requestId: randomUUID(), toolName: 'Bash', input: {} });
      await waitForFrame(conn, (f) => f.type === 'permission.request');
      const decision = await answer;
      expect(decision.behavior === 'deny' && decision.message).toMatch(/within 1\.5s/);
    });

    it('says nothing of a Patrol’s Quest that ends because the node is closing', async () => {
      const patrols = fakePatrols();
      const crystal = createNode({ patrols });
      await hello();
      await crystal.startPatrolQuest({ ...start, session: randomUUID() });
      const fake = created.at(-1)!.fake;
      fake.close.mockImplementation(() =>
        fake.emit('event', { type: 'session.ended', payload: { exitCode: null, signal: 'SIGTERM', reason: 'exit' } }),
      );
      await node!.close();
      expect(patrols.questEnded).not.toHaveBeenCalled();
    });

    it('lets a prompt answered in time through, and stops timing prompts after the first turn', async () => {
      const patrols = fakePatrols();
      const crystal = createNode({ patrols });
      const { conn } = await hello();
      const started = await crystal.startPatrolQuest({ ...start, session: randomUUID(), waitForYouMs: 80 });
      const session = started.ok ? started.session : '';
      const fake = created.at(-1)!.fake;
      const requestId = randomUUID();
      const decision = node!.handlePermissionRequest({ session, requestId, toolName: 'Bash', input: {} });
      await waitForFrame(conn, (f) => f.type === 'permission.request');
      conn.socket.send(JSON.stringify({ type: 'permission.answer', session, requestId, behavior: 'allow' }));
      expect(await decision).toEqual({ behavior: 'allow' });
      await delay(150);
      expect(fake.interrupt).not.toHaveBeenCalled();
      fake.emit('event', { type: 'turn.finished', payload: { outcome: 'success' } });
      // Now the user's Quest: a prompt waits for them as long as it takes.
      let settled = false;
      void node!.handlePermissionRequest({ session, requestId: randomUUID(), toolName: 'Bash', input: {} }).then(() => {
        settled = true;
      });
      await delay(150);
      expect(settled).toBe(false);
      expect(fake.interrupt).not.toHaveBeenCalled();
    });
  });

  describe('Scouts', () => {
    const scout = {
      id: 'quest-board',
      nextRunAt: 1,
      manifest: {
        name: 'Quest Board',
        schedule: { cron: '*/15 * * * *', timezone: 'UTC' },
        collect: { command: ['./collect.sh'] },
        view: 'list' as const,
        actions: { done: { kind: 'done' as const, label: 'Done' } },
      },
    };
    const run = {
      id: '33333333-3333-4333-8333-333333333333',
      startedAt: 1,
      finishedAt: 2,
      trigger: 'schedule',
      outcome: 'succeeded',
      items: 1,
    };
    const items = [{ id: 'a', title: 'First' }];
    const fakeScouts = (runNow = vi.fn()) => ({
      list: () => [scout],
      recent: () => [{ kind: 'scout-run' as const, scout: 'quest-board', run, items }],
      runNow,
      act: vi.fn(async (): Promise<ActResult> => ({ ok: false, reason: 'not here' })),
      quest: vi.fn(async (): Promise<ActResult> => ({ ok: false, reason: 'not here' })),
      draft: vi.fn((): { ok: false; reason: string } => ({ ok: false, reason: 'not here' })),
    });

    it('says in hello that it runs Scouts, only when it does', async () => {
      createNode({});
      const plain = await waitForFrame(await nextConnection(harness, 0), (frame) => frame.kind === 'hello');
      expect(plain.scouts).toBeUndefined();
      await node!.close();
      createNode({ scouts: fakeScouts() });
      const hello = await waitForFrame(await nextConnection(harness, 1), (frame) => frame.kind === 'hello');
      expect(hello.scouts).toBe(true);
      expect(hello.scoutQuests).toBe(true);
      expect(hello.patrolDrafts).toBe(true);
    });

    it('drafts a Patrol from a Board item, or says why not, and starts nothing', async () => {
      const draft = vi
        .fn()
        .mockReturnValueOnce({ ok: true, draft: { project: '/repo', promptText: 'Fix it.', mode: 'plan' } })
        .mockReturnValueOnce({ ok: false, reason: 'Archive starts no Quest to patrol' })
        .mockReturnValueOnce({ ok: true, draft: { project: '/repo', promptText: 'Look.' } });
      createNode({ scouts: { ...fakeScouts(), draft }, defaultMode: 'acceptEdits' });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      const ask = { kind: 'patrol-draft', scout: 'quest-board', action: 'fix', item: items[0] };
      const first = randomUUID();
      conn.socket.send(JSON.stringify({ ...ask, requestId: first }));
      expect(await waitForFrame(conn, (frame) => frame.kind === 'patrol-drafted')).toEqual({
        kind: 'patrol-drafted',
        requestId: first,
        draft: { project: '/repo', promptText: 'Fix it.', mode: 'plan' },
      });
      const second = randomUUID();
      conn.socket.send(JSON.stringify({ ...ask, requestId: second }));
      expect(
        await waitForFrame(conn, (frame) => frame.kind === 'patrol-drafted' && frame.requestId === second),
      ).toEqual({ kind: 'patrol-drafted', requestId: second, reason: 'Archive starts no Quest to patrol' });
      // An action that names no mode starts its Quest in this Kingdom's default, so its draft says that mode.
      const third = randomUUID();
      conn.socket.send(JSON.stringify({ ...ask, requestId: third }));
      expect(
        await waitForFrame(conn, (frame) => frame.kind === 'patrol-drafted' && frame.requestId === third),
      ).toMatchObject({ draft: { project: '/repo', promptText: 'Look.', mode: 'acceptEdits' } });
      expect(draft.mock.calls[0]![0]).toMatchObject({ scout: 'quest-board', action: 'fix' });
      expect(created).toHaveLength(0);
    });

    it('starts a Quest from Board items with the user-s prompt, and answers with its id', async () => {
      const scouts = {
        ...fakeScouts(),
        quest: vi.fn((_request: HubScoutQuest, startQuest: (start: QuestStart) => Promise<ActResult>) =>
          startQuest({ cwd: '/repo', prompt: 'Work through these.', from: fromItem }),
        ),
      };
      createNode({ scouts });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      const requestId = randomUUID();
      conn.socket.send(
        JSON.stringify({ kind: 'scout-quest', requestId, scout: 'quest-board', items, prompt: 'Work through these.' }),
      );
      const started = await waitForFrame(conn, (frame) => frame.type === 'session.started');
      expect(started.payload).toMatchObject({ cwd: '/repo', prompt: 'Work through these.', scout: fromItem });
      expect(await waitForFrame(conn, (frame) => frame.kind === 'scout-acted')).toEqual({
        kind: 'scout-acted',
        requestId,
        ok: true,
        session: started.session,
      });
      expect(scouts.quest.mock.calls[0]![0]).toMatchObject({ kind: 'scout-quest', prompt: 'Work through these.' });
    });

    it('answers a Quest from Board items that failed, with why', async () => {
      const scouts = { ...fakeScouts(), quest: vi.fn(async () => Promise.reject(new Error('disk full'))) };
      createNode({ scouts });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      const requestId = randomUUID();
      conn.socket.send(JSON.stringify({ kind: 'scout-quest', requestId, scout: 'quest-board', items, prompt: 'Go.' }));
      expect(await waitForFrame(conn, (frame) => frame.kind === 'scout-acted')).toEqual({
        kind: 'scout-acted',
        requestId,
        ok: false,
        reason: 'the action failed: disk full',
      });
    });

    it('tells the hub its Scouts and their latest runs on each connect, so a run finished offline arrives', async () => {
      createNode({ scouts: fakeScouts() });
      const conn = await nextConnection(harness, 0);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'scouts')).toEqual({
        kind: 'scouts',
        scouts: [scout],
      });
      expect(await waitForFrame(conn, (frame) => frame.kind === 'scout-run')).toEqual({
        kind: 'scout-run',
        scout: 'quest-board',
        run,
        items,
      });
    });

    it('passes on changed Scouts and a finished run', async () => {
      const crystal = createNode({});
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      crystal.reportScouts([scout]);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'scouts')).toMatchObject({ scouts: [scout] });
      crystal.reportScoutRun('quest-board', { ...run, outcome: 'failed', items: undefined }, undefined);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'scout-run')).toEqual({
        kind: 'scout-run',
        scout: 'quest-board',
        run: { ...run, outcome: 'failed', items: undefined },
      });
    });

    it('runs a Scout when the hub says Run now', async () => {
      const runNow = vi.fn();
      createNode({ scouts: fakeScouts(runNow) });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      conn.socket.send(JSON.stringify({ kind: 'scout-run-now', scout: 'quest-board' }));
      await vi.waitFor(() => expect(runNow).toHaveBeenCalledWith('quest-board'));
    });

    const fromItem = { scout: 'quest-board', item: 'a', title: 'First' };
    const questScouts = (start: Omit<QuestStart, 'from'> = { cwd: '/repo', prompt: 'Fix it.' }) => ({
      ...fakeScouts(),
      act: vi.fn((_request: HubScoutAction, startQuest: (start: QuestStart) => Promise<ActResult>) =>
        startQuest({ ...start, from: fromItem }),
      ),
    });
    const askAction = (conn: ConnRecorder, requestId: string) =>
      conn.socket.send(JSON.stringify({ kind: 'scout-action', requestId, scout: 'quest-board', action: 'fix', items }));

    it('starts the Quest a quest action asks for, linked to its item, and answers with its id', async () => {
      const scouts = questScouts({ cwd: '/repo', prompt: 'Fix it.', mode: 'auto' });
      createNode({ scouts });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      const requestId = randomUUID();
      askAction(conn, requestId);
      const started = await waitForFrame(conn, (frame) => frame.type === 'session.started');
      expect(started.payload).toMatchObject({
        cwd: '/repo',
        prompt: 'Fix it.',
        label: 'First',
        mode: 'auto',
        scout: fromItem,
      });
      expect(await waitForFrame(conn, (frame) => frame.kind === 'scout-acted')).toEqual({
        kind: 'scout-acted',
        requestId,
        ok: true,
        session: started.session,
      });
      expect(created).toHaveLength(1);
      expect(created[0]!.opts).toMatchObject({ session: started.session, cwd: '/repo', permissionMode: 'auto' });
      expect(created[0]!.fake.start).toHaveBeenCalledWith('Fix it.');
      expect(scouts.act.mock.calls[0]![0]).toMatchObject({ requestId, scout: 'quest-board', action: 'fix', items });
    });

    it('answers why a Quest could not start, rather than with an error for a Quest the hub never heard of', async () => {
      createNode({
        scouts: questScouts({ cwd: '/plain', prompt: 'p', worktree: true }),
        worktrees: async () => {
          throw new Error('/plain is not a git repository');
        },
      });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      const requestId = randomUUID();
      askAction(conn, requestId);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'scout-acted')).toEqual({
        kind: 'scout-acted',
        requestId,
        ok: false,
        reason: 'could not create a worktree: /plain is not a git repository',
      });
      expect(conn.frames.some((frame) => frame.kind === 'node-error')).toBe(false);
      expect(created).toHaveLength(0);
    });

    it('ends a Quest whose start throws, as New Quest does, and says why on the Board', async () => {
      const fake = new FakeSession();
      fake.start.mockImplementation(() => {
        throw new Error('spawn ENOTDIR');
      });
      createNode({ scouts: questScouts(), sessionFactory: () => fake });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      const requestId = randomUUID();
      askAction(conn, requestId);
      const started = await waitForFrame(conn, (frame) => frame.type === 'session.started');
      expect(
        await waitForFrame(conn, (frame) => frame.type === 'session.ended' && frame.session === started.session),
      ).toMatchObject({ payload: { reason: 'error' } });
      expect(await waitForFrame(conn, (frame) => frame.kind === 'scout-acted')).toMatchObject({
        requestId,
        ok: false,
        reason: expect.stringContaining('spawn ENOTDIR'),
      });
    });

    it('answers an action that throws, so the Board isn’t left waiting', async () => {
      createNode({
        scouts: { ...fakeScouts(), act: vi.fn(async () => Promise.reject(new Error('boom'))) },
      });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      const requestId = randomUUID();
      askAction(conn, requestId);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'scout-acted')).toMatchObject({
        requestId,
        ok: false,
        reason: expect.stringMatching(/boom/),
      });
    });

    it('answers an action even without Scouts of its own', async () => {
      createNode({});
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      const requestId = randomUUID();
      askAction(conn, requestId);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'scout-acted')).toMatchObject({ requestId, ok: false });
    });
  });

  describe('listing the Inventory before a Quest', () => {
    const REQUEST = '22222222-2222-4222-8222-222222222222';
    const ask = (conn: ConnRecorder, cwd?: string) =>
      conn.socket.send(JSON.stringify({ kind: 'list-inventory', requestId: REQUEST, ...(cwd ? { cwd } : {}) }));
    const EVENTS = [{ engine: 'claude', raw: { type: 'system', subtype: 'init' } }];

    it('says in hello that it can, only when it can', async () => {
      createNode({ listInventory: async () => [] });
      const conn = await nextConnection(harness, 0);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'hello')).toMatchObject({ inventory: true });
    });

    it('stays quiet about it when it cannot', async () => {
      createNode();
      const conn = await nextConnection(harness, 0);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'hello')).not.toHaveProperty('inventory');
    });

    it('lists the folder it is asked about, and answers with the events', async () => {
      const listInventory = vi.fn(async () => EVENTS);
      createNode({ listInventory });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      ask(conn, '/w');
      expect(await waitForFrame(conn, (frame) => frame.kind === 'inventory-listed')).toEqual({
        kind: 'inventory-listed',
        requestId: REQUEST,
        events: EVENTS,
      });
      expect(listInventory).toHaveBeenCalledWith('/w');
    });

    it('says it could not, without passing on why', async () => {
      createNode({
        listInventory: async () => {
          throw new Error('spawn /home/me/.local/bin/claude ENOENT');
        },
      });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      ask(conn);
      const frame = await waitForFrame(conn, (candidate) => candidate.kind === 'inventory-listed');
      expect(frame).not.toHaveProperty('events');
      expect(JSON.stringify(frame)).not.toContain('/home/me');
    });
  });

  describe('updating the agent CLI', () => {
    const REQUEST = '11111111-1111-4111-8111-111111111111';
    const ask = (conn: ConnRecorder) => conn.socket.send(JSON.stringify({ kind: 'cli-update', requestId: REQUEST }));

    it('says in hello that it can, only when it can', async () => {
      createNode({ updateCli: async () => undefined });
      const conn = await nextConnection(harness, 0);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'hello')).toMatchObject({ cliUpdate: true });
    });

    it('stays quiet about it when it cannot', async () => {
      createNode();
      const conn = await nextConnection(harness, 0);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'hello')).not.toHaveProperty('cliUpdate');
    });

    it('updates, then answers with a version asked for afresh', async () => {
      const updateCli = vi.fn(async () => undefined);
      const cliVersion = vi.fn(async (fresh?: boolean) => (fresh ? '2.1.320' : '2.1.314'));
      createNode({ updateCli, cliVersion });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'cli');
      ask(conn);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'cli-updated')).toEqual({
        kind: 'cli-updated',
        requestId: REQUEST,
        ok: true,
        version: '2.1.320',
      });
      expect(updateCli).toHaveBeenCalledOnce();
    });

    it('passes on why an update failed', async () => {
      createNode({ updateCli: async () => Promise.reject(new Error('no permission to write')) });
      const conn = await nextConnection(harness, 0);
      ask(conn);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'cli-updated')).toMatchObject({
        ok: false,
        reason: 'no permission to write',
      });
    });

    it('refuses while a Quest is busy, and runs nothing', async () => {
      const updateCli = vi.fn(async () => undefined);
      createNode({ updateCli });
      const conn = await nextConnection(harness, 0);
      const { fake } = await startSession(conn);
      fake.busy = true;
      ask(conn);
      const refused = await waitForFrame(conn, (frame) => frame.kind === 'cli-updated');
      expect(refused).toMatchObject({ ok: false });
      expect(String((refused as { reason?: string }).reason)).toMatch(/busy/);
      expect(updateCli).not.toHaveBeenCalled();
    });

    it('runs one update at a time', async () => {
      let finish = () => {};
      const updateCli = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
      createNode({ updateCli });
      const conn = await nextConnection(harness, 0);
      ask(conn);
      await waitUntil(() => updateCli.mock.calls.length === 1);
      ask(conn);
      expect(await waitForFrame(conn, (frame) => frame.kind === 'cli-updated')).toMatchObject({ ok: false });
      finish();
      expect(updateCli).toHaveBeenCalledOnce();
    });
  });

  describe('a frame from a newer hub or tab', () => {
    const SESSION = '33333333-3333-4333-8333-333333333333';
    const PROMPT = 'the words of a private prompt';
    let errors: { mock: { calls: unknown[][] }; mockRestore(): void };

    beforeEach(() => {
      errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => {
      errors.mockRestore();
    });

    async function hello(): Promise<ConnRecorder> {
      createNode();
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      return conn;
    }

    function logged(): string {
      return JSON.stringify(errors.mock.calls);
    }

    /** A command that always gets an answer: once it's back, every frame sent before it has been handled. */
    async function settle(conn: ConnRecorder): Promise<void> {
      conn.socket.send(JSON.stringify({ type: 'session.effort', session: SESSION, effort: 'low' }));
      await waitForFrame(conn, (frame) => String(frame.message).includes('unknown session'));
    }

    it('answers a command type it doesn’t know with a node-error for that session', async () => {
      const conn = await hello();
      conn.socket.send(JSON.stringify({ type: 'session.rewind', session: SESSION, prompt: PROMPT }));

      const answer = await waitForFrame(conn, (frame) => frame.kind === 'node-error');
      expect(NodeError.strict().parse(answer)).toEqual({
        kind: 'node-error',
        session: SESSION,
        message: expect.stringContaining('session.rewind'),
      });
      expect(answer.message).not.toContain(PROMPT);
      expect(created).toHaveLength(0);
    });

    it('answers a known command with a value it doesn’t know, and starts nothing', async () => {
      const conn = await hello();
      conn.socket.send(
        JSON.stringify({
          type: 'session.start',
          node: 'test',
          session: SESSION,
          cwd: tmpdir(),
          prompt: PROMPT,
          effort: 'eleven',
        }),
      );

      const answer = await waitForFrame(conn, (frame) => frame.kind === 'node-error');
      expect(answer).toMatchObject({ session: SESSION, message: expect.stringContaining('session.start') });
      expect(answer.message).not.toContain(PROMPT);
      expect(created).toHaveLength(0);
    });

    it('logs the frame’s kind only: the rest may hold prompt text', async () => {
      const conn = await hello();
      conn.socket.send(JSON.stringify({ type: 'session.rewind', session: SESSION, prompt: PROMPT }));
      conn.socket.send(JSON.stringify({ kind: 'hub-news', session: SESSION, text: PROMPT }));
      conn.socket.send(JSON.stringify({ type: PROMPT, session: SESSION }));
      await settle(conn);

      expect(logged()).toContain('session.rewind');
      expect(logged()).toContain('hub-news');
      expect(logged()).not.toContain(PROMPT);
    });

    it('keeps a type that isn’t a short name out of the answer too', async () => {
      const conn = await hello();
      conn.socket.send(JSON.stringify({ type: PROMPT, session: SESSION }));
      const answer = await waitForFrame(conn, (frame) => frame.kind === 'node-error');
      expect(answer.message).not.toContain(PROMPT);
    });

    it('answers nobody when the frame names no session it can report to, or isn’t a command', async () => {
      const conn = await hello();
      conn.socket.send(JSON.stringify({ type: 'kingdom.rewind' }));
      conn.socket.send(JSON.stringify({ type: 'session.rewind', session: 'not-a-session' }));
      conn.socket.send(JSON.stringify({ kind: 'hub-news', session: SESSION }));
      await settle(conn);

      expect(conn.frames.filter((frame) => frame.kind === 'node-error')).toHaveLength(1);
    });
  });

  it('logs why the hub refused it, and keeps trying in case the hub is updated', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    createNode();
    const conn = await nextConnection(harness, 0);
    conn.socket.close(4006, 'protocol v2 not supported; this hub speaks v1');
    await waitUntil(() => errors.mock.calls.some(([line]) => String(line).includes('protocol v2 not supported')));
    await nextConnection(harness, 1);
    errors.mockRestore();
  });

  // Each test's attached files go in its own temporary folder, never the system's shared one.
  let attachmentsBase = '';
  describe('Quest titles (#287)', () => {
    it('passes on the name a Quest gives itself, as an event in its stream', async () => {
      const crystal = createNode({});
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      const session = randomUUID();
      conn.socket.send(JSON.stringify({ type: 'session.start', node: 'test', session, cwd: '/w', prompt: 'fix it' }));
      await waitForFrame(conn, (frame) => frame.type === 'session.started');
      expect(crystal.titleQuest(session, { title: 'The Siege', plain: 'Fix the test' })).toBeUndefined();
      expect(await waitForFrame(conn, (frame) => frame.type === 'quest.titled')).toMatchObject({
        session,
        payload: { title: 'The Siege', plain: 'Fix the test' },
      });
    });

    it('refuses a name for a Quest it doesn’t run', async () => {
      const crystal = createNode({});
      await waitForFrame(await nextConnection(harness, 0), (frame) => frame.kind === 'hello');
      expect(crystal.titleQuest(randomUUID(), { title: 'x', plain: 'x' })).toMatch(/not running on this node/);
    });
  });

  describe('Deeds (#289)', () => {
    async function startQuest(crystal: CrystalNode) {
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      const session = randomUUID();
      conn.socket.send(JSON.stringify({ type: 'session.start', node: 'test', session, cwd: '/w', prompt: 'go' }));
      await waitForFrame(conn, (frame) => frame.type === 'session.started');
      expect(crystal.holds(session)).toBe(true);
      return { conn, session };
    }
    const deeds = (conn: ConnRecorder) => conn.frames.filter((frame) => frame.type === 'deed.recorded');

    it('passes on a Deed a Quest records, as an event in its stream, with a new id', async () => {
      const crystal = createNode({});
      const { conn, session } = await startQuest(crystal);
      const result = crystal.recordDeed(session, { deed: 'Moved to Node 24' });
      expect(result).toMatchObject({ ok: true, id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      const id = (result as { id: string }).id;
      const frame = await waitForFrame(conn, (f) => f.type === 'deed.recorded');
      expect(frame).toMatchObject({ type: 'deed.recorded', session, payload: { id, deed: 'Moved to Node 24' } });
      expect(Object.keys(frame.payload as object).sort()).toEqual(['deed', 'id']);
    });

    it('refuses a Deed for a Quest it doesn’t run', async () => {
      const crystal = createNode({});
      await waitForFrame(await nextConnection(harness, 0), (frame) => frame.kind === 'hello');
      expect(crystal.recordDeed(randomUUID(), { deed: 'x' })).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/not running on this node/),
      });
    });

    it.each([
      ['the turn finishes', { type: 'turn.finished', payload: { outcome: 'success' } }],
      ['the process ends mid-turn', { type: 'session.ended', payload: { exitCode: 0, signal: null } }],
    ])('refuses the fourth Deed of a turn, and counts again after %s', async (_name, event) => {
      const crystal = createNode({});
      const { conn, session } = await startQuest(crystal);
      for (let i = 0; i < 3; i++) expect(crystal.recordDeed(session, { deed: `D${i}` }).ok).toBe(true);
      expect(crystal.recordDeed(session, { deed: 'D3' })).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/at most 3 Deeds in one turn/),
      });
      await waitForFrame(conn, () => deeds(conn).length === 3);
      expect(deeds(conn)).toHaveLength(3);
      created.at(-1)!.fake.emit('event', event);
      expect(crystal.recordDeed(session, { deed: 'Again' }).ok).toBe(true);
    });
  });

  describe('the call at Close (#289)', () => {
    const fakeClosing = (result: unknown) => ({
      run: vi.fn(async (_session: string, _cwd: string) => {
        if (result instanceof Error) throw result;
        return result as never;
      }),
      stop: vi.fn(),
    });
    async function started(closing?: ReturnType<typeof fakeClosing>) {
      createNode(closing ? { closing } : {});
      const conn = await nextConnection(harness, 0);
      const hello = await waitForFrame(conn, (f) => f.kind === 'hello');
      const session = randomUUID();
      conn.socket.send(JSON.stringify({ type: 'session.start', node: 'test', session, cwd: '/w', prompt: 'go' }));
      await waitForFrame(conn, (f) => f.type === 'session.started');
      return { conn, session, hello };
    }
    const types = ['session.closed', 'deeds.closing', 'deed.recorded'];
    const seen = (conn: ConnRecorder) =>
      conn.frames.filter((f) => types.includes(f.type as string)).map((f) => f as Record<string, any>);

    it('offers the call in its hello', async () => {
      expect((await started(fakeClosing({ outcome: 'empty', deeds: [] }))).hello).toMatchObject({ deeds: true });
      node?.close();
      node = undefined;
      await closeHarness(harness);
      harness = await startHarness();
      expect((await started()).hello).not.toHaveProperty('deeds');
    });

    it('closes first, then sends the Deeds from Close and how the call went', async () => {
      const closing = fakeClosing({
        outcome: 'recorded',
        deeds: [{ deed: 'Released v0.8.1' }, { deed: 'Wrote the guide', detail: 'Under docs/.' }],
        costUsd: 0.09,
      });
      const { conn, session } = await started(closing);
      conn.socket.send(JSON.stringify({ type: 'session.close', session, deeds: true }));
      await waitForFrame(conn, (f) => f.type === 'deeds.closing' && (f.payload as any).outcome === 'recorded');
      const frames = seen(conn);
      expect(frames.map((f) => `${f.type}${f.payload.outcome ? ':' + f.payload.outcome : ''}`)).toEqual([
        'session.closed',
        'deeds.closing:writing',
        'deed.recorded',
        'deed.recorded',
        'deeds.closing:recorded',
      ]);
      expect(frames[2]!.payload).toMatchObject({ deed: 'Released v0.8.1', closing: true });
      expect(frames[3]!.payload).toMatchObject({ deed: 'Wrote the guide', detail: 'Under docs/.', closing: true });
      expect(frames[2]!.payload.id).not.toBe(frames[3]!.payload.id);
      expect(frames[4]!.payload).toEqual({ outcome: 'recorded', costUsd: 0.09 });
      expect(closing.run).toHaveBeenCalledWith(session, '/w');
    });

    it('says why there were none', async () => {
      const closing = fakeClosing({ outcome: 'timeout', deeds: [], reason: 'stopped after 120 s' });
      const { conn, session } = await started(closing);
      conn.socket.send(JSON.stringify({ type: 'session.close', session, deeds: true }));
      await waitForFrame(conn, (f) => f.type === 'deeds.closing' && (f.payload as any).outcome === 'timeout');
      expect(seen(conn).filter((f) => f.type === 'deed.recorded')).toHaveLength(0);
      expect(seen(conn).at(-1)!.payload).toEqual({ outcome: 'timeout', reason: 'stopped after 120 s' });
    });

    it('reports a call that throws as failed', async () => {
      const { conn, session } = await started(fakeClosing(new Error('spawn failed')));
      conn.socket.send(JSON.stringify({ type: 'session.close', session, deeds: true }));
      const frame = await waitForFrame(
        conn,
        (f) => f.type === 'deeds.closing' && (f.payload as any).outcome === 'failed',
      );
      expect(frame.payload).toEqual({ outcome: 'failed', reason: 'spawn failed' });
    });

    it('makes no call without the option, or for a Kingdom that restarted without one', async () => {
      const closing = fakeClosing({ outcome: 'empty', deeds: [], reason: 'x' });
      const { conn, session } = await started(closing);
      conn.socket.send(JSON.stringify({ type: 'session.close', session }));
      await waitForFrame(conn, (f) => f.type === 'session.closed');
      expect(closing.run).not.toHaveBeenCalled();
      const other = randomUUID();
      conn.socket.send(
        JSON.stringify({ type: 'session.close', session: other, deeds: true, resume: { cwd: '/old', nextSeq: 5 } }),
      );
      await waitForFrame(conn, (f) => f.type === 'deeds.closing' && (f.payload as any).outcome === 'empty');
      expect(closing.run).toHaveBeenCalledWith(other, '/old');
    });

    it('stops a call still running when Crystal shuts down, and sends nothing for it', async () => {
      let release!: (r: unknown) => void;
      const closing = {
        run: vi.fn(() => new Promise((resolve) => (release = resolve)) as never),
        stop: vi.fn(),
      };
      const { conn, session } = await started(closing as never);
      conn.socket.send(JSON.stringify({ type: 'session.close', session, deeds: true }));
      await waitForFrame(conn, (f) => f.type === 'deeds.closing');
      await node!.close();
      expect(closing.stop).toHaveBeenCalled();
      release({ outcome: 'recorded', deeds: [{ deed: 'late' }] });
      await delay(30);
      expect(seen(conn).filter((f) => f.type === 'deed.recorded')).toHaveLength(0);
    });
  });

  describe('Calendar events', () => {
    async function startQuest() {
      const crystal = createNode({});
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      const session = randomUUID();
      conn.socket.send(JSON.stringify({ type: 'session.start', node: 'test', session, cwd: '/w', prompt: 'go' }));
      await waitForFrame(conn, (frame) => frame.type === 'session.started');
      return { crystal, conn, session };
    }

    it('passes on an event a Quest adds, in its stream, with a new id', async () => {
      const { crystal, conn, session } = await startQuest();
      const result = crystal.addEvent(session, { title: 'Trip', start: '2027-03-02', days: 2 });
      expect(result).toMatchObject({ ok: true, first: 'Tuesday 2027-03-02, for 2 days, once' });
      expect(await waitForFrame(conn, (frame) => frame.type === 'calendar.added')).toMatchObject({
        session,
        payload: { id: (result as { id: string }).id, title: 'Trip', notes: '', when: { date: '2027-03-02', days: 2 } },
      });
    });

    it('takes a time as one in the Kingdom’s own zone', async () => {
      const { crystal, session } = await startQuest();
      const ask = { title: 'Dentist', start: '2027-01-05T09:30' };
      vi.stubEnv('TZ', 'Asia/Tokyo');
      try {
        expect(crystal.addEvent(session, ask)).toMatchObject({ first: expect.stringContaining('09:30 (Asia/Tokyo)') });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('refuses one for a Quest it doesn’t run, and one the Calendar couldn’t show, sending nothing', async () => {
      const { crystal, conn, session } = await startQuest();
      expect(crystal.addEvent(randomUUID(), { title: 'x', start: '2027-03-02' })).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/not running on this node/),
      });
      expect(crystal.addEvent(session, { title: 'x', start: '2027-03-02', repeat: 'FREQ=HOURLY' }).ok).toBe(false);
      expect(crystal.addEvent(session, { title: 'After', start: '2027-03-02' }).ok).toBe(true);
      await waitForFrame(conn, (frame) => frame.type === 'calendar.added');
      const sent = conn.frames.filter((frame) => frame.type === 'calendar.added');
      expect(sent).toEqual([expect.objectContaining({ payload: expect.objectContaining({ title: 'After' }) })]);
    });

    it.each([
      ['the turn finishes', { type: 'turn.finished', payload: { outcome: 'success' } }],
      ['the process ends mid-turn', { type: 'session.ended', payload: { exitCode: 0, signal: null } }],
    ])('refuses the eleventh event of a turn, and counts again after %s', async (_name, event) => {
      const { crystal, session } = await startQuest();
      const add = () => crystal.addEvent(session, { title: 'x', start: '2027-03-02' });
      // One the Calendar couldn't show isn't counted.
      expect(crystal.addEvent(session, { title: 'x', start: 'soon' }).ok).toBe(false);
      for (let i = 0; i < 10; i++) expect(add().ok).toBe(true);
      expect(add()).toMatchObject({ ok: false, reason: expect.stringMatching(/at most 10 events in one turn/) });
      created.at(-1)!.fake.emit('event', event);
      expect(add().ok).toBe(true);
    });
  });

  describe('Errands (#288)', () => {
    async function startQuest(crystal: CrystalNode) {
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      const session = randomUUID();
      conn.socket.send(JSON.stringify({ type: 'session.start', node: 'test', session, cwd: '/w', prompt: 'go' }));
      await waitForFrame(conn, (frame) => frame.type === 'session.started');
      expect(crystal.holds(session)).toBe(true);
      return { conn, session };
    }
    const errands = (conn: ConnRecorder) => conn.frames.filter((frame) => frame.type === 'errand.left');

    it('passes on an Errand a Quest leaves, as an event in its stream, with a new id', async () => {
      const crystal = createNode({});
      const { conn, session } = await startQuest(crystal);
      const result = crystal.leaveErrand(session, { title: 'Try it', body: '' });
      expect(result).toMatchObject({ ok: true, id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      const id = (result as { id: string }).id;
      expect(await waitForFrame(conn, (frame) => frame.type === 'errand.left')).toMatchObject({
        type: 'errand.left',
        session,
        payload: { id, title: 'Try it', body: '' },
      });
    });

    it('refuses an Errand for a Quest it doesn’t run', async () => {
      const crystal = createNode({});
      await waitForFrame(await nextConnection(harness, 0), (frame) => frame.kind === 'hello');
      expect(crystal.leaveErrand(randomUUID(), { title: 'x', body: '' })).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/not running on this node/),
      });
    });

    it.each([
      ['the turn finishes', { type: 'turn.finished', payload: { outcome: 'success' } }],
      ['the turn ends in an error', { type: 'turn.finished', payload: { outcome: 'error' } }],
      ['the turn is interrupted', { type: 'turn.finished', payload: { outcome: 'interrupted' } }],
      ['the process ends mid-turn', { type: 'session.ended', payload: { exitCode: 0, signal: null } }],
    ])('refuses the eleventh Errand of a turn, and counts again after %s', async (_name, event) => {
      const crystal = createNode({});
      const { conn, session } = await startQuest(crystal);
      for (let i = 0; i < 10; i++) expect(crystal.leaveErrand(session, { title: `E${i}`, body: '' }).ok).toBe(true);
      expect(crystal.leaveErrand(session, { title: 'E10', body: '' })).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/at most 10 Errands in one turn/),
      });
      await waitForFrame(conn, (frame) => frame.type === 'errand.left' && errands(conn).length === 10);
      expect(errands(conn)).toHaveLength(10);
      created.at(-1)!.fake.emit('event', event);
      expect(crystal.leaveErrand(session, { title: 'Again', body: '' }).ok).toBe(true);
    });

    it('counts each Quest’s Errands apart', async () => {
      const crystal = createNode({});
      const { conn, session } = await startQuest(crystal);
      const other = randomUUID();
      conn.socket.send(
        JSON.stringify({ type: 'session.start', node: 'test', session: other, cwd: '/w', prompt: 'go' }),
      );
      await waitForFrame(conn, (frame) => frame.type === 'session.started' && frame.session === other);
      for (let i = 0; i < 10; i++) expect(crystal.leaveErrand(session, { title: `E${i}`, body: '' }).ok).toBe(true);
      expect(crystal.leaveErrand(session, { title: 'E10', body: '' }).ok).toBe(false);
      expect(crystal.leaveErrand(other, { title: 'Mine', body: '' }).ok).toBe(true);
    });
  });

  describe('turn tallies (#289)', () => {
    const PR = 'https://github.com/acme/lantern/pull/7';
    async function startQuest() {
      createNode({});
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (frame) => frame.kind === 'hello');
      const session = randomUUID();
      conn.socket.send(JSON.stringify({ type: 'session.start', node: 'test', session, cwd: '/w', prompt: 'go' }));
      await waitForFrame(conn, (frame) => frame.type === 'session.started');
      return { conn, session, fake: created.at(-1)!.fake };
    }
    const raw = (line: unknown) => ({ type: 'claude.event', payload: { engine: 'claude', raw: line } });
    const write = (path: string) =>
      raw({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 't1', name: 'Write', input: { file_path: path, content: '' } }] },
      });
    const printed = (text: string) =>
      raw({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] } });
    const finished = { type: 'turn.finished', payload: { outcome: 'success' } };
    const tally = (files?: string[]) => ({ type: 'turn.tally', payload: files ? { files } : {} });
    const tallies = (conn: ConnRecorder) => conn.frames.filter((frame) => frame.type === 'turn.tally');

    it('tallies a turn’s files and pull requests after its diff, under its turn.finished’s seq', async () => {
      const { conn, fake } = await startQuest();
      fake.emit('event', write('/w/a.ts'));
      fake.emit('event', printed(`Opened it:\n${PR}\n`));
      fake.emit('event', finished);
      const turn = await waitForFrame(conn, (frame) => frame.type === 'turn.finished');
      fake.emit('event', tally(['a.ts', 'b.ts']));
      const sent = await waitForFrame(conn, (frame) => frame.type === 'turn.tally');
      expect(sent).toMatchObject({ type: 'turn.tally', payload: { seq: turn.seq, files: 2, prs: [PR] } });
      expect(sent.seq as number).toBeGreaterThan(turn.seq as number);
    });

    it('counts no more than 10 links', async () => {
      const { conn, fake } = await startQuest();
      const links = Array.from({ length: 12 }, (_, i) => `https://github.com/acme/lantern/pull/${i + 1}`);
      fake.emit('event', printed(links.join('\n')));
      fake.emit('event', finished);
      fake.emit('event', tally([]));
      const sent = await waitForFrame(conn, (frame) => frame.type === 'turn.tally');
      expect((sent.payload as { prs: string[] }).prs).toEqual(links.slice(0, 10));
    });

    it('leaves out a link too long for the tally, keeping the rest', async () => {
      const { conn, fake } = await startQuest();
      const link = (length: number) => `https://github.com/acme/${'x'.repeat(length - 31)}/pull/1`;
      const longest = link(MAX_TALLY_LINK);
      expect(longest).toHaveLength(MAX_TALLY_LINK);
      fake.emit('event', printed(`${link(MAX_TALLY_LINK + 1)}\n${longest}\n${PR}`));
      fake.emit('event', finished);
      fake.emit('event', tally([]));
      const sent = await waitForFrame(conn, (frame) => frame.type === 'turn.tally');
      expect((sent.payload as { prs: string[] }).prs).toEqual([longest, PR]);
    });

    it('pairs each diff with the oldest turn still waiting for one, even when turns overlap', async () => {
      const { conn, fake } = await startQuest();
      fake.emit('event', write('/w/a.ts'));
      fake.emit('event', printed(PR));
      fake.emit('event', finished);
      const first = await waitForFrame(conn, (frame) => frame.type === 'turn.finished');
      fake.emit('event', write('/w/c.ts'));
      fake.emit('event', finished);
      const second = await waitForFrame(
        conn,
        (frame) => frame.type === 'turn.finished' && conn.frames.filter((f) => f.type === 'turn.finished').length === 2,
      );
      fake.emit('event', tally());
      fake.emit('event', tally(['x.ts']));
      await waitForFrame(conn, () => tallies(conn).length === 2);
      expect(tallies(conn).map((frame) => frame.payload)).toEqual([
        { seq: first.seq, files: 1, prs: [PR] },
        { seq: second.seq, files: 2, prs: [] },
      ]);
      fake.emit('event', tally(['y.ts']));
      await delay(50);
      expect(tallies(conn)).toHaveLength(2);
    });

    it('leaves a turn the process ended mid-way out of the next turn’s tally', async () => {
      const { conn, fake } = await startQuest();
      fake.emit('event', write('/w/a.ts'));
      fake.emit('event', printed(PR));
      fake.emit('event', { type: 'session.ended', payload: { exitCode: 0, signal: null } });
      fake.emit('event', write('/w/b.ts'));
      fake.emit('event', finished);
      const turn = await waitForFrame(conn, (frame) => frame.type === 'turn.finished');
      fake.emit('event', tally([]));
      const sent = await waitForFrame(conn, (frame) => frame.type === 'turn.tally');
      expect(sent.payload).toEqual({ seq: turn.seq, files: 1, prs: [] });
    });

    it('stamps a turn_changes line with the seq of the turn it belongs to', async () => {
      const { conn, fake } = await startQuest();
      const changes = (files: string[]) => raw({ type: 'system', subtype: 'turn_changes', files });
      const finishedFrames = () => conn.frames.filter((frame) => frame.type === 'turn.finished');
      fake.emit('event', finished);
      fake.emit('event', finished);
      await waitForFrame(conn, () => finishedFrames().length === 2);
      const [first, second] = finishedFrames();
      fake.emit('event', changes(['a.ts']));
      fake.emit('event', tally(['a.ts']));
      fake.emit('event', changes(['b.ts']));
      fake.emit('event', tally(['b.ts']));
      await waitForFrame(conn, () => tallies(conn).length === 2);
      const stamped = conn.frames
        .filter((frame) => frame.type === 'claude.event')
        .map((frame) => (frame.payload as { raw: { subtype?: string; turnSeq?: number } }).raw)
        .filter((line) => line.subtype === 'turn_changes');
      expect(stamped).toEqual([
        { type: 'system', subtype: 'turn_changes', files: ['a.ts'], turnSeq: first!.seq },
        { type: 'system', subtype: 'turn_changes', files: ['b.ts'], turnSeq: second!.seq },
      ]);
    });

    it('sends files 0 when nothing changed', async () => {
      const { conn, fake } = await startQuest();
      fake.emit('event', finished);
      const turn = await waitForFrame(conn, (frame) => frame.type === 'turn.finished');
      fake.emit('event', tally([]));
      const sent = await waitForFrame(conn, (frame) => frame.type === 'turn.tally');
      expect(sent.payload).toEqual({ seq: turn.seq, files: 0, prs: [] });
    });
  });

  function createNode(extra: Partial<Parameters<typeof startNode>[0]> = {}): CrystalNode {
    attachmentsBase = mkdtempSync(join(testRoot, 'files-'));
    node = startNode({
      hubUrl: harness.url,
      node: 'test',
      sessionFactory,
      permissionServer,
      attachmentsDir: attachmentsBase,
      ...extra,
    });
    return node;
  }

  describe('the Library (#290)', () => {
    let libraryDir: string;
    let library: Library | undefined;

    beforeEach(() => {
      libraryDir = mkdtempSync(join(testRoot, 'library-'));
      library = undefined;
    });
    afterEach(() => {
      library?.stop();
      rmSync(libraryDir, { recursive: true, force: true });
    });

    async function withLibrary(): Promise<ConnRecorder> {
      library = createLibrary({
        dir: libraryDir,
        log: () => {},
        onChange: (change) => node?.reportLibraryChanged(change),
      });
      await library.start();
      createNode({ library });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (f) => f.kind === 'hello');
      return conn;
    }

    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const answerTo = (conn: ConnRecorder, requestId: string) =>
      waitForFrame(conn, (f) => f.kind === 'library-answer' && f.requestId === requestId);

    it('says where its Library is in the hello', async () => {
      const conn = await withLibrary();
      const hello = await waitForFrame(conn, (f) => f.kind === 'hello');
      expect(hello.library).toEqual({ dir: libraryDir });
    });

    it('leaves the key out of the hello with no Library', async () => {
      createNode();
      const conn = await nextConnection(harness, 0);
      const hello = await waitForFrame(conn, (f) => f.kind === 'hello');
      expect('library' in hello).toBe(false);
    });

    it('answers library-list, library-read, library-write and library-backlinks with the same requestId', async () => {
      const conn = await withLibrary();
      conn.socket.send(
        JSON.stringify({ kind: 'library-write', requestId: id(1), path: 'a.md', content: '# A\n[[b]]\n', base: null }),
      );
      const written = await answerTo(conn, id(1));
      expect(written).toMatchObject({ ok: true });
      expect(written.version).toBeTruthy();

      conn.socket.send(JSON.stringify({ kind: 'library-list', requestId: id(2) }));
      const listed = (await answerTo(conn, id(2))) as { ok: boolean; entries: { path: string }[] };
      expect(listed.ok).toBe(true);
      expect(listed.entries.map((e) => e.path)).toContain('a.md');

      conn.socket.send(JSON.stringify({ kind: 'library-read', requestId: id(3), path: 'a.md' }));
      const read = (await answerTo(conn, id(3))) as { ok: boolean; tome: { content: string } };
      expect(read.ok).toBe(true);
      expect(read.tome.content).toContain('# A');

      conn.socket.send(JSON.stringify({ kind: 'library-backlinks', requestId: id(4), path: 'a.md' }));
      expect(await answerTo(conn, id(4))).toMatchObject({ ok: true });
    });

    it('refuses a bad path in plain words, never throwing', async () => {
      const conn = await withLibrary();
      conn.socket.send(JSON.stringify({ kind: 'library-read', requestId: id(5), path: '../x.md' }));
      expect(await answerTo(conn, id(5))).toMatchObject({ ok: false, reason: 'not in the Library' });
      conn.socket.send(JSON.stringify({ kind: 'library-list', requestId: id(6) }));
      expect(await answerTo(conn, id(6))).toMatchObject({ ok: true });
    });

    it('sends library-changed after a write on disk', async () => {
      const conn = await withLibrary();
      mkdirSync(join(libraryDir, 'sub'), { recursive: true });
      writeFileSync(join(libraryDir, 'sub', 'new.md'), '# New\n');
      const changed = await waitForFrame(conn, (f) => f.kind === 'library-changed', 5000);
      expect(changed.paths ?? changed.all).toBeTruthy();
    });

    it('answers a library frame that makes the library throw with a plain reason', async () => {
      const conn = await withLibrary();
      library!.list = async () => {
        throw new Error('boom');
      };
      conn.socket.send(JSON.stringify({ kind: 'library-list', requestId: id(7) }));
      expect(await answerTo(conn, id(7))).toMatchObject({ ok: false, reason: 'could not answer' });
    });

    it('answers library frames with "this Kingdom has no Library" when off', async () => {
      createNode();
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (f) => f.kind === 'hello');
      conn.socket.send(JSON.stringify({ kind: 'library-list', requestId: id(8) }));
      expect(await answerTo(conn, id(8))).toMatchObject({ ok: false, reason: 'this Kingdom has no Library' });
      conn.socket.send(
        JSON.stringify({ kind: 'library-write', requestId: id(9), path: 'a.md', content: id(5), base: null }),
      );
      expect(await answerTo(conn, id(9))).toMatchObject({ ok: false, reason: 'this Kingdom has no Library' });
    });
  });

  it.each([
    ['folder', true],
    [undefined, false],
  ] as const)(
    'tells the factory the Library, and grants its folder only with libraryQuests=%s (#290)',
    async (quests, granted) => {
      const libDir = mkdtempSync(join(testRoot, 'library-'));
      const attachmentsDir = mkdtempSync(join(testRoot, 'attach-'));
      const lib = createLibrary({ dir: libDir, log: () => {}, onChange: () => {} });
      await lib.start();
      try {
        createNode({ attachmentsDir, library: lib, ...(quests ? { libraryQuests: quests } : {}) });
        const conn = await nextConnection(harness, 0);
        await waitForFrame(conn, (f) => f.kind === 'hello');
        const session = randomUUID();
        conn.socket.send(JSON.stringify({ type: 'session.start', node: 'test', session, cwd: '/w', prompt: 'hi' }));
        await waitForFrame(conn, (f) => f.type === 'session.started');
        const opts = created[0]!.opts as { library?: string; addDirs?: string[] };
        expect(opts.library).toBe(lib.dir);
        expect(opts.addDirs?.includes(lib.dir) ?? false).toBe(granted);
        expect(opts.addDirs).toContain(join(attachmentsDir, session));
      } finally {
        lib.stop();
      }
    },
  );

  it('saves files sent with a prompt or follow-up, names them in the text, and removes them on close', async () => {
    const attachmentsDir = mkdtempSync(join(testRoot, 'attach-'));
    createNode({ attachmentsDir });
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const session = randomUUID();
    const file = (name: string, text: string) => ({
      name,
      type: 'text/plain',
      data: Buffer.from(text).toString('base64'),
    });
    conn.socket.send(
      JSON.stringify({
        type: 'session.start',
        node: 'test',
        session,
        cwd: '/w',
        prompt: 'Read this',
        attachments: [file('a.txt', 'first')],
      }),
    );
    const started = (await waitForFrame(conn, (f) => f.type === 'session.started')) as {
      payload: { prompt: string; label: string };
    };
    const [, first] = /\[Attached file: (.+)\]/.exec(started.payload.prompt)!;
    expect(readFileSync(first!, 'utf8')).toBe('first');
    expect(started.payload.label).toBe('Read this');
    expect(created[0]!.opts).toMatchObject({ addDirs: [join(attachmentsDir, session)] });
    expect(created[0]!.fake.start).toHaveBeenCalledWith(started.payload.prompt);

    conn.socket.send(
      JSON.stringify({ type: 'session.send', session, text: 'And this', attachments: [file('b.txt', 'second')] }),
    );
    const message = (await waitForFrame(conn, (f) => f.type === 'user.message')) as { payload: { text: string } };
    const [, second] = /\[Attached file: (.+)\]/.exec(message.payload.text)!;
    expect(readFileSync(second!, 'utf8')).toBe('second');
    expect(created[0]!.fake.send).toHaveBeenCalledWith(message.payload.text);

    conn.socket.send(JSON.stringify({ type: 'session.close', session }));
    await waitForFrame(conn, (f) => f.type === 'session.closed');
    expect(existsSync(join(attachmentsDir, session))).toBe(false);
  });

  describe('a command that throws', () => {
    const ended = { exitCode: null, signal: null, reason: 'error' };
    const hello = async () => {
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (f) => f.kind === 'hello');
      return conn;
    };
    const start = (conn: ConnRecorder, session: string) =>
      conn.socket.send(JSON.stringify({ type: 'session.start', node: 'test', session, cwd: '/w', prompt: 'p' }));
    const failing = (session: string, method: 'start' | 'send') => {
      sessionFactory = vi.fn((opts) => {
        const fake = new FakeSession();
        if (opts.session === session) {
          fake[method].mockImplementation(() => {
            throw new Error('spawn ENOTDIR');
          });
        }
        created.push({ opts, fake });
        return fake;
      });
      createNode({ sessionFactory });
    };
    /** Rejections the node leaves unhandled: Node's default for one is to end the process, with every Quest. */
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => void rejections.push(reason);
    beforeEach(() => {
      rejections.length = 0;
      process.on('unhandledRejection', onRejection);
    });
    afterEach(() => void process.off('unhandledRejection', onRejection));

    it('ends only that Quest when its start throws', async () => {
      const bad = randomUUID();
      const good = randomUUID();
      failing(bad, 'start');
      const conn = await hello();
      start(conn, bad);
      expect(await waitForFrame(conn, (f) => f.type === 'error' && f.session === bad)).toMatchObject({
        payload: { message: expect.stringContaining('spawn ENOTDIR') },
      });
      expect(await waitForFrame(conn, (f) => f.type === 'session.ended' && f.session === bad)).toMatchObject({
        payload: ended,
      });
      start(conn, good);
      await waitForFrame(conn, (f) => f.type === 'session.started' && f.session === good);
      expect(rejections).toEqual([]);
      expect(harness.connections).toHaveLength(1);
    });

    it('says why when the session could not even be made, and no seq was used', async () => {
      const session = randomUUID();
      createNode({
        sessionFactory: () => {
          throw new Error('mkdir EACCES');
        },
      });
      const conn = await hello();
      start(conn, session);
      expect(await waitForFrame(conn, (f) => f.kind === 'node-error')).toMatchObject({
        session,
        message: expect.stringContaining('mkdir EACCES'),
      });
      expect(rejections).toEqual([]);
    });

    it('ends the Quest when a follow-up throws, rather than only logging it', async () => {
      const session = randomUUID();
      failing(session, 'send');
      const conn = await hello();
      start(conn, session);
      await waitForFrame(conn, (f) => f.type === 'session.started');
      conn.socket.send(JSON.stringify({ type: 'session.send', session, text: 'next' }));
      expect(await waitForFrame(conn, (f) => f.type === 'error')).toMatchObject({
        payload: { message: expect.stringContaining('spawn ENOTDIR') },
      });
      expect(await waitForFrame(conn, (f) => f.type === 'session.ended')).toMatchObject({ payload: ended });
    });

    it('denies the Quest’s waiting approvals when it ends this way', async () => {
      const session = randomUUID();
      failing(session, 'send');
      const conn = await hello();
      start(conn, session);
      await waitForFrame(conn, (f) => f.type === 'session.started');
      const decision = node!.handlePermissionRequest({
        session,
        requestId: 'r1',
        toolName: 'Bash',
        input: {},
      });
      await waitForFrame(conn, (f) => f.type === 'permission.request');
      conn.socket.send(JSON.stringify({ type: 'session.send', session, text: 'next' }));
      expect(await decision).toMatchObject({ behavior: 'deny' });
    });

    it('only reports a failed Stop or mode change: the process is still running', async () => {
      const session = randomUUID();
      createNode();
      const conn = await hello();
      start(conn, session);
      await waitForFrame(conn, (f) => f.type === 'session.started');
      created[0]!.fake.interrupt.mockImplementation(() => {
        throw new Error('write EPIPE');
      });
      conn.socket.send(JSON.stringify({ type: 'session.interrupt', session }));
      expect(await waitForFrame(conn, (f) => f.type === 'error')).toMatchObject({
        payload: { message: expect.stringContaining('write EPIPE') },
      });
      expect(conn.frames.some((f) => f.type === 'session.ended')).toBe(false);
    });

    it('still records the close when stopping the process throws', async () => {
      const session = randomUUID();
      createNode();
      const conn = await hello();
      start(conn, session);
      await waitForFrame(conn, (f) => f.type === 'session.started');
      created[0]!.fake.close.mockImplementation(() => {
        throw new Error('kill failed');
      });
      conn.socket.send(JSON.stringify({ type: 'session.close', session }));
      await waitForFrame(conn, (f) => f.type === 'error' && f.session === session);
      await waitForFrame(conn, (f) => f.type === 'session.closed');
      expect(rejections).toEqual([]);
    });

    it('still stops every other Quest on shutdown when one of them throws', async () => {
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      createNode();
      const conn = await hello();
      start(conn, randomUUID());
      start(conn, randomUUID());
      await waitUntil(() => created.length === 2);
      created[0]!.fake.close.mockImplementation(() => {
        throw new Error('kill failed');
      });
      await node!.close();
      expect(created[1]!.fake.close).toHaveBeenCalled();
      errors.mockRestore();
    });

    // A read-only parent stops the removal; Windows folders don't take that mode.
    it.skipIf(process.platform === 'win32')('still records the close when its files cannot be removed', async () => {
      const attachmentsDir = mkdtempSync(join(testRoot, 'attach-'));
      const session = randomUUID();
      createNode({ attachmentsDir });
      const conn = await hello();
      start(conn, session);
      await waitForFrame(conn, (f) => f.type === 'session.started');
      writeFileSync(join(attachmentsDir, session, 'kept'), '');
      chmodSync(join(attachmentsDir, session), 0o500);
      try {
        conn.socket.send(JSON.stringify({ type: 'session.close', session }));
        await waitForFrame(conn, (f) => f.type === 'error' && f.session === session);
        await waitForFrame(conn, (f) => f.type === 'session.closed');
        expect(rejections).toEqual([]);
      } finally {
        chmodSync(join(attachmentsDir, session), 0o700);
      }
    });
  });

  it('logs a stray rejection and carries on, instead of ending every Quest', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const target = new EventEmitter();
    surviveRejections(target);
    target.emit('unhandledRejection', new Error('stray'));
    expect(errors).toHaveBeenCalledWith('[crystal] unhandled rejection', expect.any(Error));
    errors.mockRestore();
  });

  it("reports files it couldn't save instead of sending the follow-up without them", async () => {
    const blocked = join(mkdtempSync(join(testRoot, 'attach-')), 'not-a-folder');
    writeFileSync(blocked, '');
    createNode({ attachmentsDir: blocked });
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const session = randomUUID();
    conn.socket.send(JSON.stringify({ type: 'session.start', node: 'test', session, cwd: '/w', prompt: 'p' }));
    await waitForFrame(conn, (f) => f.type === 'session.started');
    const file = { name: 'a.txt', type: 'text/plain', data: Buffer.from('x').toString('base64') };
    conn.socket.send(JSON.stringify({ type: 'session.send', session, text: 'see file', attachments: [file] }));
    expect(await waitForFrame(conn, (f) => f.kind === 'node-error')).toMatchObject({
      session,
      message: expect.stringContaining('could not save the attached files'),
    });
    expect(created[0]!.fake.send).not.toHaveBeenCalled();
  });

  it('closes its sessions on close and waits for their processes to stop', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    conn.socket.send(
      JSON.stringify({ type: 'session.start', node: 'test', session: randomUUID(), cwd: '/w', prompt: 'p' }),
    );
    await waitUntil(() => created.length === 1);
    let release!: () => void;
    created[0]!.fake.stoppedPromise = new Promise<void>((resolve) => (release = resolve));
    let closed = false;
    const closing = node!.close().then(() => (closed = true));
    expect(created[0]!.fake.close).toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed).toBe(false);
    release();
    await closing;
    expect(closed).toBe(true);
    node = undefined;
  });

  it('sends its token as a bearer header when it has one, and none otherwise', async () => {
    node = startNode({ hubUrl: harness.url, node: 'test', token: 's3cret', sessionFactory, permissionServer });
    expect((await nextConnection(harness, 0)).authorization).toBe('Bearer s3cret');
    node.close();

    createNode();
    expect((await nextConnection(harness, 1)).authorization).toBeUndefined();
  });

  it('reports which sessions are mid-turn, for a deploy waiting to restart', async () => {
    const node = createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const [a, b] = [randomUUID(), randomUUID()];
    for (const session of [a, b]) {
      conn.socket.send(JSON.stringify({ type: 'session.start', node: 'test', session, cwd: '/w', prompt: 'p' }));
    }
    await waitUntil(() => created.length === 2);

    created[1]!.fake.busy = true;
    created[1]!.fake.busyReason = 'turn open for 4m';
    expect(node.status()).toEqual({ node: 'test', sessions: 2, busy: [b], reasons: { [b]: 'turn open for 4m' } });
  });

  describe('sessions found outside the bridge', () => {
    const found = { id: randomUUID(), cwd: '/home/me/code', title: 'Fix the login test', updatedAt: 5, messages: 3 };
    const replay = [
      { type: 'user.message' as const, payload: { text: 'Fix the login test' } },
      {
        type: 'claude.event' as const,
        payload: { engine: 'claude' as const, raw: { type: 'assistant', message: { id: 'm' } } },
      },
    ];
    const transcripts = {
      list: vi.fn(async () => [found]),
      load: vi.fn(async (id: string) => (id === found.id ? { summary: found, events: replay } : undefined)),
    };

    it('reports them after hello', async () => {
      createNode({ transcripts });
      const conn = await nextConnection(harness, 0);
      const frame = await waitForFrame(conn, (f) => f.kind === 'external');
      expect(frame).toEqual({ kind: 'external', sessions: [found] });
      expect(conn.frames[0]?.kind).toBe('hello');
    });

    it('adopts one: session.started marked adopted, then its history, with no process started', async () => {
      createNode({ transcripts });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (f) => f.kind === 'external');

      conn.socket.send(JSON.stringify({ type: 'session.adopt', node: 'test', session: found.id }));
      const started = await waitForFrame(conn, (f) => f.type === 'session.started');
      expect(started).toMatchObject({
        session: found.id,
        seq: 0,
        payload: { cwd: '/home/me/code', prompt: 'Fix the login test', label: 'Fix the login test', adopted: true },
      });
      const history = await waitForFrame(conn, (f) => f.type === 'claude.event');
      expect(history).toMatchObject({ seq: 2, payload: replay[1]!.payload });
      expect(conn.frames.find((f) => f.type === 'user.message')).toMatchObject({
        seq: 1,
        payload: { text: 'Fix the login test' },
      });
      expect(created[0]!.opts.cwd).toBe('/home/me/code');
      expect(created[0]!.fake.start).not.toHaveBeenCalled();
    });

    it('adopts on the requested engine, says so in session.started, and refuses one it does not run', async () => {
      createNode({ transcripts, engines: ['stream', 'interactive'] });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (f) => f.kind === 'external');
      conn.socket.send(
        JSON.stringify({ type: 'session.adopt', node: 'test', session: found.id, engine: 'interactive' }),
      );
      expect(await waitForFrame(conn, (f) => f.type === 'session.started')).toMatchObject({
        payload: { adopted: true, engine: 'interactive' },
      });
      expect(created[0]!.opts).toMatchObject({ engine: 'interactive' });

      node?.close();
      createNode({ transcripts });
      const plain = await nextConnection(harness, 1);
      await waitForFrame(plain, (f) => f.kind === 'external');
      plain.socket.send(
        JSON.stringify({ type: 'session.adopt', node: 'test', session: found.id, engine: 'interactive' }),
      );
      expect(await waitForFrame(plain, (f) => f.kind === 'node-error')).toMatchObject({ session: found.id });
      expect(created).toHaveLength(1);
    });

    it('refuses to adopt a session it already has, or one with no transcript', async () => {
      createNode({ transcripts });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (f) => f.kind === 'hello');
      const missing = randomUUID();
      conn.socket.send(JSON.stringify({ type: 'session.adopt', node: 'test', session: missing }));
      expect(await waitForFrame(conn, (f) => f.kind === 'node-error')).toMatchObject({ session: missing });
    });
  });

  it('reads a file in a held Quest-s folder for the viewer, answering the request by id', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'crystal-node-files-'));
    writeFileSync(join(dir, 'notes.md'), '# Notes\n');
    try {
      createNode();
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (f) => f.kind === 'hello');
      const session = randomUUID();
      conn.socket.send(JSON.stringify({ type: 'session.start', node: 'test', session, cwd: dir, prompt: 'p' }));
      await waitForFrame(conn, (f) => f.type === 'session.started');

      const requestId = randomUUID();
      // A cwd from the hub is ignored for a Quest the node holds: it reads from the Quest's own folder.
      conn.socket.send(JSON.stringify({ type: 'file.read', session, requestId, path: 'notes.md', cwd: '/elsewhere' }));
      expect(await waitForFrame(conn, (f) => f.kind === 'file')).toEqual({
        kind: 'file',
        requestId,
        ok: true,
        path: 'notes.md',
        content: '# Notes\n',
        size: 8,
        truncated: false,
      });

      const escape = randomUUID();
      conn.socket.send(JSON.stringify({ type: 'file.read', session, requestId: escape, path: '../../etc/hosts' }));
      expect(await waitForFrame(conn, (f) => f.kind === 'file' && f.requestId === escape)).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/outside/),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads from the hub-filled folder for a Quest it no longer holds, and refuses without one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'crystal-node-files-'));
    writeFileSync(join(dir, 'a.txt'), 'hi');
    try {
      createNode();
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (f) => f.kind === 'hello');
      const session = randomUUID();
      const [withCwd, without] = [randomUUID(), randomUUID()];
      conn.socket.send(JSON.stringify({ type: 'file.read', session, requestId: withCwd, path: 'a.txt', cwd: dir }));
      expect(await waitForFrame(conn, (f) => f.kind === 'file' && f.requestId === withCwd)).toMatchObject({
        ok: true,
        content: 'hi',
      });
      conn.socket.send(JSON.stringify({ type: 'file.read', session, requestId: without, path: 'a.txt' }));
      expect(await waitForFrame(conn, (f) => f.kind === 'file' && f.requestId === without)).toMatchObject({
        ok: false,
        reason: expect.stringMatching(/unknown/),
      });
      expect(created).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('starts a fork in the source folder and says what it forked from', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const [source, fork] = [randomUUID(), randomUUID()];
    conn.socket.send(
      JSON.stringify({ type: 'session.start', node: 'test', session: fork, cwd: '/w', prompt: 'p', forkFrom: source }),
    );
    expect(await waitForFrame(conn, (f) => f.type === 'session.started')).toMatchObject({
      session: fork,
      payload: { cwd: '/w', forkedFrom: source },
    });
    expect(created[0]!.opts).toMatchObject({ session: fork, cwd: '/w', forkFrom: source });
  });

  it('refuses a fork into a new worktree: the conversation is keyed by its folder', async () => {
    createNode({ worktrees: vi.fn() });
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const fork = randomUUID();
    conn.socket.send(
      JSON.stringify({
        type: 'session.start',
        node: 'test',
        session: fork,
        cwd: '/w',
        prompt: 'p',
        forkFrom: randomUUID(),
        worktree: true,
      }),
    );
    expect(await waitForFrame(conn, (f) => f.kind === 'node-error')).toMatchObject({ session: fork });
    expect(created).toHaveLength(0);
  });

  it('lists its engines in hello, starts a session on the requested one, and refuses one it does not run', async () => {
    createNode({ engines: ['stream', 'interactive'] });
    const conn = await nextConnection(harness, 0);
    expect(await waitForFrame(conn, (f) => f.kind === 'hello')).toMatchObject({ engines: ['stream', 'interactive'] });
    const session = randomUUID();
    conn.socket.send(
      JSON.stringify({ type: 'session.start', node: 'test', session, cwd: '/w', prompt: 'p', engine: 'interactive' }),
    );
    expect(await waitForFrame(conn, (f) => f.type === 'session.started')).toMatchObject({
      payload: { engine: 'interactive' },
    });
    expect(created[0]!.opts).toMatchObject({ engine: 'interactive' });

    node?.close();
    createNode();
    const plain = await nextConnection(harness, 1);
    expect((await waitForFrame(plain, (f) => f.kind === 'hello')).engines).toBeUndefined();
    const refused = randomUUID();
    plain.socket.send(
      JSON.stringify({
        type: 'session.start',
        node: 'test',
        session: refused,
        cwd: '/w',
        prompt: 'p',
        engine: 'interactive',
      }),
    );
    expect(await waitForFrame(plain, (f) => f.kind === 'node-error')).toMatchObject({ session: refused });
    expect(created).toHaveLength(1);
  });

  it('starts a session in the requested mode, falls back to its default, and switches on session.mode', async () => {
    createNode({ defaultMode: 'auto' });
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const [planned, plain] = [randomUUID(), randomUUID()];
    conn.socket.send(
      JSON.stringify({ type: 'session.start', node: 'test', session: planned, cwd: '/w', prompt: 'p', mode: 'plan' }),
    );
    conn.socket.send(JSON.stringify({ type: 'session.start', node: 'test', session: plain, cwd: '/w', prompt: 'p' }));
    await waitUntil(() => created.length === 2);
    expect(created.map((c) => c.opts.permissionMode)).toEqual(['plan', 'auto']);

    conn.socket.send(JSON.stringify({ type: 'session.mode', session: plain, mode: 'acceptEdits' }));
    await waitUntil(() => created[1]!.fake.setMode.mock.calls.length > 0);
    expect(created[1]!.fake.setMode).toHaveBeenCalledWith('acceptEdits');
  });

  it('keeps a Quest’s permission mode on record, so a rebuild can never loosen it', async () => {
    createNode({ defaultMode: 'auto' });
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const session = randomUUID();
    conn.socket.send(JSON.stringify({ type: 'session.start', node: 'test', session, cwd: '/w', prompt: 'p' }));
    expect(await waitForFrame(conn, (frame) => frame.type === 'session.started')).toMatchObject({
      payload: { mode: 'auto' },
    });

    conn.socket.send(JSON.stringify({ type: 'session.mode', session, mode: 'manual' }));
    expect(await waitForFrame(conn, (frame) => frame.type === 'session.mode')).toMatchObject({
      session,
      payload: { mode: 'manual' },
    });
  });

  it('rebuilds a Quest in its own mode, not the node’s default', async () => {
    createNode({ defaultMode: 'auto' });
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    conn.socket.send(
      JSON.stringify({
        type: 'session.send',
        session: randomUUID(),
        text: 'carry on',
        resume: { cwd: '/w', nextSeq: 4, mode: 'manual' },
      }),
    );
    await waitUntil(() => created.length === 1);
    expect(created[0]!.opts.permissionMode).toBe('manual');
  });

  it('takes a mode change for a Quest it lost to a restart, so tightening it isn’t missed', async () => {
    createNode({ defaultMode: 'auto' });
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const session = randomUUID();
    conn.socket.send(
      JSON.stringify({
        type: 'session.mode',
        session,
        mode: 'manual',
        resume: { cwd: '/w', nextSeq: 4, mode: 'auto' },
      }),
    );
    expect(await waitForFrame(conn, (frame) => frame.type === 'session.mode')).toMatchObject({
      session,
      seq: 4,
      payload: { mode: 'manual' },
    });
    expect(created[0]!.opts.cwd).toBe('/w');
    expect(created[0]!.fake.setMode).toHaveBeenCalledWith('manual');
    expect(conn.frames.some((frame) => frame.kind === 'node-error')).toBe(false);
  });

  it('still says so for a mode change on a Quest it can’t find, from a hub that sends no resume', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    conn.socket.send(JSON.stringify({ type: 'session.mode', session: randomUUID(), mode: 'manual' }));
    expect(await waitForFrame(conn, (frame) => frame.kind === 'node-error')).toMatchObject({
      message: expect.stringContaining('unknown session'),
    });
  });

  it('says why the hub turned it away for a duplicate id, and keeps retrying', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');

    conn.socket.close(4009, 'another Crystal is connected as this node');

    await vi.waitFor(() =>
      expect(errors).toHaveBeenCalledWith(
        '[crystal:node] the hub refused this node: another Crystal is connected as this node',
      ),
    );
    await nextConnection(harness, 1);
    errors.mockRestore();
  });

  it('answers a question by approving with the answers added to its input', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const sessionId = randomUUID();
    conn.socket.send(
      JSON.stringify({ type: 'session.start', node: 'test', session: sessionId, cwd: '/w', prompt: 'p' }),
    );
    await waitForFrame(conn, (f) => f.type === 'session.started');

    const questions = [{ question: 'Which color?', options: [{ label: 'Red' }, { label: 'Blue' }] }];
    const requestId = randomUUID();
    const decision = node!.handlePermissionRequest({
      session: sessionId,
      requestId,
      toolName: 'AskUserQuestion',
      input: { questions },
    });
    await waitForFrame(conn, (f) => f.type === 'permission.request');
    conn.socket.send(
      JSON.stringify({
        type: 'permission.answer',
        session: sessionId,
        requestId,
        behavior: 'allow',
        answers: { 'Which color?': 'Blue' },
      }),
    );

    expect(await decision).toEqual({
      behavior: 'allow',
      updatedInput: { questions, answers: { 'Which color?': 'Blue' } },
    });
  });

  it('reports its project folders after hello', async () => {
    const projects = [{ path: '/home/me/code/app', name: 'app', lastUsed: 7 }];
    createNode({ projects: async () => projects });
    const conn = await nextConnection(harness, 0);
    expect(await waitForFrame(conn, (f) => f.kind === 'projects')).toEqual({ kind: 'projects', projects });
  });

  it('runs a session in a new worktree when asked, and says where in session.started', async () => {
    const worktrees = vi.fn(async (cwd: string, id: string) => ({
      path: `${cwd}/.worktrees/${id.slice(0, 8)}`,
      root: cwd,
      branch: `cb/${id.slice(0, 8)}`,
    }));
    createNode({ worktrees });
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const sessionId = randomUUID();
    conn.socket.send(
      JSON.stringify({
        type: 'session.start',
        node: 'test',
        session: sessionId,
        cwd: '/repo',
        prompt: 'p',
        worktree: true,
      }),
    );

    const started = await waitForFrame(conn, (f) => f.type === 'session.started');
    const path = `/repo/.worktrees/${sessionId.slice(0, 8)}`;
    expect(started).toMatchObject({
      payload: { cwd: path, worktree: { root: '/repo', branch: `cb/${sessionId.slice(0, 8)}` } },
    });
    expect(created[0]!.opts.cwd).toBe(path);
  });

  it('reads a folder written from home as a shell would, for a session, its worktree and its inventory', async () => {
    const worktrees = vi.fn(async (cwd: string) => ({ path: `${cwd}-tree`, root: cwd, branch: 'b' }));
    const listInventory = vi.fn(async () => []);
    createNode({ worktrees, listInventory });
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    for (const cwd of ['~/code/app', '~', '/w/~old']) {
      const session = randomUUID();
      conn.socket.send(JSON.stringify({ type: 'session.start', node: 'test', session, cwd, prompt: 'p' }));
      await waitForFrame(conn, (f) => f.type === 'session.started' && f.session === session);
    }
    expect(created.map((one) => one.opts.cwd)).toEqual([join(homedir(), 'code/app'), join(homedir()), '/w/~old']);

    const session = randomUUID();
    conn.socket.send(
      JSON.stringify({ type: 'session.start', node: 'test', session, cwd: '~/code/app', prompt: 'p', worktree: true }),
    );
    await waitForFrame(conn, (f) => f.type === 'session.started' && f.session === session);
    expect(worktrees).toHaveBeenCalledWith(join(homedir(), 'code/app'), session);
    conn.socket.send(JSON.stringify({ kind: 'list-inventory', requestId: randomUUID(), cwd: '~/code/app' }));
    await waitForFrame(conn, (f) => f.kind === 'inventory-listed');
    expect(listInventory).toHaveBeenCalledWith(join(homedir(), 'code/app'));
  });

  it('answers with a node-error, and starts nothing, when the worktree cannot be made', async () => {
    createNode({
      worktrees: async () => {
        throw new Error('/plain is not a git repository');
      },
    });
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const sessionId = randomUUID();
    conn.socket.send(
      JSON.stringify({
        type: 'session.start',
        node: 'test',
        session: sessionId,
        cwd: '/plain',
        prompt: 'p',
        worktree: true,
      }),
    );
    expect(await waitForFrame(conn, (f) => f.kind === 'node-error')).toMatchObject({
      session: sessionId,
      message: 'could not create a worktree: /plain is not a git repository',
    });
    expect(created).toHaveLength(0);
  });

  describe('closing a session', () => {
    async function started(extra: Partial<Parameters<typeof startNode>[0]> = {}) {
      createNode(extra);
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (f) => f.kind === 'hello');
      const sessionId = randomUUID();
      conn.socket.send(
        JSON.stringify({
          type: 'session.start',
          node: 'test',
          session: sessionId,
          cwd: '/r/.worktrees/abcd1234',
          prompt: 'p',
        }),
      );
      await waitForFrame(conn, (f) => f.type === 'session.started');
      return { conn, sessionId };
    }

    it('stops the process, removes the worktree when asked, and records session.closed', async () => {
      const removeWorktree = vi.fn(async () => ({ removed: true as const }));
      const { conn, sessionId } = await started({ removeWorktree });
      conn.socket.send(JSON.stringify({ type: 'session.close', session: sessionId, removeWorktree: true }));
      const closed = await waitForFrame(conn, (f) => f.type === 'session.closed');
      expect(closed).toMatchObject({ session: sessionId, payload: { worktree: { removed: true } } });
      expect(created[0]!.fake.close).toHaveBeenCalled();
      expect(removeWorktree).toHaveBeenCalledWith('/r/.worktrees/abcd1234');
    });

    it('leaves the worktree alone unless asked, and forgets the session either way', async () => {
      const removeWorktree = vi.fn();
      const { conn, sessionId } = await started({ removeWorktree });
      conn.socket.send(JSON.stringify({ type: 'session.close', session: sessionId }));
      expect(await waitForFrame(conn, (f) => f.type === 'session.closed')).toMatchObject({ payload: {} });
      expect(removeWorktree).not.toHaveBeenCalled();
      conn.socket.send(JSON.stringify({ type: 'session.send', session: sessionId, text: 'hi' }));
      expect(await waitForFrame(conn, (f) => f.kind === 'node-error')).toMatchObject({ session: sessionId });
    });

    it('closes a session it no longer holds, numbering after the hub-s events', async () => {
      createNode();
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (f) => f.kind === 'hello');
      const sessionId = randomUUID();
      conn.socket.send(
        JSON.stringify({ type: 'session.close', session: sessionId, resume: { cwd: '/w', nextSeq: 9 } }),
      );
      expect(await waitForFrame(conn, (f) => f.type === 'session.closed')).toMatchObject({
        session: sessionId,
        seq: 9,
      });
      expect(created).toHaveLength(0);
    });
  });

  it('sends hello first on connect', async () => {
    createNode();

    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');

    expect(conn.frames[0]).toEqual({ kind: 'hello', node: 'test', protocol: 1, sessions: [] });
  });

  it('names its release in hello when it knows one', async () => {
    createNode({ release: '0123456789ab' });
    const conn = await nextConnection(harness, 0);
    expect(await waitForFrame(conn, (f) => f.kind === 'hello')).toMatchObject({ release: '0123456789ab' });
  });

  it('creates a session on session.start and forwards events with increasing seq', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');

    const sessionId = randomUUID();
    conn.socket.send(
      JSON.stringify({
        type: 'session.start',
        node: 'test',
        session: sessionId,
        cwd: '/tmp/work',
        prompt: 'Fix the bug\nmore detail',
      }),
    );

    const started = await waitForFrame(conn, (f) => f.type === 'session.started');

    expect(sessionFactory).toHaveBeenCalledTimes(1);
    expect(created[0]!.opts).toEqual({
      session: sessionId,
      cwd: '/tmp/work',
      permissionUrl: `${PERMISSION_URL_BASE}/mcp/${sessionId}`,
      permissionMode: 'manual',
      addDirs: [join(attachmentsBase, sessionId)],
    });
    expect(created[0]!.fake.start).toHaveBeenCalledWith('Fix the bug\nmore detail');

    expect(started).toMatchObject({
      node: 'test',
      session: sessionId,
      seq: 0,
      type: 'session.started',
      payload: { cwd: '/tmp/work', prompt: 'Fix the bug\nmore detail', label: 'Fix the bug' },
    });
    expect(typeof started.ts).toBe('number');

    const fake = created[0]!.fake;
    fake.emit('event', { type: 'claude.event', payload: { engine: 'claude', raw: { hello: true } } });

    const claudeEnvelope = await waitForFrame(conn, (f) => f.type === 'claude.event');
    expect(claudeEnvelope).toMatchObject({
      session: sessionId,
      seq: 1,
      type: 'claude.event',
      payload: { engine: 'claude', raw: { hello: true } },
    });

    fake.emit('event', { type: 'session.ended', payload: { exitCode: 0, signal: null } });

    const endedEnvelope = await waitForFrame(conn, (f) => f.type === 'session.ended');
    expect(endedEnvelope).toMatchObject({
      session: sessionId,
      seq: 2,
      type: 'session.ended',
      payload: { exitCode: 0, signal: null },
    });
  });

  it('uses the first 60 chars of the prompt-s first line as the label', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');

    const sessionId = randomUUID();
    const longLine = 'x'.repeat(80);
    conn.socket.send(
      JSON.stringify({
        type: 'session.start',
        node: 'test',
        session: sessionId,
        cwd: '/tmp/work',
        prompt: `${longLine}\nsecond line`,
      }),
    );

    const started = await waitForFrame(conn, (f) => f.type === 'session.started');
    const payload = started.payload as { label: string };
    expect(payload.label).toBe(longLine.slice(0, 60));
    expect(payload.label).toHaveLength(60);
  });

  it('denies at once a permission request for a session it does not hold, sending nothing to the hub', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const decision = await node!.handlePermissionRequest({
      session: randomUUID(),
      requestId: randomUUID(),
      toolName: 'Bash',
      input: {},
    });
    expect(decision.behavior).toBe('deny');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(conn.frames.some((f) => f.type === 'permission.request')).toBe(false);
  });

  it('turns a permission request into an envelope and resolves it on permission.answer (allow)', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');

    const sessionId = randomUUID();
    conn.socket.send(
      JSON.stringify({
        type: 'session.start',
        node: 'test',
        session: sessionId,
        cwd: '/tmp/work',
        prompt: 'do stuff',
      }),
    );
    await waitForFrame(conn, (f) => f.type === 'session.started');

    const requestId = randomUUID();
    const request: PermissionRequest = {
      session: sessionId,
      requestId,
      toolName: 'Bash',
      input: { command: 'ls' },
      toolUseId: 'tu1',
    };
    const decisionPromise = node!.handlePermissionRequest(request);

    const requestEnvelope = await waitForFrame(conn, (f) => f.type === 'permission.request');
    expect(requestEnvelope).toMatchObject({
      session: sessionId,
      seq: 1,
      type: 'permission.request',
      payload: { requestId, toolName: 'Bash', input: { command: 'ls' }, toolUseId: 'tu1' },
    });

    conn.socket.send(JSON.stringify({ type: 'permission.answer', session: sessionId, requestId, behavior: 'allow' }));

    const decision: PermissionDecision = await decisionPromise;
    expect(decision).toEqual({ behavior: 'allow' });

    const resolvedEnvelope = await waitForFrame(conn, (f) => f.type === 'permission.resolved');
    expect(resolvedEnvelope).toMatchObject({
      session: sessionId,
      seq: 2,
      type: 'permission.resolved',
      payload: { requestId, behavior: 'allow' },
    });
  });

  it('resolves a deny with the given message, defaulting when none is given', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');

    const sessionId = randomUUID();
    conn.socket.send(
      JSON.stringify({
        type: 'session.start',
        node: 'test',
        session: sessionId,
        cwd: '/tmp/work',
        prompt: 'do stuff',
      }),
    );
    await waitForFrame(conn, (f) => f.type === 'session.started');

    const requestIdWithMessage = randomUUID();
    const decisionWithMessage = node!.handlePermissionRequest({
      session: sessionId,
      requestId: requestIdWithMessage,
      toolName: 'Bash',
      input: {},
    });
    await waitForFrame(
      conn,
      (f) => f.type === 'permission.request' && (f.payload as { requestId: string }).requestId === requestIdWithMessage,
    );
    conn.socket.send(
      JSON.stringify({
        type: 'permission.answer',
        session: sessionId,
        requestId: requestIdWithMessage,
        behavior: 'deny',
        message: 'no thanks',
      }),
    );
    await expect(decisionWithMessage).resolves.toEqual({ behavior: 'deny', message: 'no thanks' });

    const requestIdNoMessage = randomUUID();
    const decisionNoMessage = node!.handlePermissionRequest({
      session: sessionId,
      requestId: requestIdNoMessage,
      toolName: 'Bash',
      input: {},
    });
    await waitForFrame(
      conn,
      (f) => f.type === 'permission.request' && (f.payload as { requestId: string }).requestId === requestIdNoMessage,
    );
    conn.socket.send(
      JSON.stringify({
        type: 'permission.answer',
        session: sessionId,
        requestId: requestIdNoMessage,
        behavior: 'deny',
      }),
    );
    await expect(decisionNoMessage).resolves.toEqual({ behavior: 'deny', message: 'Denied by user' });
  });

  async function startSession(conn: ConnRecorder): Promise<{ sessionId: string; fake: FakeSession }> {
    const sessionId = randomUUID();
    conn.socket.send(
      JSON.stringify({ type: 'session.start', node: 'test', session: sessionId, cwd: '/tmp/work', prompt: 'do stuff' }),
    );
    await waitForFrame(conn, (f) => f.type === 'session.started' && f.session === sessionId);
    const fake = created.find((c) => c.opts.session === sessionId)!.fake;
    return { sessionId, fake };
  }

  it('ignores a repeated session.start for a session it already has, answering with a node-error', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const { sessionId, fake } = await startSession(conn);

    fake.emit('event', { type: 'claude.event', payload: { engine: 'claude', raw: { n: 1 } } });
    await waitForFrame(conn, (f) => f.type === 'claude.event' && f.seq === 1);

    const before = conn.frames.length;
    conn.socket.send(
      JSON.stringify({ type: 'session.start', node: 'test', session: sessionId, cwd: '/tmp/work', prompt: 'again' }),
    );
    const nodeError = await waitForNewFrame(conn, before, (f) => f.kind === 'node-error');
    expect(nodeError).toEqual({
      kind: 'node-error',
      session: sessionId,
      message: `session already exists: ${sessionId}`,
    });
    expect(sessionFactory).toHaveBeenCalledTimes(1);
    expect(fake.start).toHaveBeenCalledTimes(1);
    expect(conn.frames.filter((f) => f.type === 'session.started')).toHaveLength(1);

    // seq keeps counting on the original session state.
    fake.emit('event', { type: 'claude.event', payload: { engine: 'claude', raw: { n: 2 } } });
    const next = await waitForFrame(
      conn,
      (f) => f.type === 'claude.event' && (f.payload as { raw: { n: number } }).raw.n === 2,
    );
    expect(next.seq).toBe(2);
  });

  it('denies a pending permission request when its session ends, and ignores a late answer', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const { sessionId, fake } = await startSession(conn);
    const { sessionId: otherId } = await startSession(conn);

    const requestId = randomUUID();
    const decision = node!.handlePermissionRequest({ session: sessionId, requestId, toolName: 'Bash', input: {} });
    const otherRequestId = randomUUID();
    let otherSettled = false;
    const otherDecision = node!
      .handlePermissionRequest({ session: otherId, requestId: otherRequestId, toolName: 'Bash', input: {} })
      .then((d) => {
        otherSettled = true;
        return d;
      });
    await waitForFrame(
      conn,
      (f) => f.type === 'permission.request' && (f.payload as { requestId: string }).requestId === otherRequestId,
    );

    fake.emit('event', { type: 'session.ended', payload: { exitCode: 0, signal: null } });

    await expect(decision).resolves.toEqual({ behavior: 'deny', message: 'Session ended before an answer' });
    const resolved = await waitForFrame(conn, (f) => f.type === 'permission.resolved' && f.session === sessionId);
    expect(resolved.payload).toEqual({ requestId, behavior: 'deny' });

    // The other session's request is untouched.
    await delay(50);
    expect(otherSettled).toBe(false);

    // A late answer for the expired request is ignored: no second permission.resolved.
    conn.socket.send(JSON.stringify({ type: 'permission.answer', session: sessionId, requestId, behavior: 'allow' }));
    await delay(100);
    const resolvedFrames = conn.frames.filter(
      (f) => f.type === 'permission.resolved' && (f.payload as { requestId: string }).requestId === requestId,
    );
    expect(resolvedFrames).toHaveLength(1);

    conn.socket.send(
      JSON.stringify({ type: 'permission.answer', session: otherId, requestId: otherRequestId, behavior: 'allow' }),
    );
    await expect(otherDecision).resolves.toEqual({ behavior: 'allow' });
  });

  it('denies every pending permission request when the node closes', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const { sessionId } = await startSession(conn);

    const requestId = randomUUID();
    const decision = node!.handlePermissionRequest({ session: sessionId, requestId, toolName: 'Bash', input: {} });
    await waitForFrame(conn, (f) => f.type === 'permission.request');

    node!.close();

    const result = await Promise.race([decision, delay(500).then(() => 'still pending' as const)]);
    expect(result).toEqual({ behavior: 'deny', message: 'Session ended before an answer' });
  });

  it('routes session.send and session.interrupt to the matching session', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');

    const sessionId = randomUUID();
    conn.socket.send(
      JSON.stringify({
        type: 'session.start',
        node: 'test',
        session: sessionId,
        cwd: '/tmp/work',
        prompt: 'do stuff',
      }),
    );
    await waitForFrame(conn, (f) => f.type === 'session.started');
    const fake = created[0]!.fake;

    conn.socket.send(JSON.stringify({ type: 'session.send', session: sessionId, text: 'follow up' }));
    await waitUntil(() => fake.send.mock.calls.length > 0);
    expect(fake.send).toHaveBeenCalledWith('follow up');

    conn.socket.send(JSON.stringify({ type: 'session.interrupt', session: sessionId }));
    await waitUntil(() => fake.interrupt.mock.calls.length > 0);
    expect(fake.interrupt).toHaveBeenCalledTimes(1);
  });

  it('records a follow-up as a user.message envelope before forwarding it to the session', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');

    const sessionId = randomUUID();
    conn.socket.send(
      JSON.stringify({ type: 'session.start', node: 'test', session: sessionId, cwd: '/tmp/work', prompt: 'do stuff' }),
    );
    await waitForFrame(conn, (f) => f.type === 'session.started');
    const fake = created[0]!.fake;
    // Anything the session emits while handling the send must come after the user.message.
    fake.send.mockImplementation(() => {
      fake.emit('event', { type: 'claude.event', payload: { engine: 'claude', raw: { during: 'send' } } });
    });

    conn.socket.send(JSON.stringify({ type: 'session.send', session: sessionId, text: 'follow up' }));

    const userMessage = await waitForFrame(conn, (f) => f.type === 'user.message');
    const during = await waitForFrame(conn, (f) => f.type === 'claude.event');
    expect(userMessage).toMatchObject({
      session: sessionId,
      seq: 1,
      type: 'user.message',
      payload: { text: 'follow up' },
    });
    expect(during).toMatchObject({ seq: 2 });
    expect(fake.send).toHaveBeenCalledWith('follow up');
  });

  it('rebuilds a session it no longer has from a send that carries resume, continuing the hub-s seq', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');

    const sessionId = randomUUID();
    conn.socket.send(
      JSON.stringify({
        type: 'session.send',
        session: sessionId,
        text: 'still there?',
        resume: { cwd: '/tmp/old', nextSeq: 42 },
      }),
    );

    const userMessage = await waitForFrame(conn, (f) => f.type === 'user.message');
    expect(userMessage).toMatchObject({ session: sessionId, seq: 42, payload: { text: 'still there?' } });
    expect(created[0]!.opts).toEqual({
      session: sessionId,
      cwd: '/tmp/old',
      permissionUrl: `${PERMISSION_URL_BASE}/mcp/${sessionId}`,
      permissionMode: 'manual',
      addDirs: [join(attachmentsBase, sessionId)],
    });
    expect(created[0]!.fake.start).not.toHaveBeenCalled();
    expect(created[0]!.fake.send).toHaveBeenCalledWith('still there?');

    created[0]!.fake.emit('event', { type: 'claude.event', payload: { engine: 'claude', raw: { n: 1 } } });
    expect(await waitForFrame(conn, (f) => f.type === 'claude.event')).toMatchObject({ seq: 43 });
  });

  it('rebuilds a session on the engine its resume names', async () => {
    createNode({ engines: ['stream', 'interactive'] });
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const sessionId = randomUUID();
    conn.socket.send(
      JSON.stringify({
        type: 'session.send',
        session: sessionId,
        text: 'still there?',
        resume: { cwd: '/tmp/old', nextSeq: 7, engine: 'interactive' },
      }),
    );
    await waitForFrame(conn, (f) => f.type === 'user.message');
    expect(created[0]!.opts).toMatchObject({ session: sessionId, cwd: '/tmp/old', engine: 'interactive' });
    expect(created[0]!.fake.send).toHaveBeenCalledWith('still there?');
  });

  it('starts a session with the effort it asks for, records it, and keeps it when rebuilding from a resume', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const session = randomUUID();
    conn.socket.send(
      JSON.stringify({ type: 'session.start', node: 'test', session, cwd: '/w', prompt: 'p', effort: 'xhigh' }),
    );
    expect(await waitForFrame(conn, (f) => f.type === 'session.started')).toMatchObject({
      payload: { effort: 'xhigh' },
    });
    expect(created[0]!.opts).toMatchObject({ effort: 'xhigh' });

    const rebuilt = randomUUID();
    conn.socket.send(
      JSON.stringify({
        type: 'session.send',
        session: rebuilt,
        text: 'still there?',
        resume: { cwd: '/tmp/old', nextSeq: 7, effort: 'low' },
      }),
    );
    await waitForFrame(conn, (f) => f.type === 'user.message' && f.session === rebuilt);
    expect(created[1]!.opts).toMatchObject({ session: rebuilt, effort: 'low' });
  });

  it('refuses to rebuild a session on an engine it no longer runs, starting nothing', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');
    const sessionId = randomUUID();
    conn.socket.send(
      JSON.stringify({
        type: 'session.send',
        session: sessionId,
        text: 'hi',
        resume: { cwd: '/tmp/old', nextSeq: 7, engine: 'interactive' },
      }),
    );
    expect(await waitForFrame(conn, (f) => f.kind === 'node-error')).toMatchObject({ session: sessionId });
    expect(created).toHaveLength(0);
  });

  it('answers a command for an unknown session with a node-error frame, not an envelope that could collide on seq', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');

    const unknownId = randomUUID();
    expect(() =>
      conn.socket.send(JSON.stringify({ type: 'session.send', session: unknownId, text: 'hi' })),
    ).not.toThrow();

    const nodeError = await waitForFrame(conn, (f) => f.kind === 'node-error' && f.session === unknownId);
    expect(nodeError).toEqual({ kind: 'node-error', session: unknownId, message: `unknown session: ${unknownId}` });
    expect(conn.frames.some((f) => f.type === 'error')).toBe(false);
    expect(sessionFactory).not.toHaveBeenCalled();

    // The connection is still alive and keeps handling further commands afterward.
    const frameCountBefore = conn.frames.length;
    expect(() => conn.socket.send(JSON.stringify({ type: 'session.interrupt', session: unknownId }))).not.toThrow();
    const second = await waitForNewFrame(
      conn,
      frameCountBefore,
      (f) => f.kind === 'node-error' && f.session === unknownId,
    );
    expect(second).toBeDefined();
    expect(conn.frames.some((f) => f.type === 'error')).toBe(false);
  });

  it('drops malformed JSON and unrecognized frames from the hub without throwing', async () => {
    createNode();
    const conn = await nextConnection(harness, 0);
    await waitForFrame(conn, (f) => f.kind === 'hello');

    expect(() => conn.socket.send('not json {{{')).not.toThrow();
    expect(() => conn.socket.send(JSON.stringify({ totally: 'unrecognized' }))).not.toThrow();

    // The link still works afterward: a well-formed command gets a normal response.
    const unknownId = randomUUID();
    conn.socket.send(JSON.stringify({ type: 'session.interrupt', session: unknownId }));
    const nodeError = await waitForFrame(conn, (f) => f.kind === 'node-error' && f.session === unknownId);
    expect(nodeError).toBeDefined();
  });

  describe('a hub that goes quiet', () => {
    it('drops a socket that stopped answering and dials again, though nothing ever closed it', async () => {
      node = startNode({ hubUrl: harness.url, node: 'test', sessionFactory, permissionServer, heartbeatMs: 20 });
      const conn0 = await nextConnection(harness, 0);
      await waitForFrame(conn0, (f) => f.kind === 'hello');

      // The far side stays connected and stops reading, which is what a restarted proxy leaves behind.
      conn0.socket.pause();

      const conn1 = await nextConnection(harness, 1);
      expect(await waitForFrame(conn1, (f) => f.kind === 'hello')).toMatchObject({ node: 'test' });
    });

    it('gives up on a dial the hub never answers and dials again', async () => {
      // Accepts TCP and then says nothing, the way a stalled TLS handshake looks from the Kingdom.
      const dials: Socket[] = [];
      const dialed = new EventEmitter();
      const silent = createNetServer((socket) => {
        dials.push(socket);
        dialed.emit('dial');
      });
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
      const { port } = silent.address() as AddressInfo;
      try {
        node = startNode({
          hubUrl: `ws://127.0.0.1:${port}/node`,
          node: 'test',
          sessionFactory,
          permissionServer,
          handshakeTimeoutMs: 50,
        });
        while (dials.length < 2) await new Promise((resolve) => dialed.once('dial', resolve));
        expect(dials.length).toBeGreaterThanOrEqual(2);
      } finally {
        node?.close();
        node = undefined;
        for (const socket of dials) socket.destroy();
        await new Promise((resolve) => silent.close(resolve));
      }
    });

    it('keeps a socket that answers', async () => {
      node = startNode({ hubUrl: harness.url, node: 'test', sessionFactory, permissionServer, heartbeatMs: 10 });
      const conn0 = await nextConnection(harness, 0);
      await waitForFrame(conn0, (f) => f.kind === 'hello');

      await delay(150);
      expect(harness.connections).toHaveLength(1);
    });
  });

  describe('reconnection', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('reconnects 1s after the server drops the socket and resends unacked envelopes', async () => {
      createNode();
      const conn0 = await nextConnection(harness, 0);
      await waitForFrame(conn0, (f) => f.kind === 'hello');

      const sessionId = randomUUID();
      conn0.socket.send(
        JSON.stringify({
          type: 'session.start',
          node: 'test',
          session: sessionId,
          cwd: '/tmp/work',
          prompt: 'do stuff',
        }),
      );
      const started = await waitForFrame(conn0, (f) => f.type === 'session.started');
      expect(started.seq).toBe(0);
      // Never ack it: it must come back after reconnecting.

      conn0.socket.terminate();
      await delay(100); // let the node's client socket notice the drop (real I/O, unaffected by fake timers)

      vi.advanceTimersByTime(999);
      await delay(20);
      expect(harness.connections).toHaveLength(1); // no reconnect attempt yet

      vi.advanceTimersByTime(1); // now at 1000ms since the drop
      const conn1 = await nextConnection(harness, 1);
      const hello2 = await waitForFrame(conn1, (f) => f.kind === 'hello');
      // It also tells the hub which sessions it still holds, so the hub can release the rest.
      expect(hello2).toEqual({ kind: 'hello', node: 'test', protocol: 1, sessions: [sessionId] });

      const resent = await waitForFrame(conn1, (f) => f.type === 'session.started');
      expect(resent).toEqual(started);
    });

    it('keeps backing off while the hub refuses its hello, instead of redialling every second', async () => {
      createNode();
      for (const [i, wait] of [1000, 2000, 4000].entries()) {
        const conn = await nextConnection(harness, i);
        await waitForFrame(conn, (f) => f.kind === 'hello');
        conn.socket.close(4006, 'protocol v2 not supported; this hub speaks v1');
        await delay(100);
        vi.advanceTimersByTime(wait - 1);
        await delay(20);
        expect(harness.connections).toHaveLength(i + 1); // not yet
        vi.advanceTimersByTime(1);
      }
      await nextConnection(harness, 3);
    });

    it('takes the version a refusing hub names, so it can update its way past the refusal', async () => {
      const onKingdomVersion = vi.fn();
      createNode({ onKingdomVersion });
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (f) => f.kind === 'hello');
      conn.socket.send(JSON.stringify({ kind: 'kingdom-version', version: '1.2.3' }));
      conn.socket.close(4006, 'protocol v2 not supported; this hub speaks v1');
      await delay(100);
      expect(onKingdomVersion).toHaveBeenCalledWith('1.2.3');
    });

    it('backs off 1s, 2s, 4s, 8s, 16s then caps at 30s on repeated failed connections, and resets after a success', async () => {
      harness.rejectNextConnections = 6; // attempts 0-5 fail outright; attempt 6 succeeds
      createNode();

      await delay(50); // attempt 0 (immediate)
      expect(harness.rejectNextConnections).toBe(5);
      expect(harness.connections).toHaveLength(0);

      const delays = [1000, 2000, 4000, 8000, 16000, 30000];
      for (const [i, ms] of delays.entries()) {
        vi.advanceTimersByTime(ms - 1);
        await delay(15);
        expect(harness.connections).toHaveLength(0); // no success yet

        vi.advanceTimersByTime(1);
        await delay(40);

        if (i < delays.length - 1) {
          // attempts 1-5: still rejected
          expect(harness.rejectNextConnections).toBe(5 - (i + 1));
          expect(harness.connections).toHaveLength(0);
        }
      }

      // The final attempt (after the 30s-capped wait) succeeds.
      const conn = await nextConnection(harness, 0);
      await waitForFrame(conn, (f) => f.kind === 'hello');
      expect(harness.connections).toHaveLength(1);

      // Backoff resets to 1s once that link has lasted: a refused hello ends far sooner.
      vi.advanceTimersByTime(5000);
      conn.socket.terminate();
      await delay(100);

      vi.advanceTimersByTime(999);
      await delay(20);
      expect(harness.connections).toHaveLength(1);

      vi.advanceTimersByTime(1);
      const conn2 = await nextConnection(harness, 1);
      await waitForFrame(conn2, (f) => f.kind === 'hello');
      expect(harness.connections).toHaveLength(2);
    }, 10000);
  });
});
