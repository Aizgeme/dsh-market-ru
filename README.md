# dsh-market-ru

Russian descriptions for every plugin card in [dsh-market](https://github.com/dsh-market/dsh-market) (the DSH plugin market).

The market draws a plugin's text as `description[lang] || description.en`, where its own `lang` is `"zh"` for a Chinese interface and `"en"` otherwise. This plugin puts the Russian text into the served catalog — `description.en` and `description.ru` — so cards, the detail page, the installed list and description search all read in Russian, without touching the market's browser bundle.

## Requirements

- **dsh-market** installed in the same profile (any 1.8x release; the wiring is verified against 1.85.1).
- A host restart after the first install, and after any **dsh-market** update (an update replaces the file this plugin wires, and it re-applies the wiring on the next boot automatically).

> After a dsh-market update the plugin mounts late in that first boot — the market may already be loaded unpatched — so the descriptions can stay English until the next restart. Neither file is left half-written; it is a one-boot lag, not a broken state.

## Install

```sh
dsh plugin --profile web add github:Aizgeme/dsh-market-ru
# or, published to npm:
dsh plugin --profile web add dsh-market-ru
```

Restart the host. The market's cards now come back in Russian.

## What it writes, and why

The plugin is a small, transparent overlay — it edits two files inside the installed `dshmarket` package and nothing else:

| File | Change |
| --- | --- |
| `lib/desc-i18n.js` | added: the translation module (cache, batching, translator call) |
| `lib/routes.js` | four insertions: an import, and one enrichment call in `GET /dsh-market/registry` (paged and unpaged) and one in `GET /dsh-market/installed` |

On every boot it checks whether those insertions are still there and puts them back if a market update removed them. When the anchors have moved (a release that rewrote those lines), it writes **nothing** and says so in the log:

```
[dsh-market-ru] dsh-market 1.86.0 has an unknown shape — no anchor for: paged catalog. Nothing was written.
```

That is the intended failure: a patched market that still works beats a half-patched one.

## How translation works

- **Cache first.** Translations live in `<DSH_HOME>/dsh-market/desc-i18n.ru.json`, keyed by a hash of the source text. One description costs one request for the life of the installation.
- **DSH's own translator** (`ctx.translator`, anonymous Google/Bing routes — no API key, no model tokens) translates what the cache does not hold; a direct request to Google's public translate endpoint is the fallback when that service is unavailable.
- **Lazily, per page.** The first visit to a catalog page translates up to 256 descriptions inside a 4.5 s budget and serves whatever finished; the rest lands in the cache for the next request. A page after the first visit is a pure cache hit.
- **Product name kept out of it.** `DeepSeek Harness` and a bare `harness` become `DSH` before translating, otherwise the engine returns "safety harness".

To skip the lazy first visit, pre-translate the whole catalog once:

```sh
node scripts/warm-descriptions.mjs            # ~14 000 descriptions, ~4 minutes
node scripts/warm-descriptions.mjs --limit 200 # try a slice first
```

## Limitations

- Machine translation: meaning survives, style does not.
- Search matches the Russian text, so English keyword searches over descriptions may miss (name, owner and category search are unaffected).
- The market's "terminal-only plugin" heuristic reads the description; it falls back to the plugin name, which is checked first.
- A Chinese market interface keeps its Chinese descriptions (`zh` is left untouched).
- The anonymous Google endpoint rate-limits bulk traffic; after a full prewarm it may answer `429` for a while. Cached cards are unaffected, and a new plugin is translated on a later visit.

## Uninstall

```sh
dsh plugin --profile web remove dsh-market-ru
```

Then reinstall dsh-market (or restore its `lib/routes.js` from the release tarball) so the wiring goes away, and restart the host. The cache file may be kept or deleted.

## License

MIT.

---

## По-русски

Плагин добавляет русские описания в маркет плагинов DSH. Он не трогает браузерный бандл маркета: правятся два файла внутри установленного `dshmarket` (`lib/routes.js` — четыре вставки, и новый `lib/desc-i18n.js`), поэтому описания приходят уже переведёнными в каталоге, в списке установленных и в поиске.

- Кэш переводов: `<DSH_HOME>/dsh-market/desc-i18n.ru.json`; переводятся только новые тексты.
- Перевод идёт через штатный `translator` DSH (анонимные маршруты Google/Bing), без ключей и без расхода токенов модели.
- После установки и после каждого обновления `dshmarket` нужен перезапуск хоста — сам плагин восстанавливает правку при старте.
- Если новая версия маркета переписала нужные строки, плагин ничего не меняет и пишет предупреждение в лог.
