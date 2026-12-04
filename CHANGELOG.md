# Changelog

## 2.0.0

The first release after the plugin entered the public catalog
([awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) #20486).
Everything is still host-side: dsh-market's browser bundle is not edited.

- **Category names** are translated next to descriptions, from the same `{ en, zh }` shape (`UI Enhancements` → `Улучшения интерфейса`).
- **Installed plugins** get Russian descriptions too, not only the catalog.
- **Repairs on read** for the renderings machine translation gets wrong (`ремень безопасности`, `жгут проводов` → `DSH`), so the fix also applies to texts cached before it.
- **Cold-cache prewarm**: below 2 000 cached texts the plugin fetches the public catalog eight seconds after boot and translates it in the background. `warm: false` disables it.
- **Upgrade path**: a profile patched by 0.2.0 is rewritten to the current wiring instead of being refused; every shipped edit set can be undone from the file.
- **In-place market reload** through DSH's HMR service, so a market update costs a page refresh, not a host restart.
- **Rate-limit manners**: `429` pauses requests for five minutes, `400` for two, and the pause is logged once instead of per batch.
- **Diagnostics**: `<profile>/.dsh-market-ru/log.ndjson` records every decision, and `GET /dsh-market-ru/status` answers with the plugin version, the market version and the cache size.

## 0.3.0 – 0.3.4

Iterations on the same features: the category wiring, the prewarm loop, the upgrade path, the self-owned log, and the reload that survives its own reconfiguration.

## 0.2.0

- In-place reload of the market after the wiring is written (DSH 0.2.1+).
- The bundler-friendly package layout, `cordis.patch.yml`, and the release tarball.

## 0.1.0

- Russian descriptions in the catalog and the installed list, translated through DSH's translator and cached on disk.
