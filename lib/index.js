/**
 * dsh-market-ru — Russian descriptions for every card in dsh-market.
 *
 * dsh-market renders a plugin's text as `description[lang] || description.en`
 * (its own `lang` is "zh" for a Chinese UI and "en" otherwise), so the cheapest
 * correct place to put Russian is the served catalog itself. This plugin adds a
 * small translation module to the installed dsh-market package and wires it
 * into the two routes that ship descriptions:
 *
 *   GET /dsh-market/registry   (paged and unpaged)
 *   GET /dsh-market/installed
 *
 * The market's browser bundle is not touched at all.
 *
 * The wiring is re-applied on every boot, which is also how it survives a
 * dsh-market update: an update replaces `lib/routes.js`, this plugin sees the
 * patch is gone and puts it back. Nothing is written when the files already
 * carry it, and nothing is written when the anchors moved — the plugin says so
 * in the log instead of leaving a half-patched package.
 *
 * Removal: uninstall this plugin and reinstall dsh-market (or restore its
 * `lib/routes.js`), then restart the host.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MODULE_FILE = 'desc-i18n.js';
const PREFIX = '[dsh-market-ru]';

const here = dirname(fileURLToPath(import.meta.url));
const ownModule = join(here, MODULE_FILE);
const require = createRequire(import.meta.url);

/** This package's own version, for logs and the status endpoint. */
const PLUGIN_VERSION = (() => {
    try {
        return JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8').replace(/^\uFEFF/, '')).version ?? '?';
    }
    catch {
        return '?';
    }
})();

/**
 * Every edit set this package has ever shipped, oldest first. A profile can be
 * carrying an older patch, and a newer release must upgrade it rather than
 * refuse: each known replacement is reversed back to its anchor, and the
 * current set is applied to the clean text.
 */
const HISTORY = [
    // 0.2.0 — descriptions only.
    [
        {
            label: 'import',
            marker: "from './desc-i18n.js'",
            anchor: "import { marketFetch } from './net.js';\n",
            replacement: "import { marketFetch } from './net.js';\n// Added by dsh-market-ru: Russian descriptions, see desc-i18n.js.\nimport { enrichCatalogEntries, enrichInstalledDescriptions } from './desc-i18n.js';\n",
        },
        {
            label: 'paged catalog',
            marker: 'enrichCatalogEntries(host, pagePlugins',
            anchor: `                        const start = page * CATALOG_PAGE_SIZE;
                        sendCatalog({ ...registry, plugins: registry.plugins.slice(start, start + CATALOG_PAGE_SIZE) }, { snapshot, page, pages });
`,
            replacement: `                        const start = page * CATALOG_PAGE_SIZE;
                        const pagePlugins = registry.plugins.slice(start, start + CATALOG_PAGE_SIZE);
                        // Added by dsh-market-ru: Russian text, a cache hit after the first visit.
                        await enrichCatalogEntries(host, pagePlugins, 4500);
                        sendCatalog({ ...registry, plugins: pagePlugins }, { snapshot, page, pages });
`,
        },
        {
            label: 'unpaged catalog',
            marker: 'enrichCatalogEntries(host, full.plugins',
            anchor: '                            sendCatalog(discoveryCatalog(await loadRegistry()).response);\n',
            replacement: `                            const full = discoveryCatalog(await loadRegistry()).response;
                            // Added by dsh-market-ru: a whole catalog cannot finish in one
                            // request, so the budget is short and the cache keeps the rest.
                            await enrichCatalogEntries(host, full.plugins, 800);
                            sendCatalog(full);
`,
        },
        {
            label: 'installed list',
            marker: 'enrichInstalledDescriptions(host, descriptions',
            anchor: `                sendJson(response, 200, {
                    profile: config.profile,
                    installed,
                    descriptions,
`,
            replacement: `                // Added by dsh-market-ru: the installed cards read this map directly.
                await enrichInstalledDescriptions(host, descriptions, 1500);
                sendJson(response, 200, {
                    profile: config.profile,
                    installed,
                    descriptions,
`,
        },
    ],
];

