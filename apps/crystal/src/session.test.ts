import { QUEST_PROMPT, questPrompt } from './permissions.js';
import type { TurnChanges } from './changes.js';
import type { DescriptionReporter } from './descriptions.js';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { spawn as realSpawn, type spawn as nodeSpawn } from 'node:child_process';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClaudeSession, type ClaudeSessionEvent } from './session.js';

// One temp root per run, removed at the end, so the suite leaves nothing behind (#323).
const testRoot = mkdtempSync(join(tmpdir(), 'cb-session-tests-'));
afterAll(() => rmSync(testRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures');

function readFixtureLines(name: string): string[] {
  return readFileSync(join(FIXTURES, `${name}.ndjson`), 'utf8')
    .split('\n')
    .filter((line) => line.length > 0);
}

interface FakeChild extends EventEmitter {
  stdout: PassThrough;
  stderr: PassThrough;
  stdin: Writable & { writes: string[] };
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  killSignals: NodeJS.Signals[];
  kill(signal?: NodeJS.Signals): boolean;
}

function createFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();

  const writes: string[] = [];
  const stdin = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      writes.push(chunk.toString());
      callback();
    },
  }) as FakeChild['stdin'];
  stdin.writes = writes;
  child.stdin = stdin;

  child.exitCode = null;
  child.signalCode = null;
  child.killSignals = [];
  child.kill = (signal) => {
    const sig = signal ?? 'SIGTERM';
    child.killSignals.push(sig);
    child.signalCode = sig;
    // Real Node fires 'exit' then 'close'; ClaudeSession only reacts to 'close'.
    child.emit('exit', null, sig);
    child.emit('close', null, sig);
    return true;
  };
  return child;
}

/** A fake child whose stdin always fails to write, like a dead process raising EPIPE. */
function createFakeChildWithFailingStdin(): FakeChild {
  const child = createFakeChild();
  const failingStdin = new Writable({
    write(_chunk, _encoding, callback) {
      callback(new Error('write EPIPE'));
    },
  }) as FakeChild['stdin'];
  failingStdin.writes = [];
  child.stdin = failingStdin;
  return child;
}

interface SpawnCall {
  command: string;
  args: string[];
  options: Record<string, unknown>;
}

function createSpawnMock(): { spawnFn: typeof nodeSpawn; calls: SpawnCall[]; children: FakeChild[] } {
  const calls: SpawnCall[] = [];
  const children: FakeChild[] = [];
  const spawnFn = ((command: string, args: string[], options: Record<string, unknown>) => {
    calls.push({ command, args, options });
    const child = createFakeChild();
    children.push(child);
    return child;
  }) as unknown as typeof nodeSpawn;
  return { spawnFn, calls, children };
}

function createSpawnMockWithFailingStdin(): { spawnFn: typeof nodeSpawn; children: FakeChild[] } {
  const children: FakeChild[] = [];
  const spawnFn = (() => {
    const child = createFakeChildWithFailingStdin();
    children.push(child);
    return child;
  }) as unknown as typeof nodeSpawn;
  return { spawnFn, children };
}

/** Let pending stream 'data' events (and any other queued microtasks) drain. */
async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function finishExit(child: FakeChild, code: number | null, signal: NodeJS.Signals | null = null): void {
  child.exitCode = code;
  child.signalCode = signal;
  // Real Node fires 'exit' then 'close'; ClaudeSession only reacts to 'close'.
  child.emit('exit', code, signal);
  child.emit('close', code, signal);
}

const SESSION_ID = '11111111-1111-1111-1111-111111111111';
// Must exist: a spawn error with a missing cwd is reported differently.
const CWD = tmpdir();
const PERMISSION_URL = `http://127.0.0.1:9999/mcp/${SESSION_ID}`;

function createSession(
  spawnFn: typeof nodeSpawn,
  overrides: Partial<{
    claudeBin: string;
    platform: NodeJS.Platform;
    idleMs: number;
    cwd: string;
    permissionMode: 'manual' | 'acceptEdits' | 'auto' | 'plan';
    forkFrom: string;
    chrome: boolean;
    effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    addDirs: string[];
    library: string;
    changes: TurnChanges;
    descriptions: DescriptionReporter;
    compactWindow: (model: string | undefined) => number | undefined;
  }> = {},
) {
  return new ClaudeSession({
    session: SESSION_ID,
    cwd: CWD,
    permissionUrl: PERMISSION_URL,
    spawn: spawnFn,
    ...overrides,
  });
}

describe('ClaudeSession descriptions', () => {
  it('hands each init to the reporter, and relays what it sends after the init', () => {
    const { spawnFn, children } = createSpawnMock();
    const line = { engine: 'claude', raw: { type: 'system', subtype: 'descriptions', descriptions: { a: 'b' } } };
    const descriptions = vi.fn((_init: unknown, emit: (payload: never) => void) => emit(line as never));
    const session = createSession(spawnFn, { descriptions });
    const events = collect(session);
    session.start('hi');
    const init = { type: 'system', subtype: 'init', skills: ['a'] };
    children[0]!.stdout.write(`${JSON.stringify(init)}\n`);

    return vi.waitFor(() => {
      expect(descriptions).toHaveBeenCalledWith(init, expect.any(Function));
      const raws = events.flatMap((e) => (e.type === 'claude.event' ? [e.payload.raw] : []));
      expect(raws).toEqual([init, line.raw]);
    });
  });
});

function collect(session: ClaudeSession): ClaudeSessionEvent[] {
  const events: ClaudeSessionEvent[] = [];
  session.on('event', (event: ClaudeSessionEvent) => events.push(event));
  return events;
}

