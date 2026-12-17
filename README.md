# dsh-upgrade-steward

> A read-only upgrade co-pilot for DSH workbenches: **show the risk first, ask before anything moves.**

## Why

DSH re-checks every plugin's `peerDependencies` on upgrade and **silently disables** the ones that no longer fit
(in the 0.2.x line the row is dropped entirely — plugins just seem to vanish from the UI). Community upgrade cards
are incomplete and may not match your exact versions. So the missing piece is not a button; it is **a table that states
the risk and its evidence**.

## What it does (v1.0.0)

**Preflight (read-only)**

- Read-only collection of the host kernel version (including reading inside `app.asar`), shell version, and every
  third-party plugin in the active profile.
- Verdicts identical to the kernel's `evaluatePluginCompatibility()`: only `@deepseek-ai/dsh` / `@deepseek-ai/dsh-*`
  peers count, `workspace:*` is folded, `includePrerelease: true`.
- Four states: `ok` / `upgrade` / `blocked` / `uncovered` — "no card" is never reported as "ok".
- Target-version picker: current / latest stable / latest prerelease / all versions (GitHub Releases + npm).
- Pre-upgrade snapshots (last 10 kept).

**Plugin upgrade & rollback (write path)**

- One-click upgrade of a single plugin, or **batch upgrade** of everything upgradable: sequentially through the *same*
  executor (per-item journal, per-item lock, one failure never blocks the rest, capped at 20 items).
- Upgrades go through the plugin market's own channel; **rollback** installs the previous version back through the
  host's own package manager (the exact command the market uses internally).
- Only the "mature" version the market allows is offered: when a release is still in the market's release waiting
  period the row says so (with the ETA), and the upgrade request carries the market's `eligibleVersion` — without it
  the market answers 409 `staleTarget`.
- Every write is journaled *before* it runs; the panel shows per-item status and a rollback button only when the
  previous version is actually known.

**Workbench (DSH desktop) upgrade**

- Only official feed versions are offered as installable (`download.deepseek.com/dsh-desk/feeds/win-x64/stable.yml`):
  download → sha512 + size verified → launch the official installer. Tag lists on GitHub Releases are *not* treated as
  installable versions — they carry no assets.
- No workbench-level rollback is offered: the official installer only installs forward.

## Install

```powershell
# via the plugin market (recommended; quit DSH completely, then start it again)
# or from the profile by package name (npm):
cd ~/.dsh
dsh plugin --profile desktop add dsh-upgrade-steward
# or pinned to a tag:
dsh plugin --profile desktop add "github:lpf20200901/dsh-upgrade-steward#v1.0.0"
```

> `cordis.patch.yml` already contains an `- insert:` row; the host merges it on market/CLI install and it travels with
> the directory on a manual copy. **A full quit + restart is required** — routes and the sidebar entry register at boot.

## Roadmap

- **v1.0.0** preflight + plugin upgrade/rollback + batch + workbench installer channel (current)
- **v1.1.0** workbench installer archive (rollback material) + community-edition workbench upgrade
- **v1.2.0** upgrade policies (e.g. "prereleases only on explicit confirm") and scheduled checks

## Behaviour boundaries

- "ok" only means *this plugin will not be disabled by the kernel on the target version* — it does not promise the
  plugin behaves correctly on the new kernel.
- "uncovered" means *no upstream card covers this segment*, not that something is broken.
- The upstream corridor currently ends at `0.2.0-rc.1`; small prerelease jumps (e.g. rc.1 → rc.5) simply have no cards.

## Tests

```powershell
node test/core-tests.mjs       # 29 assertions: semantics / segments / corridor / snapshots / executor
node test/workbench-tests.mjs  # 10 assertions: feed parsing / version compare / checksum / download refusal
node test/live-smoke.mjs       # read-only smoke against the local profile
```

## Credits

- Verdict semantics mirror DSH's `@deepseek-ai/dsh-app-boot` `evaluatePluginCompatibility()` — that is an interface
  contract, not borrowed code.
- Version-card approach comes from [oh-my-dsh/dsh-plugin-upgrade-skill](https://github.com/oh-my-dsh/dsh-plugin-upgrade-skill)
  (MIT). This plugin **contains and calls none of its files**: it only reads a local derived snapshot
  (`tools/data/dsh-upgrade-skill/cards.json`, facts only, no upstream text). Upstream publishes cross-version rules;
  this plugin does the local admission check.
- Panel shape follows the author's own `dsh-product-insight` ("main-column page + sidebar icon") pattern.
- Project names above are source references only; there is no affiliation or endorsement.

## License

MIT