/** One edit against `lib/routes.js`; `marker` proves it is already there. */
const EDITS = [
    {
        label: 'import',
        marker: "from './desc-i18n.js'",
        anchor: "import { marketFetch } from './net.js';\n",
        replacement: "import { marketFetch } from './net.js';\n// Added by dsh-market-ru: Russian descriptions, see desc-i18n.js.\nimport { enrichCatalogCategories, enrichCatalogEntries, enrichInstalledDescriptions } from './desc-i18n.js';\n",
    },
    {
        label: 'paged catalog',
        marker: 'enrichCatalogCategories(host, registry.categories',
        anchor: `                        const start = page * CATALOG_PAGE_SIZE;
                        sendCatalog({ ...registry, plugins: registry.plugins.slice(start, start + CATALOG_PAGE_SIZE) }, { snapshot, page, pages });
`,
        replacement: `                        const start = page * CATALOG_PAGE_SIZE;
                        const pagePlugins = registry.plugins.slice(start, start + CATALOG_PAGE_SIZE);
                        // Added by dsh-market-ru: Russian text, a cache hit after the first visit.
                        await enrichCatalogEntries(host, pagePlugins, 4500);
                        await enrichCatalogCategories(host, registry.categories, 1200);
                        sendCatalog({ ...registry, plugins: pagePlugins }, { snapshot, page, pages });
`,
    },
    {
        label: 'unpaged catalog',
        marker: 'enrichCatalogCategories(host, full.categories',
        anchor: '                            sendCatalog(discoveryCatalog(await loadRegistry()).response);\n',
        replacement: `                            const full = discoveryCatalog(await loadRegistry()).response;
                            // Added by dsh-market-ru: a whole catalog cannot finish in one
                            // request, so the budget is short and the cache keeps the rest.
                            await enrichCatalogEntries(host, full.plugins, 800);
                            await enrichCatalogCategories(host, full.categories, 800);
                            sendCatalog(full);
`,
    },
    {
        label: 'installed list',
        marker: 'enrichInstalledDescriptions(host, descriptions',
        anchor: `                sendJson(response, 200, {
                    profile: config.profile,
                    installed,
                    descriptions,
`,
        replacement: `                // Added by dsh-market-ru: the installed cards read this map directly.
                await enrichInstalledDescriptions(host, descriptions, 1500);
                sendJson(response, 200, {
                    profile: config.profile,
                    installed,
                    descriptions,
`,
    },
];

/** Undo one shipped patch set, newest first, leaving pristine text behind. */
function revert(text, edits) {
    let out = text;
    for (const edit of edits) {
        if (out.includes(edit.replacement))
            out = out.replace(edit.replacement, edit.anchor);
    }
    return out;
}

/** Where this plugin writes its own decisions; set from the market's profile. */
let logFile = null;

function note(ctx, level, message) {
    const line = `${new Date().toISOString()} ${level} ${message}`;
    try {
        const logger = ctx?.logger;
        if (logger !== undefined && typeof logger[level] === 'function')
            logger[level](`${PREFIX} ${message}`);
        else if (level === 'warn' || level === 'error')
            console.warn(`${PREFIX} ${message}`);
        else
            console.info(`${PREFIX} ${message}`);
    }
    catch { /* logging must never break boot */ }
    try {
        if (logFile !== null) {
            mkdirSync(dirname(logFile), { recursive: true });
            appendFileSync(logFile, `${line}\n`, 'utf8');
        }
    }
    catch { /* the host's own console above already carried it */ }
}

/** The installed dsh-market package directory, or null when it is not there. */
function marketDirectory() {
    const candidates = [];
    try {
        candidates.push(dirname(require.resolve('dshmarket/package.json')));
    }
    catch { /* not reachable from here */ }
    const profileDir = process.env.DSH_PROFILE_DIR;
    if (typeof profileDir === 'string' && profileDir.trim() !== '')
        candidates.push(join(profileDir, 'node_modules', 'dshmarket'));
    const home = process.env.DSH_HOME;
    if (typeof home === 'string' && home.trim() !== '') {
        const profile = process.env.DSH_PROFILE ?? 'desktop';
        candidates.push(join(home, 'profiles', profile, 'node_modules', 'dshmarket'));
    }
    for (const candidate of candidates) {
        if (existsSync(join(candidate, 'package.json')) && existsSync(join(candidate, 'lib', 'routes.js')))
            return candidate;
    }
    return null;
}

