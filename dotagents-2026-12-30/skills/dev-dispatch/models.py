#!/usr/bin/env python3
"""What each kind of agent runs on, as data: ~/.config/dev/models.json.

A setting is a model with an effort. The workers, the sessions that write the code, may be picked in its
place, from how hard the work is: light, usual or hard. Which harness an agent is opened in, Claude Code or
Copilot, is set once for everything, and a repo may say otherwise.

    python models.py show                      what every kind runs on, and in which harness, in words
    python models.py argv <kind> [<level>]     what a session of that kind is opened with, as a JSON list:
                                               the harness, with the model and the effort always named
    python models.py argv <kind> --repo <repo>
                                               the same for a session that works in that repo: in the
                                               harness the repo says, or the one everything runs on
    python models.py argv <kind> --harness <harness>
                                               the same for one session the person named the harness for
    python models.py argv <kind> --no-message  the same for a session that is started by hand and gets no
                                               first message: without the word that takes one
    python models.py argv <kind> --model <model> --effort <effort>
                                               the same for one session the person named something for.
                                               Either may be left out, and nothing is written
    python models.py argv <kind> [<level>] --up
                                               the same for one session they said "crank it up" for: the
                                               same model, one step more effort. A --model may stand beside it
    python models.py set <kind> <model> [<effort>]     "releasers are always Sonnet"
    python models.py set <level> <model> [<effort>]    "light work runs on Haiku at high"
    python models.py set worker picked                 "workers are picked for me"
    python models.py on everything <harness>           "everything on copilot"
    python models.py on <repo> <harness>               "tofu on claude", whatever everything runs on
    python models.py on <repo> follows                 "tofu follows": what everything runs on, again
    python models.py fields                    what the file holds

<kind>    planner, thinker, worker, reviewer, or releaser, which stands for the other runners too.
<level>   light, usual or hard. For argv: of a worker, as its issue says. Left out, the work is usual.
<model>   opus, "Opus 5.6" or claude-opus-5-6. For argv also the whole id of one that is not listed.
<harness> claude or copilot, also "Claude Code" and "Copilot CLI".
<repo>    the repo's name, with or without its owner: tofu.
<effort>  low, medium, high, xhigh ("extra high") or max. Left out beside a model, it is the one that usual,
          light or hard work gives that model, the first in that order, and medium when none of them does.

A setting never has Fable above medium: set brings it down and says so. For one session argv takes what
the person named. "Crank it up" stops at extra high and leaves Fable as it is: argv then says so beside
the list, on the error output.

In Copilot a model runs as Copilot's version of it, with the same effort: Opus 5.6 as claude-opus-5.6. One that
Copilot does not have has another in its place, with an effort of its own: argv says that beside the list
too. A session that is open keeps what it was started with.

A session has its first message at its start, right after what argv prints: for Copilot the list ends
with the word that takes it. One in Copilot is started in its yolo mode, and asks before nothing.

The file is made by the first command that needs it. A page may write it too: whole, and in one step. One
that is not in order is refused and left as it is. The file is $DEV_MODELS when that is set, for a try
that must not touch the real one.

Python 3.7, the standard library only. Read and written as UTF-8 bytes, whatever the code page.
"""
import argparse
import copy
import json
import os
import re
import sys
import tempfile
import time

VERSION = 1
KINDS = ("planner", "thinker", "worker", "reviewer", "releaser")
LEVELS = ("light", "usual", "hard")
PICKED = {"picked": True}
# The one family there is a way to open a session for, and the harness that has its models as they are.
CLAUDE = "claude"
# The harness that has its own version of each of them.
COPILOT = "copilot"
# The id of one of its models, also of one that is not listed.
CLAUDE_ID = re.compile(r"^claude-[a-z0-9.-]+$")
# What a harness takes for a model that is not listed: Copilot has models of others too (gpt-6-luna).
ID = {CLAUDE: CLAUDE_ID, COPILOT: re.compile(r"^[a-z0-9]+(-[a-z0-9.]+)+$")}
# How a harness is started: the program, its words for the model and for the effort, and the word that
# takes a first message, for one that takes none without it.
STARTED = {CLAUDE: ("claude", "--model", "--effort", ()), COPILOT: ("copilot", "--model", "--reasoning-effort", ("-i",))}
# What its agent may do without asking, for each harness. This is the one place for it:
#   argv    what the harness is started with for it, after its model and its effort.
#   about   what the person is told of it, when something is turned to that harness.
# Claude Code goes by the person's own setting. Copilot is started in its yolo mode, as the person decided
# on 26 December 2026: it asks before nothing. Its checking mode, where a second model passes what it
# judges safe, can only be typed into it, and Claude Code's own guard stops a session that types that
# into another one.
MAY_DO = {
    CLAUDE: {"argv": (), "about": ""},
    COPILOT: {"argv": ("--allow-all",),
              "about": "An agent on Copilot is opened in yolo mode: it asks you before nothing, also not before a push "
                       "or before it deletes something."},
}
# What stands for all repos in the words of "on", and what takes back what a repo says.
EVERYTHING = "everything"
FOLLOWS = ("follows", "follow")


