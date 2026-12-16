---
name: hybrid
description: Cross-delegate between Claude and Codex through herdr-core with a shared context folder. Use when handing a task to the other agent family (Claude to Codex or Codex to Claude), when Claude usage is near its limit, or when a task names a hybrid folder.
---

# Hybrid: Claude and Codex share work through hc

Needs a Herdr terminal (`$HC_TERMINAL_ID` set). Both agents read this skill.

## Who gets the work

| Template | Agent | Use for |
|---|---|---|
| `codex-implementer` | Codex | bounded implementation, mechanical fixes |
| `codex-reviewer` | Codex | second-opinion review from a different model family |
| `codex-lead` | Codex | handoff / lead-level work |
| `implementer` | Claude | work that needs Claude-specific tools |
| `reviewer` | Claude | read-only review |

Delegate only when permitted. Prefer one bounded worker, reuse a live helper and avoid overlapping writes. Check installed usage widgets when available. Ask before changing providers if costs or data sharing could change. A missing or stale reading is unknown. Do not send credentials or unrelated context to helpers.

## Shared context: `~/.local/share/hybrid/<task>/`

`<task>` is the ticket key or a short slug.

- `brief.md`: written once by the delegating agent. Goal, exact scope (files/folders), decisions already made, paths to read, what "done" means. The child's only context, so write it like a brief for a peer.
- `notes.md`: append-only, both sides. One line each: `- <ISO time> <who>: <decision, finding or blocker>`. Never rewrite earlier lines.
- `<child-name>.md`: the child's full result. The `hc send` report is one line plus this path.

## Delegate

Read `~/.claude/skills/herdr/SKILL.md` first. Use `hc-visible` from either agent. Keep internal subagents out of this workflow.

Use one named Herdr tab per worker, never split panes. Claude and Codex leads can launch either engine. Keep workers under the lead that spawned them so parallel workers are siblings. After launching a batch, report its workspace and tab names in one short update while the workers are live.

```sh
hc-visible "$child" "$repo" codex-implementer "Hybrid folder: $D. Read brief.md, follow the hybrid skill. Write $child.md."
hc wait --children all
```

Pick the lightest capable template and effort. Store the returned address, space and tab. Every delegated agent gets a visible tab. The launcher opens the verified child in a tab and restores focus while Herdr waits for agent readiness. A visible tab alone does not confirm delivery. Wait for the launcher to finish and check its exit status. If it reports trouble inspect `hc get`, `hc read` and `herdr-app ls` before retrying. Never start a duplicate or auto-accept a startup dialog. For user takeover, use `hc-visible --handoff NAME DIRECTORY "task"`. It defaults to `codex-lead`. Pass a lighter template explicitly if it clearly fits. Tell the user where to find the tab.

Report meaningful milestones. One wait per tool call. A message can arrive before done. Inspect reports and verify the result file and notes. Keep working on independent tasks while helpers run.

## Closing a delegated tab

Every lead owns cleanup of its own workers. Check `hc-sweep` before returning. After accepting a report and saving the evidence, run `hc-sweep --collect tNN` for that recorded address and verify it disappears. Collect leaves first. The guard checks the caller and child IDs, ownership labels, lifetime, state, report, turn, focus, pin, descendants and sole pane. It closes the verified pane by ID and removes only its finished core record. A worker still finishing needs `hc wait tNN` first.

Protect handoffs, pinned or active work, blocked or unreported workers and unrelated sessions. A failed guard requires inspection. Never fall back to a bare close, a force kill or a global sweep. Report anything retained and why.

## As the child

1. Read `brief.md` and `notes.md` before acting. Stay inside the brief's scope.
2. Append decisions and blockers to `notes.md` as you go.
3. Write the full result to `<your-name>.md` (your `--name`), then `hc send <parent> "<one line> — <path>"`.
4. Start further agents only if the brief explicitly allows it. For those workers, launch with `hc-visible --allow-agents` to omit the default instruction prohibiting delegation.
