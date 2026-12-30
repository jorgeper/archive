#!/usr/bin/env python3
"""What an item was worked on with, in one line for the comment its issue is closed with:

    Ran on Sonnet 5.6 at high. Light work, cranked up by the person.
    Ran on Sonnet 5.6 at medium in Copilot. Light work.

    python ran.py <the worktree's folder> <level> [<level> ...]

<level>   light, usual or hard, as an issue of the item says, or "unsaid" for one that does not say. One
          for each of its issues.

Run it before the item is on main: the item's commits are the ones that main does not have yet.

Nobody is asked, since a session may not know: the person can type /model in it. It is read from what Claude
Code keeps of each session on this machine, where every answer has the model and the effort it was given
with, and from what Copilot keeps of each of its own ($COPILOT_HOME, or ~/.copilot), where the session's
start and every change of its model have them. The sessions named are the ones that made the item's commits:
a commit belongs to the session that was running a command in that second, on that branch or with the
worktree's name in the command. A rebase keeps that second. A reviewer commits nothing, so it is not named.
Commits that no session is found for, made in another harness or by hand, are counted in the line: "Not
known for 2 of its 3 commits."

Why a session did not run as the rule says is in its first message, in one of the sentences of BY_PERSON. With no
such sentence there, after a /clear too, the line gives no reason.

It prints nothing on the output when no session is found (Codex did the work, say), and says why on
the error output. It writes nothing but the file of models.py, when that is not there yet.

Python 3.7, the standard library only. Read and written as UTF-8 bytes, whatever the code page.
"""
import collections
import datetime
import glob
import json
import os
import subprocess
import sys
import time

sys.dont_write_bytecode = True  # no __pycache__ in the installed skill's folder
import models

UNSAID = "unsaid"
# What the first message of a session ends with when the person said what this one runs on, and what the line
# says of it. SKILL.md has the same sentences ("Starting a session", step 5).
BY_PERSON = {
    "The person cranked this session up.": "cranked up by the person",
    "The person named what this session runs on.": "put on that by the person",
}


# A model's id as its harness has it, an effort, which is None where the file has none, and the harness.
Setting = collections.namedtuple("Setting", "id effort harness")
Setting.__new__.__defaults__ = (models.CLAUDE,)
# When an answer was given, and with what.
Answer = collections.namedtuple("Answer", "at setting")
# A command that may have made a commit of the item: from when to when it ran, and with what it was given.
Command = collections.namedtuple("Command", "began ended setting")
# What one file holds of the item: the session's first message, its answers on the branch, and its commands.
Session = collections.namedtuple("Session", "first answers commands")
# A session that made commits of the item: its first message, and what it ran on, in order and each once.
Worked = collections.namedtuple("Worked", "first settings")


class Unknown(Exception):
    """It cannot be told what the item ran on."""


# ---- the item ----

