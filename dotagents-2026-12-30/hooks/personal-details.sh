#!/bin/sh
# Keeps personal details out of commits and out of text for GitHub.
#
#   sh personal-details.sh on      turn the hook on for every repo of this user, and make `git personal`
#   sh personal-details.sh off     take both away again
#   git personal [<file> ...]      search text before it is sent: files, or what comes in on the input
#   git config hook.personal-details.enabled false     in one repo: the hook leaves it alone
#
# As a hook it refuses a commit whose author or committer has an email that is not GitHub's noreply one, or
# whose added lines, new file names or message hold a word of ~/.config/dev/private-words (one to a line,
# capitals or not, whole words only). That list is only read, and it is in no repo. A picture or another
# binary file is not looked into.
#
# It is a hook from git's config, which needs git 2.54. core.hooksPath would switch off the hooks that a repo
# has of its own: this one runs beside them.
#
# Every commit waits for it, so it starts few programs: each costs some 30 ms on Windows.

LIST="$HOME/.config/dev/private-words"
NAME=personal-details
export LC_ALL=C

# Prints each place that holds a word, and ends with 1 when there is one, and with 3 when the list has no
# words that can be read. kind=diff reads what git diff prints, kind=text reads lines as they are,
# kind=message the same without what git takes out of a message.
search() {  # search <kind> <name>
  LIST="$LIST" WHERE="$2" awk -v kind="$1" '
    function low(s,   c) {   # tolower knows only a-z here; this adds the accented capitals of UTF-8
      s = tolower(s)
      while (match(s, /\303[\200-\226\230-\236]/)) {
        c = substr(s, RSTART + 1, 1)
        s = substr(s, 1, RSTART) small[c] substr(s, RSTART + 2)
      }
      return s
    }
    function look(text, where,   s, i, from, at, before, after) {
      s = low(text)
      for (i = 1; i <= n; i++) {
        from = 1
        while ((at = index(substr(s, from), word[i])) > 0) {
          at += from - 1
          before = at > 1 ? substr(s, at - 1, 1) : ""
          after = substr(s, at + length(word[i]), 1)
          if (before !~ /[a-z0-9_]/ && after !~ /[a-z0-9_]/) {
            if (++found <= 20) print "  " where ": " substr(text, at > 60 ? at - 60 : 1, 160)
            return
          }
          from = at + 1
        }
      }
    }
    BEGIN {
      for (i = 128; i <= 158; i++) small[sprintf("%c", i)] = sprintf("%c", i + 32)
      while ((getline line < ENVIRON["LIST"]) > 0) {
        if (line ~ /^(\377\376|\376\377)/) break      # UTF-16, as Windows PowerShell writes it
        sub(/^\357\273\277/, "", line)
        gsub(/^[ \t]+|[ \t\r]+$/, "", line)
        if (line != "") word[++n] = low(line)
      }
      if (!n) exit
      where = ENVIRON["WHERE"]
    }
    kind == "message" && /^# -+ >8 -+$/ { exit }
    kind == "message" && /^#/ { next }
    kind != "diff" { look($0, where ":" NR); next }
    /^diff --git / {
      hunk = 0
      file = substr($0, 14)                       # "x b/x", but for a rename, which says its name below
      file = substr(file, 1, (length(file) - 3) / 2)
      next
    }
    !hunk && /^new file mode / { look(file, "the name of a new file"); next }
    !hunk && /^(rename|copy) to / { sub(/^[a-z]+ to /, ""); file = $0; look(file, "the new name of a file"); next }
    !hunk && /^\+\+\+ b\// { file = substr($0, 7); sub(/\t$/, "", file); next }
    /^@@ / { hunk = 1; split($3, start, ","); number = substr(start[1], 2) + 0; next }
    hunk && /^\+/ { look(substr($0, 2), file ":" number++) }
    END {
      if (!n) exit 3
      if (found > 20) print "  and " found - 20 " more"
      exit found > 0
    }'
}

