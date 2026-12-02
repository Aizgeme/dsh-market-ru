/**
 * Warm the Russian description cache for the whole public catalog.
 *
 * The market itself translates descriptions lazily (lib/desc-i18n.js), which
 * is fine for new plugins but leaves the first visit to a fresh install with
 * English cards. This script does the one-time bulk pass: it reads
 * https://awesome-dsh-plugin.com/plugins.json, translates every description
 * through Google's anonymous endpoint (the same route DSH's own translator
 * uses) with the same batching/separator contract, and writes the cache file
 * the plugin reads at startup.
 *
 * Usage (Node 18+; DSH bundles one):
 *   node warm-descriptions.mjs                 # full catalog, cache in ~/.dsh/dsh-market
 *   node warm-descriptions.mjs --limit 200     # try a slice first
 *   node warm-descriptions.mjs --concurrency 4 --refresh
 *
 * The cache format is the plugin's: version 1, target "ru", and
 * `translations: { <sha1(text) first 20 hex>: "<russian>" }`.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const TARGET = 'ru';
const VERSION = 1;
const SEPARATOR = '\n\u241E\n';
const BATCH_CHARS = 3500;
const BATCH_ITEMS = 24;
const RETRIES = 4;

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback;
};
const has = (name) => argv.includes(`--${name}`);

const CONCURRENCY = Math.max(1, Number(flag('concurrency', 4)) || 4);
const LIMIT = Number(flag('limit', 0)) || 0;
const refresh = has('refresh');

const home = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== '' ? resolve(process.env.DSH_HOME) : join(homedir(), '.dsh');
const cachePath = join(home, 'dsh-market', 'desc-i18n.ru.json');
const registryPath = join(process.cwd(), 'registry-snapshot.json');

const hashOf = (text) => createHash('sha1').update(text).digest('hex').slice(0, 20);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Same product-name protection the plugin applies, so both share one cache key per text. */
const protect = (text) => text.replace(/(?<![\w/-])(?:deepseek[\s-]+)?harness\b/gi, 'DSH');

function sourceOf(description) {
    if (typeof description === 'string') return description.trim();
    if (description === null || typeof description !== 'object' || Array.isArray(description)) return '';
    for (const key of ['en', 'zh', 'ja']) {
        const value = description[key];
        if (typeof value === 'string' && value.trim() !== '') return value.trim();
    }
    for (const value of Object.values(description)) if (typeof value === 'string' && value.trim() !== '') return value.trim();
    return '';
}

function loadCache() {
    if (!existsSync(cachePath)) return new Map();
    try {
        const parsed = JSON.parse(readFileSync(cachePath, 'utf8'));
        if (parsed?.version !== VERSION || parsed?.target !== TARGET) return new Map();
        return new Map(Object.entries(parsed.translations ?? {}));
    } catch {
        return new Map();
    }
}

function saveCache(translations) {
    mkdirSync(dirname(cachePath), { recursive: true });
    const temporary = `${cachePath}.tmp`;
    writeFileSync(temporary, JSON.stringify({
        version: VERSION,
        target: TARGET,
        updatedAt: new Date().toISOString(),
        translations: Object.fromEntries(translations),
    }), 'utf8');
    renameSync(temporary, cachePath);
}

async function readRegistry() {
    if (!refresh && existsSync(registryPath)) return JSON.parse(readFileSync(registryPath, 'utf8'));
    process.stdout.write('fetching the public catalog…\n');
    const response = await fetch('https://awesome-dsh-plugin.com/plugins.json', { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`catalog HTTP ${response.status}`);
    const body = await response.json();
    writeFileSync(registryPath, JSON.stringify(body), 'utf8');
    return body;
}

async function requestTranslation(text) {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${TARGET}&dt=t&q=${encodeURIComponent(text)}`;
    for (let attempt = 0; ; attempt += 1) {
        try {
            const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(25_000) });
            if (response.status === 429 || response.status >= 500) throw new Error(`HTTP ${response.status}`);
            if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { fatal: true });
            const body = await response.json();
            const text = Array.isArray(body?.[0])
                ? body[0].map((part) => (Array.isArray(part) && typeof part[0] === 'string' ? part[0] : '')).join('')
                : '';
            if (text.trim() === '') throw new Error('empty translation');
            return text;
        } catch (error) {
            if (error?.fatal || attempt >= RETRIES) throw error;
            await sleep(600 * (attempt + 1) ** 2);
        }
    }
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
    if (current.length > 0) batches.push(current);
    return batches;
}

async function translateBatch(texts) {
    const joined = texts.map(protect).join(SEPARATOR);
    try {
        const out = await requestTranslation(joined);
        if (texts.length === 1) {
            const one = out.trim();
            return one === '' ? null : [one];
        }
        const parts = out.split(/\s*\u241E\s*/);
        if (parts.length !== texts.length) return null;
        const trimmed = parts.map((part) => part.trim());
        return trimmed.some((part) => part === '') ? null : trimmed;
    } catch {
        return null;
    }
}

async function translateOne(text) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            const out = await requestTranslation(protect(text));
            if (out.trim() !== '') return out.trim();
        } catch { /* retry */ }
        await sleep(800 * (attempt + 1));
    }
    return null;
}

async function main() {
    const registry = await readRegistry();
    const plugins = Array.isArray(registry?.plugins) ? registry.plugins : [];
    const sources = [...new Set(plugins.map((plugin) => sourceOf(plugin?.description)).filter((text) => text !== ''))];
    process.stdout.write(`catalog: ${plugins.length} plugins, ${sources.length} distinct descriptions\n`);

    const translations = loadCache();
    // Re-do cached texts whose source matches a regex — used after improving the
    // protect() step, where the key (the original text) stays but the value must.
    const invalidate = flag('invalidate', null);
    if (invalidate !== null) {
        const pattern = new RegExp(invalidate, 'i');
        let removed = 0;
        for (const text of sources) if (pattern.test(text) && translations.delete(hashOf(text))) removed += 1;
        process.stdout.write(`invalidated ${removed} cached translations matching ${invalidate}\n`);
    }
    const missing = sources.filter((text) => !translations.has(hashOf(text)));
    process.stdout.write(`cache: ${translations.size} translated, ${missing.length} to go\n`);
    const queue = LIMIT > 0 ? missing.slice(0, LIMIT) : missing;
    const batches = planBatches(queue);

    let done = 0;
    let failed = 0;
    const started = Date.now();
    let cursor = 0;
    const total = batches.length;

    const worker = async () => {
        while (cursor < batches.length) {
            const batch = batches[cursor];
            cursor += 1;
            const parts = await translateBatch(batch);
            if (parts === null) {
                for (const text of batch) {
                    const one = await translateOne(text);
                    if (one === null) failed += 1;
                    else translations.set(hashOf(text), one);
                }
            }
            else {
                for (let i = 0; i < batch.length; i += 1) translations.set(hashOf(batch[i]), parts[i]);
            }
            done += 1;
            if (done % 10 === 0 || done === total) {
                const seconds = (Date.now() - started) / 1000;
                process.stdout.write(`  ${done}/${total} batches · ${translations.size} texts · ${failed} failed · ${seconds.toFixed(0)}s\n`);
                saveCache(translations);
            }
        }
    };

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, batches.length) }, () => worker()));
    saveCache(translations);
    process.stdout.write(`written ${cachePath} (${translations.size} translations, ${failed} failed)\n`);
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