def git(folder, *args):
    try:
        done = subprocess.run(["git", "-C", folder] + list(args), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except OSError as e:
        raise Unknown("git cannot be run: %s" % e)
    if done.returncode:
        raise Unknown(done.stderr.decode("utf-8", "replace").strip())
    return done.stdout.decode("utf-8", "replace").strip()


def item(folder):
    """(its branch, the worktree's name, when each of its commits was made)"""
    slug = os.path.basename(git(folder, "rev-parse", "--show-toplevel"))
    branch = git(folder, "rev-parse", "--abbrev-ref", "HEAD")
    since = "main"
    # Asked a moment too late, when the item is on main already: main's own record says what it took in last.
    if (git(folder, "rev-parse", "main") == git(folder, "rev-parse", "HEAD")
            and git(folder, "reflog", "show", "main", "-1", "--format=%gs") == "merge %s: Fast-forward" % branch):
        since = "main@{1}"
    made = [int(at) for at in git(folder, "log", "--format=%at", "%s..HEAD" % since).split()]
    if not made:
        raise Unknown("%s has no commits that main does not have" % slug)
    return branch, slug, made


# ---- the sessions ----

def seconds(stamp):
    """A time as a session's file has it, "2026-12-24T20:43:10.123Z", in seconds."""
    at = datetime.datetime.strptime(stamp[:19], "%Y-%m-%dT%H:%M:%S")
    return at.replace(tzinfo=datetime.timezone.utc).timestamp()


def changed(since, root, *below):
    """The files below a folder, by a pattern, that changed since then."""
    for path in glob.glob(os.path.join(glob.escape(root), *below)):
        try:
            if os.path.getmtime(path) >= since:
                yield path
        except OSError:
            pass


def lines_of(path, slug):
    """The lines of a session's file, or None for one that cannot be read or does not name the item."""
    try:
        with open(path, "rb") as f:
            raw = f.read()
    except OSError:
        return None
    return raw.splitlines() if slug.encode("utf-8") in raw else None


def files(since):
    """The files of the sessions that did anything since then."""
    root = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")
    return changed(since, root, "projects", "*", "*.jsonl")


def read(path, branch, slug):
    """The Session of one file, or None when no command in it may have made a commit of the item."""
    lines = lines_of(path, slug)
    if lines is None:
        return None
    first, answers, commands, open_ones = None, [], [], {}
    for line in lines:
        try:
            entry = json.loads(line.decode("utf-8", "replace"))
            message, at = entry["message"], seconds(entry["timestamp"])
            content = message["content"]
        except (ValueError, KeyError, TypeError):
            continue  # not an answer and not a message, or cut short while it was written
        parts = [{"type": "text", "text": content}] if isinstance(content, str) else content
        parts = [part for part in parts if isinstance(part, dict)] if isinstance(parts, list) else []
        if entry.get("type") == "user":
            if first is None and not entry.get("isMeta"):
                first = " ".join(str(part.get("text")) for part in parts if part.get("type") == "text")
            for part in parts:
                if part.get("tool_use_id") in open_ones:
                    answer = open_ones.pop(part["tool_use_id"])
                    commands.append(Command(answer.at, at, answer.setting))
        elif entry.get("type") == "assistant" and models.CLAUDE_ID.match(str(message.get("model"))):
            # Any other name is no model of Claude's ("<synthetic>"), or one that is not for an issue to show.
            answer = Answer(at, Setting(message["model"], entry.get("effort")))
            here = entry.get("gitBranch") == branch
            if here:
                answers.append(answer)
            for part in parts:
                command = str((part.get("input") or {}).get("command", "")) if part.get("type") == "tool_use" else ""
                if "commit" in command and (here or slug in command):
                    open_ones[part.get("id")] = answer
    if os.path.basename(path) == "%s.jsonl" % os.environ.get("CLAUDE_CODE_SESSION_ID"):
        # The session that asks: the command it asks with is not over, and may have made the last commit.
        commands += [Command(answer.at, time.time(), answer.setting) for answer in open_ones.values()]
    return Session(first or "", answers, commands) if commands else None


def copilot_files(since):
    """The files of Copilot's sessions that did anything since then."""
    root = os.environ.get("COPILOT_HOME") or os.path.join(os.path.expanduser("~"), ".copilot")
    return changed(since, root, "session-state", "*", "events.jsonl")


def read_copilot(path, branch, slug):
    """The Session of one file of Copilot's, or None when no command in it may have made a commit of the item.
    Its form is Copilot's own: a line each for the session's start, a change of its model, what was said, and
    the start and the end of each command."""
    lines = lines_of(path, slug)
    if lines is None:
        return None
    first, answers, commands, open_ones = None, [], [], {}
    here, now = False, Setting(None, None, models.COPILOT)
    for line in lines:
        try:
            entry = json.loads(line.decode("utf-8", "replace"))
            kind, data = entry["type"], entry["data"]
            if kind == "session.start":
                context = data.get("context") or {}
                folder = str(context.get("cwd") or "").replace("\\", "/").rstrip("/")
                here = context.get("branch") == branch or os.path.basename(folder) == slug
                now = now._replace(id=data.get("selectedModel"), effort=data.get("reasoningEffort"))
            elif kind == "session.model_change":
                now = now._replace(id=data.get("newModel") or now.id, effort=data.get("reasoningEffort"))
            elif kind == "user.message":
                if first is None and data.get("content"):
                    first = str(data["content"])
            elif kind == "assistant.message":
                if here and isinstance(data.get("model"), str):
                    answers.append(Answer(seconds(entry["timestamp"]), now._replace(id=data["model"])))
            elif kind == "tool.execution_start":
                command = str((data.get("arguments") or {}).get("command", ""))
                model = data.get("model") or now.id
                if "commit" in command and (here or slug in command) and isinstance(model, str):
                    open_ones[data.get("toolCallId")] = Answer(seconds(entry["timestamp"]), now._replace(id=model))
            elif kind == "tool.execution_complete" and data.get("toolCallId") in open_ones:
                answer = open_ones.pop(data["toolCallId"])
                commands.append(Command(answer.at, seconds(entry["timestamp"]), answer.setting))
        except (ValueError, KeyError, TypeError, AttributeError):
            continue  # not a line of that form, or cut short while it was written
    if glob.glob(os.path.join(glob.escape(os.path.dirname(path)), "inuse.*.lock")):
        # A session that is open: a command of it that is not over may be the one that asks.
        commands += [Command(answer.at, time.time(), answer.setting) for answer in open_ones.values()]
    return Session(first or "", answers, commands) if commands else None


def sessions(branch, slug, made):
    """(a Worked for each session that made commits of the item, the first one first,
    how many commits no session was found for)"""
    known = [s for s in (read(path, branch, slug) for path in files(min(made))) if s]
    known += [s for s in (read_copilot(path, branch, slug) for path in copilot_files(min(made))) if s]
    theirs = {}  # the commands that made commits, by the place of their session in known
    unplaced = 0
    for at in made:
        # A commit's time is in whole seconds.
        around = [(i, command) for i, session in enumerate(known) for command in session.commands
                  if command.began - 1 <= at <= command.ended + 1]
        if around:
            i, command = min(around, key=lambda hit: hit[1].ended - hit[1].began)
            theirs.setdefault(i, []).append(command)
        else:
            unplaced += 1
    got = []
    for i, commands in sorted(theirs.items(), key=lambda item: min(command.began for command in item[1])):
        # What it did after its last commit, a question the person asked say, is not the item's.
        last = max(command.began for command in commands)
        did = [answer for answer in known[i].answers if answer.at <= last] + [Answer(c.began, c.setting) for c in commands]
        settings = []
        for answer in sorted(did, key=lambda answer: answer.at):
            if answer.setting not in settings:
                settings.append(answer.setting)
        got.append(Worked(known[i].first, settings))
    return got, unplaced


# ---- words ----

def named(settings, setting):
    """ "Opus 5.6 at high", and in another harness than Claude Code "Opus 5.6 at high in Copilot" """
    listed = models.model_named(settings, setting.id)
    name = models.name_of(settings, listed[1], setting.harness) if listed else setting.id
    text = "%s at %s" % (name, models.in_words(setting.effort)) if setting.effort else name
    return text + models.on_harness(settings, setting.harness, "in")


def why(session):
    """Why a session ran on that, when that is known to be no rule's: "cranked up by the person"."""
    said = [words for sentence, words in BY_PERSON.items() if sentence in session.first][:1]
    return ", then ".join(said + (["changed while it was open"] if len(session.settings) > 1 else []))


def work(levels):
    """How hard the work was said to be, in words."""
    by = [models.LEVELS.index("usual" if level == UNSAID else level) for level in levels]
    level = models.LEVELS[max(by)]
    if len(set(by)) > 1:
        return "%s work (the hardest of its %d issues)" % (level.capitalize(), len(levels))
    if set(levels) == {UNSAID}:
        return "Usual work (the issue%s not say)" % (" does" if len(levels) == 1 else "s do")
    return "%s work" % level.capitalize()


def line(settings, got, levels, commits, unplaced=0):
    """The line for the comment. `unplaced`: how many of the item's commits no session was found for."""
    says = work(levels)
    if len(got) == 1:
        reason = why(got[0])
        text = "Ran on %s. %s%s." % (all_of(settings, got[0]), says, ", " + reason if reason else "")
    else:
        text = "Ran in %d sessions: %s. %s." % (len(got), "; ".join(
            "on " + all_of(settings, s) + (", " + why(s) if why(s) else "") for s in got), says)
    if unplaced:
        text += " Not known for %d of its %d commits." % (unplaced, commits)
    elif settings["kinds"]["worker"] != models.PICKED and all(as_always(settings, s) for s in got):
        text += " Workers always run on that."
    return text


def as_always(settings, session):
    """Whether a session ran on what the workers are fixed on, all the time and with nothing said by the person."""
    harness = session.settings[0].harness
    try:
        rule = models.there(settings, harness, settings["kinds"]["worker"])[0]
    except (models.Refused, KeyError):
        return False
    return not why(session) and session.settings == [Setting(models.model_id(settings, rule["model"], harness), rule["effort"], harness)]


def all_of(settings, session):
    """What a session ran on: "Sonnet 5.6 at medium, then Opus 5.6 at high"."""
    return ", then ".join(named(settings, setting) for setting in session.settings)


def main(args):
    if len(args) < 2 or any(level not in models.LEVELS + (UNSAID,) for level in args[1:]):
        models.say(__doc__.strip(), sys.stderr)
        return 2
    try:
        settings, _ = models.load(models.models_path())
        branch, slug, made = item(args[0])
        got, unplaced = sessions(branch, slug, made)
        if not got:
            raise Unknown("no session of Claude Code or Copilot on this machine made its commits")
        models.say(line(settings, got, args[1:], len(made), unplaced))
        return 0
    except (Unknown, models.Refused, OSError) as e:
        models.say("Not known what it ran on: %s" % e, sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
