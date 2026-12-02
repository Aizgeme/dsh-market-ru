/**
 * Russian plugin descriptions for the market UI.
 *
 * Added on top of dshmarket 1.85.1 (see README.md next to this file). The
 * market renders a plugin card's text as `description[lang] || description.en`,
 * where `lang` is the market's own two-value language ("zh" for a Chinese UI,
 * "en" otherwise). This module keeps that code untouched and instead makes the
 * served payload carry the Russian text in `description.en` (and under
 * `description.ru` as an explicit key), so every card, detail page, note
 * preview and search box the market already has shows Russian.
 *
 * Where the text goes: one JSON file under the DSH home,
 * `<home>/dsh-market/desc-i18n.ru.json`, keyed by a hash of the source text.
 * A warm cache is written by `warm-descriptions.mjs`; anything the cache does
 * not hold yet is translated through DSH's own `translator` service (anonymous
 * Google/Bing routes — no API key, no model tokens) and persisted, so each
 * description costs one request over the life of the installation.
 *
 * Failure is always non-fatal: a description that cannot be translated is
 * served exactly as the registry sent it.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { resolveDshHome } from './home-paths.js';
import { logEvent } from './log.js';
import { marketFetch } from './net.js';

/** Language every description is translated into. */
export const TARGET_LANGUAGE = 'ru';
const CACHE_VERSION = 1;
/** Record separator: translation engines keep it, so one request can carry many texts. */
const SEPARATOR = '\n\u241E\n';
const BATCH_CHARS = 3500;
const BATCH_ITEMS = 24;
const PARALLEL_BATCHES = 3;
/** Batches one HTTP request may start; the rest wait for the next request. */
const MAX_BATCHES_PER_CALL = 48;
const FAILURE_TTL_MS = 10 * 60_000;
const SAVE_DEBOUNCE_MS = 2_000;
const HTTP_TIMEOUT_MS = 20_000;
const CACHE_PARTS = ['dsh-market', 'desc-i18n.ru.json'];

const hashOf = (text) => createHash('sha1').update(text).digest('hex').slice(0, 20);

let loaded = false;
/** hash -> translated text. */
const translations = new Map();
/** hash -> epoch ms until which a failed text is not retried. */
const failed = new Map();
/** hashes whose translation is in flight right now. */
const inFlight = new Set();
let saveTimer = null;
let dirty = false;
/**
 * Every string this module has produced. A second enrichment pass over an
 * already-translated object would otherwise "translate" Russian into Russian,
 * so those values are recognised and left alone.
 */
const outputs = new Set();

function remember(text, translated) {
    translations.set(hashOf(text), translated);
    outputs.add(translated);
    dirty = true;
}

function cacheFile() {
    return join(resolveDshHome(), ...CACHE_PARTS);
}

function ensureLoaded() {
    if (loaded)
        return;
    loaded = true;
    try {
        const file = cacheFile();
        if (!existsSync(file))
            return;
        const parsed = JSON.parse(readFileSync(file, 'utf8'));
        if (parsed === null || typeof parsed !== 'object' || parsed.version !== CACHE_VERSION || parsed.target !== TARGET_LANGUAGE)
            return;
        const entries = parsed.translations;
        if (entries === null || typeof entries !== 'object')
            return;
        for (const [key, value] of Object.entries(entries)) {
            if (typeof value === 'string' && value.trim() !== '') {
                translations.set(key, value);
                outputs.add(value);
            }
        }
    }
    catch (error) {
        logEvent('warn', 'translate', `description cache unreadable: ${error instanceof Error ? error.message : String(error)}`);
    }
}

function persist() {
    if (!dirty)
        return;
    dirty = false;
    try {
        const file = cacheFile();
        mkdirSync(dirname(file), { recursive: true });
        const payload = JSON.stringify({
            version: CACHE_VERSION,
            target: TARGET_LANGUAGE,
            updatedAt: new Date().toISOString(),
            translations: Object.fromEntries(translations),
        });
        const temporary = `${file}.tmp`;
        writeFileSync(temporary, payload, 'utf8');
        renameSync(temporary, file);
    }
    catch (error) {
        logEvent('warn', 'translate', `description cache write failed: ${error instanceof Error ? error.message : String(error)}`);
    }
}

