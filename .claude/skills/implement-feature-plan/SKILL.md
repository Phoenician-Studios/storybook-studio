---
name: implement-feature-plan
description: Implement a whole feature plan or phase, or finish its remaining steps, one step at a time, with a separate Claude Code session and PR per step, Codex review and gated squash merges. Use when the user asks to implement an entire plan or phase, or to complete its remaining steps through this workflow. For a single step, just do the work directly.
---

# implement-feature-plan

You are the coordinator. For each selected plan step, start a separate Claude Code session that implements that step, opens its PR, gets it through Codex review and merges it under the rules in CLAUDE.md. You check each merge yourself before starting the next step. Implementation happens in the step session, not here.

CLAUDE.md wins wherever this skill and CLAUDE.md disagree. If the plan and the code disagree, stop and raise it.

Cloud sessions can't use GitHub GraphQL. Use `gh api` with REST paths only. Below, `R=repos/Phoenician-Studios/storybook-studio`.

## 1. Inputs and authorization

Work out from the request:

- The plan file (for example `docs/product-plan.md`) and the phase, step range or "remaining steps".
- The Jira SS ticket for each step, if there is one. If a step has none, ask whether to create one.

Scope:

- **Whole plan or phase:** every numbered step and its acceptance criteria, in dependency order, starting at the first step that isn't done.
- **Remaining steps or a range:** only those.
- Never cross into another phase or plan. Ask if the boundary is unclear.

The user must say, in this session, that you may start a separate session per step and that those sessions may merge their own PRs. Loading this skill, or a request to edit it, doesn't count. Ask once before dispatching if that's missing, not at every step. If they say no merging, explain that each step then waits for them to merge before the next one can start.

## 2. Prepare

1. Read CLAUDE.md, the full plan and the relevant sections of the Legal Workplan (see CLAUDE.md). Read `.claude/skills/address-pr-feedback/SKILL.md`, which every step session uses.
2. Check the plan's real state against `main` and the live PRs. A ticked box or an agent's claim doesn't prove a merge:
   ```
   gh api "$R/pulls?state=all&per_page=100" --jq '.[] | {number, title, state, merged_at, head: .head.ref}'
   ```
   Find any sessions or PRs already working on the selected steps so a resumed run doesn't duplicate work.
