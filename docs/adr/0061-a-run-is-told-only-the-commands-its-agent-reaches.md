# 0061: A run is told only the commands its agent reaches

- Status: Proposed
- Date: 2026-12-22

## Context

A Holi's system prompt was the same on every agent. It told a run a person sent a document to
report with `holi holis report`, and told every run to keep its memory through `holi holis
remember`, `revise`, `forget`, `recall` and `search`
([ADR 0049](0049-holi-memory-reaches-a-run-as-notes.md)).

Holis and automations start a Holi's run in the vault on this machine's agent: a background session
on Claude Code and a Holi-managed run on Pi, both through `agent.launch`, and a job under the Holi's
`allow` rules on Codex, through `agent.job`. That Codex job cannot run a `holi` command:

- `holi` reaches main on `127.0.0.1`, and the job's sandbox has no network. `jobArgs` in
  `src/plugins/agent/main/codex/index.ts` starts it as `workspace-write` with
  `sandbox_workspace_write.network_access=false`, or as `read-only` when the rules name no folder
  to write.
- It runs with `approval_policy="never"`, so nothing asks the person to let the command through.
- Holi does not add its `bin` folder to the job's `PATH`, as it does for a session.

`vaultSandbox` already knew: it passes over a Holi's own command rules and refuses any other `holi`
rule with the reason. The prompt did not. A Codex run was told to do what it could not, reported
nothing and kept nothing, and neither the approval dialog nor the Holi's page said so.

## Options considered

- Let the Codex job reach Holi. Codex's sandbox takes network access as one switch, so this opens
  the network to everything the run starts, for a run that nobody watches and that never asks. It
  is a new permission to design, not a fix to what a run is told.
- Make the Holi's memory folder writable in the sandbox and tell the run to edit `MEMORY.md`. The
  commands exist so that a line is dated, the file stays inside its budget and a run writes only
  its own Holi's memory. A run editing the file has none of that.
- Take a Codex job's last message as its report. That may be worth building, but it is a second way
  to report with its own rules for whose run a message belongs to, and it leaves memory as it is.
- Branch on the agent's name where the prompt is built. Holis would then hold a fact about Codex's
  sandbox, and a second sandboxed agent would need the same branch found and repeated.
- The agent says what the run it starts for a Holi can do, and Holis builds the prompt from that.

For the grain of that answer:

- One answer for each kind of unattended run an agent has, chosen by the route the caller will
  take. That is the true grain: Claude Code's print job runs with no tools and Pi's `tools: 'none'`
  launch likewise, so neither reaches a command. But which route a Holi takes is decided in the
  Holis and automations plugins by the agent's name, not in `provider.ts`, so the answer could not
  follow the route without moving that choice first.
- One answer for each agent, about the one run a Holi or an automation is started as there, and
  named for that.

## Decision

**A provider declares what the run a Holi or an automation is started as on it can do.**
`ProviderCapabilities.vaultRun` in `src/plugins/agent/main/provider.ts` is a `VaultRun`, whose one
member is `holiCommands`: whether that run can run a `holi` command. Claude Code and Pi declare
`true`, and Codex `false`, beside the job command that is the reason. An added harness declares
nothing, because it starts no such run. The declaration says nothing of an agent's other
unattended runs: a scoped job, Claude Code's print job, a Pi launch without tools.

**Other plugins ask through `agent.vaultRun`.** The capability takes a provider id, or uses the
vault's default agent, and answers that provider's `VaultRun`, or `null` for one that declares none
or is not on this machine. It is on the UI door, like `agent.launch` and `agent.job`, which Holis
already calls. `VaultRun` is defined once, in `packages/shared/src/plugin-wire.ts`, and both
plugins read it; a type test in the agent plugin holds the capability's parameter and answer to
what Holis sends and reads.

**Holis asks about the agent a run starts on, when it builds the prompt.** `HolisDeps.vaultRun` is
that question, and it is required. `systemFor` is the one place both `Holis.send` and `Holis.run`
get a prompt from. `send` asks about the agent whose approval it checked, and `run` about the
agent its caller names, so a change of the default agent between the two does not mix one agent's
prompt with another's run. When the answer is `null` or `holiCommands` is false,
`holiSystemPrompt`:

