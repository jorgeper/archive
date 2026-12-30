"""Tests hooks/personal-details.sh the way git runs it: in throwaway repos, with a home and a git config of
their own. The private words here are made up."""
import io
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import doctor

SCRIPT = Path(__file__).resolve().parent / "hooks" / "personal-details.sh"
MAIL = "1+ana@users.noreply.github.com"


class PersonalTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve() / "home"
        self.repo = self.home.parent / "repo"
        self.script = self.home / ".config" / "dotagents" / SCRIPT.name
        self.words = self.home / ".config" / "dev" / "private-words"
        for folder in (self.script.parent, self.words.parent, self.repo):
            folder.mkdir(parents=True)
        self.script.write_bytes(SCRIPT.read_bytes())
        self.words.write_bytes("Zebedee\r\n\r\nWillow Lane\nÁlvaro\n".encode())
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        self.env.update(HOME=str(self.home), XDG_CONFIG_HOME=str(self.home / "xdg"), GIT_CONFIG_NOSYSTEM="1")
        self.git("init", "-q", "-b", "main")
        self.git("config", "--global", "user.name", "Ana")
        self.git("config", "--global", "user.email", MAIL)
        on = self.switch("on")
        self.assertEqual(on[0], 0, on[1])

    def git(self, *args, data=None, cwd=None):
        done = subprocess.run(["git", *args], cwd=cwd or self.repo, env=self.env, input=data,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        return done.returncode, done.stdout.decode("utf-8", "replace")

    def switch(self, word):   # git finds sh, also where it is not on PATH
        return self.git("-c", f"alias.turn=!sh ~/.config/dotagents/{SCRIPT.name}", "turn", word)

    def commit(self, text, *args, name="a.txt", message="a change"):
        (self.repo / name).parent.mkdir(exist_ok=True)
        (self.repo / name).write_bytes(text if isinstance(text, bytes) else text.encode())
        self.git("add", "-A")
        return self.git("commit", "-m", message, *args)

    def refused(self, result, *words):
        self.assertEqual(result[0], 1, result[1])
        self.assertIn("This commit was refused", result[1])
        for word in words:
            self.assertIn(word, result[1])

    def test_only_a_whole_word_in_an_added_line_is_found(self):
        self.assertEqual(self.commit("one\nZebedees\nmy_zebedee\n")[0], 0)
        self.refused(self.commit("one\ntwo\nfor ZEBEDEE, at willow lane\n"), "a.txt:3: for ZEBEDEE")
        self.refused(self.commit("(zebedee)"), "a.txt:1:")
        self.refused(self.commit("zebedees and zebedee"), "a.txt:1:")
        self.refused(self.commit("ÁLVARO"), "a.txt:1:")

    def test_a_line_that_is_taken_out_or_was_there_is_no_reason(self):
        self.assertEqual(self.commit("Zebedee\none\n", "--no-verify")[0], 0)
        self.assertEqual(self.commit("Zebedee\ntwo\n")[0], 0)
        self.assertEqual(self.commit("two\n")[0], 0)

    def test_lines_that_look_like_a_diff(self):
        self.refused(self.commit("++ b/x\ndiff --git a/x b/x\n@@ -1 +9 @@\nZebedee\n"), "a.txt:4: Zebedee")

    def test_names_of_files(self):
        self.refused(self.commit("", name="for zebedee.txt"), "the name of a new file")
        self.git("rm", "-rfq", "--cached", ".")
        (self.repo / "for zebedee.txt").unlink()
        self.refused(self.commit(b"\0\1\2", name="zebedee/é.png"), "zebedee/é.png")
        self.git("rm", "-rfq", "--cached", ".")
        (self.repo / "zebedee" / "é.png").unlink()
        self.assertEqual(self.commit("one\ntwo\nthree\n")[0], 0)
        self.git("mv", "a.txt", "zebedee.txt")
        self.refused(self.git("commit", "-m", "x"), "the new name of a file: zebedee.txt")

    def test_the_message(self):
        self.refused(self.commit("one", message="for Zebedee"), "the message:1: for Zebedee")
        self.refused(self.commit("one", message="x\n\n# Zebedee"), "the message:3:")
        # What git writes under a message in the editor is not part of it.
        self.git("checkout", "-q", "-b", "zebedee")
        editor = "sh -c 'grep -q \"^# On branch zebedee\" \"$1\" && echo fine | cat - \"$1\" > m && cat m > \"$1\"' x"
        done = self.git("-c", f"core.editor={editor}", "commit")
        self.assertEqual(done[0], 0, done[1])

    def test_the_email(self):
        self.refused(self.commit("one", "--author", "Bo <bo@example.com>"), "bo@example.com", "noreply")
        self.env["GIT_COMMITTER_EMAIL"] = "bo@example.com"
        self.refused(self.commit("one"), "bo@example.com")
        del self.env["GIT_COMMITTER_EMAIL"]
        self.git("config", "user.email", "ana@example.com")
        self.refused(self.commit("one"), "ana@example.com")

    def test_the_hooks_of_a_repo_still_run(self):
        own = self.repo / ".git" / "hooks"
        own.mkdir(exist_ok=True)
        for folder in (own, self.repo / "theirs"):
            folder.mkdir(exist_ok=True)
            (folder / "pre-commit").write_bytes(b"#!/bin/sh\necho own hook of %s\n" % folder.name.encode())
            (folder / "pre-commit").chmod(0o755)
        self.assertIn("own hook of hooks", self.commit("one")[1])
        self.git("config", "core.hooksPath", "theirs")
        self.assertIn("own hook of theirs", self.commit("two")[1])
        self.refused(self.commit("Zebedee"))

    def test_a_repo_that_stays_private_and_its_worktree(self):
        self.commit("one")
        self.git("worktree", "add", "-q", "../tree")
        tree = self.repo.parent / "tree"
        (tree / "b.txt").write_text("Zebedee")
        self.git("add", "-A", cwd=tree)
        self.refused(self.git("commit", "-m", "x", cwd=tree), "b.txt:1:")
        self.git("config", "hook.personal-details.enabled", "false")
        self.assertEqual(self.git("commit", "-m", "x", cwd=tree)[0], 0)

    def test_no_list_no_script_and_off(self):
        for content in (b"", b"\n \n", "Zebedee\n".encode("utf-16")):
            self.words.write_bytes(content)
            code, out = self.commit("Zebedee %d" % len(content))
            self.assertEqual(code, 0, out)
            self.assertIn("Not searched for private words", out)
            self.assertEqual(self.git("personal", "a.txt")[0], 2)
        self.script.unlink()
        self.assertEqual(self.commit("two")[0], 0)
        self.script.write_bytes(SCRIPT.read_bytes())
        self.switch("off")
        self.assertNotIn("personal", (self.home / ".gitconfig").read_text())

    def test_text_for_github(self):
        (self.repo / "sub").mkdir()
        (self.repo / "sub" / "body.md").write_text("fine\nfor Zebedee\n")
        code, out = self.git("personal", "body.md", cwd=self.repo / "sub")
        self.assertEqual(code, 1)
        self.assertIn("body.md:2: for Zebedee", out)
        self.assertEqual(self.git("personal", data="Zebedee".encode("utf-16"))[0], 1)
        self.assertEqual(self.git("personal", data=b"fine"), (0, "No private word found.\n"))
        self.assertEqual(self.git("personal", "none.md")[0], 2)

    def doctor(self):
        with patch.dict(os.environ, self.env, clear=True), patch("sys.stdout", new_callable=io.StringIO) as out:
            return doctor.personal(self.home), out.getvalue()

    def test_the_doctor(self):
        self.assertEqual(self.doctor(), (True, "ok         personal details: noreply email, 3 private words, hook on\n"))
        self.git("config", "--global", "user.email", "ana@example.com")
        self.words.write_bytes("Zebedee\n".encode("utf-16"))
        self.switch("off")
        good, out = self.doctor()
        self.assertFalse(good)
        for part in ("not a GitHub noreply", "private-words", "personal-details.sh on"):
            self.assertIn(part, out)
        self.assertNotIn("ana@example.com", out)
        self.assertNotIn("Zebedee", out)


if __name__ == "__main__":
    unittest.main()
