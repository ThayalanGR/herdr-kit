# macOS validation

Run these checks from the Kit checkout on macOS. Use Python 3.9 or later, the Herdr CLI on PATH and a stock Herdr configuration initialized by a first launch.

```sh
bash tests/check.sh
bash tests/smoke-macos.sh
bash tests/relight-macos.sh
git diff --check
```

For a versioned release candidate, also run `bash tests/upgrade-macos.sh` after committing the version change.

The [upgrade smoke test](../tests/README.md) uses the local v0.2.1 tag and the candidate commit at HEAD. Commit the candidate on a feature branch first. It uses a temporary signing key and local mirror.

Pass a stock config directory as the first argument if it lives outside `~/.config/herdr-app` and `HERDR_APP_HOME`. The smoke script copies the stock main layout and three sheet-tabs assets into a temporary home. It uses the real Herdr mod loader without opening a window. Usage commands are stubbed so both meters load without account access. Scheduled jobs are disabled. The temporary home is removed on exit.

Expect `macOS smoke test passed.` The check covers plan, install, idempotent reinstall, the Kit Settings manifest, panel apply, rollback and uninstall. It verifies that uninstall removes managed files and preserves the stock assets, unrelated preferences and a synthetic note.

`relight-macos.sh` needs hc and jq. It stops the terminal holder of a disposable Core in a temporary home, then reopens stand-in agents in the restored tabs. No provider is contacted and your own Core is untouched. A real Mac restart remains a manual check.

## Desktop and resource checks

Run `python3 tests/profile-macos.py --seconds 300` with one Herdr window open. Repeat under the same workload with the stock layout and Herdr Kit. Compare desktop CPU as a percentage of one core and sampled resident memory. The numbers include the whole desktop and exclude helper processes. Run longer unplugged sessions for battery comparisons. A flat charge reading on AC tells you nothing about energy use.

Use a disposable note. Test Return, list indentation, keyboard focus, VoiceOver and a folder move followed by reopening. At narrow and wide widths, check both provider cards and Keep Awake at normal and increased zoom. Leave sleep settings unchanged. The portable tests use simulated controls and the real Notes storage helper.

## Second Mac

1. Use the same Kit revision and record the macOS version, architecture, Python version and `herdr-app --version`. Prefer a fresh test account with stock Herdr settings.
2. Run the checks above. Record their exit status and the first failing step if either fails.
3. For a separate desktop check in the test account, run `./install.command` and select **Herdr Kit** in the layout switcher. Open Kit Settings from the command palette. Turn Notes off. Check that the switch moves at once, the footer shows progress and then confirms, and the layout and shortcuts update. Under Updates choose **Restore** and verify Notes and its shortcuts return. Reach every control with Tab and close the panel with Escape. Switch back to the stock layout and run `herdr-kit uninstall`.

Record desktop results separately. The scripted smoke check covers the initial mod load and local lifecycle. Signed update and launchd coverage are separate release checks.
