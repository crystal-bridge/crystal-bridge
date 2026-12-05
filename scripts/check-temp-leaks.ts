// Runs the test suites and fails if they leave `cb-*` folders in the temp folder (#323).
//
//   pnpm check:temp-leaks            # runs `pnpm test`
//   pnpm check:temp-leaks -- <cmd>   # runs another command, e.g. one package's tests
//
// The command runs with its own empty temp folder (TMPDIR, TMP and TEMP point at it), so the
// count before is zero and other runs on the same machine can't skew the count after.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PREFIX = 'cb-';

function leaks(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => name.startsWith(PREFIX))
    .sort();
}

/** Counts names by prefix, the part before the random mkdtemp suffix. */
function byPrefix(names: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const name of names) {
    const prefix = name.replace(/[A-Za-z0-9]{6}$/, '');
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  return counts;
}

function main(argv: string[]): number {
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  const [cmd, ...rest] = args.length > 0 ? args : ['pnpm', 'test'];
  const temp = mkdtempSync(join(tmpdir(), 'temp-leak-check-'));
  try {
    const before = leaks(temp).length;
    const res = spawnSync(cmd, rest, {
      stdio: 'inherit',
      env: { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp },
    });
    const left = leaks(temp);
    console.log(`\ntemp leak check: ${before} ${PREFIX}* before, ${left.length} after (in ${temp})`);
    for (const [prefix, n] of byPrefix(left)) console.log(`  ${prefix}*: ${n}`);
    if (res.status !== 0) {
      console.error(`temp leak check: ${[cmd, ...rest].join(' ')} failed (${res.status ?? res.signal})`);
      return 1;
    }
    if (left.length > before) {
      console.error(`temp leak check: the tests left ${left.length - before} ${PREFIX}* entries behind`);
      return 1;
    }
    return 0;
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

process.exitCode = main(process.argv.slice(2));
