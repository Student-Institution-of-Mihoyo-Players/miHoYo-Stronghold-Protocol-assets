# MiHoYo Stronghold Protocol Assets

Asset source repository and deterministic V5 single-ZIP bundle builder for **MiHoYo Stronghold Protocol** first-party plugins.

## Directory Layout

- `assets/<plugin-id>/` — Locked runtime media (`assets/`, `fx/`, `voice/`) packaged into the release bundle.
- `archive/<plugin-id>/` — Unlocked archive media kept in Git for reference/backup only; **never** packaged into `dist/`.
- `manifests/` — Master asset index (`manifests/manifest.json`) and per-plugin file/hash manifests (`manifests/plugins/<id>.json`).
- `config/` — Game version compatibility (`config/game.json`) and size thresholds (`config/limits.json`).
- `scripts/` — Self-contained pure-ESM tooling (requires Node.js >= 22, zero external npm runtime dependencies).
- `dist/` — Git-ignored build output containing only `dist/miHoYo-Stronghold-Protocol-assets.zip`.
- `docs/` — [Bundle Format](docs/BUNDLE-FORMAT.md) and [Migration & Release Guide](docs/MIGRATION-AND-RELEASE.md).

## Quickstart

```bash
# Verify manifest, disk parity, and size limits
npm run check

# Build dist/miHoYo-Stronghold-Protocol-assets.zip incrementally
npm run build

# Verify including the built bundle in dist/
npm run check -- --require-dist

# Print inventory and size report
npm run report

# Run full test suite
npm test
```

To install the built bundle into a local `miHoYo-Stronghold-Protocol` game checkout:

```bash
npm run setup -- --no-assets --no-local --no-scenes --plugin-assets ../miHoYo-Stronghold-Protocol-assets/dist/miHoYo-Stronghold-Protocol-assets.zip
```

## Legal & Non-Commercial Notice

Tooling (`scripts/`, `test/`, `config/`, `docs/`) is licensed under `GPL-3.0-or-later` ([LICENSE](LICENSE)). All game artwork, models, audio, and character media remain the property of their respective rights holders and are strictly for personal, non-commercial use only; see [NOTICE.md](NOTICE.md).

## How the two repositories fit together

```mermaid
flowchart LR
  subgraph Sources["Assets repository · Git"]
    A["assets/ · runtime media"]
    B["archive/ · spare media"]
    M["manifests/ · hashes and versions"]
    A --> C["npm run build"]
    M --> C
    B --> D["Inventory and size checks"]
  end
  C --> Z["One ZIP · manifest.json + plugin ZIPs"]
  subgraph Game["Game repository"]
    Z --> S["setup --plugin-assets"]
    L["Plugin locks"] --> S
    S --> P["plugins/ · verified runtime files"]
    Z --> U["assets:pull --local"]
    M --> U
    U --> L
    U --> T["assets.lock.json"]
  end
```

The first migration includes 708 runtime files across 28 plugins and 630 spare files. The game can
run independently after installation. Only maintainers syncing a new version need the source manifests.
