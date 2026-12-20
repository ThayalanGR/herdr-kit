# Operations

## Data and migration

- Back up ~/.local/share/herdr-notes separately. Live links refer to files on the same Mac. A snapshot freezes a copy. Trashed notes expire after 30 days.
- Keep Herdr's data, sessions, shared state and window files on the device. This kit never synchronizes notes between Macs.
- The installer owns selected files and JSON entries. Local backups under ~/.local/share/herdr-kit include adopted files and can contain sensitive settings. Keep the directory private.
- Finish active work and save notes before switching installations. Use the new layout after installing. Re-run install after Herdr updates to regenerate the layout and validate mods. If the stock layout is incompatible, stay on the previous version.
- The two launchd labels are local.herdr-kit.update and local.herdr-kit.bridge. Check their logs under ~/.local/share/herdr-kit. The bridge listens on ~/.config/herdr/sessions/hc/herdr.sock. Source ~/.local/share/herdr-kit/current/bridge/zshrc-snippet.sh in shells that need it. Keep bridge disabled if another daemon owns the socket.
- Use hc-visible inside a Herdr terminal. Use hc-sweep to inspect owned helpers and collect only verified, completed children. See [Hybrid](../skills/hybrid/SKILL.md). The five Kit templates grant full access on install and upgrade. Codex uses `--dangerously-bypass-approvals-and-sandbox` and Claude uses `--dangerously-skip-permissions`. Reviewer limits and brief guardrails are instructions, with no CLI enforcement. Verify generated commands before delegating. Leave any startup or trust prompts to the operator.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Terminal cannot find the Kit | Run `~/.local/bin/herdr-kit doctor`. Include `~/.local/bin` on your PATH. |
| Tabs or toasts change after a Herdr upgrade | Run `herdr-kit doctor` and `herdr-kit plan`. If the stock layout is incompatible, switch to the stock layout and keep the report. |
| A note fails to save | Keep the tab open. Copy unsaved text to a private location before reloading. Check free space and ownership of `~/.local/share/herdr-notes`. |
| A helper remains open | Inspect its tab and `hc-sweep` output. Check for a prompt, pin, active tab or child worker before collecting it. |

Doctor reloads copies of managed mods in the Herdr checker. With scheduled updates enabled, changes to the desktop version or relevant stock assets trigger the check before the next update attempt. Warnings go to `~/.local/share/herdr-kit/local.herdr-kit.update.log`. A check failure still allows Kit to look for a compatible release.

Notes passes editor requests through private temporary directories. A later request removes abandoned transfers older than one hour. Legacy CLI arguments are visible in process listings. Avoid putting sensitive text in commands. Local notes and recovery drafts remain on disk.

## Signed updates

The first install trusts the downloaded package. Compare the release signing key fingerprint through a separate trusted channel before enabling automatic updates. A SHA-256 file detects corruption. Never put a private signing key in the project.

For a source checkout or a manual installation, pin a trusted public key with

```sh
herdr-kit trust --repository https://github.com/OWNER/REPO.git --public-key /path/to/release.pub
herdr-kit check
```

Set updates to true in config.json and run `herdr-kit install` to schedule checks at login and daily. The scheduled job requests a macOS notification after a successful upgrade. Notification delivery depends on your Mac settings. Scheduled updates can execute new code as the user. To stop them, set updates to false and reinstall. Key rotation requires manual verification and replacement of the local allowed_signers and origin files under ~/.config/herdr-kit. Rollback covers one installation. It restores saved kit settings if the configuration still matches the installed revision. Manual edits, personal notes and update trust stay on disk.

## Maintainer release checklist

1. Retain the Apache 2.0 license and the upstream notices. Use a personal repository with protected main and release tags. Configure Actions variable RELEASE_SSH_PUBLIC_KEY with the Ed25519 public key type and base64 value only.
2. Only after an explicit release request, stop live reload with `herdr-kit dev stop`. Update VERSION using stable major.minor.patch numbering. Run tests/check.sh and the Mac install smoke test. Commit on a feature branch, review and integrate into main.
3. Sign an annotated vX.Y.Z tag locally with the matching SSH signing key. Publishing that tag triggers the workflow. The key stays on the maintainer device.
4. Actions runs the portable tests on Linux, verifies the tag and main ancestry, builds the archive and checksum, creates the GitHub release and marks the same tag object as published-vX.Y.Z. If a tag push fails to start a run, use Verify and release on main with the original signed tag. If marking fails, verify the existing release before restoring the marker.
5. Updaters require matching tag objects and a trusted signature over the exact version. They refuse a mismatch with VERSION. A local mirror supports isolated testing without publication markers.

Run package.sh for a local build from HEAD. Only release builds with PUBLIC_KEY and GITHUB_REPOSITORY set include the automatic update bootstrap files.