function versionOf(directory) {
    try {
        return JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8').replace(/^\uFEFF/, '')).version;
    }
    catch {
        return null;
    }
}

const digest = (text) => createHash('sha256').update(text).digest('hex');

/**
 * Replace a file through a temp file plus rename, never by writing into it.
 * pnpm may hard-link package files into its store; writing through the link
 * would edit the store's copy for every other project, while a rename only
 * changes this profile's directory entry.
 */
function writeAtomic(path, content) {
    const temporary = `${path}.dsh-market-ru.tmp`;
    writeFileSync(temporary, content, 'utf8');
    renameSync(temporary, path);
}

/**
 * Put the current `desc-i18n.js` next to the market's routes. Returns true when
 * the file changed.
 */
function syncModule(directory, ctx) {
    const target = join(directory, 'lib', MODULE_FILE);
    const source = readFileSync(ownModule, 'utf8');
    if (existsSync(target) && digest(readFileSync(target, 'utf8')) === digest(source))
        return false;
    writeAtomic(target, source);
    return true;
}

/** Wire the translated descriptions into the market's routes. */
function syncRoutes(directory, ctx, version) {
    const path = join(directory, 'lib', 'routes.js');
    const original = readFileSync(path, 'utf8');
    // An older release of this plugin may be what patched the file, so undo every
    // patch set we have shipped and start from clean text.
    let base = original;
    for (const edits of HISTORY)
        base = revert(base, edits);
    let next = base;
    const missing = [];
    for (const edit of EDITS) {
        if (next.includes(edit.marker))
            continue;
        const occurrences = next.split(edit.anchor).length - 1;
        if (occurrences !== 1) {
            missing.push(edit.label);
            continue;
        }
        next = next.replace(edit.anchor, edit.replacement);
    }
    if (missing.length > 0) {
        note(ctx, 'warn', `dsh-market ${version ?? '?'} has an unknown shape — no anchor for: ${missing.join(', ')}. Nothing was written; report the market version so the anchors can be updated.`);
        return 'unknown';
    }
    if (next === original) {
        note(ctx, 'info', `dsh-market ${version ?? '?'} already carries the Russian wiring`);
        return 'present';
    }
    writeAtomic(path, next);
    note(ctx, 'info', `dsh-market ${version ?? '?'} wired for Russian descriptions`);
    return 'patched';
}

/**
 * Translate the catalog in the background when the cache is still cold. The
 * module is loaded from the market's own `lib/`, where its relative imports
 * (`./net.js`, `./log.js`) resolve.
 */
function prewarmInBackground(ctx, directory, config) {
    if (config?.warm === false)
        return;
    const timer = setTimeout(() => {
        void (async () => {
            try {
                const moduleUrl = pathToFileURL(join(directory, 'lib', MODULE_FILE)).href;
                const module = await import(moduleUrl);
                if (typeof module.warmFromCatalog !== 'function')
                    return;
                const result = await module.warmFromCatalog(ctx, { minCache: 2_000, maxTexts: 6_000 });
                if (result?.translated > 0)
                    note(ctx, 'info', `prewarm translated ${String(result.translated)} texts`);
            }
            catch (error) {
                note(ctx, 'warn', `prewarm failed: ${error instanceof Error ? error.message : String(error)}`);
            }
        })();
    }, 8_000);
    timer.unref?.();
}

