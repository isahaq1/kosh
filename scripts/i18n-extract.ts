/**
 * `pnpm i18n:extract` (RFC 0023 §3.1, step 5): every English string a module serves — its models' and fields' labels,
 * help, selection and state labels, constraint and guard messages; its manifest's app, roles, actions, menus, views,
 * searches, settings, overview, print and import templates, events and approval policies — keyed by the English
 * text. Writes `src/i18n/bn.ts` for each module that serves any: the translations it has are kept, missing ones are
 * added as `''` (for a translator to fill), strings no longer served are dropped. `--check` writes nothing and lists
 * what is missing (the checker's T1 counts the same; `pnpm lint` runs it, the platform's own modules in `packages/`
 * included), and the screens' own `messages`: every English key has its Bangla.
 *
 *   node --experimental-transform-types --import ./scripts/source-loader.mjs --conditions=@kosh/source \
 *     scripts/i18n-extract.ts [--check] [module…]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { manifestStrings, modelStrings, readDictionary } from './i18n-strings.ts';

type M = Record<string, unknown>;
const root = join(fileURLToPath(import.meta.url), '..', '..');
const check = process.argv.includes('--check');
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));

const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

function writeDictionary(file: string, entries: readonly (readonly [string, string])[]): void {
  mkdirSync(join(file, '..'), { recursive: true });
  // Keys as Biome formats them: bare when they are identifiers.
  const key = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : quote(k));
  const body = entries.map(([k, v]) => `  ${key(k)}: ${quote(v)},`).join('\n');
  writeFileSync(
    file,
    `/** Bangla for the module's labels, keyed by their English text (RFC 0023 §3.1; \`pnpm i18n:extract\`). */\nexport const bn: Readonly<Record<string, string>> = {\n${body}\n};\n`,
  );
}

// ---- every module on disk.
const isManifest = (v: unknown): v is M =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as M)['name'] === 'string' &&
  typeof (v as M)['shutro'] === 'object';
// The platform's apps (`packages/`), the business apps and the company's own modules (`custom_modules/`).
const located = ['packages', 'modules', 'custom_modules']
  .flatMap((base) =>
    existsSync(join(root, base)) ? readdirSync(join(root, base)).map((dir) => ({ base, dir })) : [],
  )
  .sort((a, b) => a.dir.localeCompare(b.dir));
const ELSEWHERE: Readonly<Record<string, readonly [string, string]>> = {
  server: ['src/auth/base.ts', 'base'],
  studio: ['src/module.ts', 'studio'],
};
let missingTotal = 0;
const report: string[] = [];
for (const { base, dir } of located) {
  if (only.length > 0 && !only.includes(dir)) continue;
  // Platform modules whose manifest is not in `src/index.ts` or not named after their package.
  const [path, name] = (base === 'packages' ? ELSEWHERE[dir] : undefined) ?? ['src/index.ts', dir];
  const entry = join(root, base, dir, path);
  if (!existsSync(entry)) continue;
  // A platform package serves labels only when it is a module (its front-end code is not loaded here).
  if (base === 'packages' && !readFileSync(entry, 'utf8').includes('defineModule(')) continue;
  const exported = (await import(`../${base}/${dir}/${path}`)) as M;
  const manifest = Object.values(exported).find(
    (v) => isManifest(v) && (v as M)['name'] === name,
  ) as M | undefined;
  if (manifest === undefined) continue;
  const strings = new Set([...modelStrings(manifest['shutro'] as M), ...manifestStrings(manifest)]);
  const file = join(root, base, dir, 'src', 'i18n', 'bn.ts');
  const known = readDictionary(file);
  // Context keys a translator added (`res.partner.state`: a field's label where the English word means something
  // else here) are kept: the server looks them up first.
  const context = [...known].filter(
    ([k, v]) => /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+\.[a-zA-Z]\w*$/.test(k) && v !== '',
  );
  const entries = [
    ...[...strings].sort((a, b) => a.localeCompare(b)).map((s) => [s, known.get(s) ?? ''] as const),
    ...context.sort(([a], [b]) => a.localeCompare(b)),
  ];
  const missing = entries.filter(([, v]) => v === '').length;
  missingTotal += missing;
  // `--check` (in `pnpm lint`) names only what lacks a translation.
  if (!check || missing > 0) report.push(`${dir}: ${entries.length} strings, ${missing} missing`);
  if (!check && entries.length > 0) writeDictionary(file, entries);
}

// ---- the screens' own words: every key a `messages` object has in English, it has in Bangla.
const flat = (o: unknown, prefix = ''): string[] =>
  typeof o === 'object' && o !== null
    ? Object.entries(o).flatMap(([k, v]) =>
        typeof v === 'string' ? [prefix + k] : flat(v, `${prefix}${k}.`),
      )
    : [];
for (const base of ['packages', 'modules', 'custom_modules']) {
  if (!existsSync(join(root, base))) continue;
  for (const dir of readdirSync(join(root, base)).sort()) {
    if (only.length > 0 && !only.includes(dir)) continue;
    const web = join(root, base, dir, 'src', 'web');
    const files = [
      join(root, base, dir, 'src', 'i18n', 'messages.ts'),
      ...(existsSync(web)
        ? readdirSync(web)
            .filter((f) => /^messages.*\.ts$/.test(f))
            .map((f) => join(web, f))
        : []),
    ].filter((f) => existsSync(f));
    for (const file of files) {
      const exported = (await import(pathToFileURL(file).href)) as M;
      for (const value of Object.values(exported)) {
        if (typeof value !== 'object' || value === null) continue;
        const messages = value as M;
        if (!('en' in messages) || !('bn' in messages)) continue;
        const translated = new Set(flat(messages['bn']));
        const missing = flat(messages['en']).filter((key) => !translated.has(key));
        missingTotal += missing.length;
        if (missing.length > 0)
          report.push(`${base}/${dir} screens: ${missing.length} missing (${missing.join(', ')})`);
      }
    }
  }
}

process.stdout.write(
  `${report.map((line) => `${line}\n`).join('')}i18n: ${missingTotal} missing\n`,
);
if (check && missingTotal > 0) process.exit(1);