def on(model, effort):
    return {"model": model, "effort": effort}


# What the file starts with. The models of a family and its efforts are this script's: a newer model is
# changed here, and every file that names it by its word goes along.
START = {
    "version": VERSION,
    "kinds": {
        "planner": on("opus", "high"),
        "thinker": on("opus", "high"),
        "worker": PICKED,
        "reviewer": on("opus", "high"),
        "releaser": on("sonnet", "high"),
    },
    "families": {
        CLAUDE: {
            "name": "Claude Code",
            "light": on("sonnet", "medium"),
            "usual": on("opus", "medium"),
            "hard": on("opus", "high"),
            "efforts": ["low", "medium", "high", "xhigh", "max"],
            "models": {
                "fable": {"id": "claude-fable-5-2", "name": "Fable 5.2", "most": "medium",
                          "best": "the hardest and longest work; a weekly limit of its own"},
                "opus": {"id": "claude-opus-5-6", "name": "Opus 5.6", "best": "most work on code"},
                "sonnet": {"id": "claude-sonnet-5-6", "name": "Sonnet 5.6", "best": "quick, for work that is clear"},
                "haiku": {"id": "claude-haiku-5-5", "name": "Haiku 5.5", "best": "the quickest, for small checks"},
            },
        },
    },
    "runs_on": {"everything": CLAUDE, "repos": {}},
    # Filled in by hand, from what Copilot's help lists and what it took in a try, until the lists are read
    # from the programs. Its help does not list Opus 5.6 and Sonnet 5.6, and it takes both.
    "harnesses": {
        CLAUDE: {"name": "Claude Code"},
        COPILOT: {
            "name": "Copilot",
            "efforts": ["low", "medium", "high", "xhigh", "max"],
            "models": {
                "opus": {"id": "claude-opus-5.6", "name": "Opus 5.6"},
                "sonnet": {"id": "claude-sonnet-5.6", "name": "Sonnet 5.6"},
                "haiku": {"id": "claude-haiku-5.5", "name": "Haiku 5.5"},
            },
            "in_place": {"fable": on("opus", "high")},
            # For a page that opens an agent itself and runs no script: made from MAY_DO and STARTED.
            "argv": list(MAY_DO[COPILOT]["argv"] + STARTED[COPILOT][3]),
        },
    },
}
SCRIPTS_OWN = ("name", "efforts", "models")

FIELDS = """\
version    1.

kinds      what each kind of agent runs on: planner, thinker, worker, reviewer and releaser, which stands
           for the other runners too. All five are there. Each is a setting:
  model      a model of one of the families, by its word ("opus").
  effort     one of that family's efforts, and not above the model's "most".
           The worker's may be {"picked": true} in its place: from how hard the work is.

families   the families of models, by a word of their own. "claude" is the one that is filled in. Each:
  light, usual, hard
             a setting each, with a model of this family: what a worker that is picked runs on. They are
             kept while the workers are fixed.
  name       "Claude Code".            }  These three are the script's own for the family claude, which it
  efforts    the least first, with     }  puts right when it has newer ones. Whoever else writes the file
             medium among them.        }  leaves them as they are.
  models     by their word. Each:      }
    id         what the harness takes ("claude-opus-5-6").
    name       "Opus 5.6".
    best       what it is best at, in a few words.
    most       the highest effort it may have in a setting. Left out when it may have any. One session may
               have more, when the person named it for that one.

runs_on    which harness an agent is opened in. The person's, as kinds is:
  everything  the word of a harness: "claude" or "copilot". What holds where no repo says otherwise.
  repos       the repos that say otherwise, each by its name in small letters and without its owner, with
              the word of a harness: {"tofu": "copilot"}. A repo that follows is not in it. May be empty.

harnesses  the harnesses an agent can be opened in, by a word of their own: "claude" and "copilot". The
           script's own, all of it: it puts them right when it has newer ones, and whoever else writes the
           file leaves them as they are. Each:
  name       "Claude Code", "Copilot".
           One with nothing but a name runs every model as families has it. One with its own version of
           the models has these too:
  models     by the word the model has in families ("opus"). Each:
    id         what this harness takes ("claude-opus-5.6").
    name       "Opus 5.6".
  efforts    the efforts this harness takes, the least first.
  in_place   for a model of families that this harness does not have, by its word: the setting that runs
             in its place, a model of this harness with an effort. {"fable": {"model": "opus", "effort":
             "high"}}. Left out when it has them all.
           One that is started with more than its model and its effort has this too:
  argv       what comes after those two, in order: ["--allow-all", "-i"]. A first message comes right
             after it, and a session that gets none is started without its last word. A harness without
             it is started with its model, its effort and its first message.

A word names one model over all families. A setting holds for every harness: in a harness with models of
its own it runs as that one's version of its model, at the same effort, and as what in_place says for a
model that is not there. Whoever writes the file reads it right before, and changes only what the person
changed.
"""


