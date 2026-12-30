# V5 Asset Bundle Format

The V5 asset delivery artifact is a single deterministic ZIP archive named `miHoYo-Stronghold-Protocol-assets.zip`.

## 1. Two-Layer Structure

The outer bundle ZIP MUST contain strictly top-level entries (no nested directories, no loose files):

1. `manifest.json` — Outer bundle metadata (`format: "stronghold-plugin-assets"`, `schemaVersion: 1`).
2. `<id>-<version>-assets.zip` — One standard deterministic plugin asset ZIP per plugin listed in `manifest.json`, stored with ZIP method `0` (`STORE`) to avoid double compression.

All inner plugin ZIPs contain only relative paths under `assets/`, `fx/`, or `voice/`. Media from `archive/<id>/` is never included.

## 2. Deterministic ZIP Binary Contract

Both outer and inner ZIP archives follow the deterministic ZIP specification shared with `miHoYo-Stronghold-Protocol`:

- Entries sorted lexicographically by POSIX path (`a.name < b.name ? -1 : a.name > b.name ? 1 : 0`).
- Fixed DOS timestamp `1980-01-01 00:00` (`DOS_TIME = 0`, `DOS_DATE = 0x0021`).
- UTF-8 filename flag (`0x0800`), version needed `20`, Unix plain file mode `0o100644`.
- Pre-compressed extensions (`.png`, `.jpg`, `.jpeg`, `.webp`, `.mp3`, `.ogg`, `.woff2`, `.zip`) use `STORE` (`0`); other non-empty files use raw `DEFLATE` level 9 when smaller than raw bytes.
- No ZIP64, no encryption, no data descriptors, no extra fields.
- Outer `manifest.json` omits `generatedAt` unless `SOURCE_DATE_EPOCH` or an explicit `generatedAt` value is supplied.

## 3. Outer `manifest.json` Schema

```json
{
  "format": "stronghold-plugin-assets",
  "schemaVersion": 1,
  "gameRepo": "Student-Institution-of-Mihoyo-Players/miHoYo-Stronghold-Protocol",
  "compatibleGameVersions": ">=0.4.0 <0.5.0",
  "minGameVersion": "0.4.0",
  "pluginCount": 28,
  "plugins": [
    {
      "id": "currency-protocol",
      "version": "0.1.21",
      "name": "Currency Protocol",
      "package": "currency-protocol-0.1.21-assets.zip",
      "bytes": 9671234,
      "sha256": "<64-hex>",
      "formalFiles": 34,
      "formalBytes": 9666240
    }
  ]
}
```

## 4. Size Thresholds (`config/limits.json`)

| Scope | Warning | Hard Limit |
| --- | ---: | ---: |
| Single formal file | 4 MiB | 5 MiB |
| Single inner plugin ZIP | 28 MiB | 32 MiB |
| Outer bundle ZIP (`dist/`) | 180 MiB | 200 MiB |
| Installed formal total | 270 MiB | 300 MiB |
| Single archive file | 10 MiB | 20 MiB |
| Archive total | 400 MiB | 500 MiB |
| Outer `manifest.json` | — | 1 MiB |
| Max plugins / inner entries | — | 512 / 5,000 |
