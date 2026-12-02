---
name: holi-feedback
description: Send feedback to the Holi team as a GitHub issue on syv-ai/holi, drafted by you and submitted by the user. Use when you or the user want to report a Holi bug, a missing capability, or a skill or instruction that is unclear or wrong, or when asked how to reach the people who build Holi.
---

# Feedback for the Holi team

Holi is open source at https://github.com/syv-ai/holi. Its `docs/` explain how
Holi works, and its issues are where feedback goes. Claude Code's own feedback
tools reach Anthropic, not the Holi team.

**The repository is public.** An issue is readable by anyone, so nothing from
the vault goes in it: no note contents, names, mail, or paths that say more than
the problem needs. Describe the situation in general terms.

## Draft it first

Write the issue and show it to the user before it goes anywhere:

- **Title:** one line naming the problem, not the fix.
- **Kind:** one of `Something is missing`, `Something is broken`,
  `A skill or instruction is unclear or wrong`, `Other`.
- **Feedback:** what you were doing, where it got stuck, and what would have
  made it easy.
- **Context:** the skill, `holi` command or Holi feature involved, Holi's version,
  and the coding-assistant versions collected below.

One issue per problem, so each can be closed on its own. Leave it unassigned:
the Holi team triages new issues. Assign someone only when the user names them.

## Collect versions for context

Run `holi agent version` for Holi and Claude Code, then `codex --version` and
`pi --version` for Codex and Pi. Always include all three assistants; write `N/A`
when one is not installed. If an installed assistant cannot report its version,
write `unknown` rather than treating it as missing. Do not install or update
anything to collect versions. Use short timeouts for version probes. If Holi
reports Claude Code as `unknown`, check whether it is installed before choosing
`N/A` or `unknown`.

Read the vault's `agentProvider` in `.holi/settings/app.local.yaml` to identify
the assistant the user selected. Mark that assistant with `(user preference)`
before the colon, even if its version is `N/A`. Do not infer this preference
from the assistant drafting the issue or which binaries are installed. If the
selection is unavailable or unset, leave the marker off rather than guessing.
Include another selected assistant too when the preference names one beyond
Claude Code, Codex and Pi. Include only names and versions, not local settings
or executable paths. Format the context like this (example versions only):

```text
Holi: 0.5.0
Claude Code: 2.1.312
Codex: N/A
Pi (user preference): X.Y.Z
```

## Then one of two ways

**A link the user submits (the default).** It works for anyone with a GitHub
account and needs nothing installed. Percent-encode each value:

```
https://github.com/syv-ai/holi/issues/new?template=vault-assistant.yml&title=<title>&kind=<kind>&feedback=<feedback>&context=<context>
```

Give the user the link. The form opens filled in, and they submit it.

**`gh`, when the user asks you to file it.** Only if `gh auth status` succeeds,
and only after the user has approved the text:

```sh
gh issue create -R syv-ai/holi --label vault-assistant --title '<title>' --body-file <draft.md>
```

The issue is then posted under the user's GitHub account, so it is theirs to
approve.
