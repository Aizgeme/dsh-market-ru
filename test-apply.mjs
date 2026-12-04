/** Exercise dsh-market-ru's apply() against disposable profiles. */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pluginDir = process.argv[2];
const pristineRoutes = process.argv[3];
const root = mkdtempSync(join(tmpdir(), 'market-ru-'));
const profile = join(root, 'profiles', 'test');
const market = join(profile, 'node_modules', 'dshmarket');
mkdirSync(join(market, 'lib'), { recursive: true });
writeFileSync(join(market, 'package.json'), JSON.stringify({ name: 'dshmarket', version: '1.85.1' }));

process.env.DSH_PROFILE_DIR = profile;
delete process.env.DSH_HOME;

const { apply } = await import(new URL(`file:///${pluginDir.replace(/\\/g, '/')}/lib/index.js`).href);
const lines = [];
const log = (prefix) => (message) => lines.push(`${prefix}: ${message}`);
const logger = { info: log('info'), warn: log('warn'), error: log('error') };

function makeContext(withHmr) {
    const listeners = new Map();
    const routes = new Map();
    let reloads = 0;
    return {
        ctx: {
            logger,
            get: (name) => {
                if (name === 'webServer')
                    return { register: (route) => { routes.set(route.path, route.handler); return () => { routes.delete(route.path); }; } };
                if (withHmr && name === 'hmr')
                    return {
                        runExclusive: (operation) => { reloads += 1; return operation(); },
                        reconcileProfile: async () => ({ warnings: [], pending: [] }),
                    };
                return undefined;
            },
            on: (event, listener) => {
                listeners.set(event, listener);
                return () => { listeners.delete(event); };
            },
            effect: (fn) => fn(),
        },
        listeners,
        reloads: () => reloads,
        routes,
    };
}

const marketFile = () => readFileSync(join(market, 'lib', 'routes.js'), 'utf8');
/** The reload cooldown lives on globalThis across plugin instances. */
const resetCooldown = () => { globalThis[Symbol.for('dsh-market-ru.last-reload')] = 0; };
const count = (text, needle) => text.split(needle).length - 1;
const DESC_MARKERS = [
    "from './desc-i18n.js'",
    'enrichCatalogEntries(host, pagePlugins',
    'enrichCatalogEntries(host, full.plugins',
    'enrichInstalledDescriptions(host, descriptions',
];
const CATEGORY_MARKERS = ['enrichCatalogCategories(host, registry.categories', 'enrichCatalogCategories(host, full.categories'];

/** A routes.js as release 0.2.0 left it (the shipped edit set of that version). */
function v02Patched(source) {
    const edits = [
        ["import { marketFetch } from './net.js';\n", "import { marketFetch } from './net.js';\n// Added by dsh-market-ru: Russian descriptions, see desc-i18n.js.\nimport { enrichCatalogEntries, enrichInstalledDescriptions } from './desc-i18n.js';\n"],
        [`                        const start = page * CATALOG_PAGE_SIZE;
                        sendCatalog({ ...registry, plugins: registry.plugins.slice(start, start + CATALOG_PAGE_SIZE) }, { snapshot, page, pages });
`, `                        const start = page * CATALOG_PAGE_SIZE;
                        const pagePlugins = registry.plugins.slice(start, start + CATALOG_PAGE_SIZE);
                        // Added by dsh-market-ru: Russian text, a cache hit after the first visit.
                        await enrichCatalogEntries(host, pagePlugins, 4500);
                        sendCatalog({ ...registry, plugins: pagePlugins }, { snapshot, page, pages });
`],
        ['                            sendCatalog(discoveryCatalog(await loadRegistry()).response);\n', `                            const full = discoveryCatalog(await loadRegistry()).response;
                            // Added by dsh-market-ru: a whole catalog cannot finish in one
                            // request, so the budget is short and the cache keeps the rest.
                            await enrichCatalogEntries(host, full.plugins, 800);
                            sendCatalog(full);
`],
        [`                sendJson(response, 200, {
                    profile: config.profile,
                    installed,
                    descriptions,
`, `                // Added by dsh-market-ru: the installed cards read this map directly.
                await enrichInstalledDescriptions(host, descriptions, 1500);
                sendJson(response, 200, {
                    profile: config.profile,
                    installed,
                    descriptions,
`],
    ];
    let text = source;
    for (const [anchor, replacement] of edits) {
        if (!text.includes(anchor)) throw new Error(`fixture anchor missing: ${anchor.slice(0, 40)}`);
        text = text.replace(anchor, replacement);
    }
    return text;
}