class Refused(Exception):
    pass


class Overtaken(Exception):
    """Someone else, the settings page say, wrote the file since it was read."""


# ---- the file ----

def models_path():
    return os.environ.get("DEV_MODELS") or os.path.join(os.path.expanduser("~"), ".config", "dev", "models.json")


def raw_of(path):
    """What the file holds, or None when there is none."""
    try:
        with open(path, "rb") as f:
            return f.read()
    except FileNotFoundError:
        return None
    except OSError as e:
        raise Refused("%s cannot be read: %s" % (path, e))


def load(path):
    """The settings, in order, and what the file held. One that is not there is made, and one with older
    models put right."""
    raw = raw_of(path)
    if raw is None:
        settings, was = copy.deepcopy(START), None
    else:
        try:
            settings = json.loads(raw.decode("utf-8-sig"))
        except ValueError as e:
            raise Refused("%s is not JSON: %s" % (path, e))
        was = copy.deepcopy(settings)
        try:
            settings["families"][CLAUDE].update((k, copy.deepcopy(START["families"][CLAUDE][k])) for k in SCRIPTS_OWN)
            # A file from before there was a harness to choose: everything runs on Claude Code, as it did.
            settings.setdefault("runs_on", copy.deepcopy(START["runs_on"]))
            settings["harnesses"] = copy.deepcopy(START["harnesses"])
        except (KeyError, TypeError, AttributeError):
            pass  # check says what is wrong with it
    errs = check(settings)
    if errs:
        raise Refused("%s is not in order:\n  %s" % (path, "\n  ".join(errs)))
    if settings != was:
        try:
            raw = save(settings, path, raw)
        except Overtaken:
            return load(path)
        except (OSError, Refused) as e:
            # What was asked can be answered all the same.
            say("The file could not be written: %s" % e, sys.stderr)
    return settings, raw


def check(settings):
    """What is wrong with it, a line each."""
    if not isinstance(settings, dict):
        return ["it does not hold an object"]
    if settings.get("version") != VERSION:
        return ["version is %s, and this script knows %d" % (json.dumps(settings.get("version")), VERSION)]
    families, kinds = settings.get("families"), settings.get("kinds")
    if not isinstance(families, dict) or CLAUDE not in families:
        return ["families has to hold claude"]
    if not isinstance(kinds, dict):
        return ["kinds has to be an object"]
    errs, words = [], set()
    for word, family in families.items():
        where = "families.%s" % word
        if not _family(family):
            errs.append("%s has to have a name, efforts with medium among them, and models that each have an id and a name" % where)
            continue
        errs += ["%s.models.%s is in another family too" % (where, model) for model in family["models"] if model in words]
        words.update(family["models"])
    if errs:
        return errs
    for word, family in families.items():
        for level in LEVELS:
            errs += _setting("families.%s.%s" % (word, level), family.get(level), {word: family})
    for kind in KINDS:
        if kind != "worker" or kinds.get(kind) != PICKED:
            errs += _setting("kinds.%s" % kind, kinds.get(kind), families)
    errs += ["kinds.%s is no kind of agent" % kind for kind in kinds if kind not in KINDS]
    return errs + _harnesses(settings.get("harnesses"), settings.get("runs_on"))


def _harnesses(harnesses, runs_on):
    """What is wrong with the harnesses, and with which of them things run on."""
    if not isinstance(harnesses, dict) or CLAUDE not in harnesses:
        return ["harnesses has to hold claude"]
    errs = ["harnesses.%s has to have a name, with models of its own their ids and names, its efforts, and in_place "
            "with a model of its own and one of its efforts for each, and with argv its words" % word for word, harness in harnesses.items() if not _harness(harness)]
    if errs:
        return errs
    if not isinstance(runs_on, dict) or set(runs_on) != {"everything", "repos"} or not isinstance(runs_on["repos"], dict):
        return ['runs_on has to be {"everything": a harness, "repos": {a repo: a harness}}']
    said = [("everything", runs_on["everything"])] + [("repos.%s" % repo, word) for repo, word in runs_on["repos"].items()]
    errs = ["runs_on.%s is %s, and has to be one of %s" % (where, json.dumps(word), ", ".join(harnesses))
            for where, word in said if not isinstance(word, str) or word not in harnesses]
    return errs + ["runs_on.repos.%s has to be the repo's name in small letters, without its owner" % repo
                   for repo in runs_on["repos"] if not repo or repo != repo_named(repo)]