describe('ClaudeSession', () => {
  afterEach(() => {
    delete process.env.CLAUDE_BIN;
  });

  it('spawns the first child with the Task 5 flags, and never --bare', () => {
    const { spawnFn, calls } = createSpawnMock();
    const session = createSession(spawnFn);

    session.start('hello');

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.command).toBe('claude');
    expect(call.args).toEqual([
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--mcp-config',
      JSON.stringify({ mcpServers: { crystal: { type: 'http', url: PERMISSION_URL, timeout: 86_400_000 } } }),
      '--permission-prompt-tool',
      'mcp__crystal__approve',
      // Crystal's own tools for naming the Quest (#287) and leaving Errands (#288) never ask.
      '--allowedTools',
      'mcp__crystal__title',
      'mcp__crystal__errand',
      'mcp__crystal__deed',
      'mcp__crystal__event',
      // The CLI defers MCP tools, so only the system prompt gets the Quest to use them (test/fixtures/README.md).
      '--append-system-prompt',
      QUEST_PROMPT,
      '--permission-mode',
      'manual',
      '--session-id',
      SESSION_ID,
    ]);
    expect(call.args.filter((a) => a === '--append-system-prompt')).toHaveLength(1);
    expect(call.args).not.toContain('--bare');
    expect(call.options.cwd).toBe(CWD);
    expect(call.options.stdio).toEqual(['pipe', 'pipe', 'pipe']);
  });

  it('starts a fork from another conversation under its own id, then resumes its own id', () => {
    const { spawnFn, calls, children } = createSpawnMock();
    const source = '11111111-2222-4333-8444-555555555555';
    const session = createSession(spawnFn, { forkFrom: source });

    session.start('try another way');

    expect(calls[0]!.args.slice(-5)).toEqual(['--resume', source, '--fork-session', '--session-id', SESSION_ID]);
    finishExit(children[0]!, 0);
    session.send('more');
    expect(calls[1]!.args.slice(-2)).toEqual(['--resume', SESSION_ID]);
    expect(calls[1]!.args).not.toContain('--fork-session');
    // A fork is a new Quest, so it names itself; a resumed one was named already, and isn't asked again (#287).
    expect(calls[0]!.args).toContain('--append-system-prompt');
    expect(calls[1]!.args).not.toContain('--append-system-prompt');
  });

  it('passes --effort when the session has one, on every process it starts (resumes too)', async () => {
    const { spawnFn, calls, children } = createSpawnMock();
    createSession(spawnFn).start('hello');
    expect(calls[0]!.args).not.toContain('--effort');

    const session = createSession(spawnFn, { effort: 'high' });
    session.start('hello');
    finishExit(children[1]!, 0);
    session.send('more');
    for (const call of [calls[1]!, calls[2]!]) {
      expect(call.args[call.args.indexOf('--effort') + 1]).toBe('high');
    }
  });

  it('tells a new Quest where the Library is, and a resumed one nothing more (#290)', () => {
    const { spawnFn, calls, children } = createSpawnMock();
    const session = createSession(spawnFn, { library: '/w/library' });
    session.start('hello');
    finishExit(children[0]!, 0);
    session.send('more');
    const at = calls[0]!.args.indexOf('--append-system-prompt');
    expect(calls[0]!.args[at + 1]).toBe(questPrompt({ library: '/w/library' }));
    expect(calls[1]!.args).not.toContain('--append-system-prompt');
  });

  it('gives every process it starts the extra folders it may read (--add-dir, one each)', async () => {
    const { spawnFn, calls, children } = createSpawnMock();
    const session = createSession(spawnFn, { addDirs: ['/tmp/files/s1'] });
    session.start('hello');
    finishExit(children[0]!, 0);
    session.send('more');
    for (const { args } of [calls[0]!, calls[1]!]) {
      const at = args.indexOf('--add-dir');
      expect(args[at + 1]).toBe('/tmp/files/s1');
      expect(args[at + 2]).toMatch(/^--/);
    }
  });

  it('adds --chrome only when the node enables it, on every process it starts', async () => {
    const { spawnFn, calls, children } = createSpawnMock();
    createSession(spawnFn).start('hello');
    expect(calls[0]!.args).not.toContain('--chrome');

    const session = createSession(spawnFn, { chrome: true });
    session.start('hello');
    finishExit(children[1]!, 0);
    session.send('more');
    expect(calls[1]!.args).toContain('--chrome');
    expect(calls[2]!.args).toContain('--chrome');
  });

  it('defaults claudeBin to CLAUDE_BIN, falling back to "claude"', () => {
    process.env.CLAUDE_BIN = 'claude-from-env';
    const { spawnFn, calls } = createSpawnMock();
    const session = createSession(spawnFn);

    session.start('hello');

    expect(calls[0]!.command).toBe('claude-from-env');
  });

  it('replays allow.ndjson as one claude.event per line, with raw equal to the parsed line, in order', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);
    const events = collect(session);

    session.start('touch crystal.txt, then say DONE');
    const child = children[0]!;
    const lines = readFixtureLines('allow');
    for (const line of lines) child.stdout.write(`${line}\n`);
    await flush();

    // The fixture’s rate_limit_event and result lines are also followed by derived usage, turn.finished and
    // turn.tally events.
    const claudeEvents = events.filter((event) => event.type === 'claude.event');
    expect(claudeEvents).toHaveLength(lines.length);
    for (const [i, event] of claudeEvents.entries()) {
      expect(event.payload).toEqual({ engine: 'claude', raw: JSON.parse(lines[i]!) });
    }
    expect(events.filter((event) => event.type !== 'claude.event').map((event) => event.type)).toEqual([
      'usage',
      'turn.finished',
      'turn.tally',
    ]);
  });

  it('emits a partial line split across two stdout chunks only once, after the newline arrives', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);
    const events = collect(session);

    session.start('hello');
    const child = children[0]!;
    const line = readFixtureLines('allow')[0]!;

    child.stdout.write(line.slice(0, 10));
    await flush();
    expect(events).toHaveLength(0);

    child.stdout.write(`${line.slice(10)}\n`);
    await flush();
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ type: 'claude.event', payload: { engine: 'claude', raw: JSON.parse(line) } });
  });

  it('emits an error with the raw line for non-JSON stdout, without stopping the stream', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);
    const events = collect(session);

    session.start('hello');
    const child = children[0]!;
    const validLine = readFixtureLines('allow')[0]!;

    child.stdout.write('this is not json\n');
    child.stdout.write(`${validLine}\n`);
    await flush();

    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({ type: 'error', payload: { message: 'this is not json' } });
    expect(events[1]).toEqual({ type: 'claude.event', payload: { engine: 'claude', raw: JSON.parse(validLine) } });
  });

  it("send('hi') writes exactly the recorded stdin message shape", () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);

    session.start('first prompt');
    const child = children[0]!;

    session.send('hi');

    expect(child.stdin.writes.at(-1)).toBe('{"type":"user","message":{"role":"user","content":"hi"}}\n');
  });

  it('interrupt() asks the CLI over stdin on Windows, where a signal would simply kill it', () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { platform: 'win32' });
    session.send('hi');
    session.interrupt();
    expect(children[0]!.killSignals).toEqual([]);
    expect(JSON.parse(children[0]!.stdin.writes.at(-1)!)).toMatchObject({
      type: 'control_request',
      request: { subtype: 'interrupt' },
    });
  });

  it('interrupt() sends SIGINT to the running child', () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { platform: 'linux' });

    session.start('hello');
    const child = children[0]!;

    session.interrupt();

    expect(child.killSignals).toEqual(['SIGINT']);
  });

  describe('a send right after Stop', () => {
    /** A real CLI takes about 0.6 s to go after SIGINT (test/fixtures/README.md): stdin stays open meanwhile. */
    function dyingSlowly() {
      const { spawnFn, calls, children } = createSpawnMock();
      const session = createSession(spawnFn, { platform: 'linux' });
      session.start('first');
      const first = children[0]!;
      first.kill = (signal) => {
        first.killSignals.push(signal ?? 'SIGTERM');
        return true;
      };
      return { session, calls, children, first };
    }
    const message = (text: string) => `${JSON.stringify({ type: 'user', message: { role: 'user', content: text } })}\n`;

    it('waits for the process to go, then reaches the --resume process', async () => {
      const { session, calls, children, first } = dyingSlowly();
      session.interrupt();
      session.send('after stop');
      expect(first.stdin.writes).toEqual([message('first')]);
      expect(session.busy).toBe(true);

      finishExit(first, 0);
      await flush();
      expect(calls[1]!.args).toContain('--resume');
      expect(children[1]!.stdin.writes).toEqual([message('after stop')]);
    });

    it('sees that a process which outlives the signal still goes', () => {
      const { session, first } = dyingSlowly();
      session.interrupt();
      session.send('after stop');
      expect(first.stdin.writableEnded).toBe(true);
    });

    it('stays on the live process on Windows, where Stop is a request and the process carries on', () => {
      const { spawnFn, children } = createSpawnMock();
      const session = createSession(spawnFn, { platform: 'win32' });
      session.start('first');
      session.interrupt();
      session.send('after stop');
      expect(children).toHaveLength(1);
      expect(children[0]!.stdin.writes.at(-1)).toBe(message('after stop'));
    });
  });

  describe('when a process cannot start', () => {
    /** A file as the folder: Node throws ENOTDIR from `spawn` itself, where a missing folder is an 'error' event. */
    const notAFolder = () => {
      const file = join(mkdtempSync(join(testRoot, 'session-')), 'file');
      writeFileSync(file, '');
      return file;
    };
    const ended = { type: 'session.ended', payload: { exitCode: null, signal: null, reason: 'error' } };
    const failingAfter = (works: number) => {
      const mock = createSpawnMock();
      let spawns = 0;
      const spawnFn = ((...args: Parameters<typeof nodeSpawn>) => {
        if (++spawns > works) throw new Error('spawn ENOTDIR');
        return mock.spawnFn(...args);
      }) as unknown as typeof nodeSpawn;
      return { ...mock, spawnFn };
    };

    // Windows reports this one through the 'error' event instead, which `handleSpawnError` covers.
    it.skipIf(process.platform === 'win32')('ends the Quest with an error on a real sync throw from Node', () => {
      const session = createSession(realSpawn, { cwd: notAFolder(), claudeBin: process.execPath });
      const events = collect(session);
      expect(() => session.start('hello')).not.toThrow();
      expect(events).toEqual([{ type: 'error', payload: { message: expect.stringContaining('ENOTDIR') } }, ended]);
      expect(session.busy).toBe(false);
    });

    it('ends the Quest with an error on a follow-up', async () => {
      const { spawnFn, children } = failingAfter(1);
      const session = createSession(spawnFn);
      const events = collect(session);
      session.start('hello');
      finishExit(children[0]!, 0);
      await flush();
      expect(() => session.send('next')).not.toThrow();
      expect(events.at(-2)).toMatchObject({ type: 'error' });
      expect(events.at(-1)).toEqual(ended);
    });

    it('survives a respawn for a queued message, which runs in the close callback', async () => {
      const { spawnFn, children } = failingAfter(1);
      const session = createSession(spawnFn, { platform: 'linux' });
      const events = collect(session);
      session.start('hello');
      children[0]!.exitCode = 0;
      session.send('queued');
      expect(() => children[0]!.emit('close', 0, null)).not.toThrow();
      expect(events.at(-2)).toMatchObject({ type: 'error' });
      expect(events.at(-1)).toEqual(ended);
      expect(session.busy).toBe(false);
    });

    it('resolves whoever waits on it to stop', async () => {
      const { spawnFn, children } = failingAfter(1);
      const session = createSession(spawnFn);
      session.start('hello');
      finishExit(children[0]!, 0);
      await flush();
      session.send('next');
      await session.stopped();
    });
  });

  it('respawns with --resume after the child exits, then writes the new message to the new child', async () => {
    const { spawnFn, calls, children } = createSpawnMock();
    const session = createSession(spawnFn);

    session.start('first prompt');
    const first = children[0]!;
    finishExit(first, 0, null);
    await flush();

    session.send('next');

    expect(children).toHaveLength(2);
    const secondCall = calls[1]!;
    expect(secondCall.args).toContain('--resume');
    expect(secondCall.args[secondCall.args.indexOf('--resume') + 1]).toBe(SESSION_ID);
    expect(secondCall.args).not.toContain('--session-id');

    const second = children[1]!;
    expect(second.stdin.writes.at(-1)).toBe(
      `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'next' } })}\n`,
    );
    // the dead first child never saw the follow-up message
    expect(first.stdin.writes).toHaveLength(1);
  });

  it('emits session.ended with the exit code and signal when the child exits', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);
    const events = collect(session);

    session.start('hello');
    finishExit(children[0]!, 0, null);
    await flush();

    expect(events.at(-1)).toEqual({ type: 'session.ended', payload: { exitCode: 0, signal: null, reason: 'exit' } });
  });

  it('emits session.ended with a signal and null exit code when killed', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { platform: 'linux' });
    const events = collect(session);

    session.start('hello');
    session.interrupt();
    await flush();

    expect(events.at(-1)).toEqual({
      type: 'session.ended',
      payload: { exitCode: null, signal: 'SIGINT', reason: 'exit' },
    });
  });

  it('emits an error with the stderr tail before session.ended on a non-zero exit', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);
    const events = collect(session);

    session.start('hello');
    const child = children[0]!;
    child.stderr.write('a fatal problem happened');
    await flush();
    finishExit(child, 1, null);
    await flush();

    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({ type: 'error', payload: { message: 'a fatal problem happened' } });
    expect(events[1]).toEqual({ type: 'session.ended', payload: { exitCode: 1, signal: null, reason: 'error' } });
  });

  it('does not emit a stderr error when the exit is clean', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);
    const events = collect(session);

    session.start('hello');
    const child = children[0]!;
    child.stderr.write('just a warning');
    await flush();
    finishExit(child, 0, null);
    await flush();

    expect(events).toHaveLength(1);
    expect(events[0]!.type).toBe('session.ended');
  });

  it('handles a spawn error (e.g. ENOENT) without crashing: error then session.ended, exactly once', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);
    const events = collect(session);

    expect(() => session.start('hello')).not.toThrow();
    const child = children[0]!;

    expect(() => child.emit('error', new Error('spawn claude ENOENT'))).not.toThrow();
    // Node may also fire 'close' for the same failed spawn; it must not duplicate either event.
    expect(() => child.emit('close', null, null)).not.toThrow();
    await flush();

    expect(events).toEqual([
      { type: 'error', payload: { message: 'failed to start claude: spawn claude ENOENT' } },
      { type: 'session.ended', payload: { exitCode: null, signal: null, reason: 'error' } },
    ]);
  });

  it('names a missing working directory instead of the ENOENT Node reports for it', async () => {
    const { spawnFn, children } = createSpawnMock();
    const missing = join(CWD, 'crystal-bridge-no-such-dir');
    const session = createSession(spawnFn, { cwd: missing });
    const events = collect(session);

    session.start('hello');
    children[0]!.emit('error', new Error('spawn claude ENOENT'));
    await flush();

    expect(events[0]).toEqual({
      type: 'error',
      payload: { message: `failed to start claude: working directory not found: ${missing}` },
    });
  });

  it('clears the dead child on a spawn error, so the next send retries the spawn', () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);
    collect(session);

    session.start('hello');
    children[0]!.emit('error', new Error('spawn claude ENOENT'));

    session.send('again');

    expect(children).toHaveLength(2);
  });

  it('flushes a trailing stdout line with no newline yet as a claude.event before session.ended', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);
    const events = collect(session);

    session.start('hello');
    const child = children[0]!;
    const lines = readFixtureLines('allow');
    const lastLine = lines.at(-1)!;
    for (const line of lines.slice(0, -1)) child.stdout.write(`${line}\n`);
    child.stdout.write(lastLine); // no trailing newline: the process died mid-write
    await flush();

    finishExit(child, 0, null);
    await flush();

    expect(events.filter((event) => event.type === 'claude.event')).toHaveLength(lines.length);
    expect(events.at(-2)).toEqual({ type: 'claude.event', payload: { engine: 'claude', raw: JSON.parse(lastLine) } });
    expect(events.at(-1)).toEqual({ type: 'session.ended', payload: { exitCode: 0, signal: null, reason: 'exit' } });
  });

  it('emits an error when writing to stdin fails (e.g. EPIPE), without throwing', async () => {
    const { spawnFn } = createSpawnMockWithFailingStdin();
    const session = createSession(spawnFn);
    const events = collect(session);

    expect(() => session.start('hello')).not.toThrow();
    await flush();

    expect(events).toEqual([{ type: 'error', payload: { message: 'failed to write to claude: write EPIPE' } }]);
  });

  it('does not spawn a second process while the exited child is still closing, and delivers the text once it closes', async () => {
    const { spawnFn, calls, children } = createSpawnMock();
    const session = createSession(spawnFn);
    const events = collect(session);

    session.start('first prompt');
    const first = children[0]!;
    first.stdout.write('{"partial":');
    await flush();

    // 'exit' has fired but stdout has not drained, so 'close' has not.
    first.exitCode = 0;
    first.emit('exit', 0, null);

    session.send('next');
    expect(children).toHaveLength(1);

    first.stdout.write('true}');
    await flush();
    first.emit('close', 0, null);
    await flush();

    expect(events).toEqual([
      { type: 'claude.event', payload: { engine: 'claude', raw: { partial: true } } },
      { type: 'session.ended', payload: { exitCode: 0, signal: null, reason: 'exit' } },
      { type: 'session.resumed', payload: {} },
    ]);
    expect(children).toHaveLength(2);
    expect(calls[1]!.args).toContain('--resume');
    const second = children[1]!;
    expect(second.stdin.writes).toEqual([
      `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'next' } })}\n`,
    ]);

    // The new child is current and alive: the next send goes to it without another spawn.
    session.send('again');
    expect(children).toHaveLength(2);
    expect(second.stdin.writes).toHaveLength(2);
  });

  it('ignores a late close from a child that has already been replaced', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);
    const events = collect(session);

    session.start('hello');
    const first = children[0]!;
    first.emit('error', new Error('spawn claude ENOENT'));

    session.send('again');
    expect(children).toHaveLength(2);
    const second = children[1]!;
    second.stdout.write('{"from":"second"');
    await flush();

    // The failed first child's late 'close' must not touch the second child's state.
    first.emit('close', null, null);
    await flush();

    second.stdout.write('}\n');
    await flush();

    expect(events).toEqual([
      { type: 'error', payload: { message: 'failed to start claude: spawn claude ENOENT' } },
      { type: 'session.ended', payload: { exitCode: null, signal: null, reason: 'error' } },
      { type: 'session.resumed', payload: {} },
      { type: 'claude.event', payload: { engine: 'claude', raw: { from: 'second' } } },
    ]);

    session.send('third');
    expect(children).toHaveLength(2);
    expect(second.stdin.writes).toHaveLength(2);
  });

  describe('close', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('ends stdin immediately, then sends SIGTERM after 5s if the child is still running', () => {
      const { spawnFn, children } = createSpawnMock();
      const session = createSession(spawnFn);

      session.start('hello');
      const child = children[0]!;

      session.close();
      expect(child.stdin.writableEnded).toBe(true);
      expect(child.killSignals).toEqual([]);

      vi.advanceTimersByTime(5000);
      expect(child.killSignals).toEqual(['SIGTERM']);
    });

    it('does not send SIGTERM if the child already exited within the grace period', () => {
      const { spawnFn, children } = createSpawnMock();
      const session = createSession(spawnFn);

      session.start('hello');
      const child = children[0]!;

      session.close();
      finishExit(child, 0, null);
      vi.advanceTimersByTime(5000);

      expect(child.killSignals).toEqual([]);
    });

    it('does not throw when closed before start', () => {
      const { spawnFn } = createSpawnMock();
      const session = createSession(spawnFn);

      expect(() => session.close()).not.toThrow();
    });
  });
});

