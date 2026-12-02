/**
 * Unit checks for the translation module, with a stub translator (no network).
 *
 * The module is written to live inside dshmarket's `lib/` (it imports that
 * package's `./net.js`, `./log.js` and `./home-paths.js`), so this test builds
 * a throwaway copy with minimal stand-ins for those three siblings.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pluginDir = process.argv[2] ?? '.';
const source = readFileSync(join(pluginDir, 'lib', 'desc-i18n.js'), 'utf8');
const root = mkdtempSync(join(tmpdir(), 'dsh-market-ru-i18n-'));
const lib = join(root, 'lib');
mkdirSync(lib, { recursive: true });
writeFileSync(join(lib, 'desc-i18n.js'), source);
writeFileSync(join(lib, 'home-paths.js'), 'import { join } from "node:path";\nexport function resolveDshHome() { return process.env.DSH_HOME ?? join(process.env.TMPDIR ?? "/tmp", "dsh-home"); }\n');
writeFileSync(join(lib, 'log.js'), 'export function logEvent() {}\n');
writeFileSync(join(lib, 'net.js'), 'export async function marketFetch() { throw new Error("network is disabled in unit tests"); }\n');
process.env.DSH_HOME = join(root, 'home');

const module = await import(new URL(`file:///${lib.replace(/\\/g, '/')}/desc-i18n.js`).href);

let requests = 0;
const ctx = {
    get: (name) => (name === 'translator'
        ? {
            resolve: (request) => ({ ...request, provider: 'google' }),
            translate: async (spec) => { requests += 1; return `RU:${spec.text}`; },
        }
        : undefined),
};

const failures = [];
const check = (label, condition) => {
    console.log(`${condition ? 'ok  ' : 'FAIL'} ${label}`);
    if (!condition) failures.push(label);
};

check('descriptionSource prefers en', module.descriptionSource({ zh: '中文', en: 'English' }) === 'English');
check('descriptionSource falls back to zh', module.descriptionSource({ zh: '中文' }) === '中文');
check('descriptionSource ignores blank values', module.descriptionSource({ en: '   ', zh: '中文' }) === '中文');

const categories = {
    ui: { en: 'UI Enhancements', zh: 'UI 增强' },
    theme: { en: 'Themes & Appearance', zh: '主题与外观' },
};
const applied = await module.enrichCatalogCategories(ctx, categories, 10_000);
check('categories translated in place', applied === 2);
check('category en carries Russian', categories.ui.en.startsWith('RU:'));
check('category keeps zh', categories.ui.zh === 'UI 增强');
check('category has an explicit ru key', categories.ui.ru === categories.ui.en);
check('second pass is a no-op', (await module.enrichCatalogCategories(ctx, categories, 1_000)) === 0);

const entries = [{ description: { en: 'A harness plugin.', zh: '插件' } }];
await module.enrichCatalogEntries(ctx, entries, 10_000);
check('entry description translated', /^RU:/.test(entries[0].description.en));
check('entry keeps zh', entries[0].description.zh === '插件');
check('entry gets ru', entries[0].description.ru === entries[0].description.en);

const installed = { pkg: 'A terminal dashboard.' };
await module.enrichInstalledDescriptions(ctx, installed, 10_000);
check('installed map translated', installed.pkg.startsWith('RU:'));

check('texts were batched, not sent one by one', requests <= 6);
check('cache stats report the target', module.cacheStats().target === 'ru');

console.log(failures.length === 0 ? '\nall checks passed' : `\n${failures.length} check(s) failed`);
process.exit(failures.length === 0 ? 0 : 1);
