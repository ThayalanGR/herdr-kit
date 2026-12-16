---
name: herdr
description: Drive the Herdr desktop app and herdr-core from inside a Herdr terminal ($HC_TERMINAL_ID set) - open spaces, tabs or splits, start background helper agents, read or message other terminals, wait on them. Use when asked to open something in Herdr, delegate to a parallel agent with hc, or check another agent's screen.
---

# Herdr (official app + herdr-core)

Two CLIs, each with a built-in manual that matches the installed version. Read the one you need before acting:

- `hc --skill`: herdr-core. Run, read, send to, wait on, and kill terminals. List templates with `hc templates`.
- `herdr-app --skill`: the window. Spaces, tabs, panes, focus. Inspect with `herdr-app ls` / `herdr-app status` first; never launch bare `herdr-app`.

Rules:
- Follow `~/.claude/skills/hybrid/SKILL.md` for Herdr delegation.
- Only create other tabs or spaces when requested. Use `--focus false` where supported.
- Use the optional protocol bridge only for legacy clients. Never start a TUI server for app tasks.
