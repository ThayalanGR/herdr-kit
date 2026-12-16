# Customization audit · 0.1.0

Scope covers the desktop layout, cloned views, widgets, local helpers, Claude hooks, agent templates, shared skills, shell integration, protocol bridge, launch agents and distribution. Findings apply to the extracted project. The original installation remains independent.

| Priority | Finding | Disposition |
| --- | --- | --- |
| High | Copying the app directory would include sessions, state, usage data and personal overrides. | Package only tracked source from an explicit list. Keep provider sign-ins and local permissions outside the kit. |
| High | Launcher templates assumed one home, Volta installation and permissive agent flags. | Resolve installed tools, inherit user policies and let each provider choose its default model. |
| High | Updating independent files could overwrite personal changes or leave a partial install. | Preview, detect drift, snapshot adopted files, merge owned entries, validate staged mods and reverse failed writes. Abrupt power loss still requires inspection. |
| High | An online installer could run arbitrary unreviewed work. | Require a signed release, a matching publication marker and a pinned key for GitHub updates. Initial bootstrap remains a separate trust decision. |
| High | Global shell redirects, legacy socket aliases and a TUI-blocking shim affect unrelated tools. | Leave them out. The optional bridge has a scoped shell snippet. Keep legacy agent-state integration with its owning TUI. |
| Medium | Codex and Awake used assets from the Claude widget. | Install required icons independently. Use stock icons and sidebar utilities from the destination Herdr. |
| Medium | Polling and terminal context can waste resources or expose content. | Skip hidden usage polls. Retain five-minute caches and failure backoff. Disable screen context, Keychain-backed usage, title hooks and cloud suggestions by default. |
| Medium | An expired sleep helper could leave a stale PID. | Check the process name before stopping caffeinate. Lid mode still needs deliberate reversal. |
| Medium | The bridge previously removed a socket on any connection failure. | Reject unexpected paths and remove only refused stale sockets. Never replace another running bridge. |
| Medium | A global installer could conflate work and personal Git identities. | Installer does not configure Git accounts, shells or credentials. Maintainer identity belongs only to the project checkout. |

## Remaining work before a broad rollout

1. Exercise two consecutive signed releases on a second Mac, including login, offline retries, rollback, active tabs, accessibility and an existing modified shortcut map. Verify the workflow and the daily launchd job with the real release key.
2. Check the cloned sheet tabs and toast code after each upstream upgrade. Herdr's check command does not exercise mouse interaction, VoiceOver or every render branch.
3. Prefer a future host input stream for note payloads. Current helper calls use command arguments, which limits large notes and can expose text to local process inspection. Keep sensitive material out of notes. The Claude usage endpoint and provider model lists can change.
4. Legacy clients still have incomplete pane focus, split ratio and agent view support. Do not make the adapter a default dependency. Keep orchestration optional and bound the number of active workers.
5. Validate long-term resource use and narrow-window layouts on Intel and Apple Silicon. The current checks establish behavior on a single Mac and synthetic fixtures. They are not performance benchmarks.