describe('ClaudeSession idle stop', () => {
  const IDLE_MS = 1000;
  const RESULT = `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false })}\n`;

  beforeEach(() => {
    // setImmediate stays real so flush() can drain the fake streams.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function finishTurn(child: FakeChild): Promise<void> {
    child.stdout.write(RESULT);
    await flush();
  }

  it('ends stdin once no send arrives within idleMs of a result, and reports the end as idle', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: IDLE_MS });
    const events = collect(session);

    session.start('hello');
    const child = children[0]!;
    await finishTurn(child);

    vi.advanceTimersByTime(IDLE_MS - 1);
    expect(child.stdin.writableEnded).toBe(false);
    vi.advanceTimersByTime(1);
    expect(child.stdin.writableEnded).toBe(true);

    finishExit(child, 0);
    await flush();
    expect(events.at(-1)).toEqual({ type: 'session.ended', payload: { exitCode: 0, signal: null, reason: 'idle' } });
  });

  it('never idles out while a turn is still running', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: IDLE_MS });

    session.start('hello');
    vi.advanceTimersByTime(IDLE_MS * 10);

    expect(children[0]!.stdin.writableEnded).toBe(false);
  });

  for (const [what, block] of [
    [
      'a background command',
      { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'x', run_in_background: true } },
    ],
    [
      'a background agent',
      { type: 'tool_use', id: 't3', name: 'Agent', input: { prompt: 'x', run_in_background: true } },
    ],
  ] as const) {
    it(`never idles out, and stays busy, once it started ${what} that may still be running`, async () => {
      const { spawnFn, children } = createSpawnMock();
      const session = createSession(spawnFn, { idleMs: IDLE_MS });

      session.start('hello');
      const child = children[0]!;
      child.stdout.write(`${JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [block] } })}\n`);
      await finishTurn(child);
      vi.advanceTimersByTime(IDLE_MS * 10);

      expect(child.stdin.writableEnded).toBe(false);
      // Busy, so a Crystal deploy waits for it instead of cutting the background work off.
      expect(session.busy).toBe(true);
    });
  }

  it('never idles out on a Monitor, but lets a deploy past one, since a persistent watch never ends', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: IDLE_MS });

    session.start('hello');
    const child = children[0]!;
    const block = { type: 'tool_use', id: 't1', name: 'Monitor', input: { command: 'watch.sh' } };
    child.stdout.write(`${JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [block] } })}\n`);
    await finishTurn(child);
    vi.advanceTimersByTime(IDLE_MS * 10);

    expect(child.stdin.writableEnded).toBe(false);
    expect(session.busy).toBe(false);
  });

  it('keeps the capture machine out of recorded fixtures', () => {
    for (const name of readdirSync(FIXTURES).filter((file) => file.endsWith('.ndjson'))) {
      expect(readFileSync(join(FIXTURES, name), 'utf8')).not.toMatch(/var-folders|\/tmp\/claude-/);
    }
  });

  it('never idles out once the CLI reports a backgrounded task, even when the call never asked for one', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: IDLE_MS });

    session.start('hello');
    const child = children[0]!;
    const started = { type: 'system', subtype: 'task_started', tool_use_id: 't1', is_backgrounded: true };
    child.stdout.write(`${JSON.stringify(started)}\n`);
    await finishTurn(child);
    vi.advanceTimersByTime(IDLE_MS * 10);

    expect(child.stdin.writableEnded).toBe(false);
    expect(session.busy).toBe(true);
  });

  it('counts toward an idle stop again once the background work has gone, with no turn after it', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: IDLE_MS });
    session.start('hello');
    const child = children[0]!;
    const block = { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'x', run_in_background: true } };
    child.stdout.write(`${JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [block] } })}\n`);
    await finishTurn(child);
    vi.advanceTimersByTime(IDLE_MS * 10);
    expect(child.stdin.writableEnded).toBe(false);

    const done = { type: 'system', subtype: 'task_notification', tool_use_id: 't1', status: 'stopped' };
    child.stdout.write(`${JSON.stringify(done)}\n`);
    await flush();
    vi.advanceTimersByTime(IDLE_MS);

    expect(child.stdin.writableEnded).toBe(true);
  });

  it('holds the idle stop off while the CLI runs a turn of its own', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: IDLE_MS });
    session.start('hello');
    const child = children[0]!;
    await finishTurn(child);

    child.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', session_id: 's' })}\n`);
    await flush();
    vi.advanceTimersByTime(IDLE_MS * 10);

    expect(child.stdin.writableEnded).toBe(false);
  });

  describe('changing effort', () => {
    const flag = (args: string[]) => args[args.indexOf('--effort') + 1];

    it('moves the next message to a new process with the new effort, and ends nothing until then', async () => {
      const { spawnFn, calls, children } = createSpawnMock();
      const session = createSession(spawnFn, { idleMs: IDLE_MS, effort: 'high' });
      session.start('hello');
      const first = children[0]!;
      await finishTurn(first);

      session.setEffort('low');
      expect(first.stdin.writableEnded).toBe(false);

      session.send('next');
      expect(first.stdin.writableEnded).toBe(true);
      expect(session.busy).toBe(true);
      finishExit(first, 0);
      await flush();

      expect(children).toHaveLength(2);
      expect(flag(calls[1]!.args)).toBe('low');
      expect(calls[1]!.args).toContain('--resume');
    });

    it('leaves the flag off when set back to the CLI default', async () => {
      const { spawnFn, calls, children } = createSpawnMock();
      const session = createSession(spawnFn, { idleMs: IDLE_MS, effort: 'high' });
      session.start('hello');
      await finishTurn(children[0]!);
      session.setEffort(undefined);
      session.send('next');
      finishExit(children[0]!, 0);
      await flush();
      expect(calls[1]!.args).not.toContain('--effort');
    });

    it('keeps the process for a choice that changes nothing', async () => {
      const { spawnFn, children } = createSpawnMock();
      const session = createSession(spawnFn, { idleMs: IDLE_MS, effort: 'high' });
      session.start('hello');
      await finishTurn(children[0]!);
      session.setEffort('low');
      session.setEffort('high');
      session.send('next');
      expect(children[0]!.stdin.writableEnded).toBe(false);
    });

    it('never cuts off a running turn: a message sent during it stays on that process', async () => {
      const { spawnFn, children } = createSpawnMock();
      const session = createSession(spawnFn, { idleMs: IDLE_MS });
      session.start('hello');
      session.setEffort('low');
      session.send('while it works');
      expect(children[0]!.stdin.writableEnded).toBe(false);

      await finishTurn(children[0]!);
      session.send('after it finished');
      expect(children[0]!.stdin.writableEnded).toBe(true);
    });

    it('leaves a process holding background work alone, which a restart would kill', async () => {
      const { spawnFn, children } = createSpawnMock();
      const session = createSession(spawnFn, { idleMs: IDLE_MS });
      session.start('hello');
      const block = { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'x', run_in_background: true } };
      children[0]!.stdout.write(`${JSON.stringify({ type: 'assistant', message: { id: 'm', content: [block] } })}\n`);
      await finishTurn(children[0]!);
      session.setEffort('low');
      session.send('next');
      expect(children[0]!.stdin.writableEnded).toBe(false);
    });

    it('applies to the next process when none is running', async () => {
      const { spawnFn, calls, children } = createSpawnMock();
      const session = createSession(spawnFn, { idleMs: IDLE_MS });
      session.start('hello');
      await finishTurn(children[0]!);
      vi.advanceTimersByTime(IDLE_MS);
      finishExit(children[0]!, 0);
      await flush();
      session.setEffort('max');
      session.send('next');
      expect(flag(calls[1]!.args)).toBe('max');
    });
  });

  it('cancels the idle timer on send, and starts it again after the next result', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: IDLE_MS });

    session.start('hello');
    const child = children[0]!;
    await finishTurn(child);
    vi.advanceTimersByTime(IDLE_MS - 1);

    session.send('more');
    vi.advanceTimersByTime(IDLE_MS * 10);
    expect(child.stdin.writableEnded).toBe(false);

    await finishTurn(child);
    vi.advanceTimersByTime(IDLE_MS);
    expect(child.stdin.writableEnded).toBe(true);
  });

  it('reports an idle stop as idle even when claude exits non-zero, with no error', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: IDLE_MS });
    const events = collect(session);

    session.start('hello');
    const child = children[0]!;
    await finishTurn(child);
    vi.advanceTimersByTime(IDLE_MS);
    finishExit(child, 1);
    await flush();

    expect(events.some((e) => e.type === 'error')).toBe(false);
    expect(events.at(-1)).toEqual({ type: 'session.ended', payload: { exitCode: 1, signal: null, reason: 'idle' } });
  });

  it('reports when its process has stopped, so a shutting-down node can wait for it', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: IDLE_MS });
    await session.stopped(); // nothing running yet
    session.start('hello');
    let done = false;
    void session.stopped().then(() => (done = true));
    session.close();
    await flush();
    expect(done).toBe(false);
    finishExit(children[0]!, 0);
    await flush();
    expect(done).toBe(true);
  });

  it('escalates to SIGTERM if the idle child does not exit within the grace period', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: IDLE_MS });
    const events = collect(session);

    session.start('hello');
    const child = children[0]!;
    await finishTurn(child);
    vi.advanceTimersByTime(IDLE_MS + 5000);
    await flush();

    expect(child.killSignals).toEqual(['SIGTERM']);
    expect(events.at(-1)).toMatchObject({ type: 'session.ended', payload: { reason: 'idle' } });
  });

  it('holds a send that arrives while the idle child is closing, then resumes with it', async () => {
    const { spawnFn, calls, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: IDLE_MS });
    const events = collect(session);

    session.start('hello');
    const first = children[0]!;
    await finishTurn(first);
    vi.advanceTimersByTime(IDLE_MS);

    session.send('wake up');
    expect(children).toHaveLength(1);
    expect(first.stdin.writes).toHaveLength(1);

    finishExit(first, 0);
    await flush();

    expect(children).toHaveLength(2);
    expect(calls[1]!.args).toContain('--resume');
    expect(children[1]!.stdin.writes).toEqual([
      `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'wake up' } })}\n`,
    ]);
    expect(events.slice(-2)).toEqual([
      { type: 'session.ended', payload: { exitCode: 0, signal: null, reason: 'idle' } },
      { type: 'session.resumed', payload: {} },
    ]);
  });

  it('emits session.resumed when a send respawns an ended session', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: IDLE_MS });
    const events = collect(session);

    session.start('hello');
    finishExit(children[0]!, 0);
    await flush();
    session.send('again');

    expect(children).toHaveLength(2);
    expect(events.at(-1)).toEqual({ type: 'session.resumed', payload: {} });
  });

  it('reads CRYSTAL_IDLE_MS when no idleMs is given', async () => {
    process.env.CRYSTAL_IDLE_MS = '50';
    try {
      const { spawnFn, children } = createSpawnMock();
      const session = createSession(spawnFn);
      session.start('hello');
      await finishTurn(children[0]!);
      vi.advanceTimersByTime(50);
      expect(children[0]!.stdin.writableEnded).toBe(true);
    } finally {
      delete process.env.CRYSTAL_IDLE_MS;
    }
  });
});

