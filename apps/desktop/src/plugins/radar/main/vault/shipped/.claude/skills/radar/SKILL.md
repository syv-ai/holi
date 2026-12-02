---
name: radar
description: The person's work, ranked by Holi's Radar from GitHub, Dash, branches, calendar, mail, Discord, meetings, tasks and notes, with their day's plan, focus blocks, who waits on whom, their cases (larger work over weeks) and whose turn each is, and where the week's time went. Use when they ask what to work on next, what is waiting on them, whom to chase, where a larger piece of work stands or whether the ball is with them, how their week went, to plan the day or start a focus block, or to add, finish, snooze, drop or pin something on their list.
---

# Radar

Radar keeps one ranked list of the person's work by itself. It reads their pull requests and reviews, Dash tasks, branches with no pull request, calendar invites, task files, open checkboxes in notes, and what mail, Discord messages and meetings ask of them. An item goes away when its source says it is done.

## Read the list

```sh
holi radar list
```

It prints the bands in order, each item as `id`, title, why it stands there, and where it lives:

- `FOCUS`: the block running now, if any, and until when.
- `CASES`: their open cases (see below), whose turn each is, how far it is, and why.
- `TODAY (planned)`: what the person chose for today, in their order.
- `NOW`: at most three, the next things to do, already ranked. Start from the top.
- `NEXT`: up to seven after that.
- `FOLLOW UP`: something somebody owes them that has waited too long: theirs to chase.
- `WAITING ON OTHERS`: their part is done; nothing to do until someone answers.
- `SUGGESTED`: what Radar's tidy-up suggests (closing something already settled, a new project, a new case), each with its reason. Only the person approves these, in the Radar window; mention them, never act on them.
- A last line counts what is later, snoozed, or not read by triage yet, and names any source that is not current. Say so when one is not: the list may be missing something.

The order is Radar's rule, not a guess: pinned, then overdue or due within a day, then someone waiting on them, then their own stopped work (failing CI, an agent waiting in Dash), then work in flight. Do not re-rank it; explain it, using each item's reason.

## Cases

A case is a larger piece of work that takes many meetings, mails, tasks and agent runs over weeks (a feature for a customer, an integration). Each is a note in `Radar/cases/`: the items that belong to it, what done means as a checklist under `## Done when`, a log under `## Log`, and whose turn it is.

```sh
holi radar cases
```

Each line is whose turn it is (`on you`, `on <name>`, `unclear`), the title and project, the steps done, why, and the note's path. Read the note for the whole of it. Whose turn comes from an open item first (something waiting on them puts it with them) and from Radar's case keeper otherwise, which reads the mails and minutes after something changes and writes its reading into the note.

When they ask where a case stands or whether the ball is with them, answer from this, with the reason and its date, and say when it is `unclear`. Cases are suggested by Radar and started by the person in the Radar window; do not make one. You may tick a step or add to the log by editing the note when they tell you something happened.

## Change it

Each takes the item's `id` from the list:

```sh
holi radar add "Send Anna the revised offer" --due 2026-12-04 --who Anna
holi radar add "Call the bank back" --urgent
holi radar add "Send Adam the revised offer" --project Memoctopus --description "The one with the new hosting price. Done when Adam has it."
holi radar addProject "Nationalmuseet" --repos syv-ai/natmus --mail natmus.dk --keywords harald
holi radar done <id>
holi radar snooze <id> monday
holi radar drop <id>
holi radar pin <id>
holi radar pin <id> --off
holi radar place <id> "Memoctopus"
holi radar caseItem Radar/cases/<case>.md <id>
holi radar caseItem Radar/cases/<case>.md <id> --remove
holi radar caseDone Radar/cases/<case>.md --done
```

- `add` makes a private task file, tagged `radar`. Use it for what someone asked in person or on a call, which no source can see. Give `--project` when the person names one, by its name in `Radar/radar.yaml`, and a `--description` that says what done looks like when you know it.
- `addProject` adds a column to their board. Only the name is needed; repositories, mail addresses or domains and title words let Radar place work there by itself. Ask before adding one they did not ask for.
- `done` ticks a note's checkbox or completes a task file. For anything else it hides the item until something new happens there (a new message in the thread, new commits on the pull request).
- `snooze` takes `3h`, `2d`, `tomorrow`, a weekday, `next-week` or a date.
- `drop` hides it for good. Prefer `done` or `snooze` unless the person says it is not theirs.
- `place` moves an item to another project, by its name; `""` takes it out of any.
- `caseItem` puts an item in a case, or takes it out with `--remove`; `caseDone --done` closes a finished case (without `--done` it opens again).

Confirm with the person before `drop`, `place`, `caseItem` and `caseDone`. Never mark something done that they did not say is done.

## Help them focus

Radar suggests; the person decides. Offer, explain with each item's reason, and act only on what they choose.

```sh
holi radar plan <id> <id> <id>
holi radar focus <id>
holi radar focus --title "Draft the AgentBase proposal" --minutes 45
holi radar focusEnd done
holi radar focusEnd continue --minutes 25
holi radar focusEnd blocked --who Anna
holi radar focusEnd stopped
holi radar people
holi radar week
```

- `plan` sets today's items in the order given. Suggest from `NOW` first and say why; three is a full day.
- `focus` starts a block: fifty minutes, or until shortly before the next meeting, unless they give minutes. One block at a time.
- `focusEnd` says how it went. `done` also finishes the item; `blocked` makes a follow-up on the named person.
- `people` lists, per person, what they wait on the person for and what the person waits on them for: the messages to send.
- `week` shows time per project, how many projects were open against their limit, what closed, and switches today. Report it plainly; do not judge it.