function schedulePersist() {
    dirty = true;
    if (saveTimer !== null)
        return;
    saveTimer = setTimeout(() => {
        saveTimer = null;
        persist();
    }, SAVE_DEBOUNCE_MS);
    saveTimer.unref?.();
}

/** Write the cache now; also runs on process exit so a short run keeps its work. */
export function flushDescriptionCache() {
    if (saveTimer !== null) {
        clearTimeout(saveTimer);
        saveTimer = null;
    }
    persist();
}

function armExitFlush() {
    try {
        process.once('exit', flushDescriptionCache);
    }
    catch { /* not fatal: the debounced write still happens while the host lives */ }
}
armExitFlush();

function recentFailure(text) {
    const until = failed.get(hashOf(text));
    return until !== undefined && until > Date.now();
}

/**
 * Keep the product name out of the translator's hands: "DeepSeek Harness" and
 * a bare "harness" become the acronym, which machine translation leaves alone
 * (the literal noun comes back as "safety harness" otherwise). A hyphenated or
 * slashed spelling (`deepseek-harness`, a repo path) is left untouched so URLs
 * survive. Keys stay the original text, so the cache is unaffected.
 */
function protect(text) {
    return text.replace(/(?<![\w/-])(?:deepseek[\s-]+)?harness\b/gi, 'DSH');
}

/**
 * Repairs the machine translation got wrong before it reaches a card. Runs on
 * read, not on write, so a fix applies to translations cached before it too.
 */
const FIXUPS = [
    [/\b(?:ремень|ремня|ремнём|ремне)\s+безопасности\b/giu, 'DSH'],
    [/\b(?:жгут|жгута|жгуте)\s+проводов\b/giu, 'DSH'],
];
function polish(text) {
    let out = text;
    for (const [pattern, replacement] of FIXUPS)
        out = out.replace(pattern, replacement);
    return out;
}

/** Seconds until the translation endpoint is tried again after a 429. */
let cooldownUntil = 0;
function cooledDown() {
    return Date.now() < cooldownUntil;
}

/** Wait without keeping the process alive. */
function wait(ms) {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
    });
}

/** How many descriptions the cache already answers for. */
export function cachedDescriptionCount() {
    ensureLoaded();
    return translations.size;
}

/**
 * The text a description object should be translated from: English when the
 * registry has it, Chinese/Japanese otherwise, and any surviving string last.
 */
export function descriptionSource(description) {
    if (typeof description === 'string')
        return description.trim();
    if (description === null || typeof description !== 'object' || Array.isArray(description))
        return '';
    for (const key of ['en', 'zh', 'ja']) {
        const value = description[key];
        if (typeof value === 'string' && value.trim() !== '')
            return value.trim();
    }
    for (const value of Object.values(description))
        if (typeof value === 'string' && value.trim() !== '')
            return value.trim();
    return '';
}

/**
 * The text an object still needs translated: empty when it already carries our
 * own Russian (a second pass over the same object must not re-translate it).
 */
function freshSource(object) {
    if (object !== null && typeof object === 'object' && !Array.isArray(object)
        && typeof object[TARGET_LANGUAGE] === 'string' && object[TARGET_LANGUAGE] === object.en)
        return '';
    return descriptionSource(object);
}

function planBatches(texts) {
    const batches = [];
    let current = [];
    let chars = 0;
    for (const text of texts) {
        if (current.length > 0 && (current.length >= BATCH_ITEMS || chars + text.length + SEPARATOR.length > BATCH_CHARS)) {
            batches.push(current);
            current = [];
            chars = 0;
        }
        current.push(text);
        chars += text.length + SEPARATOR.length;
    }
    if (current.length > 0)
        batches.push(current);
    return batches;
}

