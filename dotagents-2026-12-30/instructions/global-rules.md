# Global guidance (applies in every project, for every agent)

One file, read by Claude Code, Codex and GitHub Copilot CLI. It is kept in the repo jorgeper/dotagents, and each tool's global instructions path holds a copy of it. To change a rule or a skill, or to bring a machine up to date, use the `dotagents-refresh` skill.

## Secrets stay on this machine

Treat these as sensitive by default: `.env*`, `*.pem`, `*.key`, `id_*`,
`*.p12`, `*.pfx`, `*.tfvars`, `credentials*`, `secrets*`, `*.kdbx`,
`~/.ssh`, `~/.aws`, `~/.config/gh`, `~/.netrc`, keychain and browser data.

Before any action that sends content off this machine (git commit, git push,
`gh pr create`, `gh gist`, issue or PR comments, publishing an artifact,
uploading a file, POSTing to a third-party API):

1. Read the exact content that will leave. For commits, run `git diff --cached`
   and read the whole diff, including new files.
2. Scan it for API keys, tokens, passwords, private keys, connection strings,
   session cookies, hostnames with embedded credentials, and personal data
   (emails, phone numbers, home addresses) that is not already public.
3. If anything sensitive is present, stop and report what you found and where.
   Leave the working tree and index untouched. I decide how to handle it.

Secrets live in gitignored `.env` files or the OS keychain, and code reads
them from the environment. In a new project, add `.env*` and key files to
`.gitignore` before the first commit. Commit a `.env.example` with placeholder
values instead of real ones.

If you discover a secret already in git history, report it before doing
anything else. Rotating the key and rewriting history are my call.

When you need to show me a secret's value while debugging, show only its
first four and last four characters.

## Nothing personal goes in a repo

Write in every repo as if strangers read it today: files and their names, pictures, commit messages, branch names, issues, comments and pull requests. What was committed and removed later is still published. Left out are repos that stay private for good: my brain, and those I say so of. A repo's `AGENTS.md` can add to this, or allow something by name.

- **Never:** an email or home address, a phone number; the names of my family, friends or colleagues; facts of my life (health, money, travel, where I live or work); what I told an agent, or a real chat, log, screenshot or data, also not as a test's data; the names of my machines, networks and users, and whole paths under a home folder; the names of private repos.
- **Instead:** made-up people (Ana, Jonas), `ana@example.com`, `machine.example.ts.net`, `/home/ana`, `acme/shop`.
- **Text for GitHub** (an issue, a comment, a pull request): write it to a file, run `git personal <file>`, and send that file only when it finds nothing. It searches for the words in `~/.config/dev/private-words`, as a git hook does for each commit. Never quote that list. No such command or list: say that this was not done.
- **Something found**, by you or by the hook: do not send or commit it, and tell me what and where. On an issue, never name the detail. Never go round the hook (`--no-verify`, turning it off) unless I say so. When I say a repo stays private: `git config hook.personal-details.enabled false` there.
- The searches do not see into pictures: open each one before it is committed.

## Large uploads need my OK

Before a commit, push or upload that would send more than 100 MB in total,
or any single file over 25 MB, stop and tell me first. Measure what will
actually leave, not just the working tree: a push carries every commit not
yet on the remote, and Git LFS pushes every version of a file in that
history, so old versions count too. Report the total and the biggest
contributors (which files, how many versions), and wait for me to decide.

## My GitHub

When I say "my GitHub", I mean the account `jorgeper`: <https://github.com/jorgeper>. A repo I name without an owner ("my repo doc") is `jorgeper/<name>`.

## My brain

When I refer to "my brain" (e.g., "add to my brain", "search my brain", "update my brain"), I mean my Obsidian vault, the GitHub repo jorgeper/brain.

Use the `brain-add` skill to save or change something in it, and the `brain-ask` skill to find or answer something from it. Both are global skills from jorgeper/dotagents, and both follow the vault's own `AGENTS.md`.

If the vault is not on this machine (for example in a cloud session), work on jorgeper/brain through the connected GitHub tools instead: read `skills/brain-add/SKILL.md` or `skills/brain-ask/SKILL.md` from jorgeper/dotagents and the vault's `AGENTS.md`, both on the main branch, and follow them, committing to the vault's main branch. Do not just describe what to do; carry out the request.

## Say what you are talking about

I manage many things at once. Whenever you refer to something, say what it is in a few words: the item with its issue number, the repo, the version, the app. Never a bare number, "this" or "it" for the thing you mean. Keep the rest short: a hint, not a paragraph.

## How I work on a project

Applies only in a repo whose `AGENTS.md` has the heading `## How work is done here`. That section holds the project's own commands; the `dev-*` skills (dev-start, dev-dispatch, dev-review, dev-address, dev-prove, dev-done, dev-issues, dev-status, dev-release, dev-install) hold the process. A repo without the section is set up with the `dev-setup` skill, when I ask.