/**
 * Swap the market's loaded modules for the files just written, in this process.
 *
 * DSH's HMR service does exactly this for the market's own self-update:
 * `reconcileProfile()` evicts changed modules and restarts the loader entries
 * that ran them. That is what makes a browser refresh enough — no host restart.
 *
 * The call is deferred: this plugin is being mounted while the loader works
 * through the profile, and the host announces the end of that with
 * `app-boot/config-reload`.
 *
 * The timer deliberately outlives this plugin instance. Installing an update
 * through the market reconfigures the profile, which disposes and remounts this
 * entry — a lifecycle-bound timer would be cancelled in exactly the case it
 * exists for. The record on `globalThis` keeps a remounted instance from
 * scheduling a second swap.
 */
const RELOAD_KEY = Symbol.for('dsh-market-ru.last-reload');
const RELOAD_COOLDOWN_MS = 60_000;
/**
 * The swap is refused while the profile is mid-transaction ("HMR transactions
 * cannot be nested"), which is exactly the state a mount happens in, so the
 * later attempts are spread wide enough to land after the host has settled.
 */
const RELOAD_RETRY_DELAYS_MS = [2_000, 10_000, 30_000, 60_000];

/** One swap attempt; resolves with a short outcome, never rejects. */
async function swapMarket(ctx) {
    const hmr = ctx.get?.('hmr');
    if (hmr === undefined || hmr === null || typeof hmr.runExclusive !== 'function' || typeof hmr.reconcileProfile !== 'function')
        return { ok: false, outcome: 'unsupported', detail: 'the host has no hmr service' };
    try {
        const report = await hmr.runExclusive(() => hmr.reconcileProfile());
        const pending = Array.isArray(report?.pending) ? report.pending.length : 0;
        globalThis[RELOAD_KEY] = Date.now();
        return { ok: pending === 0, outcome: pending === 0 ? 'reloaded' : 'pending', pending };
    }
    catch (error) {
        return { ok: false, outcome: 'refused', detail: error instanceof Error ? error.message : String(error) };
    }
}

function reloadMarketInPlace(ctx) {
    const hmr = ctx.get?.('hmr');
    if (hmr === undefined || hmr === null || typeof hmr.runExclusive !== 'function' || typeof hmr.reconcileProfile !== 'function') {
        note(ctx, 'warn', 'this host cannot swap modules in place — restart DSH once to load the Russian descriptions');
        return;
    }
    const holder = globalThis;
    if (Date.now() - (holder[RELOAD_KEY] ?? 0) < RELOAD_COOLDOWN_MS) {
        note(ctx, 'info', 'the market was already reloaded a moment ago');
        return;
    }
    // Reserve the slot so a remounted instance does not start a second swap.
    holder[RELOAD_KEY] = Date.now();
    let retry = 0;
    const run = async () => {
        const result = await swapMarket(ctx);
        if (result.ok) {
            note(ctx, 'info', 'market reloaded in place — refresh the page to see the Russian descriptions');
            return;
        }
        if (result.outcome === 'unsupported') {
            holder[RELOAD_KEY] = 0;
            note(ctx, 'warn', 'this host cannot swap modules in place — restart DSH once to load the Russian descriptions');
            return;
        }
        if (retry < RELOAD_RETRY_DELAYS_MS.length) {
            const delay = RELOAD_RETRY_DELAYS_MS[retry];
            retry += 1;
            note(ctx, 'info', `reload deferred (${result.detail ?? result.outcome}); retrying in ${String(delay)} ms`);
            const timer = setTimeout(() => { void run(); }, delay);
            timer.unref?.();
            return;
        }
        holder[RELOAD_KEY] = 0;
        note(ctx, 'warn', `in-place reload failed (${result.detail ?? result.outcome}); restart DSH to load the Russian descriptions`);
    };
    let started = false;
    const once = () => {
        if (started)
            return;
        started = true;
        void run();
    };
    try {
        ctx.on?.('app-boot/config-reload', () => { once(); });
    }
    catch { /* an older host may not emit it; the timer below still fires */ }
    const timer = setTimeout(() => { once(); }, 4_000);
    timer.unref?.();
}