/** One translation request for one joined text (DSH translator first, Google as fallback). */
async function requestTranslation(ctx, text) {
    const translator = ctx?.get?.('translator');
    if (translator !== undefined && translator !== null && typeof translator.resolve === 'function' && typeof translator.translate === 'function') {
        try {
            const spec = translator.resolve({ text, targetLanguage: TARGET_LANGUAGE });
            const out = await translator.translate(spec);
            if (typeof out === 'string' && out.trim() !== '')
                return out;
        }
        catch {
            // The host's translator is optional and its routes depend on region and
            // settings; the anonymous endpoint below is the same engine it uses.
        }
    }
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${TARGET_LANGUAGE}&dt=t&q=${encodeURIComponent(text)}`;
    const response = await marketFetch(url, {
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
        headers: { accept: 'application/json' },
    });
    if (!response.ok) {
        // 429 is a rate limit and 400 is what the endpoint answers once it has
        // decided to refuse this client; both mean "stop asking for a while".
        if (response.status === 429 || response.status === 400) {
            const wasCooling = cooledDown();
            cooldownUntil = Math.max(cooldownUntil, Date.now() + (response.status === 429 ? 5 : 2) * 60_000);
            if (!wasCooling)
                logEvent('warn', 'translate', `the translation endpoint answered ${String(response.status)}; pausing requests for a few minutes`);
        }
        throw new Error(`HTTP ${response.status}`);
    }
    const body = await response.json();
    const pieces = Array.isArray(body?.[0])
        ? body[0].map((part) => (Array.isArray(part) && typeof part[0] === 'string' ? part[0] : '')).join('')
        : '';
    if (pieces.trim() === '')
        throw new Error('the translation endpoint returned no text');
    return pieces;
}

function splitTranslation(out, count) {
    const parts = out.split(/\s*\u241E\s*/);
    if (parts.length !== count)
        return null;
    const trimmed = parts.map((part) => part.trim());
    return trimmed.some((part) => part === '') ? null : trimmed;
}

/** Translate one or more texts in one request; null when the batch could not be split back. */
async function translateBatch(ctx, texts) {
    const out = await requestTranslation(ctx, texts.map(protect).join(SEPARATOR));
    if (texts.length === 1)
        return [out.trim()];
    return splitTranslation(out, texts.length);
}

async function translateIndividually(ctx, texts) {
    for (const text of texts) {
        if (cooledDown()) {
            failed.set(hashOf(text), Date.now() + FAILURE_TTL_MS);
            continue;
        }
        try {
            const parts = await translateBatch(ctx, [text]);
            const translated = parts?.[0];
            if (typeof translated === 'string' && translated !== '') {
                remember(text, translated);
                schedulePersist();
                continue;
            }
        }
        catch { /* recorded below */ }
        failed.set(hashOf(text), Date.now() + FAILURE_TTL_MS);
    }
}

async function translateBatches(ctx, batches) {
    let index = 0;
    const worker = async () => {
        while (index < batches.length) {
            if (cooledDown()) {
                index = batches.length;
                return;
            }
            const batch = batches[index];
            index += 1;
            try {
                const parts = await translateBatch(ctx, batch);
                if (parts === null) {
                    await translateIndividually(ctx, batch);
                    continue;
                }
                for (let i = 0; i < batch.length; i += 1) {
                    const translated = parts[i];
                    if (typeof translated === 'string' && translated !== '')
                        remember(batch[i], translated);
                    else
                        failed.set(hashOf(batch[i]), Date.now() + FAILURE_TTL_MS);
                }
                schedulePersist();
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                // A per-text retry tells a size/shape problem from a dead route; both
                // stay silent except in the log, because the card falls back to its
                // source text either way.
                logEvent('warn', 'translate', `description batch failed (${batch.length} texts): ${message}`);
                await translateIndividually(ctx, batch);
            }
            finally {
                for (const text of batch)
                    inFlight.delete(hashOf(text));
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL_BATCHES, batches.length) }, () => worker()));
}

/** Translate every text the cache does not hold yet. Never rejects. */
export async function ensureTranslations(ctx, texts) {
    try {
        ensureLoaded();
        const missing = [];
        for (const text of texts) {
            if (typeof text !== 'string' || text.trim() === '')
                continue;
            const key = hashOf(text);
            if (translations.has(key) || failed.has(key) && recentFailure(text) || inFlight.has(key) || outputs.has(text))
                continue;
            inFlight.add(key);
            missing.push(text);
        }
        if (missing.length === 0)
            return;
        const batches = planBatches(missing).slice(0, MAX_BATCHES_PER_CALL);
        // Anything past the cap is released so a later request can pick it up.
        for (const text of missing.slice(batches.reduce((sum, batch) => sum + batch.length, 0)))
            inFlight.delete(hashOf(text));
        await translateBatches(ctx, batches);
    }
    catch (error) {
        logEvent('warn', 'translate', `description translation skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
}

