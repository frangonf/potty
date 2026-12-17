# Platform test freeze · 14–20 December 2026

**Decision on 12 December** — freeze feature work for review. Keep PRs open.
This is a private test candidate. Release, redistribution and real data remain
out of scope. Use the same binaries throughout a test case and record the
full commit from `git rev-parse HEAD` in each checkout. The hashes below
identify implementation commits before the review notes.

| Checkout                                                                | Implementation | Scope                                                                                                                                                                                                   |
| ----------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Potty](https://github.com/frangonf/potty/tree/review/platform-freeze)  | `9a87dd2`      | Combines NetBird [#58](https://github.com/frangonf/potty/pull/58) and job results [#48](https://github.com/frangonf/potty/pull/48). Neither parent covers both.                                         |
| [Shitty](https://github.com/frangonf/shitty/tree/review/mobile-freeze)  | `e1c504c`      | Classic SSH, optional ShittyUI, main dependency patches. See [mobile review](https://github.com/frangonf/shitty/blob/review/mobile-freeze/docs/review.md).                                              |
| [bsnotes](https://github.com/frangonf/bspkm/tree/review/desktop-freeze) | `1d3a92d`      | Independent desktop Markdown scaffold. See [storage and editor review](https://github.com/frangonf/bspkm/blob/review/desktop-freeze/specs/review.md). Terminal integration and sync remain future work. |

Keep the three primary checkouts as siblings. No live credentials are
needed for the automated path. Rebuild the SDK after changing commits.
Use a new disposable project and foreground manager. A previous manager or
archive can speak an older feature set even when it reports wire version 6.

## Review the original changes

- **Potty #3–14** cover the original plugin, engine and lifecycle. These PRs
  predate the workflow. No checks reported there means no CI evidence.
- **#15–25** add CI and the standalone platform. **#26–29** add the session
  SDK, guest, workspace and handoff. **#30–40** cover model transport,
  network policy and guest connectivity.
- **#41–44** introduce the browser NetBird peer. From #44, review
  **#45 → #46 → #48** for [job results](specs/job-transcripts.md) and
  **#47 → #49–58** for [NetBird](netbird-architecture.md). Review each
  against its immediate parent. The combined branch brings in the existing
  result commits once. Avoid replaying them again when landing the stack.
- The [old plugin archive](1.0-acceptance.md) and previously built platform
  packages are historical evidence. Do not install them as this build.

## Test order

Read [testing safety](testing-safety.md) first. Use synthetic data. A clean
shell still has the account's filesystem permissions. No personal vault,
editor configuration, account shell startup files or production credentials.

1. **Headless baseline.** Run `devenv test`, `devenv tasks run potty:check`
   and `devenv tasks run potty:bench`. In `devenv shell` run `pnpm check`.
   Confirm a fresh synthetic report and no failed checks. CI covers this
   baseline. It cannot establish physical or live network acceptance.
2. **Sessions.** Run `pnpm bench:workspace` with `CHROME` pointing to a
   compatible Chromium executable. Follow the [foreground handoff](platform.md#try-a-handoff)
   in a disposable project. Preserve the shell PID after detach. Reject
   observer input and require explicit promotion. Reloading a browser-only
   guest discards its filesystem.
3. **Results.** Run `pnpm build:sdk`. In the sibling Shitty checkout run
   `mise run test:project` with `CHROME` set. Verify failure output, exact
   line reopening and control release. Ordinary tasks must not retain
   transcripts. A gateway with `--allow-tasks` permits execution. Keep
   gateway links private and do not expose this gateway to the LAN.
4. **Browser networking.** Run `pnpm bench:netbird-packages` for the
   synthetic consumer. Separately follow the [private preview](netbird.md)
   with a disposable peer. Check map sync, allowed and denied destinations,
   HTTPS through the selected exit and loss of that route. Confirm public
   traffic stops when the exit is unavailable. Record peer status separately
   from the guest Ethernet address. Never include a setup key in evidence.
5. **Desktop and plugin.** Schedule physical keyboard, IME, resize, paste
   and accessibility checks from the [platform matrix](platform.md#acceptance).
   Use only the approved synthetic fixture with explicit native UI opt-in.
   Defer restart, crash and persistent lifecycle cases to an approved isolated
   machine. Record blocked cases. No automated check here opens Obsidian.
6. **Cross-project review.** Test classic mobile SSH separately from
   ShittyUI. Follow the sibling plans above for Android and for external
   writes to disposable Markdown files. Keep package license review,
   clean-machine install and recovery open until direct evidence exists.

## Test record

See the [17 December platform freeze results](../reports/acceptance/2026-12-17-platform-freeze.md).
For each new acceptance round, add a dated summary under `reports/acceptance/`
using `YYYY-MM-DD-<scope>.md`. Keep earlier reports intact and raw evidence
local in the ignored `.potty-dev/` directory.

Use one row per scenario. Include OS, architecture, browser or device,
commit, reproduction steps and expected versus actual behavior. Use pass,
fail, blocked or untested. Omit personal details, IP addresses, private paths,
credentials and raw session data.

| Commit | Environment | Scenario | Expected and observed | Result   | Issue or retest |
| ------ | ----------- | -------- | --------------------- | -------- | --------------- |
|        |             |          |                       | Untested |                 |

Stop affected tests on data loss, unintended terminal input, private output
disclosure or a network policy violation. Put fixes in small follow-up PRs,
record the replacement commit and repeat affected checks. Defer feature
work until after review. Recheck CI and branch ancestry after any change
to a stacked base. Passing CI alone cannot close a manual gate.
