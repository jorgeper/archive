import copy
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
SKILL = HERE / "skills" / "dev-dispatch"
SCRIPT = SKILL / "models.py"

# No __pycache__ beside the script: install.sh copies the whole folder to a machine.
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("models", str(SCRIPT))
models = importlib.util.module_from_spec(spec)
spec.loader.exec_module(models)

OPUS, SONNET, FABLE, HAIKU = "claude-opus-5-6", "claude-sonnet-5-6", "claude-fable-5-2", "claude-haiku-5-5"


def opened(model, effort):
    return ["claude", "--model", model, "--effort", effort]


def copilot(model, effort):
    return ["copilot", "--model", model, "--reasoning-effort", effort, "--allow-all", "-i"]


def on_copilot(**repos):
    """The settings with everything on Copilot, and the repos that say otherwise."""
    s = copy.deepcopy(models.START)
    s["runs_on"] = {"everything": "copilot", "repos": dict(repos)}
    return s


def with_codex():
    """The settings with a second family, as a later version would have it."""
    s = copy.deepcopy(models.START)
    s["families"]["codex"] = {
        "name": "Codex", "efforts": ["low", "medium", "high"],
        "models": {"luna": {"id": "luna-1", "name": "Luna"}, "sol": {"id": "sol-1", "name": "Sol"}},
        "light": models.on("luna", "medium"), "usual": models.on("sol", "medium"), "hard": models.on("sol", "high")}
    return s


