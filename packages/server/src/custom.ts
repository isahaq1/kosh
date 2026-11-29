/**
 * Custom modules (docs/custom-modules.md): a company's own modules, kept in `custom_modules/<name>/` beside the
 * business apps and outside the pnpm workspace. A server picks up each one
 * that is there — its built `dist/index.js`, or `src/index.ts` when running from the sources — so a module dropped
 * into the folder is served without a line changed in the catalogue, and a checkout without the folder runs as
 * before.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** A module manifest as `defineModule` makes it: what a catalogue holds. */
interface Manifest {
  readonly name: string;
  readonly shutro: object;
}
const isManifest = (value: unknown): value is Manifest =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { name?: unknown }).name === 'string' &&
  typeof (value as { shutro?: unknown }).shutro === 'object';

/** The folders of `<root>/custom_modules` that hold a module, in name order. */
export function customModuleDirs(root: string): string[] {
  const base = join(root, 'custom_modules');
  if (!existsSync(base)) return [];
  return readdirSync(base, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== 'node_modules' && !d.name.startsWith('.'))
    .map((d) => join(base, d.name))
    .filter(
      (dir) =>
        existsSync(join(dir, 'dist', 'index.js')) || existsSync(join(dir, 'src', 'index.ts')),
    )
    .sort();
}

/**
 * The manifests of the custom modules under `root` — each folder's module named like its folder, else every
 * manifest it exports. `prefer: 'source'` reads `src/index.ts` first (tests, the source loader); the default reads
 * the build, as a served installation does.
 */
export async function loadCustomModules<T = Manifest>(
  root: string,
  options: { readonly prefer?: 'build' | 'source' } = {},
): Promise<T[]> {
  const out: T[] = [];
  for (const dir of customModuleDirs(root)) {
    const built = join(dir, 'dist', 'index.js');
    const source = join(dir, 'src', 'index.ts');
    if (options.prefer !== 'source' && !existsSync(built))
      throw new Error(
        `The custom module in ${dir} is not built: run \`pnpm build\` (or \`node scripts/custom-modules.ts build\`) first.`,
      );
    const entry = options.prefer === 'source' && existsSync(source) ? source : built;
    const exported = (await import(pathToFileURL(entry).href)) as Record<string, unknown>;
    const manifests = Object.values(exported).filter(isManifest);
    const folder = dir.split(/[\\/]/).pop();
    const own = manifests.filter((m) => m.name === folder);
    out.push(...((own.length > 0 ? own : manifests) as unknown as T[]));
  }
  return out;
}