describe('ClaudeSession usage', () => {
  it('follows a rate_limit_event line with a usage event', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);
    const events = collect(session);
    session.start('hello');

    const raw = {
      type: 'rate_limit_event',
      rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.25, resetsAt: 100, status: 'allowed' } } },
    };
    children[0]!.stdout.write(`${JSON.stringify(raw)}\n`);
    await flush();

    expect(events).toEqual([
      { type: 'claude.event', payload: { engine: 'claude', raw } },
      {
        type: 'usage',
        payload: {
          windows: [{ id: 'five_hour', label: '5h', spanHours: 5, usedPct: 25, resetsAt: 100000, status: 'allowed' }],
        },
      },
    ]);
  });
});

describe('ClaudeSession busy', () => {
  const RESULT = `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false })}\n`;
  const line = (raw: object) => `${JSON.stringify(raw)}\n`;
  const backgroundCall = (id: string, name = 'Bash') =>
    line({
      type: 'assistant',
      message: { id: `m-${id}`, content: [{ type: 'tool_use', id, name, input: { run_in_background: true } }] },
    });
  const notified = (id: string, status = 'completed') =>
    line({ type: 'system', subtype: 'task_notification', tool_use_id: id, status });
  const INIT = line({ type: 'system', subtype: 'init', session_id: 's' });

  it('follows a real run: busy while a command runs, idle once it finished or was stopped', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: 60_000 });
    session.start('go');
    const child = children[0]!;

    const lines = readFixtureLines('background-command');
    const parsed = lines.map((text) => JSON.parse(text) as { subtype?: string; status?: string; type?: string });
    const firstResult = parsed.findIndex((raw) => raw.type === 'result');
    const stopped = parsed.findIndex((raw) => raw.subtype === 'task_notification' && raw.status === 'stopped');
    const replay = async (from: number, to: number) => {
      child.stdout.write(lines.slice(from, to).join('\n') + '\n');
      await flush();
    };

    // The turn that launched them is over, with both commands still going.
    await replay(0, firstResult + 1);
    expect(session.busy).toBe(true);
    expect(session.busyReason).toBe('background tasks running');

    // The last command stopped, and the turn that stopped it ended.
    await replay(firstResult + 1, stopped + 1);
    expect(session.busy).toBe(true);
    await replay(stopped + 1, lines.length);
    expect(session.busy).toBe(false);
  });

  it('stays busy through the turn the CLI starts by itself after a notification', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: 60_000 });
    session.start('go');
    const child = children[0]!;
    child.stdout.write(backgroundCall('b1') + RESULT);
    await flush();

    child.stdout.write(notified('b1') + INIT);
    await flush();
    expect(session.busy).toBe(true);
    expect(session.busyReason).toBe('turn open');

    child.stdout.write(RESULT);
    await flush();
    expect(session.busy).toBe(false);
  });

  it('counts a call that failed to launch as nothing running', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: 60_000 });
    session.start('go');
    const child = children[0]!;
    const refused = {
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'b1', is_error: true, content: 'no' }] },
    };
    child.stdout.write(backgroundCall('b1') + line(refused) + RESULT);
    await flush();
    expect(session.busy).toBe(false);
  });

  it('trusts an empty task list even if a notification never came', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: 60_000 });
    session.start('go');
    const child = children[0]!;
    child.stdout.write(backgroundCall('b1') + RESULT);
    await flush();
    expect(session.busy).toBe(true);

    child.stdout.write(line({ type: 'system', subtype: 'background_tasks_changed', tasks: [] }));
    await flush();
    expect(session.busy).toBe(false);
  });

  it('keeps holding for the work that is left when one of two finishes', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: 60_000 });
    session.start('go');
    const child = children[0]!;
    child.stdout.write(backgroundCall('b1') + backgroundCall('b2') + RESULT);
    await flush();

    child.stdout.write(notified('b1') + INIT + RESULT);
    await flush();
    expect(session.busy).toBe(true);

    child.stdout.write(notified('b2', 'stopped') + INIT + RESULT);
    await flush();
    expect(session.busy).toBe(false);
  });

  it('is busy from a prompt or follow-up until its result, and not once the process ends', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { idleMs: 60_000 });
    expect(session.busy).toBe(false);

    session.start('hello');
    expect(session.busy).toBe(true);
    children[0]!.stdout.write(RESULT);
    await flush();
    expect(session.busy).toBe(false);

    session.send('more');
    expect(session.busy).toBe(true);
    finishExit(children[0]!, 0);
    await flush();
    expect(session.busy).toBe(false);
  });
});