class Rules(unittest.TestCase):
    def setUp(self):
        self.s = copy.deepcopy(models.START)

    def test_what_it_starts_with(self):
        self.assertEqual(models.check(self.s), [])
        for args, want in ((("planner",), opened(OPUS, "high")), (("thinker",), opened(OPUS, "high")),
                           (("reviewer",), opened(OPUS, "high")), (("releaser",), opened(SONNET, "high")),
                           (("worker",), opened(OPUS, "medium")), (("worker", "light"), opened(SONNET, "medium")),
                           (("worker", "usual"), opened(OPUS, "medium")), (("worker", "hard"), opened(OPUS, "high"))):
            self.assertEqual(models.argv(self.s, *args)[0], want, args)

    def test_a_fixed_worker_is_the_same_for_all_work_and_the_table_is_kept(self):
        models.change(self.s, "worker", "opus", "high")
        for level in (None,) + models.LEVELS:
            self.assertEqual(models.argv(self.s, "worker", level)[0], opened(OPUS, "high"))
        self.assertEqual(self.s["families"], models.START["families"])
        models.change(self.s, "worker", "picked")
        self.assertEqual(self.s, models.START)

    def test_only_workers_are_picked(self):
        for what in ("reviewer", "light"):
            with self.assertRaises(models.Refused):
                models.change(self.s, what, "picked")
        with self.assertRaises(models.Refused):
            models.argv(self.s, "thinker", "light")

    def test_a_model_named_alone_has_the_effort_the_table_gives_it(self):
        models.change(self.s, "releaser", "sonnet")
        self.assertEqual(self.s["kinds"]["releaser"], models.on("sonnet", "medium"))
        models.change(self.s, "usual", "opus", "high")
        models.change(self.s, "reviewer", "opus")
        self.assertEqual(self.s["kinds"]["reviewer"], models.on("opus", "high"))
        models.change(self.s, "light", "haiku")
        self.assertEqual(self.s["families"]["claude"]["light"], models.on("haiku", "medium"))

    def test_a_setting_never_has_fable_above_medium(self):
        for what in models.KINDS + models.LEVELS:
            besides = models.change(self.s, what, "fable", "max")
            self.assertIn("Fable 5.2 stops at medium", besides)
        self.assertEqual(models.check(self.s), [])
        self.assertEqual(models.change(self.s, "planner", "fable", "low"), "")
        self.s["kinds"]["planner"]["effort"] = "high"
        self.assertEqual(models.check(self.s), ["kinds.planner has Fable 5.2 at high, and a setting has it at medium at most"])

    def test_one_session_has_what_the_person_named(self):
        for kind, model, effort, want in (
                ("worker", "fable", None, opened(FABLE, "medium")), ("worker", "fable", "high", opened(FABLE, "high")),
                ("worker", None, "extra high", opened(OPUS, "xhigh")), ("thinker", "Opus 5.6", None, opened(OPUS, "medium")),
                ("reviewer", "sonnet", "max", opened(SONNET, "max")), ("releaser", None, "low", opened(SONNET, "low")),
                ("worker", HAIKU, None, opened(HAIKU, "medium")), ("worker", "claude-opus-5-5", None, opened("claude-opus-5-5", "medium"))):
            self.assertEqual(models.argv(self.s, kind, None, model, effort)[0], want)
        self.assertEqual(self.s, models.START)

    def test_crank_it_up_is_one_step_more_on_the_same_model(self):
        for setting, want in ((("opus", "medium"), ("opus", "high")), (("opus", "high"), ("opus", "xhigh")), (("haiku", "low"), ("haiku", "medium")),
                              (("claude-opus-5-5", "medium"), ("claude-opus-5-5", "high"))):
            self.assertEqual(models.cranked(self.s, models.on(*setting)), (models.on(*want), ""))
        for setting, why in ((("opus", "xhigh"), "Opus 5.6 is at extra high, and \"crank it up\" goes no further. Max has to be named."),
                             (("opus", "max"), "Opus 5.6 is at max, and \"crank it up\" goes no further."),
                             (("fable", "low"), "Fable 5.2 stays at low"), (("fable", "medium"), "Fable 5.2 stays at medium")):
            same, said = models.cranked(self.s, models.on(*setting))
            self.assertEqual(same, models.on(*setting))
            self.assertTrue(said.startswith(why), said)
            self.assertEqual("Max" in said, setting[1] == "xhigh")
        # A family without extra high goes to its last.
        self.assertEqual(models.cranked(with_codex(), models.on("sol", "medium"))[0], models.on("sol", "high"))
        self.assertIn("goes no further", models.cranked(with_codex(), models.on("sol", "high"))[1])

    def test_what_is_no_model_or_no_effort_is_refused(self):
        for model, effort in (("gemini", None), ("opus", "very"), ("--opus", None)):
            with self.assertRaises(models.Refused):
                models.argv(self.s, "worker", None, model, effort)
            with self.assertRaises(models.Refused):
                models.change(self.s, "worker", model, effort)
        # A rule only has a model that is listed: the words of the file are the listed ones.
        with self.assertRaises(models.Refused):
            models.change(self.s, "worker", "claude-opus-5-5")

    def test_there_is_room_for_another_family(self):
        s = with_codex()
        self.assertEqual(models.check(s), [])
        models.change(s, "light", "luna", "low")
        self.assertEqual(s["families"]["codex"]["light"], models.on("luna", "low"))
        self.assertEqual(s["families"]["claude"]["light"], models.on("sonnet", "medium"))
        self.assertIn("Light work of Codex: Luna, low", models.show(s))
        models.change(s, "reviewer", "sol", "high")
        self.assertEqual(models.check(s), [])
        with self.assertRaises(models.Refused):
            models.argv(s, "reviewer")
        s["families"]["claude"]["light"] = models.on("sol", "medium")
        self.assertEqual(len(models.check(s)), 1)

    def test_what_is_wrong_is_said(self):
        def bad(change):
            s = with_codex()
            change(s)
            errs = models.check(s)
            self.assertTrue(errs)
            return "\n".join(errs)

        self.assertIn("version", bad(lambda s: s.update(version=2)))
        self.assertIn("kinds.thinker", bad(lambda s: s["kinds"].pop("thinker")))
        self.assertIn("kinds.thinker", bad(lambda s: s["kinds"].update(thinker={"picked": True})))
        self.assertIn("kinds.cook", bad(lambda s: s["kinds"].update(cook=models.on("opus", "low"))))
        self.assertIn("kinds.worker.model", bad(lambda s: s["kinds"].update(worker=models.on(["opus"], "low"))))
        self.assertIn("kinds.worker.effort", bad(lambda s: s["kinds"].update(worker=models.on("sol", "max"))))
        self.assertIn("families.claude.hard", bad(lambda s: s["families"]["claude"].pop("hard")))
        self.assertIn("families.codex", bad(lambda s: s["families"].update(codex=[])))
        self.assertIn("medium", bad(lambda s: s["families"]["codex"].update(efforts=["low", "high"])))
        self.assertIn("another family", bad(lambda s: s["families"]["codex"]["models"].update(opus={"id": "x", "name": "X"})))
        self.assertIn("claude", bad(lambda s: s["families"].pop("claude")))
        for junk in ([], None, "x", {"version": 1}, {"version": 1, "families": {"claude": 3}, "kinds": {}}):
            self.assertTrue(models.check(junk), junk)

    def test_everything_runs_on_one_harness_and_a_repo_may_say_otherwise(self):
        s = on_copilot(tofu="claude")
        self.assertEqual(models.check(s), [])
        for repo, want in ((None, copilot("claude-opus-5.6", "medium")), ("pasta", copilot("claude-opus-5.6", "medium")),
                           ("tofu", opened(OPUS, "medium")), ("Someone/Tofu", opened(OPUS, "medium"))):
            self.assertEqual(models.argv(s, "worker", repo=repo), (want, ""), repo)
        self.s["runs_on"]["repos"]["tofu"] = "copilot"
        self.assertEqual(models.argv(self.s, "releaser", repo="tofu")[0], copilot("claude-sonnet-5.6", "high"))
        self.assertEqual(models.argv(self.s, "releaser", repo="pasta")[0], opened(SONNET, "high"))
        self.assertEqual(models.argv(self.s, "releaser")[0], opened(SONNET, "high"))

    def test_every_kind_runs_on_copilots_version_of_its_model_at_the_same_effort(self):
        s = on_copilot()
        for args, want in ((("planner",), ("claude-opus-5.6", "high")), (("thinker",), ("claude-opus-5.6", "high")),
                           (("reviewer",), ("claude-opus-5.6", "high")), (("releaser",), ("claude-sonnet-5.6", "high")),
                           (("worker", "light"), ("claude-sonnet-5.6", "medium")), (("worker", "hard"), ("claude-opus-5.6", "high"))):
            self.assertEqual(models.argv(s, *args), (copilot(*want), ""), args)
        models.change(s, "releaser", "haiku", "max")
        self.assertEqual(models.argv(s, "releaser")[0], copilot("claude-haiku-5.5", "max"))
        # Every model a setting can have is there, or has one in its place.
        own = models.START["harnesses"]["copilot"]
        self.assertEqual(set(own["models"]) | set(own["in_place"]), set(models.START["families"]["claude"]["models"]))

    def test_what_is_set_to_fable_runs_on_opus_at_high_in_copilot_and_that_is_said(self):
        s = on_copilot()
        models.change(s, "thinker", "fable")
        self.assertEqual(s["kinds"]["thinker"], models.on("fable", "medium"))
        self.assertEqual(models.argv(s, "thinker"), (copilot("claude-opus-5.6", "high"), "Fable 5.2 is not on Copilot: it runs on Opus 5.6 at high there."))
        self.assertIn("Thinker: Fable 5.2, medium. On Copilot: Opus 5.6, high", models.show(s))
        # Named for one session it is the same, and an effort they named holds.
        self.assertEqual(models.argv(s, "worker", model="fable")[0], copilot("claude-opus-5.6", "high"))
        # What is said beside it names the effort the session has, and not the one it would have had.
        self.assertEqual(models.argv(s, "thinker", effort="max"), (
            copilot("claude-opus-5.6", "max"), "Fable 5.2 is not on Copilot: it runs on Opus 5.6 at max there, as the person named it."))
        self.assertEqual(models.argv(s, "thinker", up=True), (
            copilot("claude-opus-5.6", "xhigh"), "Fable 5.2 is not on Copilot: it runs on Opus 5.6 at extra high there, one step up."))
        self.assertEqual(models.argv(s, "thinker", effort="high")[1], "Fable 5.2 is not on Copilot: it runs on Opus 5.6 at high there.")
        # The line that starts a planner by hand says why it is another model.
        models.change(s, "planner", "fable")
        self.assertIn("claude-opus-5.6 --reasoning-effort high --allow-all. "
                      "Fable 5.2 is not on Copilot: it runs on Opus 5.6 at high there.", models.answer(s, "planner", s["kinds"]["planner"], s["kinds"]["planner"]))
        self.assertEqual(models.argv(s, "thinker", effort="low")[0], copilot("claude-opus-5.6", "low"))
        # In Claude Code it is Fable, as it was.
        self.assertEqual(models.argv(s, "thinker", harness="claude"), (opened(FABLE, "medium"), ""))

    def test_one_session_has_the_harness_the_person_named(self):
        for harness in ("copilot", "Copilot CLI", "GitHub Copilot"):
            self.assertEqual(models.argv(self.s, "worker", repo="tofu", harness=harness)[0], copilot("claude-opus-5.6", "medium"))
        self.assertEqual(models.argv(on_copilot(), "worker", harness="Claude Code")[0], opened(OPUS, "medium"))
        for model, want in (("sonnet", "claude-sonnet-5.6"), ("Opus 5.6", "claude-opus-5.6"), ("claude-opus-5.6", "claude-opus-5.6"),
                            ("claude-opus-5-6", "claude-opus-5.6"), ("gpt-6-luna", "gpt-6-luna")):
            self.assertEqual(models.argv(self.s, "worker", model=model, harness="copilot")[0][:3], ["copilot", "--model", want])
        for harness, model in (("codex", None), ("copilot", "luna")):
            with self.assertRaises(models.Refused):
                models.argv(self.s, "worker", model=model, harness=harness)
        # An id of Copilot's is none of Claude Code's.
        with self.assertRaises(models.Refused):
            models.argv(self.s, "worker", model="gpt-6-luna")
        self.assertEqual(self.s, models.START)

    def test_crank_it_up_in_copilot_is_a_step_of_what_it_runs_on_there(self):
        s = on_copilot()
        self.assertEqual(models.argv(s, "worker", up=True), (copilot("claude-opus-5.6", "high"), ""))
        models.change(s, "thinker", "fable")
        opened_with, said = models.argv(s, "thinker", up=True)
        self.assertEqual(opened_with, copilot("claude-opus-5.6", "xhigh"))
        self.assertIn("Fable 5.2 is not on Copilot", said)
        opened_with, said = models.argv(s, "reviewer", effort=None, model="opus", up=False, harness="copilot")
        self.assertEqual(models.cranked(s, models.on("opus", "xhigh"), "copilot")[1], 'Opus 5.6 is at extra high, and "crank it up" goes no further. Max has to be named.')

    def test_an_effort_a_harness_does_not_take_is_the_nearest_below(self):
        s = on_copilot()
        s["harnesses"]["copilot"]["efforts"] = ["low", "high"]
        self.assertEqual(models.check(s), [])
        for effort, want in (("max", "high"), ("xhigh", "high"), ("high", "high"), ("medium", "low"), ("low", "low")):
            came, said = models.there(s, "copilot", models.on("opus", effort))
            self.assertEqual(came, models.on("opus", want))
            self.assertEqual(bool(said), effort != want)
        self.assertEqual(models.there(s, "copilot", models.on("sonnet", "medium"))[1], "Copilot has no medium: Sonnet 5.6, low.")
        self.assertEqual(models.cranked(s, models.on("opus", "low"), "copilot")[0], models.on("opus", "high"))
        # A model it has neither a version of nor another in the place of is refused, and not passed on.
        del s["harnesses"]["copilot"]["in_place"]
        self.assertEqual(models.check(s), [])
        with self.assertRaises(models.Refused):
            models.there(s, "copilot", models.on("fable", "medium"))
        self.assertIn("On Copilot: not there", models.show(dict(s, kinds=dict(s["kinds"], thinker=models.on("fable", "low")))))

    def test_what_an_agent_may_do_without_asking_has_one_place(self):
        self.assertEqual(set(models.MAY_DO), set(models.STARTED))
        for may in models.MAY_DO.values():
            self.assertEqual(set(may), {"argv", "about"})
        # Copilot is started in its yolo mode, and Claude Code with nothing more: it goes by the person's setting.
        self.assertEqual(models.MAY_DO["copilot"]["argv"], ("--allow-all",))
        self.assertEqual(models.MAY_DO["claude"]["argv"], ())
        self.assertEqual(models.argv(on_copilot(), "worker")[0], copilot("claude-opus-5.6", "medium"))
        self.assertEqual(models.argv(self.s, "worker")[0], opened(OPUS, "medium"))
        # Its first message comes right after the list: Copilot takes none without the word for it.
        self.assertEqual(models.argv(on_copilot(), "worker")[0][-1], "-i")
        self.assertEqual(models.argv(on_copilot(), "worker", first=False)[0][-1], "--allow-all")

    def test_the_person_is_told_what_an_agent_on_copilot_may_do(self):
        models.change_harness(self.s, "tofu", "copilot")
        self.assertIn("yolo mode", models.answer_on(self.s, "tofu", None))
        self.assertNotIn("yolo mode", models.answer_on(self.s, None, "claude"))
        was = models.change_harness(self.s, "everything", "copilot")[1]
        self.assertIn("it asks you before nothing, also not before a push", models.answer_on(self.s, None, was))
        # A planner is started by hand, with no first message: the line has no word for one.
        said = models.answer(self.s, "planner", self.s["kinds"]["planner"], self.s["kinds"]["planner"])
        self.assertIn("with: copilot --model claude-opus-5.6 --reasoning-effort high --allow-all\n", said)
        models.change_harness(self.s, "everything", "claude")
        said = models.answer(self.s, "planner", self.s["kinds"]["planner"], self.s["kinds"]["planner"])
        self.assertIn("with: claude --model claude-opus-5-6 --effort high\n", said)

    def test_no_skill_repeats_what_a_harness_is_started_with(self):
        words = [word for may in models.MAY_DO.values() for word in may["argv"]]
        self.assertTrue(words)
        for path in sorted((HERE / "skills").rglob("*.md")):
            text = path.read_text(encoding="utf-8")
            for word in words:
                self.assertNotIn(word, text, path.name)

    def test_saying_which_harness(self):
        self.assertEqual(models.change_harness(self.s, "Everything", "Copilot"), (None, "claude"))
        self.assertEqual(models.change_harness(self.s, "someone/Tofu", "claude code"), ("tofu", None))
        self.assertEqual(self.s["runs_on"], {"everything": "copilot", "repos": {"tofu": "claude"}})
        self.assertEqual(models.check(self.s), [])
        self.assertEqual(models.change_harness(self.s, "tofu", "copilot"), ("tofu", "claude"))
        self.assertEqual(models.change_harness(self.s, "TOFU", "follows"), ("tofu", "copilot"))
        self.assertEqual(models.change_harness(self.s, "tofu", "follows"), ("tofu", None))
        self.assertEqual(self.s["runs_on"], {"everything": "copilot", "repos": {}})
        for where, harness in (("everything", "follows"), ("everything", "codex"), ("tofu", "gemini"), ("to fu", "copilot"), ("", "copilot")):
            with self.assertRaises(models.Refused):
                models.change_harness(self.s, where, harness)
        self.assertEqual(self.s["runs_on"], {"everything": "copilot", "repos": {}})

    def test_what_is_wrong_with_a_harness_is_said(self):
        def bad(change):
            s = on_copilot(tofu="claude")
            change(s)
            errs = models.check(s)
            self.assertTrue(errs)
            return "\n".join(errs)

        self.assertIn("runs_on has to be", bad(lambda s: s.pop("runs_on")))
        self.assertIn("runs_on has to be", bad(lambda s: s["runs_on"].pop("repos")))
        self.assertIn("runs_on has to be", bad(lambda s: s["runs_on"].update(goals={})))
        self.assertIn("runs_on.everything", bad(lambda s: s["runs_on"].update(everything="codex")))
        self.assertIn("runs_on.everything", bad(lambda s: s["runs_on"].update(everything=["claude"])))
        self.assertIn("runs_on.repos.tofu", bad(lambda s: s["runs_on"]["repos"].update(tofu="Copilot")))
        self.assertIn("small letters", bad(lambda s: s["runs_on"]["repos"].update(Pasta="copilot")))
        self.assertIn("without its owner", bad(lambda s: s["runs_on"]["repos"].update({"me/pasta": "copilot"})))
        self.assertIn("harnesses has to hold claude", bad(lambda s: s.pop("harnesses")))
        self.assertIn("harnesses has to hold claude", bad(lambda s: s["harnesses"].pop("claude")))
        self.assertIn("harnesses.copilot", bad(lambda s: s["harnesses"]["copilot"].pop("efforts")))
        self.assertIn("harnesses.copilot", bad(lambda s: s["harnesses"]["copilot"]["models"]["opus"].pop("id")))
        self.assertIn("harnesses.copilot", bad(lambda s: s["harnesses"]["copilot"]["in_place"].update(fable=models.on("fable", "high"))))
        self.assertIn("harnesses.copilot", bad(lambda s: s["harnesses"]["copilot"]["in_place"].update(fable=models.on("opus", "top"))))
        self.assertIn("harnesses.claude", bad(lambda s: s["harnesses"]["claude"].update(efforts=["low"])))
        self.assertIn("harnesses.copilot", bad(lambda s: s["harnesses"]["copilot"].update(argv=[])))
        self.assertIn("harnesses.copilot", bad(lambda s: s["harnesses"]["copilot"].update(argv="--allow-all")))

    def test_the_file_says_what_a_harness_is_started_with_as_argv_does(self):
        # Jackrabbit reads it in the file and runs no script: both say what MAY_DO and STARTED say.
        self.assertNotIn("argv", models.START["harnesses"]["claude"])
        self.assertEqual(models.START["harnesses"]["copilot"]["argv"], ["--allow-all", "-i"])
        self.assertEqual(models.argv(on_copilot(), "worker")[0][5:], models.START["harnesses"]["copilot"]["argv"])

    def test_the_skill_says_what_the_file_starts_with(self):
        # Jackrabbit reads both lists out of the skill's text, by these two patterns, until it reads the file.
        text = (SKILL / "SKILL.md").read_text(encoding="utf-8")
        item = re.search(r'^\s*\|\s*Claude Code\s*\|\s*`(\["claude"[^`]*\])`', text, re.M)
        think = re.search(r'A thinker\b[\s\S]{0,240}?`(\["claude"[^`]*\])`', text)
        self.assertEqual(json.loads(item.group(1)), models.argv(self.s, "worker")[0])
        self.assertEqual(json.loads(think.group(1)), models.argv(self.s, "thinker")[0])


