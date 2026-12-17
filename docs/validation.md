# macOS validation

Run these checks from the Kit checkout on macOS. Use Python 3.9 or later, the Herdr CLI on PATH and a stock Herdr configuration initialized by a first launch.

```sh
bash tests/check.sh
bash tests/smoke-macos.sh
bash tests/upgrade-macos.sh
git diff --check
```

The [upgrade smoke test](../tests/README.md) uses the local v0.2.0 tag and the candidate commit at HEAD. Commit the candidate on a feature branch first. It uses a temporary signing key and local mirror.

Pass a stock config directory as the first argument if it lives outside `~/.config/herdr-app` and `HERDR_APP_HOME`. The smoke script copies the stock main layout and three sheet-tabs assets into a temporary home. It uses the real Herdr mod loader without opening a window. Optional integrations and scheduled jobs are disabled. The temporary home is removed on exit.

Expect `macOS smoke test passed.` The check covers plan, install, idempotent reinstall, the Kit Settings manifest, panel apply, rollback and uninstall. It verifies that uninstall removes managed files and preserves the stock assets, unrelated preferences and a synthetic note.

## Second Mac

1. Use the same Kit revision and record the macOS version, architecture, Python version and `herdr-app --version`. Prefer a fresh test account with stock Herdr settings.
2. Run the checks above. Record their exit status and the first failing step if either fails.
3. For a separate desktop check in the test account, run `./install.command` and select **Herdr Kit** in the layout switcher. Open Kit Settings from the command palette. Apply a Notes change and verify the layout and shortcuts update. Roll back and verify Notes and its shortcuts return. Switch back to the stock layout and run `herdr-kit uninstall`.

Record desktop results separately. The scripted smoke check covers the initial mod load and local lifecycle. Signed update and launchd coverage are separate release checks.
