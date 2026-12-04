import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { NODE_RANGE, nodeSupported } from '../apps/crystal/src/join.ts';

/**
 * The published packages promise a Node range, and `join` refuses Nodes outside it. Every runtime dependency must
 * accept that whole range, or npm warns (EBADENGINE) and the dependency may not run (#327). This reads the locked
 * versions: a dependency that narrows its range in a later release shows up here once the lockfile takes it.
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUBLISHED = ['apps/crystal', 'apps/airship'];

interface Manifest {
  name: string;
  version: string;
  engines?: { node?: string };
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

const read = (dir: string): Manifest => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;

/** Node's own lookup: the nearest `node_modules/<name>` going up from `from`. pnpm puts a package's deps beside it. */
function locate(name: string, from: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (dirname(dir) === dir) return undefined;
  }
}

/** Every runtime dependency, direct or not, with its Node range. */
function runtimeEngines(dir: string): Map<string, string | undefined> {
  const found = new Map<string, string | undefined>();
  const walk = (at: string): void => {
    const own = read(at);
    const required = Object.keys(own.dependencies ?? {});
    // Optional ones are installed only on some platforms, so one missing here is fine.
    const optional = Object.keys(own.optionalDependencies ?? {});
    for (const name of [...required, ...optional]) {
      const where = locate(name, at);
      if (!where) {
        if (required.includes(name)) throw new Error(`can't find ${name} from ${at}; run pnpm install`);
        continue;
      }
      const manifest = read(where);
      const key = `${manifest.name}@${manifest.version}`;
      if (found.has(key)) continue;
      found.set(key, manifest.engines?.node);
      walk(where);
    }
  };
  walk(join(ROOT, dir));
  return found;
}

describe('the Node range', () => {
  for (const dir of PUBLISHED) {
    it(`${dir} promises the range join checks`, () => {
      assert.equal(read(join(ROOT, dir)).engines?.node, NODE_RANGE);
    });

    it(`every runtime dependency of ${dir} accepts that range`, () => {
      const engines = runtimeEngines(dir);
      // The walk found the packages #327 was about, so an empty walk can't pass.
      assert.ok([...engines.keys()].some((pkg) => pkg.startsWith('@sigstore/verify@')));
      const narrower = [...engines]
        .filter(([, range]) => range && !semver.subset(NODE_RANGE, range))
        .map(([pkg, range]) => `${pkg} needs ${range}`);
      assert.deepEqual(narrower, []);
    });
  }

  it('join checks the same range the packages promise', () => {
    const disagree: string[] = [];
    for (let major = 18; major <= 30; major++) {
      for (const minor of [0, 1, 14, 15, 16, 21, 22, 23, 99]) {
        for (const patch of [0, 1, 2, 3]) {
          const version = `${major}.${minor}.${patch}`;
          if (nodeSupported(version) !== semver.satisfies(version, NODE_RANGE)) disagree.push(version);
        }
      }
    }
    assert.deepEqual(disagree, []);
  });
});
