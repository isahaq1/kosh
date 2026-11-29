/**
 * Custom modules (docs/custom-modules.md) — `custom_modules/<name>/`, outside the pnpm
 * workspace, so the lockfile never names them and a checkout without them installs as before.
 *
 *   node scripts/custom-modules.ts link        # custom_modules/node_modules/@kosh/* → the workspace's packages
 *   node scripts/custom-modules.ts typecheck   # tsc --noEmit for each custom module
 *   node scripts/custom-modules.ts build       # tsc to dist/ for each (what a server loads)
 *
 * Each does nothing when there is no `custom_modules/` folder.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const base = join(root, 'custom_modules');
const command = process.argv[2] ?? 'link';

const modules = (): string[] =>
  existsSync(base)
    ? readdirSync(base, { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name !== 'node_modules' && !d.name.startsWith('.'))
        .map((d) => join(base, d.name))
        .filter((dir) => existsSync(join(dir, 'tsconfig.json')))
    : [];

/** The workspace's packages by name: what a custom module may import. */
function workspacePackages(): Map<string, string> {
  const out = new Map<string, string>();
  for (const area of ['packages', 'modules']) {
    const dir = join(root, area);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const manifest = join(dir, name, 'package.json');
      if (!existsSync(manifest)) continue;
      const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string };
      if (typeof pkg.name === 'string') out.set(pkg.name, join(dir, name));
    }
  }
  return out;
}

/** Links every workspace package, and the root's tools (vitest), into `custom_modules/node_modules`. */
function link(): void {
  if (!existsSync(base)) return;
  const target = join(base, 'node_modules');
  let made = 0;
  const place = (name: string, to: string) => {
    const at = join(target, name);
    mkdirSync(dirname(at), { recursive: true });
    try {
      if (lstatSync(at)) rmSync(at, { recursive: true, force: true });
    } catch {
      // not there yet
    }
    // A junction on Windows needs no rights; elsewhere a directory link.
    symlinkSync(to, at, process.platform === 'win32' ? 'junction' : 'dir');
    made++;
  };
  for (const [name, dir] of workspacePackages()) place(name, dir);
  // The test runner and the PostgreSQL test container, as the business apps' tests use them.
  const require = createRequire(join(root, 'package.json'));
  for (const tool of ['vitest', '@testcontainers/postgresql']) {
    try {
      place(tool, dirname(require.resolve(`${tool}/package.json`)));
    } catch {
      // not installed at the root: the module's tests find it elsewhere or not at all
    }
  }
  process.stdout.write(
    `custom modules: ${made} packages linked into custom_modules/node_modules\n`,
  );
}

function tsc(args: string[]): void {
  const bin = join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  for (const dir of modules()) {
    process.stdout.write(`custom modules: ${command} ${dir.split(/[\\/]/).pop()}\n`);
    try {
      execFileSync(process.execPath, [bin, ...args], { cwd: dir, stdio: 'inherit' });
    } catch {
      // tsc said what is wrong above.
      process.exitCode = 1;
    }
  }
}

if (command === 'link') link();
else if (command === 'typecheck') {
  link();
  tsc(['-p', 'tsconfig.json', '--noEmit']);
} else if (command === 'build') {
  link();
  tsc(['-p', 'tsconfig.build.json']);
  for (const dir of modules()) {
    // The models' typed view travels with the build, as for the business apps.
    const view = join(dir, 'src', '.kosh', 'schema.d.ts');
    if (existsSync(view)) {
      mkdirSync(join(dir, 'dist', '.kosh'), { recursive: true });
      execFileSync(process.execPath, [join(root, 'scripts', 'copy-views.ts')], { cwd: dir });
    }
  }
} else {
  process.stderr.write(`unknown command '${command}': link, typecheck or build\n`);
  process.exitCode = 1;
}
