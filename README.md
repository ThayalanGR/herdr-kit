# Herdr Kit

An independent macOS toolkit for people who use Herdr with coding agents. Write notes beside Files and Changes, check plan limits, manage sleep and hand work between visible agent tabs.

[See Herdr Kit in use](https://thayalangr.github.io/herdr-kit/) · [Download the latest release](https://github.com/ThayalanGR/herdr-kit/releases/latest) · [Report a problem](https://github.com/ThayalanGR/herdr-kit/issues/new)

[![Herdr Kit with the Search rollout note beside a running project](https://thayalangr.github.io/herdr-kit/preview.png)](https://thayalangr.github.io/herdr-kit/)

## Install

Open Herdr once. You need Python 3.9+, the Herdr CLI on PATH, and a stock main layout. Tested with Herdr 0.1.21 and hc 0.1.23. Install jq for Hybrid. Updates use Git, OpenSSH and, after v0.5.0, a current GitHub CLI (`gh`) with attestation support. No GitHub login is required for verification.

**Hybrid workers run with full access by default.** When hc and jq are present, installing or upgrading the Kit sets up detected Claude and Codex workers, including reviewers, to run commands without approval. Codex also disables its sandbox. Use only trusted projects and briefs. To disable Hybrid, set `"hybrid": false` in `~/.config/herdr-kit/config.json` before installing or updating.

Download the archive and `provenance.json` from [Releases](https://github.com/ThayalanGR/herdr-kit/releases/latest). For v0.5.0 and later, verify the archive before extracting it. Substitute your downloaded filename.

```sh
gh attestation verify herdr-kit-0.5.0.tar.gz --bundle provenance.json \
  --repo ThayalanGR/herdr-kit --deny-self-hosted-runners --source-ref refs/heads/main \
  --cert-identity https://github.com/ThayalanGR/herdr-kit/.github/workflows/release.yml@refs/heads/main
```

Extract the verified archive, open its directory in Terminal and choose one install command. Older installations receive the SSH-signed v0.5.0 bridge first. Install `gh` on each Mac for the next update. If verification is unavailable the installed version stays in place.

```sh
./install.command           # local install
./install.command --ota     # packaged release with daily signed updates
```

Select **Herdr Kit** in the layout switcher (⌘⇧L). The installer leaves the current layout selected. CLI examples assume ~/.local/bin is on PATH.

For an existing customization, run `./herdr-kit plan` first. Review `./herdr-kit plan --adopt` before using `./herdr-kit install --adopt`. Adoption backs up and replaces existing files at the listed destinations. It cannot override conflicting shortcuts or edited managed files. A shared Claude and Codex skill can be updated once through its existing alias. Use a separate backup for personal notes.

## First session

1. Press ⌘⌥N and type a goal. Type `/` on a fresh line and choose **To-do list**. Press Tab to accept an inline suggestion or Escape to dismiss it. With no suggestion, Tab indents a list item and Shift-Tab moves it back.
2. Use the folder breadcrumb to file the note. **All notes** searches titles, tags and folders. Closing a tab keeps the note.
3. Use **Copy link** to share the local file path with an agent on this Mac. For a fixed version, use **Copy snapshot link** from the note menu.
4. Click a usage meter for reset details and **History on this Mac**. Each provider shows the last fresh account-wide percentages observed per local day for up to 30 days. Other devices affect those percentages. Each Mac keeps its own readings in Herdr’s local shared state. No history sync or extra provider requests. A possible early weekly reset means usage fell and the deadline moved later before the prior deadline. Switching accounts can also cause this indication.

   **Limit resets** opens [Claude Usage](https://claude.ai/settings/usage) or [Codex Usage](https://chatgpt.com/codex/settings/usage) in your browser. Confirm the account and workspace before redeeming anything. Herdr never redeems a reset. Claude grants [five-hour, weekly and Fable resets](https://support.claude.com/en/articles/17007452-what-is-a-limit-reset) occasionally and lists any you hold on its Usage page. Herdr cannot read them, so it shows no Claude count. Codex reports banked resets when available. Click **Refresh** to request expiry details. [Redemption conditions](https://help.openai.com/en/articles/20001498-how-resets-work-in-codex) can still apply.

   If the window is narrow, look for the provider icons. Keep Awake lives beside the stacked layers button.

## Settings

Click the stacked layers icon at the bottom right of the Herdr Kit layout, or open the command palette (⌘⇧P) and choose **Herdr Kit Settings**. Switches save as soon as you change them, and the bottom of the panel confirms each change. If a change cannot be saved, the switch moves back and the panel says why. A feature that needs a missing tool names it. Install the tool, then choose **Check again**. Switching Notes off preserves your notes. The Notes gear still controls writing preferences.

Codex usage, Hybrid handoffs and Reopen agents follow your installed tools when on. The Kit looks for those tools again each time you change a setting or update.

**Reset to defaults** at the bottom of Features returns every feature to its original setting. It lists what will change and asks first. Your notes, model choices and update settings stay as they are.

**Restore** under Updates undoes only your most recent change or update and pauses automatic updates.

Claude and Codex share the status bar. When space is tight, the meters hide countdowns and secondary details first. Click either meter to see the full breakdown.

Update checks and installs require a trusted release source. A plain install skips this step. To enable signed updates later, verify the release key and run `./install.command --ota` from the release folder. Rollback works locally. Rolling back to a version before 0.2.0 removes the settings panel. The CLI remains available.

## Working with selections

Drag across blocks or use Shift with ↑ or ↓. Right-click the selection and choose **Insert into active agent** to paste without submitting. Use ⌘B or ⌘I for bold or italic within a block.

Right-click a note tab for **Pin**, **Rename file** and the same actions as the note menu. Filenames follow the heading until renamed. Press Return to save a filename, or clear it to follow the heading again. Shared paths use private per-note aliases so earlier links keep working after a rename.

Select terminal output or text in an agent's input box and right-click **Insert into active note**. Use Shift-right-click if the terminal program handles the mouse. If only the agent can see the selection, copy the text and click **Paste** in the Notes prompt. Notes inserts at the last caret or appends when there is no caret. With a custom terminal menu use the selection button in Notes instead.

## Agent handoffs

Run these inside a Herdr terminal with Hybrid enabled. To open a long-running session under the current one, use `hc-visible --handoff research . claude-lead "Research the options"`. Leave out the template to use `codex-lead`. The new tab keeps running if the current session ends, and the current session is told if it blocks or exits. It can start its own workers, and the sidebar nests them under it at any depth. Helpers built into Claude Code or Codex run inside a session and do not appear there. The tab opens during startup. If task delivery fails, check the tab for prompts and inspect the reported terminal with `hc read` before retrying.

To reopen a closed conversation under the current session, use `hc-visible --handoff --resume SESSION_UUID research . claude` (or `codex`).

For an independent tab with no parent use `hc-visible --sibling claude "Research" .` or `hc-visible --sibling codex "Review" .`. Add a quoted first task or `--resume SESSION_UUID`. These launch with **full access** in trusted folders. Verify the active Codex profile with `/permissions`. See the [Hybrid skill](skills/hybrid/SKILL.md) for delivery and recovery.

## Reopen agents after a restart

Herdr restores lost terminals after a Mac restart, but Claude Code and full-access Codex come back as empty shells. Herdr Kit remembers which conversation was open in each tab. After a restart, run this in any Herdr terminal:

```sh
herdr-kit relight status    # preview
herdr-kit relight           # resume each conversation in its original tab
```

Agents reopen with the access they had before, **including full access**, and wait for you. No prompts are sent. Tabs you are using, conversations open elsewhere and closed agents are left alone. To stop remembering, set **Reopen agents** to Off in Kit Settings. See [how it works](docs/operations.md#reopen-agents-after-a-restart).

## Options

Put overrides in `~/.config/herdr-kit/config.json` and run `herdr-kit install`. See [defaults.json](defaults.json). To disable Hybrid and enable Claude plan data, use

```json
{"hybrid": false, "claude_usage": true}
```

| Feature | Default | Behavior |
| --- | --- | --- |
| notes, shortcuts | on | ⌘⇧N toggles Notes. ⌘⌥N creates a note. Use the folder breadcrumb to move one. |
| apple_suggestions | off | Builds the local Swift helper. Requires a compatible Apple Intelligence Mac and SDK. |
| codex_usage | auto | Polls the installed Codex CLI every five minutes while visible. |
| claude_usage | off | Uses the signed-in Claude Code Keychain entry and Anthropic usage endpoint. Requires jq. |
| awake | on | Adds the sleep control. Sleep settings change only on request. Lid mode changes a system setting and can persist after removal. Turn it off before uninstalling. |
| toasts | on | Places notifications at the top right. |
| hybrid | auto | Requires hc and jq. Installs templates and skills for detected CLIs. No workers run at install. |
| bridge | off | Launches a local protocol 22 adapter for legacy clients. See [operations](docs/operations.md). |
| tab_titles | off | Adds Claude hooks that can rename a tab and its single-tab space. |
| relight | auto | Runs a small background job that remembers which Claude or Codex conversation is open in each Herdr tab. Requires hc. |
| updates | off | Opt in with the release installer. Requires a pinned public key and source. |

Auto options accept true or false. Set `models` to a map of template names to locally supported model IDs. An empty map uses CLI defaults. Notes suggestions have separate controls under the Notes gear. Start with local matches. Selecting a cloud provider sends nearby text to its CLI. Terminal excerpts are off by default.

## Maintenance

- `herdr-kit doctor` checks desktop update permissions, staged updates, dependencies, services, managed file drift and whether installed mods load against the current desktop.
- `herdr-kit check` verifies a newer published version. `herdr-kit update` installs it.
- `herdr-kit rollback` restores the previous managed installation and pauses scheduled updates. Use `herdr-kit resume` when ready.
- Switch back to the stock layout before `herdr-kit uninstall`. Notes, personal configuration and update trust remain on disk.

Follow the [Mac development guide](docs/development.md) to verify agent access, test a checkout and hand work to another Mac. Installed files are managed copies.

[Operations and releases](docs/operations.md) · [Audit](docs/audit.md) · [Notices](NOTICE)

## Contributing

[Open an issue](https://github.com/ThayalanGR/herdr-kit/issues/new) with a reproducible example, or start with the [contributor guide](CONTRIBUTING.md). For local edits, [enable live reload](docs/development.md#live-reload) once per checkout. Use sample data in previews and remove private text from logs.

## License

[Apache 2.0](LICENSE). See [NOTICE](NOTICE) and the [icon licenses](LICENSE.icons).