def _harness(harness):
    """Whether a harness can be read."""
    if not isinstance(harness, dict) or not isinstance(harness.get("name"), str):
        return False
    more = harness.get("argv", ["a word"])
    if not (isinstance(more, list) and bool(more) and all(isinstance(word, str) and word for word in more)):
        return False
    if "models" not in harness:
        return set(harness) <= {"name", "argv"}
    efforts, own, in_place = harness.get("efforts"), harness["models"], harness.get("in_place", {})
    return (isinstance(efforts, list) and bool(efforts) and all(isinstance(e, str) for e in efforts)
            and isinstance(own, dict) and bool(own)
            and all(isinstance(m, dict) and isinstance(m.get("id"), str) and isinstance(m.get("name"), str) for m in own.values())
            and isinstance(in_place, dict)
            and all(isinstance(s, dict) and set(s) == {"model", "effort"} and isinstance(s["model"], str) and s["model"] in own
                    and isinstance(s["effort"], str) and s["effort"] in efforts for s in in_place.values()))


def _family(family):
    """Whether its name, its efforts and its models can be read."""
    if not isinstance(family, dict) or not isinstance(family.get("name"), str):
        return False
    efforts, models = family.get("efforts"), family.get("models")
    return (isinstance(efforts, list) and "medium" in efforts and all(isinstance(e, str) for e in efforts)
            and isinstance(models, dict) and bool(models)
            and all(isinstance(m, dict) and isinstance(m.get("id"), str) and isinstance(m.get("name"), str)
                    and m.get("most", efforts[-1]) in efforts for m in models.values()))


def _setting(where, setting, families):
    if not isinstance(setting, dict) or set(setting) != {"model", "effort"}:
        return ["%s has to be a model and an effort%s" % (where, ', or {"picked": true}' if where == "kinds.worker" else "")]
    family = next((f for f in families.values() if isinstance(setting["model"], str) and setting["model"] in f["models"]), None)
    if family is None:
        return ["%s.model is %s, and has to be one of %s" % (
            where, json.dumps(setting["model"]), ", ".join(m for f in families.values() for m in f["models"]))]
    if setting["effort"] not in family["efforts"]:
        return ["%s.effort is %s, and has to be one of %s" % (where, json.dumps(setting["effort"]), ", ".join(family["efforts"]))]
    if capped(family, setting["model"], setting["effort"]) != setting["effort"]:
        model = family["models"][setting["model"]]
        return ["%s has %s at %s, and a setting has it at %s at most" % (where, model["name"], in_words(setting["effort"]), model["most"])]
    return []