describe('ClaudeSession environment', () => {
  it('spawns claude with the given environment plus CRYSTAL_SESSION, so hooks can tell they run headless', () => {
    const { spawnFn, calls } = createSpawnMock();
    const session = new ClaudeSession({
      session: SESSION_ID,
      cwd: CWD,
      permissionUrl: PERMISSION_URL,
      spawn: spawnFn,
      env: { PATH: '/home/me/.cargo/bin:/usr/bin', CRYSTAL_NODE: 'local' },
    });
    session.start('hello');
    expect(calls[0]!.options.env).toEqual({
      PATH: '/home/me/.cargo/bin:/usr/bin',
      CRYSTAL_NODE: 'local',
      CRYSTAL_SESSION: SESSION_ID,
    });
  });
});

describe('ClaudeSession permission mode', () => {
  it('starts claude in the given mode, and resumes in the current one', async () => {
    const { spawnFn, calls, children } = createSpawnMock();
    const session = createSession(spawnFn, { permissionMode: 'auto' });
    session.start('hello');
    expect(calls[0]!.args.join(' ')).toContain('--permission-mode auto');

    session.setMode('plan');
    finishExit(children[0]!, 0);
    await flush();
    session.send('again');
    expect(calls[1]!.args.join(' ')).toContain('--permission-mode plan');
  });

  it('switches a running process with a set_permission_mode control request', () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { permissionMode: 'auto' });
    session.start('hello');
    session.setMode('acceptEdits');
    const last = JSON.parse(children[0]!.stdin.writes.at(-1)!);
    expect(last).toMatchObject({
      type: 'control_request',
      request: { subtype: 'set_permission_mode', mode: 'acceptEdits' },
    });
    expect(typeof last.request_id).toBe('string');
  });
});