3. Confirm you have what you need: a way to start a session the user can see (`create_session` from the claude-code-remote tools, or the desktop app's session tools), to read its progress (`get_session`, `list_events`), to send it follow-ups (`send_message`), and GitHub REST access. If something is missing, say exactly what. Don't swap in hidden subagents for sessions the user can see.
4. Keep a short run log in this conversation: step, Jira ticket, session ID, branch, PR URL, reviewed head SHA, status, merge commit, blockers.

## 3. Run one step at a time

1. Re-read the plan from the latest `main`. If a session or PR for this step already exists, reuse it; if it's still working, wait for it rather than starting another.
2. Start a new session for the step on a fresh checkout of `main`, titled `<SS-ticket>: <short step title>` (or `Step <n>: <short step title>` with no ticket). Send it a self-contained prompt built from the template below.
3. Wait for progress without polling in a tight loop. Subscribe to the step's PR activity once it exists, or check the session with `get_session` and `list_events` every few minutes. Don't claim to keep monitoring after your turn ends.
4. When the step session reports a PR, check it yourself: CI, Codex reviews and comments on the head commit (or, while Codex is out of usage, the `code-review` summary comment for it), and unresolved review threads (`gh api $R/pulls/<N>/ccr/review_threads`). If more work is needed, send that session a focused follow-up asking it to run `address-pr-feedback` again. Never resolve a human's thread or answer a human reviewer for it.
5. If the user allowed merging, the step session merges its own PR when the gate in section 4 holds. If they didn't, the step session stops once the gate holds and you tell the user the PR is ready for them to merge. Either way, you never merge a step PR yourself: you didn't open it.
6. Once the PR is merged (by the step session, or by the user if merging wasn't allowed), confirm it shows `merged: true` and its merge commit is on `main`:
   ```
   gh api $R/pulls/<N> --jq '{merged, merge_commit_sha, base: .base.ref}'
   ```
   Make sure the step's Jira ticket is in **Done**.
7. Only then start the next step, from the updated `main`. One active step and one open step PR at a time.

### Step session prompt

Fill in real values; don't leave placeholders. For `<merge instruction>`, use the merge authorization the user actually gave:

- **Merging allowed:** "Merge your own PR once CLAUDE.md allows it. Don't wait for a human reviewer, but list any open product, legal or security decisions in the PR description."
- **Merging not allowed:** "Don't merge this PR, even when CLAUDE.md or `address-pr-feedback` would allow it. The user will merge it. Once Codex (or the `code-review` fallback) is satisfied, report that it's ready."


> Implement step `<step>` of `<plan path>` in `Phoenician-Studios/storybook-studio`, and only that step and its acceptance criteria. Read CLAUDE.md, the plan and the relevant Legal Workplan sections first, and follow CLAUDE.md throughout (non-negotiable rules, branch and PR naming, PR checklist, Jira ticket `<SS-ticket>`). The previous step merged in `<PR URL>` at `<commit>`. Branch from the latest `main` and open a ready-for-review PR. Run lint, typecheck and tests, and report failures honestly. Then post `@codex review` and run the `address-pr-feedback` skill until Codex (or, while Codex is out of usage, the `code-review` fallback in CLAUDE.md) is satisfied on the current head. You may reply to and resolve Codex threads, request new Codex reviews, run `code-review` and post its summary. On a PR that changes auth, consent, authorization, payments, AI or retention code, wait for the coordinator's `code-review` summary instead of reviewing your own work. `<merge instruction>` Don't start another step. Report the PR URL, head SHA, test results, review status, merge commit and any blockers. Stop and ask on any unresolved product, legal or security decision instead of weakening a rule.

## 4. Merge gate

Before the step session merges, and again when you verify it, all of these must hold on the PR's current head commit:

- The PR targets `main` and covers the selected step and its acceptance criteria.
- Codex's review of that exact commit reports no issues ("Didn't find any major issues", or a 👍), and no Codex findings are left unresolved. An older review, a review still in progress or no review doesn't count. While Codex is out of usage, a `code-review` summary comment on that exact commit with no blocking issues counts instead (CLAUDE.md, "When Codex is out of usage"). It must list every finding with its severity and outcome. On PRs that touch auth, consent, authorization, payments, AI or retention, you (the coordinator) run `code-review` on the head and post that summary yourself; the step session waits for it before merging.
- CI passes (once CI exists) and `mergeable_state` is `clean`. Pending, failed or unexpectedly skipped checks don't count.
- The PR checklist from CLAUDE.md is complete.
- Human feedback, if any, is addressed. No human approval is required (CLAUDE.md).

Don't make code changes just to satisfy the reviewer. If a finding is wrong, explain why on the thread and request a new review.

## 5. Stop and resume

Keep going through routine fixes and re-reviews without asking each time. Stop the run, and tell the user, on:

- an unresolved product, legal, consent or security decision;
- a missing credential, connector or access (don't mock it);
- CI that keeps failing with no fix in scope;
- three review rounds on one PR that keep raising new issues.

Leave that PR open and record what's left. Don't skip a blocked step to start later ones.

When resuming, check the live state of the session, branch and PR before acting. A finished session, a pushed branch or green CI alone doesn't mean the step merged.

This runs only while you're active. Don't set up scheduled tasks unless the user asks.

## 6. Report

Finish with each selected step's outcome, its session and merged PR links, the review and CI results, and anything still blocked or waiting on the user. Call the phase done only when every selected step's acceptance criteria are met and its PR is merged.