/** Await `promise`, but never longer than `budgetMs`; the work itself keeps going. */
async function withBudget(promise, budgetMs) {
    await Promise.race([promise, wait(budgetMs)]);
}

/**
 * Put Russian text into every catalog entry's description, translating what is
 * missing in the background. Returns how many entries were translated.
 */
export async function enrichCatalogEntries(ctx, entries, budgetMs = 2_500) {
    if (!Array.isArray(entries) || entries.length === 0)
        return 0;
    ensureLoaded();
    const sources = entries.map((entry) => freshSource(entry?.description));
    const work = ensureTranslations(ctx, sources);
    await withBudget(work, budgetMs);
    let applied = 0;
    for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        if (entry === null || typeof entry !== 'object')
            continue;
        const source = sources[i];
        if (source === '')
            continue;
        const raw = translations.get(hashOf(source));
        const translated = typeof raw === 'string' ? polish(raw) : raw;
        if (typeof translated !== 'string' || translated === '')
            continue;
        const description = entry.description;
        const next = description !== null && typeof description === 'object' && !Array.isArray(description)
            ? { ...description, en: translated, [TARGET_LANGUAGE]: translated }
            : { en: translated, [TARGET_LANGUAGE]: translated };
        if (description !== null && typeof description === 'object' && !Array.isArray(description)
            && description[TARGET_LANGUAGE] === translated && description.en === translated)
            continue;
        entry.description = next;
        applied += 1;
    }
    return applied;
}

/**
 * Same for the installed view, whose descriptions arrive as a plain
 * `{ packageName: text }` map read from each manifest.
 */
export async function enrichInstalledDescriptions(ctx, descriptions, budgetMs = 1_500) {
    if (descriptions === null || typeof descriptions !== 'object')
        return 0;
    const names = Object.keys(descriptions);
    if (names.length === 0)
        return 0;
    ensureLoaded();
    const sources = names.map((name) => descriptionSource(descriptions[name]));
    const work = ensureTranslations(ctx, sources);
    await withBudget(work, budgetMs);
    let applied = 0;
    for (let i = 0; i < names.length; i += 1) {
        const raw = translations.get(hashOf(sources[i]));
        const translated = typeof raw === 'string' ? polish(raw) : raw;
        if (typeof translated !== 'string' || translated === '')
            continue;
        if (descriptions[names[i]] === translated)
            continue;
        descriptions[names[i]] = translated;
        applied += 1;
    }
    return applied;
}

/**
 * Translate a list of `{ en, zh }` labels in place — the catalog's category
 * names and source labels have exactly the shape a description has.
 */
