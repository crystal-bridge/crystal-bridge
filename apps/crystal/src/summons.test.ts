import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Cast } from '@crystal-bridge/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FINISHED_LINE, followScript, probeScript } from './summon-scripts.js';
import { windowsScripts } from './summon-scripts-windows.js';
import {
  createSummons,
  envFileOf,
  HERE,
  liveTargets,
  parseSummons,
  sshArgs,
  summonCall,
  type Summons,
  type SummonsOptions,
  type Target,
  summonDescription,
} from './summons.js';

const SESSION = '11111111-1111-4111-8111-111111111111';

/**
 * Holds a job until a test makes `file`. A run killed outright skips afterEach, so the hold has to end by itself, or
 * its job would wait for good (#187). The default is a few minutes, far past any wait in here.
 */
const holdFor = (file: string, ticks = 1200) =>
  `n=0; while [ ! -f ${file} ] && [ $n -lt ${ticks} ]; do sleep 0.1; n=$((n+1)); done`;

/** Counts its own waits, not the clock: that jumps while a laptop sleeps, and a job asleep with it isn't late. */
async function until<T>(read: () => T | undefined | false, timeoutMs = 8000): Promise<T> {
  for (let waited = 0; ; waited += 20) {
    const value = read();
    if (value) return value;
    if (waited > timeoutMs) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

it('keeps waiting when the clock jumps, as it does while a laptop sleeps', async () => {
  const now = Date.now.bind(Date);
  let reads = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + (reads++ ? 3_600_000 : 0));
  let ready = false;
  setTimeout(() => (ready = true), 100);
  try {
    await expect(until(() => ready)).resolves.toBe(true);
  } finally {
    clock.mockRestore();
  }
});

describe('parseSummons', () => {
  it('reads host names, with an optional name of the user’s, and always has the Kingdom itself', () => {
    expect(parseSummons('render, Shiva=gpu-box.lan', 'linux')).toEqual([
      { name: HERE },
      { name: 'render', host: 'render' },
      { name: 'Shiva', host: 'gpu-box.lan' },
    ]);
    expect(parseSummons(undefined, 'linux')).toEqual([{ name: HERE }]);
  });

  it('leaves the Kingdom out on Windows, where the wrapper has no shell', () => {
    expect(parseSummons('render', 'win32')).toEqual([{ name: 'render', host: 'render' }]);
  });

  it('reads how many Casts a machine runs at once', () => {
    expect(parseSummons('render/2,Shiva=gpu.lan/3', 'win32')).toEqual([
      { name: 'render', host: 'render', limit: 2 },
      { name: 'Shiva', host: 'gpu.lan', limit: 3 },
    ]);
    expect(() => parseSummons('render/0', 'linux')).toThrow(/CRYSTAL_SUMMONS/);
    expect(() => parseSummons('render/x', 'linux')).toThrow(/CRYSTAL_SUMMONS/);
  });

  it('refuses a host that ssh would read as an option', () => {
    expect(() => parseSummons('-oProxyCommand=x', 'linux')).toThrow(/CRYSTAL_SUMMONS/);
    expect(() => parseSummons('a=b c', 'linux')).toThrow(/CRYSTAL_SUMMONS/);
  });
});

describe('liveTargets', () => {
  let dir: string;
  let envFile: string;
  const logged: string[] = [];
  const live = (file: string | undefined, value?: string) =>
    liveTargets(file, value, 'linux', (message) => logged.push(message));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cb-targets-'));
    envFile = join(dir, 'crystal.env');
    logged.length = 0;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads the env file each time, so an edit counts with no restart', () => {
    writeFileSync(envFile, 'CRYSTAL_HUB=wss://hub\nCRYSTAL_SUMMONS=render\n');
    const targets = live(envFile, 'render');
    expect(targets().map((target) => target.name)).toEqual([HERE, 'render']);

    writeFileSync(envFile, 'CRYSTAL_SUMMONS="render,Shiva=gpu.lan/2"\n');
    expect(targets()).toEqual([
      { name: HERE },
      { name: 'render', host: 'render' },
      { name: 'Shiva', host: 'gpu.lan', limit: 2 },
    ]);
  });

  it('takes a line removed from the file as no machines', () => {
    writeFileSync(envFile, 'CRYSTAL_HUB=wss://hub\n');
    expect(live(envFile, 'render')()).toEqual([{ name: HERE }]);
  });

  it('keeps the last good list through a typo, and says why once', () => {
    writeFileSync(envFile, 'CRYSTAL_SUMMONS=render\n');
    const targets = live(envFile, 'render');
    targets();

    writeFileSync(envFile, 'CRYSTAL_SUMMONS=-oProxyCommand=x\n');
    expect(targets()).toEqual([{ name: HERE }, { name: 'render', host: 'render' }]);
    targets();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/CRYSTAL_SUMMONS/);
  });

  it('keeps the list while the file is missing, as during an editor’s save', () => {
    const targets = live(envFile, 'render');
    expect(targets()).toEqual([{ name: HERE }, { name: 'render', host: 'render' }]);
  });

  it('stays on the startup list when Crystal wasn’t started from a file', () => {
    expect(live(undefined, 'render')()).toEqual([{ name: HERE }, { name: 'render', host: 'render' }]);
  });

  it('runs with the Kingdom itself after a typo at startup, and says why once', () => {
    writeFileSync(envFile, 'CRYSTAL_SUMMONS=-oProxyCommand=x\n');
    const targets = live(envFile, '-oProxyCommand=x');
    expect(targets()).toEqual([{ name: HERE }]);
    targets();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/CRYSTAL_SUMMONS/);
  });

  it('takes up the fixed list after a typo at startup, with no restart', () => {
    writeFileSync(envFile, 'CRYSTAL_SUMMONS=-oProxyCommand=x\n');
    const targets = live(envFile, '-oProxyCommand=x');
    writeFileSync(envFile, 'CRYSTAL_SUMMONS=render\n');
    expect(targets()).toEqual([{ name: HERE }, { name: 'render', host: 'render' }]);
  });

  it('stays on the Kingdom itself after a typo at startup with no file to read', () => {
    expect(live(undefined, '-oProxyCommand=x')()).toEqual([{ name: HERE }]);
    expect(logged).toHaveLength(1);
  });
});

describe('envFileOf', () => {
  it('finds the file Crystal was started with', () => {
    expect(envFileOf(['--enable-source-maps', '--env-file=/x/crystal.env'])).toBe('/x/crystal.env');
    expect(envFileOf(['--enable-source-maps'])).toBeUndefined();
  });
});

