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
| `claude-lead` | Claude | handoff / long-running lead work |
| `implementer` | Claude | work that needs Claude-specific tools |
| `reviewer` | Claude | read-only review |

Kit workers launch with full access and can execute commands without approval. Use trusted inputs only. Keep all project guardrails in the brief, including review-only roles. When Claude is the main session, it assigns work and relays verified results to the user.

Delegate only when permitted. Prefer one bounded worker, reuse a live helper and avoid overlapping writes. Check installed usage widgets when available. Ask before changing providers if costs or data sharing could change. A missing or stale reading is unknown. Do not send credentials or unrelated context to helpers.

## Shared context: `~/.local/share/hybrid/<task>/`

`<task>` is the ticket key or a short slug.

- `brief.md`: written once by the delegating agent. Goal, exact scope (files/folders), decisions already made, paths to read, what "done" means. The child's only context, so write it like a brief for a peer.
- `notes.md`: append-only, both sides. One line each: `- <ISO time> <who>: <decision, finding or blocker>`. Never rewrite earlier lines.
- `<child-name>.md`: the child's full result. The `hc send` report is one line plus this path.

## Choose the relationship first

| The user wants | Launch | Parent | Ends with the lead | Lead is told when it blocks or exits |
|---|---|---|---|---|
| One bounded task, reported back | `hc-visible NAME DIR TEMPLATE "task"` | lead | yes | yes |
| A long-running session alongside this one, or one "like" an existing child | `hc-visible --handoff NAME DIR claude-lead "task"` (or `codex-lead`) | lead | no | yes |
| A session with no tie to this one, asked for explicitly | `hc-visible --sibling claude NAME DIR "task"` (or `codex`) | **none** | no | **no** |

Default to the child lead when the user asks for another session and the relationship is unclear. "New session", "separate tab" and "long-running" do not mean independent. If the user points at an existing session, run `hc get tNN` and match its `parent`, `die_with_parent` and `hybrid.mode` label. Core sets the parent once at launch, so a wrong choice means closing and reopening the session. Tell the user which relationship you used.

## Interactive sibling handoffs

Only for a session the user wants independent. Use the matching provider explicitly. For a saved conversation use its exact verified UUID after checking the original session has stopped. Never resume by latest, resend the old prompt or close a live conversation to change modes. To move one under a lead at the user's request, see below. Check fresh included session and weekly headroom for both providers before each launch. Stop on missing, stale or low headroom for any applicable window.

```sh
hc-visible --sibling claude "Claude research" "$repo" "$task"
hc-visible --sibling codex "Codex review" "$repo" "$task"
hc-visible --sibling claude "Claude research" "$repo" --resume "$session_id"
hc-visible --sibling codex "Codex review" "$repo" --resume "$session_id"
```

Choose **one** command. Omit the task for an empty interactive tab. Siblings are independent sessions for the user, outside worker collection. They have full access and can execute commands without review. Use only in trusted folders. Herdr launches programs directly, so shell aliases do not apply. The launcher checks the menu command, foreground arguments, tab location and Claude bypass indicator. For Codex, check the active permission profile in `/permissions` before claiming full access. A resumed conversation may retain a different policy.

Report the tab name, address, delivery and any unconfirmed permissions. On startup prompts or uncertain delivery inspect the same tab and leave decisions to the user. Never substitute a bare CLI launch, repeat the task or start another copy.

## Move a session under a lead

Only when the user asks for that session to move. Run these from the lead that will own it, and stop at the first check that fails.

1. Record the session with `hc get tNN`: provider, name, tab, folder and exact UUID. For Claude read `sessionId` and `cwd` from `~/.claude/sessions/<foreground pid>.json`. For Codex use `foreground.cwd` and ask the user for the ID shown by `/status`. The top-level `cwd` is only where the tab started, and Claude cannot find a conversation from the wrong folder.
2. Confirm it is `idle` or `done` and `hc read tNN --lines 0` shows no draft, question or running background task. Confirm `hc ls --all` lists no live terminal with it as `parent`. Its workers can end with it, and any that survive would report to an address that is gone. Collect them first or wait.
3. Close it from inside. `hc send` wraps text as a message, so `/exit` sent that way is answered as a prompt. Send both keys in one command, once: `hc keys tNN ctrl+d ctrl+d`. Separate commands are too slow for Claude's confirmation. If it is still running, read the tab and ask the user to close it. Do not repeat the keys or use `hc kill`.
4. Confirm the agent process has ended. The launcher also refuses a conversation that is still open in any process. If `hc get tNN` is still `live`, a shell remains and holds the name, so use a different `NAME` below.
5. Reopen it from the same folder. This sends no prompt:

```sh
hc-visible --handoff --resume "$session_id" "$name" "$folder" claude
```

6. Check `parent`, name and tab in the output and that the earlier conversation is on screen. Then close the old tab only if it holds nothing but the ended session. If reopening fails, inspect the new tab and give the user the UUID. Do not launch a second copy.

`NAME` takes 1 to 32 of `a-z 0-9 - _`. Tell workers and other sessions the new address.

## Delegate

Read `~/.claude/skills/herdr/SKILL.md` first. Use `hc-visible` from either agent. Built-in helper agents run inside a session, so the sidebar never shows them. Use them only for quick lookups and give real work to a Herdr worker.

Use one named Herdr tab per worker, never split panes. Claude and Codex leads can launch either engine. Keep workers under the lead that spawned them so parallel workers are siblings. The sidebar nests every live worker under its parent at any depth. After launching a batch, report its workspace and tab names in one short update while the workers are live.

```sh
hc-visible "$child" "$repo" codex-implementer "Hybrid folder: $D. Read brief.md, follow the hybrid skill. Write $child.md."
hc wait --children all
```

Pick the lightest capable template and effort. Wait for launcher success and record the child address, workspace and tab. The launcher restores focus if it still owns the selection, then verifies delivery and tab placement. On failure inspect the same child with `hc get`, `hc read` and `herdr-app ls`. Leave startup prompts for the operator. For user takeover, use `hc-visible --handoff NAME DIRECTORY "task"`. It defaults to `codex-lead`, accepts `claude-lead` before the task, and survives the parent's exit. It stays your child, so you are still told when it blocks or exits. Tell the user where to find the tab.

Report meaningful milestones. One wait per tool call. A message can arrive before done. Inspect reports and verify the result file and notes. Keep working on independent tasks while helpers run.

If no message arrives, use `hc wait tNN` and inspect `hc get tNN` for the recorded child. Check parent, owner, delivery and turn. If the turn completed, check the result file and use `hc read tNN --lines 20` locally for an HC-REPORT in the child's final answer. Ignore echoed instructions and earlier turns. Verify the evidence independently. If the answer is missing or ambiguous, retain the worker and report the gap. Do not forward raw terminal output.

## Closing a delegated tab

Every lead owns cleanup of its own workers. Check `hc-sweep` before returning. After accepting the worker's written report and saving the evidence, run `hc-sweep --collect tNN` for that recorded address. Collect leaves first. Core's `reported` flag tracks agent status. A worker still finishing needs `hc wait tNN` first.

Protect handoffs, pinned or active work, blocked or unreported workers and unrelated sessions. If Core has yet to mark a closed pane's terminal finished, inspect the same address and retry guarded collection once it finishes. Report anything retained and why.

## As the child

1. Read `brief.md` and `notes.md` before acting. Stay inside the brief's scope.
2. Append decisions and blockers to `notes.md` as you go.
3. Write the full result to `<your-name>.md` (your `--name`), then `hc send <parent> "<one line> — <path>"`. If the socket or files are inaccessible, finish with `HC-REPORT` and a short, non-sensitive result, checks and blockers in the final answer. Identify any missing artifacts. Do not seek broader permissions or send twice.
4. Leads (`claude-lead`, `codex-lead`) opened with `--handoff` may start workers within their task, unless the brief forbids it. They follow the same limits: check usage, prefer one worker and collect it when done. Bounded workers start agents only if the brief explicitly allows it. Launch those with `hc-visible --allow-agents` to omit the default instruction prohibiting delegation.