/**
 * A read-only status endpoint, so the state of the overlay can be checked from
 * the browser without a restart and without reading the log by hand:
 *
 *   GET /dsh-market-ru/status
 *   { plugin, target, market, cache: { translations, target, cooledDown }, lastReload }
 *
 * It exposes no paths and no credentials — only counts and versions.
 */
function installStatusRoute(ctx, directory, version) {
    const webServer = ctx.get?.('webServer');
    if (webServer === undefined || webServer === null || typeof webServer.register !== 'function') {
        note(ctx, 'warn', 'this host has no webServer service — the status endpoint is not available');
        return;
    }
    let statsModule = null;
    const handler = async (request, response) => {
        try {
            if (request.method !== 'GET' && request.method !== 'HEAD') {
                response.writeHead(405, { allow: 'GET, HEAD' });
                response.end();
                return;
            }
            if (statsModule === null) {
                try {
                    statsModule = await import(pathToFileURL(join(directory, 'lib', MODULE_FILE)).href);
                }
                catch {
                    // The market's module may not be importable from here (its own
                    // siblings missing, a half-written install): report what is known.
                    statsModule = { cacheStats: () => null };
                }
            }
            const cache = typeof statsModule.cacheStats === 'function' ? statsModule.cacheStats() : null;
            const payload = {
                plugin: version,
                target: 'ru',
                market: versionOf(directory),
                cache,
                lastReload: globalThis[RELOAD_KEY] ?? 0,
            };
            const body = JSON.stringify(payload);
            response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
            response.end(body);
        }
        catch (error) {
            response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
            response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
        }
    };
    const send = (response, status, payload) => {
        response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        response.end(JSON.stringify(payload));
    };
    // A manual "apply now": useful when the automatic swap was refused because
    // the profile was busy, and the only other option is a host restart.
    const reload = async (request, response) => {
        try {
            if (request.method !== 'POST') {
                send(response, 405, { error: 'POST only' });
                return;
            }
            send(response, 200, await swapMarket(ctx));
        }
        catch (error) {
            send(response, 500, { error: error instanceof Error ? error.message : String(error) });
        }
    };
    try {
        const offStatus = webServer.register({ kind: 'exact', path: '/dsh-market-ru/status', handler });
        ctx.effect(() => offStatus, 'dsh-market-ru: status route');
        const offReload = webServer.register({ kind: 'exact', path: '/dsh-market-ru/reload', handler: reload });
        ctx.effect(() => offReload, 'dsh-market-ru: reload route');
        note(ctx, 'info', 'endpoints mounted: /dsh-market-ru/status, /dsh-market-ru/reload');
    }
    catch (error) {
        note(ctx, 'warn', `endpoints not mounted: ${error instanceof Error ? error.message : String(error)}`);
    }
}

/**
 * Cordis entry point. Runs on every boot; a failure here must not stop the
 * host, so every step is contained and reported.
 */
export function apply(ctx, config) {
    try {
        const directory = marketDirectory();
        if (directory === null) {
            note(ctx, 'warn', 'dshmarket is not installed in this profile — nothing to translate');
            return;
        }
        // <profile>/node_modules/dshmarket → <profile>
        logFile = join(dirname(dirname(directory)), '.dsh-market-ru', 'log.ndjson');
        note(ctx, 'info', `apply: market ${versionOf(directory) ?? '?'}`);
        const marketVersion = versionOf(directory);
        const state = syncRoutes(directory, ctx, marketVersion);
        // The module only matters once routes.js imports it; an unknown market
        // shape gets no file written at all, so the package stays untouched.
        const moduleChanged = state !== 'unknown' && syncModule(directory, ctx);
        if (moduleChanged && state === 'present')
            note(ctx, 'info', 'description module refreshed; routes were already wired');
        if (state === 'patched' || moduleChanged)
            reloadMarketInPlace(ctx);
        if (state !== 'unknown')
            prewarmInBackground(ctx, directory, config);
        installStatusRoute(ctx, directory, PLUGIN_VERSION);
    }
    catch (error) {
        note(ctx, 'error', `overlay failed: ${error instanceof Error ? error.message : String(error)}`);
    }
}

export const name = 'dsh-market-ru';