describe('sshArgs', () => {
  it('uses the machine’s own ssh setup and never prompts', () => {
    const args = sshArgs('render');
    expect(args).toContain('BatchMode=yes');
    expect(args.slice(-3)).toEqual(['--', 'render', 'sh -s']);
  });

  it('keeps the client’s own warnings out of what a target said', () => {
    expect(sshArgs('render')).toContain('LogLevel=ERROR');
  });
});

describe('summonDescription', () => {
  // A resumed conversation keeps the description it first loaded (test/fixtures/README.md), so the list can be old.
  it('says its list can be old and how to get the current one', () => {
    const text = summonDescription([{ name: HERE }, { name: 'render', host: 'render' }]);
    expect(text).toContain('Machines when this tool was loaded: here (this machine), render.');
    expect(text).toMatch(/`machines` gives the current list/);
  });
});

describe('summonCall', () => {
  const calls: unknown[] = [];
  const fake = {
    start: async (input: unknown) => (calls.push(input), { id: 'c' }),
    status: () => [],
    cancel: async () => ({ id: 'c' }),
  } as unknown as Summons;

  it('needs a choice of onFinish to start', async () => {
    await expect(summonCall(fake, 's', { action: 'start', summon: 'here', command: 'x' })).rejects.toThrow(/onFinish/);
    await expect(summonCall(fake, 's', { action: 'start', onFinish: 'notify' })).rejects.toThrow(/summon and command/);
    await expect(
      summonCall(fake, 's', { action: 'start', summon: 'here', command: 'x', onFinish: 'wake' }),
    ).resolves.toMatchObject({ id: 'c' });
    expect(calls).toEqual([{ session: 's', summon: 'here', command: 'x', onFinish: 'wake' }]);
  });

  it('names the machines as they are now', async () => {
    const live = { list: () => [{ name: 'here', local: true }, { name: 'render' }] } as unknown as Summons;
    await expect(summonCall(live, 's', { action: 'machines' })).resolves.toEqual([
      { name: 'here', local: true },
      { name: 'render' },
    ]);
  });

  it('needs a Cast to cancel', async () => {
    await expect(summonCall(fake, 's', { action: 'cancel' })).rejects.toThrow(/cast/);
  });
});

describe('the Windows start', () => {
  /** A PowerShell expression of double-quoted strings joined by `+`, as PowerShell reads it. */
  const powershellValue = (expression: string, dir: string) =>
    [...expression.matchAll(/"((?:[^"]|"")*)"/g)]
      .map((part) => part[1]!.replaceAll('""', '"'))
      .join('')
      .replaceAll('$env:SystemRoot', 'C:\\Windows')
      .replaceAll('$dir', dir);

  /** How a Windows program splits its command line, leaving out backslashes before a quote, which this line hasn't. */
  function windowsArgs(line: string): string[] {
    const args: string[] = [];
    let current: string | undefined;
    let quoted = false;
    for (let at = 0; at < line.length; at++) {
      const char = line[at]!;
      if (char === '"' && quoted && line[at + 1] === '"') {
        current = `${current ?? ''}"`;
        at += 1;
      } else if (char === '"') {
        quoted = !quoted;
        current ??= '';
      } else if (char === ' ' && !quoted) {
        if (current !== undefined) args.push(current);
        current = undefined;
      } else {
        current = `${current ?? ''}${char}`;
      }
    }
    return current === undefined ? args : [...args, current];
  }

  it('keeps a profile path with a space in one argument', () => {
    const script = windowsScripts.start('id', 'Write-Output hi')!;
    const expression = /\[CrystalCast\]::Detach\((.*), \$dir\)/.exec(script)![1]!;
    const dir = 'C:\\Users\\Jane Doe\\.crystal-bridge\\summons\\id';
    const args = windowsArgs(powershellValue(expression, dir));
    expect(args[0]).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(args.slice(-3)).toEqual(['-File', `${dir}\\runner.ps1`, dir]);
  });
});