- leaves out the sentence about `holi holis report`;
- leaves out the `memory_rules` block. Its lines are the five commands, what is worth keeping, and
  never to save a secret: all about writing memory, which this run cannot do;
- still loads `MEMORY.md` in its fenced `memory` block, says in that block that this run cannot add
  to the notes or change them, and names the topic notes as files to read
  (`<holi folder>/memory/<topic>.md`), not as `holi holis recall`.

A question that fails stops the run from starting. The prompt for a run that does reach the
commands is unchanged.

**The person is shown it where a Holi is listed.** The `holis.list`, `holis.create`,
`holis.approve` and `holis.update` capabilities add `reachesCommands` to the Holi they answer, for
the vault's agent, and leave it out when the agent starts no such run or the question fails. They
ask after `Holis` has done its work and never reject because of the answer, so a write is not
followed by a failure from this question. Nothing inside `Holis` asks except `systemFor`. When
`reachesCommands` is false, the approval dialog says that a run reads the Holi's notes without
adding to them and does not report back, and the memory page says its runs cannot add to it. Both
carry the `note` role. The dialog's text for Pi has no such notice, because Pi declares `true`.

**The rules sent with a run do not change.** A run on Claude Code or Codex is still given the
Holi's memory rules, and a sent run its report rule, also where the run cannot use them. They are
not part of what a machine approves: a Holi's fingerprint is its soul, model, `allow`, `accepts`
and agent, and an automation's is its own text, so sending or not sending them changes no approval.
On Codex `vaultSandbox` passes them over (ADR 0049). Leaving them out in Holis would be right only
together with taking that pass-over out of `vaultSandbox`, which changes what the sandbox refuses
when a Holi's own `allow` names such a command. That is a separate change.

## Consequences

A Holi on Codex still does not report or remember. What changed is that its run is no longer told
to, and the person can see it: in the dialog when the Holi is new or changed here, and on its
memory page at any time. A Holi already approved on Codex is not asked about again, because
nothing it was approved for changed.

`holi holis list --json` carries `reachesCommands` too, since `holis.list` is also on the CLI
door.

A run that does not reach the commands reads its topic notes with its own file tools. The text is
not fenced on that path, as it is not for any file a run opens in the vault.

With an added harness as the default agent, a Holi's run does not start at all. `reachesCommands`
is then left out and no notice is shown; the refusal at launch says why.

[ADR 0074](0074-a-codex-jobs-last-message-is-the-holis-report.md) takes a Codex job's last message as
the report, answers the whole `VaultRun` as `agentRun` in place of `reachesCommands`, and corrects
the list below.

Not changed here, and still untrue of a Codex job, which has no terminal and never asks:

- the first lines of the prompt, which say that a person is there to answer the run's questions
  and permission prompts, and tell an automation's run to leave what it made in the vault also
  when its rules name no folder to write;
- the approval dialog's "It asks you before anything its rules do not allow" and the heading
  "Allowed without asking" over its rules;
- the feed's "Nothing to report" for a run that could not report;
- the wizard's "Asks you what its rules do not allow" and "Reports what came of it", and its "Its
  memory is always allowed".

The renderer reloads the Holis list when the vault's effective default agent changes,
through `agentProviderSettingAtom` on the existing plugin interface. Memory reads that
shared snapshot; an open approval reads its provider and command reach from the same
snapshot without replacing the soul, rules or fingerprint the person was asked to
approve. Each list read supersedes earlier reads, and changing the displayed vault or
ending the plugin's vault lifecycle invalidates pending reads, so an older response
cannot restore a previous provider's notice, even after returning to the same provider
or vault. The notice follows the latest successful reload; it is not launch authority,
and main still reads the current provider and checks approval when starting a run.

The other things decided from an agent's name are left as they are: in Holis and automations (no
allow rules to Pi, a job for Codex, the model form Pi takes, the dialog's text for Pi), and in the
community, transcribe and agent plugins. Those about the run a Holi or an automation is started as
can move to `vaultRun` one at a time.