describe('ClaudeSession turn.finished', () => {
  const emitResult = async (subtype: string, result?: string, isError = false) => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);
    const events = collect(session);
    session.start('hello');
    children[0]!.stdout.write(`${JSON.stringify({ type: 'result', subtype, is_error: isError, result })}\n`);
    await flush();
    return events.filter((e) => e.type === 'turn.finished');
  };

  it('follows a result line with a neutral turn.finished: success, interrupted or error, with a short summary', async () => {
    expect(await emitResult('success', 'Done. '.repeat(40))).toEqual([
      {
        type: 'turn.finished',
        payload: { outcome: 'success', summary: `${'Done. '.repeat(40)}`.trim().slice(0, 140) },
      },
    ]);
    expect(await emitResult('error_during_execution')).toEqual([
      { type: 'turn.finished', payload: { outcome: 'interrupted' } },
    ]);
    expect(await emitResult('error_max_turns', undefined, true)).toEqual([
      { type: 'turn.finished', payload: { outcome: 'error' } },
    ]);
  });

  it('carries the turn-s own cost, time and tokens; cost is the change in the process-s running total', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);
    const events = collect(session);
    session.start('hello');
    const result = (total: number, ms: number) =>
      `${JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        total_cost_usd: total,
        duration_ms: ms,
        usage: { input_tokens: 5, output_tokens: 7, cache_read_input_tokens: 11, cache_creation_input_tokens: 13 },
      })}\n`;
    children[0]!.stdout.write(result(0.1, 900));
    await flush();
    session.send('more');
    children[0]!.stdout.write(result(0.25, 400));
    await flush();
    const stats = events.filter((e) => e.type === 'turn.finished').map((e) => e.payload);
    expect(stats[0]).toMatchObject({
      costUsd: 0.1,
      durationMs: 900,
      tokens: { input: 5, output: 7, cacheRead: 11, cacheWrite: 13 },
    });
    expect((stats[1] as { costUsd: number }).costUsd).toBeCloseTo(0.15);
    expect(stats[1]).toMatchObject({ durationMs: 400 });
  });

  it('announces where the session compacts when the init line names the model, once', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn, { compactWindow: (model) => (model === 'model-x' ? 800000 : undefined) });
    const events = collect(session);
    session.start('hello');
    const init = `${JSON.stringify({ type: 'system', subtype: 'init', model: 'model-x' })}\n`;
    children[0]!.stdout.write(init);
    children[0]!.stdout.write(init);
    await flush();
    const lines = events.flatMap((e) => {
      if (e.type !== 'claude.event') return [];
      const raw = e.payload.raw as { subtype?: string };
      return raw.subtype === 'context_window' ? [raw] : [];
    });
    expect(lines).toEqual([{ type: 'system', subtype: 'context_window', compactWindow: 800000 }]);
  });

  it('keeps counting cost across a resume, whose running total carries on', async () => {
    const { spawnFn, children } = createSpawnMock();
    const session = createSession(spawnFn);
    const events = collect(session);
    session.start('hello');
    const result = (cost: number) =>
      `${JSON.stringify({ type: 'result', subtype: 'success', total_cost_usd: cost })}\n`;
    children[0]!.stdout.write(result(0.6));
    await flush();
    children[0]!.emit('exit', 0, null);
    children[0]!.emit('close', 0, null);
    await flush();
    session.send('more');
    children[1]!.stdout.write(result(0.65));
    await flush();
    const costs = events.flatMap((e) => (e.type === 'turn.finished' ? [e.payload.costUsd] : []));
    expect(costs[0]).toBeCloseTo(0.6);
    expect(costs[1]).toBeCloseTo(0.05);
  });

  it('reports the files the turn changed, once the tracker has them', async () => {
    const { spawnFn, children } = createSpawnMock();
    const begun: string[] = [];
    const session = createSession(spawnFn, {
      changes: {
        begin: async () => void begun.push('begin'),
        finish: async () => ['a.ts'],
      },
    });
    const events = collect(session);
    session.start('hello');
    session.send('while it runs');
    children[0]!.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success' })}\n`);
    await flush();
    expect(begun).toEqual(['begin']);
    expect(events.findIndex((e) => e.type === 'turn.finished')).toBeLessThan(events.length - 2);
    expect(events.at(-2)).toMatchObject({
      type: 'claude.event',
      payload: { raw: { type: 'system', subtype: 'turn_changes', files: ['a.ts'] } },
    });
    expect(events.at(-1)).toEqual({ type: 'turn.tally', payload: { files: ['a.ts'] } });
  });

  it("sends each turn's tally in turn order when a later diff is in first", async () => {
    const { spawnFn, children } = createSpawnMock();
    let slow: (files: string[]) => void = () => {};
    const diffs = [new Promise<string[]>((r) => (slow = r)), Promise.resolve(['b.ts'])];
    const session = createSession(spawnFn, {
      changes: { begin: async () => {}, finish: () => diffs.shift()! },
    });
    const events = collect(session);
    session.start('hello');
    children[0]!.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success' })}\n`);
    await flush();
    session.send('more');
    await flush();
    children.at(-1)!.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success' })}\n`);
    await flush();
    expect(events.filter((e) => e.type === 'turn.finished')).toHaveLength(2);
    expect(events.filter((e) => e.type === 'turn.tally')).toEqual([]);
    slow(['a.ts']);
    await flush();
    expect(events.filter((e) => e.type === 'turn.tally')).toEqual([
      { type: 'turn.tally', payload: { files: ['a.ts'] } },
      { type: 'turn.tally', payload: { files: ['b.ts'] } },
    ]);
  });
});
