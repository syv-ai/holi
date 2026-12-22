# 0061: A run is told only the commands its agent reaches

- Status: Proposed
- Date: 2026-12-22

## Context

A Holi's system prompt was the same on every agent. It told a run a person sent a document to
report with `holi holis report`, and told every run to keep its memory through `holi holis
remember`, `revise`, `forget`, `recall` and `search`
([ADR 0049](0049-holi-memory-reaches-a-run-as-notes.md)).

A Holi on Codex runs as a job in the vault sandbox. That job cannot run a `holi` command:

- `jobArgs` in `src/plugins/agent/main/codex/index.ts` starts it with
  `sandbox_workspace_write.network_access=false`, and `holi` reaches main over a local port.
- The job's environment is built without Holi's `bin` folder, so `holi` is not on its `PATH`.
- It runs with `approval_policy="never"`, so nothing asks the person to let the command through.

`vaultSandbox` already knew: it passes over a Holi's own command rules and refuses any other `holi`
rule with the reason. The prompt did not. A Codex run was told to do what it could not, reported
nothing and kept nothing, and neither the approval dialog nor the Holi's page said so.

## Options considered

- Let the Codex job reach Holi: allow the local port in its sandbox and put `holi` on its `PATH`.
  Codex's sandbox takes network access as one switch, so this opens the network to everything the
  run starts, for a run that nobody watches and that never asks. It is a new permission to design,
  not a fix to what a run is told.
- Make the Holi's memory folder writable in the sandbox and tell the run to edit `MEMORY.md`. The
  commands exist so that a line is dated, the file stays inside its budget and a run writes only
  its own Holi's memory. A run editing the file has none of that.
- Take a Codex job's last message as its report. That may be worth building, but it is a second way
  to report with its own rules for whose run a message belongs to, and it leaves memory as it is.
- Branch on the agent's name where the prompt is built. Holis would then hold a fact about Codex's
  sandbox, and a second sandboxed agent would need the same branch found and repeated.
- The agent says what a run nobody watches can do, and Holis builds the prompt from that.

## Decision

**A provider declares whether a run nobody watches reaches Holi's commands.**
`ProviderCapabilities.unattendedRun` in `src/plugins/agent/main/provider.ts` holds `commands`.
Claude Code and Pi declare `true`; Codex declares `false`, beside the job command that is the
reason; an added harness declares nothing, since it has no such runs. `unattendedRunOf` reads it,
and answers `false` for a provider that declares nothing or is not on this machine.

**Other plugins ask through `agent.unattended`.** The capability takes a provider id, or uses this
machine's default, and answers `{ commands }`. It is on the UI door, like `agent.launch` and
`agent.job`, which Holis already calls.

**Holis asks about the agent a run starts on.** `HolisDeps.commands` is that question. When it
is not given, or answers `false`, the run does not reach the commands. `holiSystemPrompt` then:

- leaves out the sentence about `holi holis report`;
- leaves out the `memory_rules` block, which is only about the commands;
- still loads `MEMORY.md` in its fenced `memory` block, says in that block that this run cannot add
  to the notes or change them, and names the topic notes as files to read
  (`<holi folder>/memory/<topic>.md`), not as `holi holis recall`.

`Holis.send` asks about the agent whose approval it checked, and `Holis.run` about the agent the
caller names, so a change of the default agent between the two does not mix one agent's prompt with
another's run.

**The person is shown it.** `HoliSummary.commands` carries the answer for the vault's agent. The
approval dialog says that a run on this machine's agent reads the Holi's memory without adding to
it and does not report back, and the memory page says its runs cannot add to it.

**The rules sent with a run do not change.** A run on Claude Code or Codex is still given the
Holi's memory rules, and a sent run its report rule. On Codex `vaultSandbox` passes them over, as
ADR 0049 records.

## Consequences

A Holi on Codex still does not report or remember. What changed is that its run is no longer told
to, and the person is told before approving it.

A run that does not reach the commands reads its topic notes with its own file tools. The text is
not fenced on that path, as it is not for any file a run opens in the vault.

A Holi on Pi is told about the commands, as before. Pi's run has `holi` on its `PATH` and no
sandbox.

Not changed here, and still untrue of a Codex job: the first lines of the prompt say that a person
is there to answer the run's questions and permission prompts. A Codex job has no terminal and
never asks.

The other things Holis and automations decide from an agent's name (no allow rules to Pi, a job for
Codex, the model form Pi takes, the approval dialog's text for Pi) are left as they are. They can
move to `unattendedRun` one at a time.