def save(settings, path, read):
    """Write it whole, or not at all: beside the file, then put in its place in one step. `read`: what the
    file held when the settings were read. Overtaken when it holds something else by now. Gives what was written."""
    folder = os.path.dirname(os.path.abspath(path))
    os.makedirs(folder, exist_ok=True)
    raw = (json.dumps(settings, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    fd, tmp = tempfile.mkstemp(dir=folder, prefix=".models-", suffix=".tmp")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(raw)
        if raw_of(path) != read:
            raise Overtaken()
        _replace(tmp, path)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise
    return raw


def _replace(tmp, path, tries=20, wait=0.1):
    """On Windows this fails while a reader has the old file open: try again for a couple of seconds."""
    for left in range(tries - 1, -1, -1):
        try:
            os.replace(tmp, path)
            return
        except PermissionError as e:
            if not left:
                raise Refused("%s could not be written, something holds it open: %s" % (path, e))
            time.sleep(wait)


# ---- models and efforts ----

def capped(family, model, effort):
    """The effort a setting may have for a model: the one asked for, or the most it may have."""
    most = family["models"][model].get("most", family["efforts"][-1])
    return min(effort, most, key=family["efforts"].index)


def model_named(settings, named):
    """(the family's word, the model's word) for "opus", "Opus 5.6" or "claude-opus-5-6", and for what a
    harness calls its version of it: "Opus 5.6", "claude-opus-5.6". None for no such."""
    low = named.strip().lower()
    for word, family in settings["families"].items():
        for model, about in family["models"].items():
            theirs = [h["models"][model] for h in settings["harnesses"].values() if model in h.get("models", {})]
            if low == model.lower() or any(low in (m["name"].lower(), m["id"].lower()) for m in [about] + theirs):
                return word, model
    return None


def effort_named(family, named):
    effort = re.sub(r"[\s-]+", " ", named.strip().lower())
    effort = "xhigh" if effort in ("extra high", "x high") else effort
    if effort not in family["efforts"]:
        raise Refused("%s is no effort of %s: %s" % (named, family["name"], ", ".join(family["efforts"])))
    return effort


def effort_of(family, model):
    """The effort of a model that was named alone."""
    return next((family[level]["effort"] for level in ("usual", "light", "hard") if family[level]["model"] == model),
                capped(family, model, "medium"))


def rule(settings, kind, level=None):
    """The setting a session of a kind goes by."""
    if level and kind != "worker":
        raise Refused("only a worker is picked by how hard the work is, and no %s" % kind)
    setting = settings["kinds"][kind]
    return settings["families"][CLAUDE][level or "usual"] if setting == PICKED else setting


def no_such_model(settings, named):
    return Refused("%s is no model that is known: %s" % (
        named, ", ".join(about["name"] for family in settings["families"].values() for about in family["models"].values())))


def found(settings, named, harness=CLAUDE):
    """(the family's word, the model's word) of a model that is named for one session. One that is not
    listed, an older one say, is named by its whole id as its harness takes it, which then stands for its word."""
    if model_named(settings, named):
        return model_named(settings, named)
    if not ID[harness].match(named):
        raise no_such_model(settings, named)
    return CLAUDE, named


def for_one(settings, setting, model=None, effort=None, harness=CLAUDE):
    """What one session runs on: `setting`, with what the person named for it in its place."""
    word, short = found(settings, model or setting["model"], harness)
    family = settings["families"][word]
    if effort:
        return on(short, effort_named(family, effort))
    if not model:
        return on(short, setting["effort"])
    return on(short, effort_of(family, short) if short in family["models"] else "medium")


def cranked(settings, setting, harness=CLAUDE):
    """(the setting with the same model and one step more effort, ""), or (it as it is, why) where "crank it
    up" does nothing: on a model that has a most in a setting, and from extra high on. `setting`: what it
    comes to in `harness`, whose efforts are the steps."""
    word, short = found(settings, setting["model"], harness)
    family = settings["families"][word]
    efforts = settings["harnesses"][harness].get("efforts", family["efforts"])
    name, at = name_of(settings, short, harness), in_words(setting["effort"])
    if "most" in family["models"].get(short, {}):
        return setting, "%s stays at %s: it runs on more only when the person names the effort." % (name, at)
    if setting["effort"] not in efforts:
        return setting, "%s is at %s, which is no step of %s." % (name, at, harness_name(settings, harness))
    step = efforts.index(setting["effort"]) + 1
    if step > efforts.index("xhigh" if "xhigh" in efforts else efforts[-1]):
        more = " Max has to be named." if step < len(efforts) else ""
        return setting, '%s is at %s, and "crank it up" goes no further.%s' % (name, at, more)
    return on(short, efforts[step]), ""


# ---- harnesses ----

def repo_named(named):
    """A repo as the file names it: "tofu" for "Tofu" and for "someone/tofu"."""
    return named.strip().lower().rstrip("/").rsplit("/", 1)[-1]


def harness_named(settings, named):
    """The word of a harness for "copilot", "Copilot CLI", "GitHub Copilot", "claude" or "Claude Code"."""
    low = re.sub(r"^github ", "", " ".join(named.lower().split()))
    for word, harness in settings["harnesses"].items():
        if low in (word, harness["name"].lower(), word + " cli"):
            return word
    raise Refused("%s is no harness that is known: %s" % (named, ", ".join(h["name"] for h in settings["harnesses"].values())))


def harness_name(settings, harness):
    """What a harness is called: "Claude Code", "Copilot"."""
    return settings["harnesses"][harness]["name"]


def on_harness(settings, harness, word):
    """What is said of the harness after what a session runs on: " on Copilot" with the word "on". Nothing for
    Claude Code, which is not named: neither in a lane's row, nor in the line of what an item ran on."""
    return "" if harness == CLAUDE else " %s %s" % (word, harness_name(settings, harness))


def harness_of(settings, repo=None):
    """The harness a session that works in a repo is opened in: what the repo says, or what everything runs
    on. With no repo, a thinker with none or the planner, it is what everything runs on."""
    runs_on = settings["runs_on"]
    return runs_on["repos"].get(repo_named(repo) if repo else "", runs_on["everything"])


def there(settings, harness, setting):
    """(what a setting comes to in a harness, what to say of it or ""). In a harness with models of its own
    a model runs as that one's version of it, and one it does not have as what stands in its place."""
    own = settings["harnesses"][harness]
    model, effort = setting["model"], setting["effort"]
    if "models" not in own:
        return setting, ""
    if model in own.get("in_place", {}):
        came = dict(own["in_place"][model])
        return came, _in_place(settings, harness, model, came)
    if model not in own["models"] and model_named(settings, model):
        raise Refused("%s is not on %s, and nothing is set to run in its place" % (name_of(settings, model), own["name"]))
    if effort in own["efforts"]:
        return setting, ""
    came = on(model, _effort_there(settings, own, effort))
    return came, "%s has no %s: %s." % (own["name"], in_words(effort), setting_in_words(settings, came, harness))


def _in_place(settings, harness, model, came, how=""):
    """What to say of a model that a harness does not have, and of what runs in its place. `how`: why that
    is not at the effort the harness sets for it, as the end of the sentence."""
    return "%s is not on %s: it runs on %s at %s there%s." % (
        name_of(settings, model), harness_name(settings, harness), name_of(settings, came["model"], harness), in_words(came["effort"]), how)


def _effort_there(settings, own, effort):
    """The effort of a harness that is nearest below one it does not have, or its least."""
    order = settings["families"][CLAUDE]["efforts"]
    below = [e for e in own["efforts"] if e in order and effort in order and order.index(e) < order.index(effort)]
    return max(below, key=order.index) if below else own["efforts"][0]


def one_there(settings, harness, setting, model=None, effort=None, up=False):
    """(what one session runs on in a harness, what to say of it or "", why "crank it up" did nothing or ""):
    `setting`, with what the person named for it in its place, as it comes to there. An effort they named
    holds, also for a model that runs in the place of another, and `up` is one step from what it comes to
    there. What is said of such a model names the effort the session has."""
    one = for_one(settings, setting, model, effort, harness)
    came, note = there(settings, harness, one)
    how, why_not = "", ""
    if effort and came["effort"] != one["effort"]:
        came, how = there(settings, harness, on(came["model"], one["effort"]))[0], ", as the person named it"
    if up:
        stepped, why_not = cranked(settings, came, harness)
        if stepped != came:
            came, how = stepped, ", one step up"
    if how and one["model"] in settings["harnesses"][harness].get("in_place", {}):
        note = _in_place(settings, harness, one["model"], came, how)
    return came, note, why_not


def opened_on(settings, setting, harness=CLAUDE, first=True):
    """What a harness is started with for a session that runs on `setting`, which is what it comes to there.
    `first`: its first message comes right after the list. Without one, the word that takes it is left out."""
    if harness not in settings["harnesses"] or harness not in STARTED:
        raise Refused("no session is opened in %s from here: %s" % (harness, ", ".join(h for h in settings["harnesses"] if h in STARTED)))
    word, short = found(settings, setting["model"], harness)
    family = settings["families"][word]
    if word != CLAUDE:
        raise Refused("a session on %s cannot be opened from here yet" % family["name"])
    program, for_model, for_effort, for_first = STARTED[harness]
    return ([program, for_model, model_id(settings, short, harness), for_effort, effort_named(family, setting["effort"])]
            + list(MAY_DO[harness]["argv"]) + list(for_first if first else ()))


def argv(settings, kind, level=None, model=None, effort=None, up=False, repo=None, harness=None, first=True):
    """(what a session is opened with, what to say beside it or ""). `model` and `effort`: what the person
    named for this one. `up`: they said to crank it up. `repo`: the one it works in. `harness`: the one they
    named for this one, which holds over the repo's."""
    harness = harness_named(settings, harness) if harness else harness_of(settings, repo)
    setting, note, why_not = one_there(settings, harness, rule(settings, kind, level), model, effort, up)
    return opened_on(settings, setting, harness, first), " ".join(filter(None, [note, why_not]))


def change_harness(settings, where, harness):
    """Say which harness everything runs on, or a repo, in place. `harness`: its name, or "follows" for a
    repo. Gives (the repo, or None for everything; what it was, a harness's word or None)."""
    runs_on = settings["runs_on"]
    if where.strip().lower() == EVERYTHING:
        if harness.strip().lower() in FOLLOWS:
            raise Refused("everything has nothing to follow: on everything claude, or on everything copilot")
        was, runs_on["everything"] = runs_on["everything"], harness_named(settings, harness)
        return None, was
    repo = repo_named(where)
    if not re.match(r"^[a-z0-9._-]+$", repo):
        raise Refused("%s is no name of a repo" % where)
    was = runs_on["repos"].pop(repo, None)
    if harness.strip().lower() not in FOLLOWS:
        runs_on["repos"][repo] = harness_named(settings, harness)
    return repo, was


def place(settings, what, model):
    """Where the setting of a kind stands, or of a level: in the family that the model is of."""
    if what not in LEVELS:
        return settings["kinds"]
    return settings["families"][(model_named(settings, model) or (CLAUDE,))[0]]


def change(settings, what, model, effort=None):
    """Set a kind or a level, in place. Gives what to say of it besides, or an empty text."""
    if model.strip().lower() == "picked":
        if what != "worker" or effort:
            raise Refused("only the workers can be picked, and then without an effort: set worker picked")
        settings["kinds"]["worker"] = dict(PICKED)
        return ""
    found = model_named(settings, model)
    if not found:
        raise no_such_model(settings, model)
    word, short = found
    family = settings["families"][word]
    asked = effort_named(family, effort) if effort else effort_of(family, short)
    setting = on(short, capped(family, short, asked))
    place(settings, what, model)[what] = setting
    if setting["effort"] == asked:
        return ""
    return "%s stops at %s in a setting: more is only for one session that the person names it for." % (
        family["models"][short]["name"], in_words(setting["effort"]))


# ---- words ----

def in_words(effort):
    return "extra high" if effort == "xhigh" else effort


def _about(settings, model, harness):
    """What is known of a model as a harness has it, or as its family does. None for one that is not listed."""
    own = settings["harnesses"].get(harness, {}).get("models", {})
    return own.get(model) or next((f["models"][model] for f in settings["families"].values() if model in f["models"]), None)


def name_of(settings, model, harness=CLAUDE):
    """What a model is called: "Opus 5.6", and what a harness calls its version of it. One that is not listed is called by its id."""
    return (_about(settings, model, harness) or {"name": model})["name"]


def model_id(settings, model, harness=CLAUDE):
    """What the harness takes for a model. One that is not listed is named by its id already."""
    return (_about(settings, model, harness) or {"id": model})["id"]


def setting_in_words(settings, setting, harness=CLAUDE):
    """A setting in words: "Opus 5.6, high"."""
    return "%s, %s" % (name_of(settings, setting["model"], harness), in_words(setting["effort"]))


def elsewhere(settings):
    """The harnesses with models of their own that something runs on, by what the person set."""
    runs_on = settings["runs_on"]
    used = [runs_on["everything"]] + list(runs_on["repos"].values())
    return [word for word, harness in settings["harnesses"].items() if "models" in harness and word in used]


def _there_too(settings, setting):
    """What a setting comes to in the other harnesses that are used, as the end of its line."""
    said = ""
    for harness in elsewhere(settings):
        try:
            came = setting_in_words(settings, there(settings, harness, setting)[0], harness)
        except Refused:
            came = "not there"
        said += ". On %s: %s" % (harness_name(settings, harness), came)
    return said


def show(settings):
    kinds, picked = settings["kinds"], settings["kinds"]["worker"] == PICKED
    lines = ["Everything runs on %s." % harness_name(settings, harness_of(settings))]
    lines += ["%s runs on %s." % (repo, harness_name(settings, word)) for repo, word in sorted(settings["runs_on"]["repos"].items())]
    for kind in KINDS:
        also = " and the other runners" if kind == "releaser" else ""
        lines.append("%s%s: %s" % (kind.capitalize(), also, "picked, from how hard the work is" if kinds[kind] == PICKED
                                   else setting_in_words(settings, kinds[kind]) + _there_too(settings, kinds[kind])))
        if kind == "worker":
            lines.append("  An issue says which it is, and one that does not is usual:" if picked else
                         "  Kept, and not used while the workers are fixed:")
            for word, family in settings["families"].items():
                of = "" if len(settings["families"]) == 1 else " of %s" % family["name"]
                lines += ["  %s work%s: %s%s" % (level.capitalize(), of, setting_in_words(settings, family[level]), _there_too(settings, family[level]))
                          for level in LEVELS]
    return "\n".join(lines)


# True until jackrabbit reads the file: it goes with the last lists in SKILL.md.
PLUS_START = '"+ Start" in jackrabbit does not follow this yet.'
# Which harness is another matter: jackrabbit reads runs_on in the file, from the release named here on.
PLUS_START_ON = '"+ Start" in jackrabbit follows this from the jackrabbit release after 2.8.0.'


def answer(settings, what, setting, was):
    """What to say of a change: the setting there is now, and the one before it."""
    before = "" if was == setting else " It was %s." % ("picked" if was == PICKED else setting_in_words(settings, was))
    if what in LEVELS:
        line = "%s work is set to %s.%s" % (what.capitalize(), setting_in_words(settings, setting), before)
        if settings["kinds"]["worker"] != PICKED:
            return line + " It is kept and not used now: the workers are fixed on %s." % setting_in_words(settings, settings["kinds"]["worker"])
        return line + " It holds from the next worker on. " + PLUS_START
    if setting == PICKED:
        return "Workers are picked from how hard the work is, from the next one on.%s %s" % (before, PLUS_START)
    if what == "planner":
        line = "The next planner is to run on %s.%s The one that is open keeps what it started with." % (setting_in_words(settings, setting), before)
        if setting["model"] in settings["families"][CLAUDE]["models"]:
            opened_with, note = argv(settings, "planner", first=False)
            line += " No session opens a planner, so start it in a new tab with: %s%s" % (" ".join(opened_with), note and ". " + note)
        return line + "\n" + PLUS_START
    also = " and the other runners" if what == "releaser" else ""
    line = "%ss%s always run on %s, from the next one on.%s One that is open keeps what it started with." % (
        what.capitalize(), also, setting_in_words(settings, setting), before)
    return line + " " + PLUS_START if what in ("thinker", "worker") else line


def answer_on(settings, repo, was):
    """What to say of a change of the harness: of everything, or of a repo (`repo`). `was`: change_harness's."""
    runs_on, now = settings["runs_on"], harness_of(settings, repo)
    name, name_was = harness_name(settings, now), was and harness_name(settings, was)
    if repo is None:
        lines = ["Everything runs on %s, from the next agent on.%s" % (name, "" if was == now else " It was %s." % name_was)]
        others = ["%s on %s" % (r, harness_name(settings, word)) for r, word in sorted(runs_on["repos"].items())]
        if others:
            lines.append("A repo that says otherwise keeps that: %s." % ", ".join(others))
    elif repo in runs_on["repos"]:
        lines = ["%s runs on %s, whatever everything runs on, from the next agent on.%s" % (
            repo, name, "" if was == now else " It %s." % (
                "was %s" % name_was if was else "followed everything: %s" % harness_name(settings, harness_of(settings))))]
    else:
        lines = ["%s follows again, from the next agent on: %s, as everything.%s" % (
            repo, name, " It was %s." % name_was if was else " It did before too.")]
    lines.append("An agent that is open keeps what it was started with, the planner too.")
    if "models" in settings["harnesses"][now]:
        said = set()
        for kind in KINDS:
            for setting in ([settings["families"][CLAUDE][level] for level in LEVELS] if settings["kinds"][kind] == PICKED else [settings["kinds"][kind]]):
                try:
                    said.add(there(settings, now, setting)[1])
                except Refused as e:
                    said.add("%s." % e)
        lines += sorted(filter(None, said))
        lines.append("There each kind runs on %s's version of its model, at the same effort: what runs on what says which." % name)
    if MAY_DO[now]["about"]:
        lines.append(MAY_DO[now]["about"])
    return "\n".join(lines + [PLUS_START_ON])


def _put(path, make, tries):
    """Make one change in the file, and give what `make` says of it. Made again on what the file holds by
    then when someone else wrote it meanwhile, so that neither change is lost."""
    for _ in range(tries):
        settings, read = load(path)
        said = make(settings)
        try:
            save(settings, path, read)
        except Overtaken:
            continue
        return said
    raise Refused("%s is written by something else all the time" % path)


def put_on(path, where, harness, tries=10):
    """Say which harness everything runs on, or a repo, in the file, and give what to say of it."""
    return _put(path, lambda settings: answer_on(settings, *change_harness(settings, where, harness)), tries)


def say(text, to=None):
    to = to or sys.stdout
    to.buffer.write((text + "\n").encode("utf-8"))
    to.buffer.flush()


def put_in(path, what, model, effort, tries=10):
    """Set a kind or a level in the file, and give what to say of it."""
    def make(settings):
        at = place(settings, what, model)
        was = at[what]
        besides = change(settings, what, model, effort)
        return " ".join(filter(None, [answer(settings, what, at[what], was), besides]))

    return _put(path, make, tries)


def main(args):
    if not args or args[0] in ("-h", "--help", "help"):
        say(__doc__.strip())
        return 0 if args else 2
    parser = argparse.ArgumentParser(prog="models.py", add_help=False)
    commands = parser.add_subparsers(dest="command", metavar="show, argv, set, on or fields")
    commands.add_parser("show", add_help=False)
    commands.add_parser("fields", add_help=False)
    opened = commands.add_parser("argv", add_help=False, allow_abbrev=False)
    opened.add_argument("kind", choices=KINDS)
    opened.add_argument("level", nargs="?", choices=LEVELS)
    opened.add_argument("--model")
    opened.add_argument("--repo")
    opened.add_argument("--harness")
    opened.add_argument("--no-message", action="store_true")
    more = opened.add_mutually_exclusive_group()
    more.add_argument("--effort")
    more.add_argument("--up", action="store_true")
    put = commands.add_parser("set", add_help=False)
    put.add_argument("what", choices=KINDS + LEVELS)
    put.add_argument("model")
    put.add_argument("effort", nargs="*")
    turned = commands.add_parser("on", add_help=False)
    turned.add_argument("where")
    turned.add_argument("harness", nargs="+")
    got = parser.parse_args(args)
    if got.command == "fields":
        say(FIELDS.rstrip())
        return 0
    path = models_path()
    try:
        if got.command == "set":
            say(put_in(path, got.what, got.model, " ".join(got.effort)))
            return 0
        if got.command == "on":
            say(put_on(path, got.where, " ".join(got.harness)))
            return 0
        settings, _ = load(path)
        if got.command == "show":
            say(show(settings))
        else:
            opened_with, why_not = argv(settings, got.kind, got.level, got.model, got.effort, got.up, got.repo, got.harness, not got.no_message)
            if why_not:
                say(why_not, sys.stderr)
            say(json.dumps(opened_with))
        return 0
    except (Refused, OSError) as e:
        # Not on the output: what argv prints there is given on as it is.
        say("Refused, and nothing was changed: %s" % e, sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