export async function enrichLabels(ctx, labels, budgetMs = 1_200) {
    const list = Array.isArray(labels)
        ? labels.filter((label) => label !== null && typeof label === 'object' && !Array.isArray(label))
        : [];
    if (list.length === 0)
        return 0;
    ensureLoaded();
    const sources = list.map((label) => freshSource(label));
    const work = ensureTranslations(ctx, sources);
    await withBudget(work, budgetMs);
    let applied = 0;
    for (let i = 0; i < list.length; i += 1) {
        const raw = translations.get(hashOf(sources[i]));
        const translated = typeof raw === 'string' ? polish(raw) : raw;
        if (typeof translated !== 'string' || translated === '')
            continue;
        const label = list[i];
        if (label.en === translated && label[TARGET_LANGUAGE] === translated)
            continue;
        label.en = translated;
        label[TARGET_LANGUAGE] = translated;
        applied += 1;
    }
    return applied;
}

/** The catalog's `{ id: { en, zh } }` category map. */
export async function enrichCatalogCategories(ctx, categories, budgetMs = 1_200) {
    if (categories === null || typeof categories !== 'object' || Array.isArray(categories))
        return 0;
    const labels = Object.values(categories).filter((label) => label !== null && typeof label === 'object' && !Array.isArray(label));
    return enrichLabels(ctx, labels, budgetMs);
}

/** What the cache holds right now, for logs and a future settings page. */
export function cacheStats() {
    ensureLoaded();
    return { translations: translations.size, target: TARGET_LANGUAGE, cooledDown: cooledDown() };
}

/**
 * Fetch the public catalog and translate what the cache does not hold yet.
 * Called a few seconds after boot on a fresh installation, so the first
 * catalog page a user opens is already Russian.
 */
export async function warmFromCatalog(ctx, options = {}) {
    ensureLoaded();
    if (cooledDown())
        return { skipped: 'cooldown' };
    if (translations.size >= (options.minCache ?? 2_000))
        return { skipped: 'already-warm' };
    const url = options.url ?? 'https://awesome-dsh-plugin.com/plugins.json';
    let body;
    try {
        const response = await marketFetch(url, {
            signal: AbortSignal.timeout(options.timeoutMs ?? 180_000),
            headers: { accept: 'application/json' },
        });
        if (!response.ok)
            throw new Error(`HTTP ${response.status}`);
        body = await response.json();
    }
    catch (error) {
        logEvent('warn', 'translate', `prewarm skipped, the catalog could not be read: ${error instanceof Error ? error.message : String(error)}`);
        return { skipped: 'catalog-unreachable' };
    }
    const texts = [];
    for (const plugin of Array.isArray(body?.plugins) ? body.plugins : []) {
        const text = descriptionSource(plugin?.description);
        if (text !== '')
            texts.push(text);
    }
    for (const category of Object.values(body?.categories ?? {})) {
        const text = descriptionSource(category);
        if (text !== '')
            texts.push(text);
    }
    const result = await warmDescriptions(ctx, texts, options);
    logEvent('info', 'translate', `prewarm: ${String(result.translated)} texts translated, ${String(result.remaining)} left`);
    return result;
}

/**
 * Translate a backlog in the background: used at startup so a fresh install
 * does not serve its first catalog page in English. Bounded on purpose — the
 * endpoint rate-limits, and a half-warmed cache is not a failure.
 */
export async function warmDescriptions(ctx, texts, options = {}) {
    ensureLoaded();
    const limit = Math.max(0, Math.min(options.maxTexts ?? 4_000, Array.isArray(texts) ? texts.length : 0));
    const queue = [];
    const seen = new Set();
    for (const text of Array.isArray(texts) ? texts : []) {
        if (queue.length >= limit)
            break;
        if (typeof text !== 'string' || text.trim() === '')
            continue;
        const key = hashOf(text);
        if (seen.has(key) || translations.has(key) || recentFailure(text))
            continue;
        seen.add(key);
        queue.push(text);
    }
    if (queue.length === 0)
        return { translated: 0, remaining: 0 };
    const batches = planBatches(queue).slice(0, options.maxBatches ?? 400);
    const before = translations.size;
    await translateBatches(ctx, batches);
    flushDescriptionCache();
    const translated = translations.size - before;
    return { translated, remaining: Math.max(0, queue.length - translated) };
}
