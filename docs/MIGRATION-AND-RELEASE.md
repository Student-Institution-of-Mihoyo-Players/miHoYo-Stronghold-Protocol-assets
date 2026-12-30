# Migration, Build & Release Guide

## 1. Initial Migration from Game Repo

```bash
npm run migrate -- --from ../miHoYo-Stronghold-Protocol
```

- Discovers all locked-media plugins dynamically from `<game-repo>/plugins/`.
- Precedence for authoritative locks: `tools/assets/<id>-release.json` (plus `tools/assets/march7-release.json` for `hsr-march-test`) before `plugins/<id>/plugin.lock.json`.
- Copies locked `assets/`, `fx/`, `voice/` files to `assets/<id>/` and unlocked `assets/`, `fx/`, `voice/` files to `archive/<id>/`.
- Writes `manifests/plugins/<id>.json` and `manifests/manifest.json`, preserving initial plugin versions and verifying 100% SHA-256 parity.

## 2. Incremental Builds

```bash
npm run build                        # Incremental build, auto patch +1 bump on formal changes
npm run build -- <plugin-id>         # Validate/bump a single plugin, still output complete bundle
npm run build -- --bump=minor        # Override bump mode (patch|minor|major|none)
npm run build -- --dry-run           # Preview diffs, bumps, and size warnings without writing
```

- Unchanged inner plugin ZIPs are reused byte-for-byte from the existing `dist/miHoYo-Stronghold-Protocol-assets.zip`.
- Archive-only changes update `manifests/` without bumping `version` or rewriting the formal outer bundle when formal assets and `config/game.json` are unchanged.
- Re-running `npm run build` with no changes exits `0` with zero disk writes.

## 3. Checks & Reporting

```bash
npm run check                        # Verify configs, manifests, disk parity, and size limits
npm run check -- --require-dist      # Also verify dist/miHoYo-Stronghold-Protocol-assets.zip
npm run report                       # Print structured inventory and size summary
```

## 4. Releases

```bash
npm run release -- v0.4.0-assets.1 --dry-run
npm run release -- v0.4.0-assets.1
```

`release.mjs` validates a clean working tree and SemVer tag (rejecting floating `latest`), runs `npm test`, `npm run check`, `npm run build`, and `npm run check -- --require-dist`, computes changed plugins against the previous release tag, creates a draft GitHub Release, uploads only `dist/miHoYo-Stronghold-Protocol-assets.zip`, verifies the uploaded asset, and publishes the release.