// The wrapper is POSIX sh, so Windows targets wait for their own (#128).
describe.skipIf(process.platform === 'win32')('a Cast on the Kingdom itself', () => {
  let home: string;
  let statePath: string;
  let reports: Cast[];
  let running: Summons[];

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cb-summons-'));
    statePath = join(home, 'casts.json');
    reports = [];
    running = [];
  });

  // A job outlives its Kingdom by design, and a test that fails never releases what it held. Once the folder goes,
  // nothing else can: a job waiting on a file in it runs for good, so it has to stop here.
  function stopJobs() {
    const jobs = join(home, '.crystal-bridge', 'summons');
    if (!existsSync(jobs)) return;
    for (const id of readdirSync(jobs)) {
      const job = join(jobs, id);
      if (!existsSync(join(job, 'pid')) || existsSync(join(job, 'exit'))) continue;
      const group = Number(readFileSync(join(job, 'pid'), 'utf8').split(' ')[1]);
      try {
        process.kill(-group, 'SIGKILL'); // TERM won't do: the runner traps it
      } catch {
        // It finished on its own in the meantime.
      }
    }
  }

  afterEach(async () => {
    for (const summons of running) summons.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    stopJobs();
    // A job still running can write between rmSync listing a folder and removing it. rmSync's own maxRetries retries
    // only that removal, so try the whole call again, which lists the folder anew (#220).
    for (let tries = 1; ; tries++) {
      try {
        rmSync(home, { recursive: true, force: true });
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY' || tries === 5) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  });

  const spawnOn = (_target: Target) =>
    spawn('sh', ['-s'], { cwd: home, env: { PATH: process.env.PATH, HOME: home, SHELL: '/bin/sh' } });

  function summons(options: Partial<SummonsOptions> = {}): Summons {
    const made = createSummons({
      targets: () => [{ name: HERE }],
      statePath,
      spawnOn,
      report: (cast) => reports.push(cast),
      reportMs: 10,
      retryMs: 20,
      settleMs: 10,
      probeMs: 100,
      ...options,
    });
    running.push(made);
    return made;
  }

  const start = (made: Summons, command: string, extra = {}) =>
    made.start({ session: SESSION, summon: HERE, command, onFinish: 'notify', ...extra });
  const final = (id: string) => until(() => reports.find((cast) => cast.id === id && cast.state !== 'running'));
  const folder = (id: string) => join(home, '.crystal-bridge', 'summons', id);
  /**
   * Waits for a freed job's last write, the finished line after `exit`, so the teardown doesn't race it (#220). A test
   * that frees a held job as its last step needs this; one that awaits `final` has it already.
   */
  const finished = (id: string) =>
    until(() => {
      const log = join(folder(id), 'log');
      return existsSync(log) && readFileSync(log, 'utf8').endsWith(`${FINISHED_LINE}\n`);
    });

  it('gives up holding when nothing ever releases the job', async () => {
    const cast = await start(summons(), `${holdFor('release', 2)}; echo gave up`);
    expect(await final(cast.id)).toMatchObject({ state: 'succeeded', logTail: 'gave up\n' });
  });

  it('stops a job and one waiting for its turn, when a test leaves them running', async () => {
    const made = summons();
    const held = await start(made, holdFor('release'));
    const waiting = await start(made, 'exit 0');
    await until(() => reports.some((r) => r.id === waiting.id && r.queued));
    const runners = [held, waiting].map((cast) =>
      Number(readFileSync(join(folder(cast.id), 'pid'), 'utf8').split(' ')[0]),
    );
    const alive = (pid: number) => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    expect(runners.every(alive)).toBe(true);

    stopJobs();

    await until(() => !runners.some(alive));
  });

  describe('when the machine list changes', () => {
    const shell = () =>
      spawn('sh', ['-s'], { cwd: home, env: { PATH: process.env.PATH, HOME: home, SHELL: '/bin/sh' } });
    const RENDER = { name: 'render', host: 'render' };

    it('finds a machine added since it started, at a start, with no restart', async () => {
      let list: Target[] = [{ name: HERE }];
      const made = summons({ targets: () => list, spawnOn: shell });
      await expect(
        made.start({ session: SESSION, summon: 'render', command: 'x', onFinish: 'notify' }),
      ).rejects.toThrow(/no Summon called render/);

      list = [{ name: HERE }, RENDER];
      const cast = await made.start({ session: SESSION, summon: 'render', command: 'exit 0', onFinish: 'notify' });
      expect((await final(cast.id)).state).toBe('succeeded');
    });

    it('tells the hub of a change by itself, and only of a change', async () => {
      let list: Target[] = [{ name: HERE }];
      const lists: unknown[] = [];
      const made = summons({ targets: () => list, onList: (next) => lists.push(next), probeMs: 10 });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(lists).toEqual([]);

      list = [{ name: HERE }, RENDER];
      await until(() => lists.length > 0);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(lists).toEqual([[{ name: HERE, local: true }, { name: 'render' }]]);
      expect(made.list()).toEqual([{ name: HERE, local: true }, { name: 'render' }]);
    });

    it('sees a Cast through to its end on a machine taken off the list, but starts nothing new there', async () => {
      let list: Target[] = [{ name: HERE }, RENDER];
      const made = summons({ targets: () => list, spawnOn: shell, probeMs: 10 });
      const cast = await made.start({
        session: SESSION,
        summon: 'render',
        command: 'sleep 1; echo finished; exit 0',
        onFinish: 'notify',
      });

      list = [{ name: HERE }];
      await expect(
        made.start({ session: SESSION, summon: 'render', command: 'x', onFinish: 'notify' }),
      ).rejects.toThrow(/no Summon called render/);
      expect(await final(cast.id)).toMatchObject({ state: 'succeeded', logTail: 'finished\n' });
    });

    it('stays with the machine a Cast started on when its name moves to another', async () => {
      const seen: Array<string | undefined> = [];
      let list: Target[] = [{ name: HERE }, RENDER];
      const made = summons({
        targets: () => list,
        spawnOn: (target) => (seen.push(target.host), shell()),
        probeMs: 10,
      });
      const cast = await made.start({ session: SESSION, summon: 'render', command: 'sleep 1', onFinish: 'notify' });

      list = [{ name: HERE }, { name: 'render', host: 'other-box' }];
      await final(cast.id);
      expect(seen).not.toContain('other-box');
    });

    it('asks a name that moved to another machine which kind it is', async () => {
      let list: Target[] = [RENDER];
      const asked: Array<string | undefined> = [];
      const made = summons({
        targets: () => list,
        spawnOn: shell,
        kindOf: async (target) => (asked.push(target.host), 'posix'),
      });
      const run = async () => {
        const cast = await made.start({ session: SESSION, summon: 'render', command: 'exit 0', onFinish: 'notify' });
        await final(cast.id);
      };
      await run();
      list = [{ name: 'render', host: 'other-box' }];
      await run();
      expect(asked).toEqual(['render', 'other-box']);
    });
  });

  describe('with a long log', () => {
    const TRIM = { keepBytes: 1000, everySeconds: 1 };
    const logOf = (id: string) => join(folder(id), 'log');
    const write = (bytes: number) => `head -c ${bytes} /dev/zero | tr '\\0' x; echo`;

    /** A stand-in for `fallocate`, which macOS lacks: it records its arguments and exits as told. */
    function fakeFallocate(code = 0): { spawnOn: SummonsOptions['spawnOn']; calls: () => string[] } {
      const bin = join(home, 'bin');
      mkdirSync(bin, { recursive: true });
      const record = join(home, 'fallocate-calls');
      writeFileSync(join(bin, 'fallocate'), `#!/bin/sh\necho "$*" >> "${record}"\nexit ${code}\n`, { mode: 0o755 });
      return {
        spawnOn: () =>
          spawn('sh', ['-s'], {
            cwd: home,
            env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, SHELL: '/bin/sh' },
          }),
        calls: () => (existsSync(record) ? readFileSync(record, 'utf8').trim().split('\n') : []),
      };
    }

    it('frees all but the end of the log, and records how far', async () => {
      const fake = fakeFallocate();
      const made = summons({ spawnOn: fake.spawnOn, logTrim: TRIM });
      const cast = await start(made, `${write(5000)}; sleep 3`);
      await final(cast.id);

      expect(fake.calls()[0]).toMatch(/^--punch-hole --offset 0 --length 4001 .*\/log$/);
      expect(readFileSync(join(folder(cast.id), 'log-trimmed'), 'utf8').trim()).toBe('4001');
    });

    it('leaves a short log alone', async () => {
      const fake = fakeFallocate();
      const made = summons({ spawnOn: fake.spawnOn, logTrim: TRIM });
      const cast = await start(made, `${write(500)}; sleep 2`);
      await final(cast.id);
      expect(fake.calls()).toEqual([]);
    });

    it('stops trying on a file system that can’t, and the job carries on', async () => {
      const fake = fakeFallocate(1);
      const made = summons({ spawnOn: fake.spawnOn, logTrim: TRIM });
      const cast = await start(made, `${write(5000)}; sleep 3; echo end`);
      expect(await final(cast.id)).toMatchObject({ state: 'succeeded' });
      expect(fake.calls()).toHaveLength(1);
      expect(existsSync(join(folder(cast.id), 'log-trimmed'))).toBe(false);
    });

    it('runs where there’s no fallocate at all', async () => {
      const made = summons({
        logTrim: TRIM,
        spawnOn: () => spawn('sh', ['-s'], { cwd: home, env: { PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/sh' } }),
      });
      const cast = await start(made, `${write(5000)}; sleep 2; echo end`);
      expect(await final(cast.id)).toMatchObject({ state: 'succeeded' });
    });

    it('moves past what was freed while it was away, and says so', async () => {
      const first = summons();
      const cast = await start(first, `echo old; ${holdFor('release')}; echo new`);
      await until(() => reports.some((report) => report.logTail.includes('old')));
      first.close();

      // Past everything written so far, as a trim would leave it, with bytes a follow must not read.
      const size = readFileSync(logOf(cast.id)).length;
      writeFileSync(logOf(cast.id), 'not kept\nnot kept\n', { flag: 'a' });
      writeFileSync(join(folder(cast.id), 'log-trimmed'), `${size + 18}\n`);
      writeFileSync(join(home, 'release'), '');

      const second = summons();
      second.resume();
      const done = await final(cast.id);
      expect(done.logTail).not.toContain('not kept');
      expect(done.logTail).toMatch(/old\n.*only the end is kept.*\nnew\n$/s);
    });

    it('keeps its place when nothing it needed was freed', async () => {
      const first = summons();
      const cast = await start(first, `echo old; ${holdFor('release')}; echo new`);
      await until(() => reports.some((report) => report.logTail.includes('old')));
      first.close();

      writeFileSync(join(folder(cast.id), 'log-trimmed'), '1\n');
      writeFileSync(join(home, 'release'), '');
      const second = summons();
      second.resume();
      expect((await final(cast.id)).logTail).toBe('old\nnew\n');
    });
  });

  describe('when it stops following', () => {
    const tails = (id: string) => {
      try {
        return execFileSync('pgrep', ['-f', `tail -c .*${id}`])
          .toString()
          .trim();
      } catch {
        return '';
      }
    };

    it('leaves no tail behind once a Cast has finished', async () => {
      const cast = await start(summons(), 'sleep 1');
      await until(() => tails(cast.id) !== '');
      await final(cast.id);
      await until(() => tails(cast.id) === '');
    });

    it('leaves no tail behind when Crystal stops, with the job still running', async () => {
      const made = summons();
      const cast = await start(made, holdFor('release'));
      await until(() => tails(cast.id) !== '');
      made.close();
      await until(() => tails(cast.id) === '');
      writeFileSync(join(home, 'release'), '');
      await finished(cast.id);
    });
  });

  // bash, and so macOS `sh`, read a piped script a byte at a time, so a `cat` of stdin takes whatever line comes next.
  it.each(['sh', 'bash', 'dash'])('stops following under %s when its connection ends', async (shell) => {
    const id = randomUUID();
    mkdirSync(folder(id), { recursive: true });
    writeFileSync(join(folder(id), 'log'), 'one\n');
    const child = spawn(shell, ['-s'], { cwd: home, env: { PATH: process.env.PATH, HOME: home } });
    const closed = new Promise((resolve) => child.on('close', resolve));
    let out = '';
    child.stdout.on('data', (data: Buffer) => (out += data.toString()));
    child.stdin.write(followScript(id, 0));
    await until(() => out.includes('one'));
    const follower = execFileSync('pgrep', ['-P', String(child.pid), '-f', 'tail -c'])
      .toString()
      .trim();
    child.stdin.end();
    await closed;
    try {
      await until(() => {
        try {
          return !process.kill(Number(follower), 0);
        } catch {
          return true;
        }
      }, 1000);
    } finally {
      try {
        process.kill(Number(follower), 'SIGKILL');
      } catch {
        // Gone, as it should be.
      }
    }
  });

  it('runs a command, returns before it ends, and reports the log and the exit code', async () => {
    const made = summons();
    const cast = await start(made, 'echo one; sleep 1; echo two; exit 3');
    expect(cast).toMatchObject({ state: 'running', name: 'echo', summon: HERE });
    const done = await final(cast.id);
    expect(done).toMatchObject({ state: 'failed', exitCode: 3 });
    expect(done.logTail).toBe('one\ntwo\n');
    expect(readFileSync(join(folder(cast.id), 'exit'), 'utf8').trim()).toBe('3');
  });

  it('calls a clean exit a success, in the folder asked for, with the name asked for', async () => {
    const made = summons();
    const cast = await start(made, 'pwd', { cwd: '/', name: 'Where am I' });
    expect(cast.name).toBe('Where am I');
    expect(await final(cast.id)).toMatchObject({ state: 'succeeded', exitCode: 0, logTail: '/\n' });
  });

  it('carries a command with quotes, newlines and shell words through untouched', async () => {
    const made = summons();
    const command = `printf '%s\\n' "it's" '$HOME' \`echo tick\`\ncat <<'EOF'\nheredoc\nEOF`;
    const cast = await start(made, command);
    expect((await final(cast.id)).logTail).toBe(`it's\n$HOME\ntick\nheredoc\n`);
    expect(readFileSync(join(folder(cast.id), 'command'), 'utf8')).toBe(`${command}\n`);
  });

  it('keeps a job’s last lines when a routine check finds it ended before the log has been read', async () => {
    let spawned = 0;
    const slowFollow = (target: Target) => {
      spawned += 1;
      if (spawned !== 2) return spawnOn(target);
      // The start is the first shell, so this is the follow: slow to connect, as PowerShell is over SSH.
      return spawn('sh', ['-c', 'sleep 0.5; exec sh -s'], {
        cwd: home,
        env: { PATH: process.env.PATH, HOME: home, SHELL: '/bin/sh' },
      });
    };
    const made = summons({ spawnOn: slowFollow, probeMs: 50, settleMs: 2000 });
    const cast = await start(made, 'echo last; exit 3');
    const done = await final(cast.id);
    expect(done).toMatchObject({ state: 'failed', exitCode: 3 });
    expect(done.logTail).toBe('last\n');
  });

  describe('when the follow’s tail only polls, as one with no inotify does', () => {
    let shims: string;
    let polled: string;
    beforeEach(() => {
      shims = mkdtempSync(join(tmpdir(), 'cb-polling-tail-'));
      polled = join(shims, 'polled');
      // A `tail -c +N -f FILE` that looks once a second, as one does with no inotify left or on a network home folder.
      // Any other use is handed to the real tail.
      writeFileSync(
        join(shims, 'tail'),
        [
          '#!/bin/sh',
          `if [ "$1" != -c ] || [ "$3" != -f ]; then PATH=$(printf %s "$PATH" | cut -d: -f2-) exec tail "$@"; fi`,
          `: > '${polled}'`,
          'pos=$((${2#+} - 1)); file=$4',
          'while :; do',
          '  size=$(wc -c < "$file" | tr -d " ")',
          '  if [ "$size" -gt "$pos" ]; then dd if="$file" bs=1 skip="$pos" count=$((size - pos)) 2>/dev/null; pos=$size; fi',
          '  sleep 1',
          'done',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
    });
    afterEach(() => rmSync(shims, { recursive: true, force: true }));

    const pollingShell = (target: Target) => {
      void target;
      return spawn('sh', ['-s'], {
        cwd: home,
        env: { PATH: `${shims}:${process.env.PATH}`, HOME: home, SHELL: '/bin/sh' },
      });
    };

    it('reads a job’s log to its end before calling it finished', async () => {
      const made = summons({ spawnOn: pollingShell, probeMs: 50 });
      const cast = await start(made, 'sleep 0.3; echo last; exit 0');
      expect(await final(cast.id)).toMatchObject({ state: 'succeeded', logTail: 'last\n' });
      expect(existsSync(polled)).toBe(true);
    });

    it('still waits for the end when the job printed the end marker itself along the way', async () => {
      const made = summons({ spawnOn: pollingShell, probeMs: 50 });
      const cast = await start(made, "echo '::summon finished'; sleep 1.5; echo after; exit 0");
      expect((await final(cast.id)).logTail).toContain('after\n');
    });
  });

  describe('when the follow’s tail hands over the log in pieces', () => {
    let shims: string;
    /** A `tail -c +1 -f FILE` that waits, then sends the log's lines with \`gaps\` seconds between them. */
    const pieces = (wait: number, gaps: number[]) => {
      const lines = gaps
        .map((gap, n) => `sleep ${gap}; sed -n '${n + 1}p' "$file"`)
        .concat([`sed -n '${gaps.length + 1},$p' "$file"`]);
      writeFileSync(
        join(shims, 'tail'),
        [
          '#!/bin/sh',
          `if [ "$1" != -c ] || [ "$3" != -f ]; then PATH=$(printf %s "$PATH" | cut -d: -f2-) exec tail "$@"; fi`,
          `file=$4; sleep ${wait}`,
          ...lines,
          'exec sleep 30',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
    };
    beforeEach(() => {
      shims = mkdtempSync(join(tmpdir(), 'cb-pieces-tail-'));
    });
    afterEach(() => rmSync(shims, { recursive: true, force: true }));
    const piecesShell = () =>
      spawn('sh', ['-s'], { cwd: home, env: { PATH: `${shims}:${process.env.PATH}`, HOME: home, SHELL: '/bin/sh' } });

    it('reads on past an end marker the job printed itself, when the job has already ended', async () => {
      // The marker arrives first, after the job has ended; the rest of the log comes later.
      pieces(0.3, [0, 0.5]);
      const made = summons({ spawnOn: piecesShell, probeMs: 60_000 });
      const cast = await start(made, "echo '::summon finished'; echo after; exit 0");
      expect((await final(cast.id)).logTail).toContain('after\n');
    });

    it('keeps waiting while the follow is still reading, past the usual wait', async () => {
      pieces(0.2, [0, 0.2, 0.2, 0.2, 0.2, 0.2]);
      const made = summons({ spawnOn: piecesShell, probeMs: 50, drainMs: 800 });
      const cast = await start(made, 'for n in 1 2 3 4 5; do echo "line $n"; done; exit 0');
      expect((await final(cast.id)).logTail).toContain('line 5\n');
    });
  });

  it('finishes a Cast whose follow never reads the end, once the wait for it is up', async () => {
    let spawned = 0;
    const silentFollow = (target: Target) => {
      spawned += 1;
      // The start is the first shell, so this is the follow: connected, and never printing a thing.
      if (spawned !== 2) return spawnOn(target);
      return spawn('sh', ['-c', 'cat > /dev/null'], { cwd: home });
    };
    const made = summons({ spawnOn: silentFollow, probeMs: 50, drainMs: 300 });
    const cast = await start(made, 'echo last; exit 0');
    expect(await final(cast.id)).toMatchObject({ state: 'succeeded' });
  });

  it('says in its probe when the log has been written to its end', async () => {
    const id = randomUUID();
    const dir = folder(id);
    mkdirSync(dir, { recursive: true });
    const probe = () =>
      execFileSync('sh', ['-s'], { input: probeScript(id), env: { PATH: process.env.PATH, HOME: home } })
        .toString()
        .trim()
        .split('\n')
        .at(-1);
    writeFileSync(join(dir, 'exit'), '0\n');
    writeFileSync(join(dir, 'log'), 'work\n');
    expect(probe()).toBe('exit 0');
    const log = `work\n\n${FINISHED_LINE}\n`;
    writeFileSync(join(dir, 'log'), log);
    expect(probe()).toBe(`exit 0 logged ${log.length}`);
    writeFileSync(join(dir, 'cancel'), '');
    expect(probe()).toBe(`exit 0 cancelled logged ${log.length}`);
  });

  it('reads a negative exit code, as a Windows job or crash leaves', async () => {
    const cast = await start(summons(), holdFor('release'));
    writeFileSync(join(folder(cast.id), 'exit'), '-1073741819\n');
    expect(await final(cast.id)).toMatchObject({ state: 'failed', exitCode: -1073741819 });
    writeFileSync(join(home, 'release'), '');
    await finished(cast.id);
  });

  it('gives the job the umask of the login, not the wrapper’s own', async () => {
    const made = summons({
      spawnOn: () =>
        spawn('sh', ['-c', 'umask 027; exec sh -s'], {
          cwd: home,
          env: { PATH: process.env.PATH, HOME: home, SHELL: '/bin/sh' },
        }),
    });
    const cast = await start(made, 'umask; touch output');
    expect((await final(cast.id)).logTail).toBe('0027\n');
    expect(statSync(join(home, 'output')).mode & 0o777).toBe(0o640);
    expect(statSync(folder(cast.id)).mode & 0o777).toBe(0o700);
    expect(statSync(join(folder(cast.id), 'log')).mode & 0o777).toBe(0o600);
  });

  it('knows a live job whatever time zone or language a later connection arrives in', async () => {
    const shell = (TZ: string, LANG: string) =>
      spawn('sh', ['-s'], { cwd: home, env: { PATH: process.env.PATH, HOME: home, SHELL: '/bin/sh', TZ, LANG } });
    let first = true;
    const made = summons({
      spawnOn: () => {
        const child = first ? shell('America/New_York', 'en_US.UTF-8') : shell('Asia/Tokyo', 'de_DE.UTF-8');
        first = false;
        return child;
      },
      probeMs: 50,
    });
    const cast = await start(made, holdFor('release'));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(reports.find((report) => report.id === cast.id && report.state !== 'running')).toBeUndefined();
    writeFileSync(join(home, 'release'), '');
    expect(await final(cast.id)).toMatchObject({ state: 'succeeded' });
  });

  it('knows a live job that recorded its start the old way, in local time', async () => {
    const made = summons({ probeMs: 50 });
    const cast = await start(made, holdFor('release'));
    const pidFile = join(folder(cast.id), 'pid');
    const [pid = '', group = ''] = readFileSync(pidFile, 'utf8').split(' ');
    const local = execFileSync('sh', ['-c', `ps -o lstart= -p ${pid} | tr -s ' ' '_'`])
      .toString()
      .trim();
    writeFileSync(pidFile, `${pid} ${group} ${local}\n`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(reports.find((report) => report.id === cast.id && report.state !== 'running')).toBeUndefined();
    await made.cancel(SESSION, cast.id);
    expect(await final(cast.id)).toMatchObject({ state: 'cancelled' });
  });

  it('checks again when a job’s last line lands on a check that has already heard `alive`', async () => {
    const first = summons();
    const cast = await start(first, holdFor('release'));
    first.close();
    const probed = join(home, 'probed');
    const made = summons({
      probeMs: 60_000,
      spawnOn: (target) => {
        const child = spawnOn(target);
        const end = child.stdin.end.bind(child.stdin);
        // The answer goes first, and the connection stays up a while, as it can on a slow link.
        child.stdin.end = ((script?: string) =>
          end(script?.includes('state=dead') ? `${script}\n: > "${probed}"; sleep 1.5\n` : script)) as never;
        return child;
      },
    });
    made.resume();
    await until(() => existsSync(probed));
    writeFileSync(join(home, 'release'), '');
    expect(await final(cast.id)).toMatchObject({ state: 'succeeded' });
  }, 15_000);

  it('refuses a folder that isn’t there, and leaves nothing behind', async () => {
    const made = summons();
    await expect(start(made, 'echo hi', { cwd: '/no/such/folder' })).rejects.toThrow(/no folder \/no\/such\/folder/);
    expect(made.status(SESSION)).toEqual([]);
    expect(readdirSync(join(home, '.crystal-bridge', 'summons'))).toEqual([]);
  });

  it('tells an agent that a cancel sends no wake', () => {
    expect(summonDescription([{ name: HERE }])).toMatch(/cancel[^.]*no wake/i);
  });

  it('isn’t fooled by a script printing the last line', async () => {
    const made = summons();
    const cast = await start(made, 'echo ::summon finished; sleep 1; echo real; exit 4');
    expect(await final(cast.id)).toMatchObject({ state: 'failed', exitCode: 4 });
  });

  it('refuses a Summon that isn’t listed, and says which are', async () => {
    await expect(start(summons(), 'true').then(() => 0)).resolves.toBe(0);
    await expect(
      summons().start({ session: SESSION, summon: 'nope', command: 'true', onFinish: 'notify' }),
    ).rejects.toThrow(/here/);
  });

  it('cancels the whole process group', async () => {
    const made = summons();
    const cast = await start(made, 'sleep 60 & echo $! > child; wait');
    const child = join(home, 'child');
    await until(() => existsSync(child) && readFileSync(child, 'utf8').trim());
    const pid = Number(readFileSync(child, 'utf8'));
    await made.cancel(SESSION, cast.id);
    expect(await final(cast.id)).toMatchObject({ state: 'cancelled' });
    expect(() => process.kill(pid, 0)).toThrow();
  });

  // The steps in docs/SUMMONS.md, for a Cast whose Quest has closed.
  it('stops by hand on the target as a cancel, and gives up its turn', async () => {
    const made = summons();
    const hung = await start(made, 'echo $$ > hung; sleep 60 & wait');
    const next = await start(made, 'echo mine');
    await until(() => reports.some((r) => r.id === next.id && r.queued));
    execFileSync('sh', ['-c', `: > cancel\nread pid group started < pid\nkill -s TERM -- "-$group"`], {
      cwd: folder(hung.id),
    });
    expect(await final(hung.id)).toMatchObject({ state: 'cancelled', exitCode: 143 });
    expect(await final(next.id)).toMatchObject({ state: 'succeeded', logTail: 'mine\n' });
  });

  it('returns a cancel’s result when a slow target is already being checked', async () => {
    const made = summons({
      spawnOn: () =>
        spawn('sh', ['-c', 'sleep 1.5; exec sh -s'], {
          cwd: home,
          env: { PATH: process.env.PATH, HOME: home, SHELL: '/bin/sh' },
        }),
    });
    const cast = await start(made, 'sleep 30');
    const ended = await made.cancel(SESSION, cast.id);
    expect(ended).toMatchObject({ state: 'cancelled', exitCode: 143 });
  }, 20_000);

  it('won’t show or cancel another Quest’s Cast', async () => {
    const made = summons();
    const cast = await start(made, 'sleep 30');
    const other = '22222222-2222-4222-8222-222222222222';
    expect(made.status(other, cast.id)).toEqual([]);
    await expect(made.cancel(other, cast.id)).rejects.toThrow(/no such Cast/);
    await made.cancel(SESSION, cast.id);
  });

  it('picks up where it stopped after a restart, without repeating the log', async () => {
    const first = summons();
    const cast = await start(first, `echo before; touch go; ${holdFor('release')}; echo after`);
    await until(() => reports.some((r) => r.id === cast.id && r.logTail.includes('before')));
    await new Promise((resolve) => setTimeout(resolve, 2100)); // the offset reaches the file
    first.close();
    expect(JSON.parse(readFileSync(statePath, 'utf8')).casts[0].offset).toBeGreaterThan(0);

    reports = [];
    const second = summons();
    second.resume();
    writeFileSync(join(home, 'release'), '');
    const done = await final(cast.id);
    expect(done).toMatchObject({ state: 'succeeded' });
    expect(done.logTail).toBe('before\nafter\n');
  });

  it('finds a job that finished while nobody watched', async () => {
    const first = summons();
    const cast = await start(first, 'echo quick');
    first.close();
    await until(() => existsSync(join(folder(cast.id), 'exit')));
    reports = [];
    summons().resume();
    expect(await final(cast.id)).toMatchObject({ state: 'succeeded', exitCode: 0 });
  });

  it('reports a job whose folder or process is gone as lost, and doesn’t retry it', async () => {
    const made = summons();
    const gone = await start(made, 'sleep 30');
    const killed = await start(made, 'sleep 30');
    const runner = Number(readFileSync(join(folder(killed.id), 'pid'), 'utf8').split(' ')[1]);
    process.kill(-runner, 'SIGKILL');
    rmSync(folder(gone.id), { recursive: true });
    expect(await final(killed.id)).toMatchObject({ state: 'lost' });
    expect(await final(gone.id)).toMatchObject({ state: 'lost' });
  });

  describe('a job ended by a signal', () => {
    /** The target's `systemctl`, saying how the system stands. */
    function withSystem(state: string): Partial<SummonsOptions> {
      const bin = join(home, 'bin');
      mkdirSync(bin);
      writeFileSync(join(bin, 'systemctl'), `#!/bin/sh\necho ${state}\n`, { mode: 0o755 });
      return {
        spawnOn: () =>
          spawn('sh', ['-s'], {
            cwd: home,
            env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, SHELL: '/bin/sh' },
          }),
      };
    }

    it('is lost, not failed, when the system is shutting down', async () => {
      const cast = await start(summons(withSystem('stopping')), 'kill -TERM $$');
      expect((await final(cast.id)).state).toBe('lost');
      expect(existsSync(join(folder(cast.id), 'exit'))).toBe(false);
    });

    it('is failed when the system is running as usual', async () => {
      const cast = await start(summons(withSystem('running')), 'kill -TERM $$');
      expect(await final(cast.id)).toMatchObject({ state: 'failed', exitCode: 143 });
    });

    it('is lost when the machine has restarted since it began', async () => {
      const cast = await start(summons(), 'echo other > "$(dirname "$0")/boot"; kill -TERM $$');
      expect((await final(cast.id)).state).toBe('lost');
    });

    it('keeps its own exit code across a restart if it wasn’t signalled', async () => {
      const cast = await start(summons(), 'echo other > "$(dirname "$0")/boot"; exit 3');
      expect(await final(cast.id)).toMatchObject({ state: 'failed', exitCode: 3 });
    });

    it('stays cancelled during a shutdown', async () => {
      const made = summons(withSystem('stopping'));
      const cast = await start(made, 'sleep 30');
      const ended = await made.cancel(SESSION, cast.id);
      expect(ended.state).toBe('cancelled');
    });
  });

  it('keeps following through a dropped connection', async () => {
    const children: ReturnType<typeof spawn>[] = [];
    const made = summons({
      spawnOn: (target) => {
        const child = spawnOn(target);
        children.push(child);
        return child;
      },
    });
    const cast = await start(made, `echo one; ${holdFor('release')}; echo two`);
    await until(() => reports.some((r) => r.id === cast.id && r.logTail.includes('one')));
    for (const child of children) child.kill();
    await new Promise((resolve) => setTimeout(resolve, 100));
    writeFileSync(join(home, 'release'), '');
    expect((await final(cast.id)).logTail).toBe('one\ntwo\n');
  });

  it('keeps the Cast running while the target can’t be reached', async () => {
    let reachable = true;
    const made = summons({
      spawnOn: (target) => (reachable ? spawnOn(target) : spawn('sh', ['-c', 'exit 255'])),
    });
    const cast = await start(made, holdFor('release'));
    reachable = false;
    made.close();
    const second = summons({ spawnOn: (target) => (reachable ? spawnOn(target) : spawn('sh', ['-c', 'exit 255'])) });
    second.resume();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(second.casts()[0]).toMatchObject({ id: cast.id, state: 'running' });
    reachable = true;
    writeFileSync(join(home, 'release'), '');
    expect(await final(cast.id)).toMatchObject({ state: 'succeeded' });
  });

  it('takes a name and progress from lines the script prints, and keeps them out of the log', async () => {
    const made = summons();
    const cast = await start(
      made,
      "echo '::summon name Video Upscaler'; echo real; echo '::summon progress 12/50 episode 12.mkv'; sleep 0.3",
      { name: 'the tool’s name' },
    );
    await until(() => reports.some((r) => r.progress?.done === 12));
    const done = await final(cast.id);
    expect(done).toMatchObject({
      name: 'Video Upscaler',
      progress: { done: 12, total: 50, label: 'episode 12.mkv' },
      logTail: 'real\n',
    });
  });

  it('ignores a progress line it can’t read, as the log', async () => {
    const made = summons();
    const cast = await start(made, "echo '::summon progress lots'");
    const done = await final(cast.id);
    expect(done.progress).toBeUndefined();
    expect(done.logTail).toBe('::summon progress lots\n');
  });

  it('runs one Cast at a time on a machine, and two Kingdoms sharing it take turns', async () => {
    const hold = (name: string) => `echo started >> ${name}; ${holdFor(`release-${name}`)}`;
    const first = summons();
    const a = await start(first, hold('a'));
    await until(() => existsSync(join(home, 'a')));

    const otherKingdom = summons({ statePath: join(home, 'other.json') });
    const b = await start(otherKingdom, hold('b'));
    await until(() => reports.some((r) => r.id === b.id && r.queued));
    expect(existsSync(join(home, 'b'))).toBe(false);
    expect(first.casts().map((cast) => cast.id)).toEqual([a.id]);
    expect(otherKingdom.casts().map((cast) => cast.id)).toEqual([b.id]);

    writeFileSync(join(home, 'release-a'), '');
    await final(a.id);
    await until(() => existsSync(join(home, 'b')));
    await until(() => reports.some((r) => r.id === b.id && r.state === 'running' && !r.queued));
    writeFileSync(join(home, 'release-b'), '');
    await final(b.id);
  });

  it('says so at once when a Cast has to wait, and not when it doesn’t', async () => {
    const made = summons();
    const first = await start(made, 'sleep 30');
    const second = await start(made, 'echo done');
    expect(first.queued).toBeUndefined();
    expect(second.queued).toBe(true);
    await made.cancel(SESSION, first.id);
    expect(await final(second.id)).toMatchObject({ state: 'succeeded' });
    expect(reports.filter((cast) => cast.id === second.id).at(-1)?.queued).toBeUndefined();
  });

  it('runs up to a raised limit at once', async () => {
    const made = summons({ targets: () => [{ name: HERE, limit: 2 }] });
    const hold = (name: string) => `echo x > ${name}; ${holdFor('release')}`;
    const a = await start(made, hold('a'));
    const b = await start(made, hold('b'));
    await until(() => existsSync(join(home, 'a')) && existsSync(join(home, 'b')));
    writeFileSync(join(home, 'release'), '');
    await final(a.id);
    await final(b.id);
  });

  it('frees the turn of a job that was killed outright', async () => {
    const made = summons();
    const a = await start(made, 'sleep 30');
    const b = await start(made, 'echo mine');
    await until(() => reports.some((r) => r.id === b.id && r.queued));
    const group = Number(readFileSync(join(folder(a.id), 'pid'), 'utf8').split(' ')[1]);
    process.kill(-group, 'SIGKILL');
    expect(await final(b.id)).toMatchObject({ state: 'succeeded', logTail: 'mine\n' });
  });

  it('cancels a Cast still waiting for its turn', async () => {
    const made = summons();
    const a = await start(made, 'sleep 30');
    const b = await start(made, 'echo never > ran');
    await until(() => reports.some((r) => r.id === b.id && r.queued));
    await made.cancel(SESSION, b.id);
    expect(await final(b.id)).toMatchObject({ state: 'cancelled' });
    expect(existsSync(join(home, 'ran'))).toBe(false);
    await made.cancel(SESSION, a.id);
  });

  it('ends a Cast waiting for its turn once its folder has gone, as nothing could cancel it then', async () => {
    const made = summons();
    const a = await start(made, 'sleep 30');
    const b = await start(made, 'exit 0');
    await until(() => reports.some((r) => r.id === b.id && r.queued));
    const runner = Number(readFileSync(join(folder(b.id), 'pid'), 'utf8').split(' ')[0]);
    rmSync(folder(b.id), { recursive: true, force: true });
    await until(() => {
      try {
        return !process.kill(runner, 0);
      } catch {
        return true;
      }
    });
    await made.cancel(SESSION, a.id);
  });

  describe('a finished Cast past its week', () => {
    const WEEK = 7 * 24 * 60 * 60_000;
    let clock: number;
    let reachable: boolean;
    let cleans: number;

    // A target that's off: anything but a script that would clean fails the way ssh does.
    const flaky = (target: Target) => {
      const child = spawnOn(target);
      if (reachable) return child;
      cleans += 1;
      child.kill();
      return child;
    };
    const finished = async (made: Summons) => {
      const cast = await start(made, 'echo done');
      await final(cast.id);
      clock += WEEK + 1;
      return cast;
    };
    const recorded = (id: string): boolean => existsSync(statePath) && readFileSync(statePath, 'utf8').includes(id);

    beforeEach(() => {
      clock = 1_000_000;
      reachable = true;
      cleans = 0;
    });

    it('removes its folder, then its record', async () => {
      const made = summons({ now: () => clock, probeMs: 20 });
      const cast = await finished(made);
      await until(() => !existsSync(folder(cast.id)) && !recorded(cast.id));
      expect(made.casts()).toEqual([]);
    });

    it('stays on record until a target that was off is back', async () => {
      const made = summons({ now: () => clock, probeMs: 20, spawnOn: flaky });
      const cast = await start(made, 'echo done');
      await final(cast.id);
      reachable = false;
      clock += WEEK + 1;
      await until(() => cleans >= 3);
      expect(existsSync(folder(cast.id))).toBe(true);
      expect(made.casts().map((c) => c.id)).toEqual([cast.id]);

      reachable = true;
      await until(() => !existsSync(folder(cast.id)));
      await until(() => made.casts().length === 0);
    });

    it('spends one connection on a target that’s off, however many Casts are waiting', async () => {
      const made = summons({ now: () => clock, probeMs: 40, spawnOn: flaky });
      await final((await start(made, 'echo a')).id);
      await final((await start(made, 'echo b')).id);
      await final((await start(made, 'echo c')).id);
      reachable = false;
      clock += WEEK + 1;
      const passes = 5;
      const opened = Date.now();
      await until(() => cleans >= passes);
      // Three Casts a pass would get here in two passes.
      expect(Date.now() - opened).toBeGreaterThanOrEqual((passes - 2) * 40);
      expect(made.casts()).toHaveLength(3);
    });

    it('goes on to the next Cast when the target answers but one folder won’t go', async () => {
      const stuck: string[] = [];
      const made = summons({
        now: () => clock,
        probeMs: 20,
        spawnOn: (target) => {
          const child = spawnOn(target);
          const end = child.stdin.end.bind(child.stdin);
          child.stdin.end = ((script: string) =>
            end(stuck.some((id) => script.includes(`rm -rf`) && script.includes(id)) ? 'exit 1\n' : script)) as never;
          return child;
        },
      });
      const a = await start(made, 'echo a');
      await final(a.id);
      const b = await start(made, 'echo b');
      await final(b.id);
      stuck.push(a.id);
      clock += WEEK + 1;
      await until(() => !existsSync(folder(b.id)));
      await until(() => made.casts().length === 1);
      expect(made.casts()[0]?.id).toBe(a.id);
    });

    it('forgets a Cast whose Summon is off the list, since nothing can reach its folder', async () => {
      const first = summons({ now: () => clock, probeMs: 60_000 });
      const cast = await start(first, 'echo done');
      await final(cast.id);
      first.close();
      clock += WEEK + 1;
      const later = summons({
        now: () => clock,
        probeMs: 60_000,
        targets: () => [{ name: 'other', host: 'other.example' }],
      });
      later.resume();
      expect(later.casts()).toEqual([]);
    });

    it('keeps trying after a restart', async () => {
      const first = summons({ now: () => clock, probeMs: 60_000 });
      const cast = await start(first, 'echo done');
      await final(cast.id);
      first.close();
      clock += WEEK + 1;
      reachable = false;
      const later = summons({ now: () => clock, probeMs: 20, spawnOn: flaky });
      later.resume();
      await until(() => cleans >= 2);
      expect(later.casts().map((c) => c.id)).toEqual([cast.id]);
      reachable = true;
      await until(() => !existsSync(folder(cast.id)));
    });
  });

  it('says so in the log when a machine won’t let a job outlive its SSH session', async () => {
    const made = summons({
      targets: () => [{ name: 'old', host: 'old.example' }],
      spawnOn: () => spawn('sh', ['-c', 'cat >/dev/null; echo not-detached; echo started']),
    });
    const cast = await made.start({ session: SESSION, summon: 'old', command: 'x', onFinish: 'notify' });
    expect(cast.logTail).toMatch(/SSH session/);
  });

  it('survives noise a shell startup file prints before the log', async () => {
    const made = summons({
      spawnOn: () =>
        spawn('sh', ['-c', 'echo welcome to the box; exec sh -s'], {
          cwd: home,
          env: { PATH: process.env.PATH, HOME: home, SHELL: '/bin/sh' },
        }),
    });
    const cast = await start(made, 'echo real');
    expect((await final(cast.id)).logTail).toBe('real\n');
  });
});