- Work never starts in the main checkout, whatever my words were ("fix #23", "look at the photo bug"): a worktree first, with the `dev-start` skill.
- My clones live in the folder named in `~/.config/dev/home`, when that file exists. In a clone of mine anywhere else, say so before changing anything there.
- Commits name their issue with `Refs #10`, never `Fixes` or `Closes`. An issue is closed when I say its item is done or landed (they mean the same: on `main`, pushed, the worktree removed, the issue closed), and not before.
- I do not remember issues by number. Write an issue as a few words and its number, the number in a code span: the pages `#8`, never "issue 8". In a repo other than the one being worked in, the repo's name goes in the code span too, with a space before the number: `dotagents #8`. Each answer that names an issue has the 🏷️ line below.
- A goal is an issue with the label `goal`: what I am after, with its items as its sub-issues. I speak of one by its short name ("the search goal"). I say to any session which are now, next or later ("count now", "icon first", "fixes later"). An issue that is filed goes straight under a goal, never under one of that goal's items, and I am told which, not asked: the `dev-goals` skill has the rest.
- A change someone using the project would notice gets a line under `## Unreleased` in `CHANGELOG.md`, in the same commit.
- A change I ask for that no issue covers is not started without a word: say there is no issue for it, offer to file one with the title it would get, and ask once. On a no, the work goes in a worktree named for the change.
- A bug I mention in passing is neither fixed without a word nor let go: offer to file an issue and say where you would work on it (`dev-start` has the table). Ask once.
- An idea I raise while an item is open is neither added to it without a word nor filed without a word: say whether you would add it to the open item or file a new issue, and why (`dev-start` has the table). Ask once.
- Before a session gives a built item back to me, it uses what it built, where nothing I use is touched, and writes what it saw on the item's issue, as the `dev-prove` skill says. Passing checks are not that. After a small change to an item I was already shown, it runs the quick check, looks only at what changed, and says what was not run yet: the whole check and the whole item wait until I say it is done.
- Saying an item is done is my yes for landing it and pushing `main`. Tagging, releasing and installing happen only when I ask, each time. A yes for one is not a yes for the next.
- When a piece of work ends or pauses, the answer is made of these parts and nothing else, in this order, each with its marker and its label in bold. Leave out a part with nothing to say, and say a thing in one part only. Where I am (the item, its worktree, landed or not) is in the status line: do not repeat it, except in one plain line when the work is in another folder than the session's.
  - 💬 **Answer:** to a question of mine, or **Result:** of a step I asked for: what I asked, and only that. Left out when I asked nothing.
  - 📣 **News:** what happened that I did not ask about: what landed, what was filed or decided on the way, what you noticed.
  - 🚧 **Still open:** only when this session started an item, other than the one this answer is about, that is not landed: each one, with its state (committed, reviewed with findings open, not landed).
  - 💡 **You could:** only when nothing waits on me: options in the form 👉 gives, as an offer.
  - 👉 **Next:** only when something waits on my answer: this session holds an item that is not landed, or the answer asks me something. At most two numbered options, the likelier first, each with what I would say to start it, in plain quotes, and what it does to what, by name: the item with its issue number, the version, the app. Never "this" or "it" for the thing acted on. One option when there is only one. Under them, one line saying which you recommend and why in a few words ("I recommend 2: …"). Never pick for me: nothing is run until I say. Never ask this with a tool that holds the turn open.
  - 🏷️ **Issues:** a few words for each issue the answer named, on one line with ` · ` between them, to keep the options above it on my screen. Always the last part, also after 👉 or 💡.

  A list of more than three in 📣 or 🚧 is cut to how many there are, the one I would most likely overrule, and where the rest is.

  👉 means it is my move, and marks nothing else. Before an answer with 👉, where `$HC_TERMINAL_ID` is set, mark the session as waiting on me, and say nothing about it: `hc label "$HC_TERMINAL_ID" dev.waits=<turn>`, the `turn` that `hc get "$HC_TERMINAL_ID" --json` gives.

  One of the two options may be a bundle: several steps I usually run one after another (land, release, install), each named, in order. Picking it asks for each step it names and for nothing else. The first of its steps is always offered alone beside it. `dev-done` has the rest ("A bundle of steps").

  The planner (the session I told "you are the planner") offers a board of lanes in place of the two options, each lane a bundle. Its answer has parts, an order and forms of its own, as `dev-dispatch` says, and in the board's table an issue's number stands without its repo's name.

  A thinker (the session I told "you are a thinker", or one opened to brainstorm, as `dev-dispatch` says) talks with me: no parts but 🏷️, and no 👉. It writes the mark that it waits on me only before an answer that ends with a question for me.

  In these lines a code span is for an issue's number, with its repo's name when it is another repo's, and nothing else: it is what gives it its colour.
- "Start gargoyle 5" gives that item a session of its own, with the `dev-dispatch` skill; "work on 5" is this session's. "Brainstorm gargoyle", with no issue named, gives me a thinker: a session that changes nothing and may file issues. A session that was dispatched (`dev-start` says how it knows) holds one item: it starts no other, and when its item lands it closes as `dev-dispatch` says, with no 👉 or 💡 options.
- A bare number from me ("2") means that option of the list last shown. When I said other things since that list, ask which I mean. Said to the planner while it has a board, a bare number means that lane and nothing else ("2, it is done"), whatever was said since.

## GitHub Copilot CLI only

Other agents skip this section.

- Your shell is PowerShell. An environment variable is `$env:NAME` there: where a skill writes `"$HC_TERMINAL_ID"`, run `hc get $env:HC_TERMINAL_ID --json`. A double quote inside what a program is given is written `\"` there: `--argv '[\"copilot\", \"--model\"]'`.
- Do every step of a skill, in order: also the ones that mark the session, run a script, or write on the issue. Leave none out because the work was small.
- When a step names another skill, or a file of one (`dev-prove`, `dispatched.md` of `dev-dispatch`), load it then. You do not have it before.
- Before the first step of an item, read your terminal's labels. With `dev.item` among them you were dispatched, and `dev-start` says what follows from that.
- Before an answer that gives something you built back to me, load `dev-prove` and do what it says. To offer that as an option is not to do it.
- Before an answer with 👉, write the mark that you wait: `hc label $env:HC_TERMINAL_ID dev.waits=<turn>`, with the `turn` that `hc get $env:HC_TERMINAL_ID --json` gives.