class File(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = Path(self.dir.name) / "dev" / "models.json"

    def run_it(self, *args):
        return subprocess.run([sys.executable, str(SCRIPT)] + list(args), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              env=dict(os.environ, DEV_MODELS=str(self.path), PYTHONIOENCODING="ascii"))

    def held(self):
        return json.loads(self.path.read_text(encoding="utf-8"))

    def put(self, value):
        self.path.parent.mkdir(exist_ok=True)
        self.path.write_text(value if isinstance(value, str) else json.dumps(value), encoding="utf-8")

    def test_the_first_command_makes_it(self):
        ran = self.run_it("argv", "worker")
        self.assertEqual((ran.returncode, json.loads(ran.stdout)), (0, opened(OPUS, "medium")))
        self.assertEqual(self.held(), models.START)
        self.assertIn(b"one that does not is usual", self.run_it("show").stdout)
        self.assertEqual([p.name for p in self.path.parent.iterdir()], ["models.json"])

    def test_a_change_holds_for_the_next_one(self):
        ran = self.run_it("set", "releaser", "sonnet")
        self.assertIn(b"Releasers and the other runners always run on Sonnet 5.6, medium, from the next one on. It was Sonnet 5.6, high.", ran.stdout)
        self.assertNotIn(b"It was", self.run_it("set", "releaser", "sonnet").stdout)
        self.assertEqual(json.loads(self.run_it("argv", "releaser").stdout), opened(SONNET, "medium"))
        said = self.run_it("set", "light", "haiku", "extra", "high").stdout
        self.assertIn(b"Haiku 5.5, extra high. It was Sonnet 5.6, medium. It holds from the next worker on.", said)
        self.assertEqual(json.loads(self.run_it("argv", "worker", "light").stdout), opened(HAIKU, "xhigh"))
        self.assertIn(b"from the next worker on", self.run_it("set", "usual", "sonnet").stdout)
        self.assertIn(b"Light work: Haiku 5.5, extra high", self.run_it("show").stdout)
        said = self.run_it("set", "planner", "fable", "max").stdout
        self.assertIn(b"The next planner is to run on Fable 5.2, medium", said)
        self.assertIn(b"with: claude --model claude-fable-5-2 --effort medium\n", said)
        self.assertIn(b"+ Start", said)
        for what, follows in (("thinker", False), ("usual", False), ("worker", False), ("reviewer", True), ("light", True)):
            self.assertEqual(b"+ Start" not in self.run_it("set", what, "opus", "low").stdout, follows, what)
        self.run_it("set", "worker", "picked")
        self.assertIn(b"It was picked.", self.run_it("set", "worker", "opus", "high").stdout)
        self.assertIn(b"not used now", self.run_it("set", "hard", "opus", "xhigh").stdout)
        self.assertIn(b"not used", self.run_it("show").stdout)

    def test_one_session_changes_nothing(self):
        self.run_it("show")
        before = self.path.read_bytes()
        self.assertEqual(json.loads(self.run_it("argv", "thinker", "--model", "fable", "--effort", "high").stdout), opened(FABLE, "high"))
        ran = self.run_it("argv", "thinker", "--up")
        self.assertEqual((json.loads(ran.stdout), ran.stderr), (opened(OPUS, "xhigh"), b""))
        self.assertEqual(json.loads(self.run_it("argv", "worker", "--model", "sonnet", "--up").stdout), opened(SONNET, "high"))
        # Where it does nothing the session is opened all the same, and why is beside the list.
        ran = self.run_it("argv", "thinker", "--model", "fable", "--up")
        self.assertEqual((ran.returncode, json.loads(ran.stdout)), (0, opened(FABLE, "medium")))
        self.assertIn(b"Fable 5.2 stays at medium", ran.stderr)
        self.assertEqual(self.run_it("argv", "thinker", "--effort", "high", "--up").returncode, 2)
        self.assertEqual(self.path.read_bytes(), before)

    def test_refused_prints_nothing_that_would_be_given_on(self):
        for value in ("{", {"version": 9}, {}):
            self.put(value)
            before = self.path.read_bytes()
            for args in (("argv", "worker"), ("set", "worker", "opus"), ("show",)):
                ran = self.run_it(*args)
                self.assertEqual((ran.returncode, ran.stdout), (1, b""), args)
                self.assertIn(b"Refused", ran.stderr)
            self.assertEqual(self.path.read_bytes(), before)

    def test_a_newer_model_reaches_a_file_that_is_there(self):
        old = copy.deepcopy(models.START)
        old["families"]["claude"]["models"]["opus"].update(id="claude-opus-5-5", name="Opus 5.5")
        old["kinds"]["reviewer"] = models.on("haiku", "low")
        self.put(old)
        self.assertEqual(json.loads(self.run_it("argv", "worker").stdout), opened(OPUS, "medium"))
        want = copy.deepcopy(models.START)
        want["kinds"]["reviewer"] = models.on("haiku", "low")
        self.assertEqual(self.held(), want)

    def test_a_file_from_before_there_was_a_harness_runs_on_claude_code_as_it_did(self):
        old = {k: copy.deepcopy(models.START[k]) for k in ("version", "kinds", "families")}
        old["kinds"]["reviewer"] = models.on("haiku", "low")
        self.put(old)
        self.assertEqual(json.loads(self.run_it("argv", "reviewer", "--repo", "tofu").stdout), opened(HAIKU, "low"))
        want = copy.deepcopy(models.START)
        want["kinds"]["reviewer"] = models.on("haiku", "low")
        self.assertEqual(self.held(), want)
        self.assertEqual(list(self.held()), ["version", "kinds", "families", "runs_on", "harnesses"])
        # What the person set stays, and the harnesses are the script's.
        held = self.held()
        held["runs_on"] = {"everything": "copilot", "repos": {"tofu": "claude"}}
        held["harnesses"]["copilot"]["models"]["opus"]["id"] = "claude-opus-4.8"
        self.put(held)
        self.assertEqual(json.loads(self.run_it("argv", "worker").stdout), copilot("claude-opus-5.6", "medium"))
        self.assertEqual(self.held()["runs_on"], {"everything": "copilot", "repos": {"tofu": "claude"}})
        self.assertEqual(self.held()["harnesses"], models.START["harnesses"])

    def test_the_harness_is_said_in_words_and_holds_for_the_next_one(self):
        self.assertIn(b"Everything runs on Claude Code.\n", self.run_it("show").stdout)
        self.assertNotIn(b"On Copilot", self.run_it("show").stdout)
        self.run_it("set", "thinker", "fable")
        said = self.run_it("on", "everything", "copilot").stdout
        self.assertIn(b"Everything runs on Copilot, from the next agent on. It was Claude Code.\n", said)
        self.assertIn(b"An agent that is open keeps what it was started with, the planner too.\n", said)
        self.assertIn(b"Fable 5.2 is not on Copilot: it runs on Opus 5.6 at high there.\n", said)
        self.assertIn(b'"+ Start" in jackrabbit follows this from the jackrabbit release after 2.8.0.', said)
        self.assertNotIn(b"It was", self.run_it("on", "everything", "Copilot", "CLI").stdout)
        self.assertEqual(json.loads(self.run_it("argv", "worker", "hard", "--repo", "tofu").stdout), copilot("claude-opus-5.6", "high"))
        ran = self.run_it("argv", "thinker")
        self.assertEqual((ran.returncode, json.loads(ran.stdout)), (0, copilot("claude-opus-5.6", "high")))
        self.assertIn(b"Fable 5.2 is not on Copilot", ran.stderr)
        said = self.run_it("on", "Tofu", "claude", "code").stdout
        self.assertIn(b"tofu runs on Claude Code, whatever everything runs on, from the next agent on. It followed everything: Copilot.\n", said)
        self.assertNotIn(b"Fable", said)
        self.assertEqual(json.loads(self.run_it("argv", "thinker", "--repo", "tofu").stdout), opened(FABLE, "medium"))
        self.assertEqual(json.loads(self.run_it("argv", "thinker", "--repo", "tofu", "--harness", "copilot").stdout), copilot("claude-opus-5.6", "high"))
        shown = self.run_it("show").stdout
        self.assertTrue(shown.startswith(b"Everything runs on Copilot.\ntofu runs on Claude Code.\nPlanner: Opus 5.6, high. On Copilot: Opus 5.6, high\n"), shown)
        self.assertIn(b"A repo that says otherwise keeps that: tofu on Claude Code.", self.run_it("on", "everything", "claude").stdout)
        self.assertIn(b"tofu follows again, from the next agent on: Claude Code, as everything. It was Claude Code.", self.run_it("on", "tofu", "follows").stdout)
        self.assertIn(b"It did before too.", self.run_it("on", "tofu", "follows").stdout)
        self.assertEqual(self.held()["runs_on"], models.START["runs_on"])
        # The planner's command is in the harness everything runs on.
        self.run_it("on", "everything", "copilot")
        self.assertIn(b"with: copilot --model claude-opus-5.6 --reasoning-effort high --allow-all\n",
                      self.run_it("set", "planner", "opus", "high").stdout)

    def test_a_harness_that_is_none_is_refused(self):
        self.run_it("show")
        before = self.path.read_bytes()
        for args in (("on", "everything", "codex"), ("on", "everything", "follows"), ("on", "tofu", "gemini"), ("argv", "worker", "--harness", "codex")):
            ran = self.run_it(*args)
            self.assertEqual((ran.returncode, ran.stdout), (1, b""), args)
            self.assertIn(b"Refused", ran.stderr)
        self.assertEqual(self.run_it("on", "tofu").returncode, 2)
        self.assertEqual(self.path.read_bytes(), before)

    def test_what_someone_else_wrote_meanwhile_is_kept(self):
        path = str(self.path)
        models.load(path)
        save, theirs = models.save, []

        def overtaken(settings, at, read):
            if not theirs:
                other, held = models.load(at)
                models.change(other, "thinker", "sonnet", "low")
                theirs.append(save(other, at, held))
            return save(settings, at, read)

        with patch.object(models, "save", overtaken):
            models.put_in(path, "reviewer", "haiku", "low")
        self.assertEqual(self.held()["kinds"]["thinker"], models.on("sonnet", "low"))
        self.assertEqual(self.held()["kinds"]["reviewer"], models.on("haiku", "low"))
        self.assertEqual([p.name for p in self.path.parent.iterdir()], ["models.json"])
        theirs.clear()
        with patch.object(models, "save", overtaken):
            models.put_on(path, "tofu", "copilot")
        self.assertEqual(self.held()["kinds"]["thinker"], models.on("sonnet", "low"))
        self.assertEqual(self.held()["runs_on"]["repos"], {"tofu": "copilot"})

    def test_a_session_started_by_hand_has_no_word_for_a_first_message(self):
        self.run_it("on", "tofu", "copilot")
        self.assertEqual(json.loads(self.run_it("argv", "worker", "--repo", "tofu", "--no-message").stdout), copilot("claude-opus-5.6", "medium")[:-1])
        self.assertEqual(json.loads(self.run_it("argv", "worker", "--no-message").stdout), opened(OPUS, "medium"))

    def test_words_that_are_no_command(self):
        for args in ((), ("argv", "cook"), ("set", "worker"), ("argv", "worker", "easy"), ("argv", "worker", "--mod", "opus"), ("sets",), ("typed", "copilot")):
            self.assertEqual(self.run_it(*args).returncode, 2, args)
        self.assertFalse(self.path.exists())
        self.assertIn(b"kinds", self.run_it("fields").stdout)


if __name__ == "__main__":
    unittest.main()