console.log('1) first apply patches the market, categories included, and asks for an in-place reload');
cpSync(pristineRoutes, join(market, 'lib', 'routes.js'));
resetCooldown();
const first = makeContext(true);
apply(first.ctx);
const text1 = marketFile();
console.log('description markers:', DESC_MARKERS.map((m) => text1.includes(m)).join(','));
console.log('category markers:', CATEGORY_MARKERS.map((m) => text1.includes(m)).join(','));
console.log('module copied:', existsSync(join(market, 'lib', 'desc-i18n.js')));
console.log('reload after boot event:', (first.listeners.get('app-boot/config-reload')(), first.reloads()));

console.log('2) second boot is a no-op');
const second = makeContext(true);
const before = marketFile();
apply(second.ctx);
console.log('routes unchanged:', marketFile() === before, '| reloads:', second.reloads());

console.log('3) upgrading from 0.2.0 rewrites the old patch instead of refusing');
cpSync(pristineRoutes, join(market, 'lib', 'routes.js'));
writeFileSync(join(market, 'lib', 'routes.js'), v02Patched(readFileSync(join(market, 'lib', 'routes.js'), 'utf8')));
console.log('fixture looks like 0.2.0:', !marketFile().includes('enrichCatalogCategories'));
resetCooldown();
const third = makeContext(true);
apply(third.ctx);
const text3 = marketFile();
console.log('category markers after upgrade:', CATEGORY_MARKERS.map((m) => text3.includes(m)).join(','));
console.log('no duplicated enrichment call:', count(text3, 'enrichCatalogEntries(host, pagePlugins') === 1);
console.log('upgrade reloads once:', (third.listeners.get('app-boot/config-reload')(), third.reloads()));

console.log('3b) the status endpoint answers without the cache module');
const status = third.routes.get('/dsh-market-ru/status');
if (typeof status !== 'function') {
    console.log('FAIL status route not registered');
} else {
    let statusCode = 0;
    let body = '';
    await status({ method: 'GET' }, {
        writeHead: (code) => { statusCode = code; },
        end: (text) => { body = text ?? ''; },
    });
    const payload = JSON.parse(body || '{}');
    console.log('status:', statusCode, '| plugin:', payload.plugin, '| target:', payload.target, '| market:', payload.market);
}

console.log('4) host without hmr says so');
const fresh = join(root, 'profiles', 'no-hmr', 'node_modules', 'dshmarket');
mkdirSync(join(fresh, 'lib'), { recursive: true });
writeFileSync(join(fresh, 'package.json'), JSON.stringify({ name: 'dshmarket', version: '1.85.1' }));
cpSync(pristineRoutes, join(fresh, 'lib', 'routes.js'));
process.env.DSH_PROFILE_DIR = join(root, 'profiles', 'no-hmr');
const noHmr = makeContext(false);
const mark = lines.length;
apply(noHmr.ctx);
console.log(lines.slice(mark).join('\n'));

console.log('5) unknown market shape writes nothing');
process.env.DSH_PROFILE_DIR = join(root, 'profiles', 'other');
const other = join(root, 'profiles', 'other', 'node_modules', 'dshmarket');
mkdirSync(join(other, 'lib'), { recursive: true });
writeFileSync(join(other, 'package.json'), JSON.stringify({ name: 'dshmarket', version: '9.9.9' }));
writeFileSync(join(other, 'lib', 'routes.js'), 'export const nothing = true;\n');
const alien = makeContext(true);
apply(alien.ctx);
console.log('untouched:', readFileSync(join(other, 'lib', 'routes.js'), 'utf8') === 'export const nothing = true;\n');
console.log('no module:', !existsSync(join(other, 'lib', 'desc-i18n.js')), '| reloads:', alien.reloads());