NONE="Not searched for private words: ~/.config/dev/private-words is not there, is empty or is not UTF-8."

refuse() {
  echo "This commit was refused: $1" >&2
  [ -z "$2" ] || printf '%s\n' "$2" >&2
  exit 1
}

case "${1:-}" in
  hook)
    rc=0
    if [ $# -gt 1 ]; then   # commit-msg: git gives the file with the message
      kind=message
      [ "${GIT_EDITOR:-}" != : ] || kind=text    # no editor was opened: a line with # is in the message
      hits="$(search $kind "the message" < "$2")" || rc=$?
      [ $rc != 1 ] || refuse "a word of your private list is in its message." "$hits"
      exit 0                                     # with no list, pre-commit has said so
    fi
    author="${GIT_AUTHOR_EMAIL:-}"               # git commit gives it, also after --author
    [ -n "$author" ] || author="$(git var GIT_AUTHOR_IDENT)" || exit 1
    committer="$(git var GIT_COMMITTER_IDENT)" || exit 1
    for email in "$author" "$committer"; do
      email="${email%>*}"; email="${email##*<}"
      case "$email" in
        *@users.noreply.github.com|noreply@github.com) ;;
        *) refuse "it carries the email $email, which is not a GitHub noreply address." \
          "  Yours is on https://github.com/settings/emails. Then: git config --global user.email <that address>" ;;
      esac
    done
    hits="$(git -c core.quotePath=false diff --cached -U0 --no-color --no-ext-diff --no-textconv \
      --submodule=short --src-prefix=a/ --dst-prefix=b/ | search diff "")" || rc=$?
    case $rc in
      0) ;;
      1) refuse "a word of your private list is in it." "$hits" ;;
      3) echo "$NONE" >&2 ;;
      *) refuse "it could not be searched for private words." "" ;;
    esac
    ;;
  text)
    shift
    cd "${GIT_PREFIX:-.}" || exit 2      # git runs an alias in the top folder of the repo
    found=0
    [ $# -gt 0 ] || set -- -
    for f in "$@"; do
      rc=0
      if [ "$f" = - ]; then
        tr -d '\000' | search text "the text" || rc=$?    # NUL: text that Windows PowerShell wrote as UTF-16
      elif [ -f "$f" ] && [ -r "$f" ]; then
        tr -d '\000' < "$f" | search text "$f" || rc=$?
      else
        echo "Not searched: there is no file $f." >&2
        exit 2
      fi
      case $rc in
        0) ;;
        1) found=1 ;;
        *) echo "$NONE" >&2; exit 2 ;;
      esac
    done
    if [ $found = 0 ]; then echo "No private word found."; exit 0; fi
    echo "A word of your private list is in it. Do not send it."
    exit 1
    ;;
  on)
    # Without the script (a roll back to a release from before it) commits go on.
    file='~/.config/dotagents/personal-details.sh'
    git config --global hook.$NAME.command "test ! -f $file || sh $file hook" &&
      git config --global --replace-all hook.$NAME.event pre-commit &&
      git config --global --add hook.$NAME.event commit-msg &&
      git config --global alias.personal "!sh $file text" || exit 1
    if ! (cd / && git hook list pre-commit 2>/dev/null) | grep -q "$NAME"; then
      sh "$0" off >/dev/null
      echo "The hook needs git 2.54 or newer, and this is $(git --version). Nothing was changed." >&2
      exit 1
    fi
    echo "On: every commit of this user is looked at. In a repo that stays private: git config hook.$NAME.enabled false"
    ;;
  off)
    git config --global --remove-section hook.$NAME 2>/dev/null
    git config --global --unset alias.personal
    echo "Off: commits are not looked at."
    ;;
  *)
    sed -n '2,/^$/s/^# \{0,1\}//p' "$0" >&2
    exit 64
    ;;
esac
