# macOS upgrade smoke test

```sh
bash tests/upgrade-macos.sh
```

Run only for a versioned candidate newer than 0.2.1. Use a checkout with the `v0.2.1` release tag and the candidate commit at `HEAD`, macOS Git with SSH signing support, Python 3.9 or later and `herdr-app` on PATH. Pass a stock Herdr config directory as the first argument, or use `HERDR_APP_HOME` or the default `~/.config/herdr-app`.

The test installs the tagged 0.2.1 source and uses the Kit Settings CLI to install a signed candidate from a temporary Git mirror and roll back. It checks the installed versions, paused updates, user config and a synthetic note. The signing key and mirror are disposable. A stand-in launchctl checks that only the relight service is added and that rollback removes it. The test runs offline and reads the candidate from its commit.
