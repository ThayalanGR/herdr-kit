# Operations

## Data and migration

- Back up ~/.local/share/herdr-notes separately. Live links refer to files on the same Mac. A snapshot freezes a copy. Trashed notes expire after 30 days.
- Keep Herdr's data, sessions, shared state and window files on the device. This kit never synchronizes notes between Macs.
- The installer owns selected files and JSON entries. Local backups under ~/.local/share/herdr-kit include adopted files and can contain sensitive settings. Keep the directory private.
- Finish active work and save notes before switching installations. Use the new layout after installing. Re-run install after Herdr updates to regenerate the layout and validate mods. If the stock layout is incompatible, stay on the previous version.
- The launchd labels are local.herdr-kit.update, local.herdr-kit.bridge and local.herdr-kit.relight. Check their logs under ~/.local/share/herdr-kit. The bridge listens on ~/.config/herdr/sessions/hc/herdr.sock. Source ~/.local/share/herdr-kit/current/bridge/zshrc-snippet.sh in shells that need it. Keep bridge disabled if another daemon owns the socket.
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

## Reopen agents after a restart

Herdr Core restarts a lost program only if it registered a resume command. Claude Code does not. Codex withholds it from sessions with full disk access. With `relight` on, the default when hc is installed, `local.herdr-kit.relight` records the conversation open in each terminal when Core's state changes, at most every 30 seconds, and every five minutes. It never starts a stopped Core.

- `~/.local/share/herdr-kit/relight.json` holds terminal and conversation IDs, folders and whether the agent had full access. No prompts, titles or transcripts. Turning the feature off, rolling back to a version without it or uninstalling deletes the file.
- Claude Code conversations come from `~/.claude/sessions`. Codex conversations come from the writer lock held by the process, read with `lsof`. An unproven conversation is not recorded. Custom `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `HC_SESSION` and remote machines are unsupported.
- `herdr-kit relight` acts only on a terminal Core has restored since the agent was last seen and that shows an idle shell. It resumes one tab at a time and confirms the agent started. An agent started without a full-access flag reopens without one. Agents started with other options, such as a sandbox, permission mode or tool limits, are skipped so those limits are never lost. Resume them by hand.
- A stopped tab usually shows a trust or login prompt. Resolve it there. Running the command again skips tabs that are already open.
- An agent you quit up to several minutes before a restart can be offered again. Lost conversations are offered for seven days. Check `herdr-kit relight status` first. A conversation opened moments before a restart may not have been recorded. Find it with `claude --resume` or `codex resume`.

## Signed updates

The first install trusts the downloaded package. Compare the release signing key fingerprint through a separate trusted channel before enabling automatic updates. A SHA-256 file detects corruption. Never put a private signing key in the project.

For a source checkout or a manual installation, pin a trusted public key with

```sh
herdr-kit trust --repository https://github.com/OWNER/REPO.git --public-key /path/to/release.pub
herdr-kit check
```

Set updates to true in config.json and run `herdr-kit install` to schedule checks at login and daily. The scheduled job requests a macOS notification after a successful upgrade. Notification delivery depends on your Mac settings. Scheduled updates can execute new code as the user. To stop them, set updates to false and reinstall. Key rotation requires manual verification and replacement of the local allowed_signers and origin files under ~/.config/herdr-kit. Rollback covers one installation. It restores saved kit settings if the configuration still matches the installed revision. Manual edits, personal notes and update trust stay on disk.

## Maintainer release checklist

1. Only after an explicit release request, save notes and stop live reload. Update VERSION on a feature branch. Run the [macOS checks](validation.md), including the isolated upgrade after committing. Review the PR and merge through the required GitHub Actions `test` check. Verify the resulting main commit and its VERSION.
2. **Once, for v0.5.0 only**, use the original maintainer Mac. Fetch and fast-forward to the final migration commit on main. Verify there is no existing v0.5.0 tag. Sign that exact commit with the existing SSH key, verify it against the pinned signer and push only the signed tag. Leave the key on that Mac. Retain the public Actions variable `RELEASE_SSH_PUBLIC_KEY` (Ed25519 type and base64 only). Never replace a tag.
3. From either Mac, verify `kit-gh api user -q .login` is the repository owner. Run `kit-gh workflow run release.yml --ref main -f tag=v0.5.0`, substituting the requested version. A tag push alone does not publish. For later versions CI creates the lightweight tag. The production-release environment allows main only. Watch the run through the release job.
4. The workflow checks the signed bridge and main ancestry, builds the source package and attests both the archive and a source descriptor containing the tag and exact commit. It verifies downloaded assets before creating a marker. Compare the tag and marker object IDs with `git ls-remote --refs origin`. Verify the release assets and run `herdr-kit check` on the receiving Mac.
5. For a failed publication inspect the existing tag, release and assets first. Retry the same workflow only on the same main revision. A mismatched existing asset or tag must stop publication. Keep main at that revision until publication completes.

### Update trust

The official repository uses `published-v0.5.0` as its final legacy marker. Keep this marker and the annotated tag available permanently. Old updaters always find the bridge first, even after missing several releases. After upgrading, run another check to see subsequent releases. Never create a legacy marker for later versions.

For newer official releases, `attested-vX.Y.Z` and `vX.Y.Z` must point directly at the same commit. Before checking out any candidate, the updater reconstructs the source descriptor and verifies its downloaded Sigstore bundle with GitHub CLI. It checks the repository, exact release workflow on main, OIDC issuer, GitHub-hosted runner, source digest and version. Verification failures stop installation. Other repositories and local test mirrors retain SSH verification. To roll back locally use `herdr-kit rollback`, which pauses scheduled updates.

Protect main against deletion and force pushes, require a tested PR, and deny tag changes and deletion for all three tag patterns. Restrict workflow dispatch to the owner. Keep Actions dependencies pinned. The release job uses short-lived GitHub credentials. No private signing key is stored in GitHub.
