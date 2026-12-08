# agent-memory-kit

agent-memory-kit keeps the memory notes of coding agents in a private Git repository and syncs them between your machines. Each machine works on its own clone, so a note written on one machine shows up on the others within a few minutes.

## How it works

Each machine keeps a clone of a private notes repository at `~/agent-memory`. Notes live in two places:

- `global/` holds facts that apply everywhere.
- `projects/<repository directory name>/` holds one folder of notes per repository.

```
  Claude Code session                       systemd user timer (every 2 minutes)
  -------------------                       ------------------------------------
  SessionStart hook                         sync:
    links the repository's memory folder      1. scan for credentials
    to projects/<name>/ in the clone          2. commit
    prints the global index                   3. merge the remote
  PreToolUse hook                             4. send the result to the remote
    refuses to write credentials
    into the clone                                  ~/agent-memory  <---->  remote
```

- **Clone and links.** The SessionStart hook points Claude Code's per-repository memory folder at the matching project folder in the clone through a symlink. Notes already in that folder are copied over first, and the old folder is kept as a backup. The hook also prints the global index into the session. In every session-start text (Claude Code, Codex and Kiro), the index line of a note whose `metadata.domain` is `work` or `personal` shows `[work]` or `[personal]` after the dash (`- [Title](file.md) — [work] hook`). Claude Code loads a project's `MEMORY.md` itself, without tags, since its hook prints only the global index; there the label is in each note. The tag comes only from the note, by the rule that `memory_index` follows (see "Memory API"): in an index line, a `[work]` or `[personal]` written at the start of the hook does not show, whatever white space (other than CR and LF), control characters, format characters or other default-ignorable characters stand around it or around the dash. A note that cannot be read (missing, a link, not a regular file, or over 1 MiB) counts as unlabeled, so its line gets no tag. The tag is added when the text is built, and `MEMORY.md` is not changed.
- **Long indexes.** The session-start text has a size limit: 9,000 UTF-16 code units for Claude Code; for Codex and Kiro 7,200 cost units (an ASCII character costs 1, any other UTF-16 code unit 5), of which what the fixed text leaves is shared between the project index and the global index. An index that does not fit ends in `[truncated; full index: <path>]`, and the lines it shows are chosen by the `metadata.type` of their notes: those of `feedback` notes first, then of `user` notes, then every other line, each group in file order. A line that does not fit is skipped, and a shorter later one may still be shown. The lines shown keep their order in `MEMORY.md`. A note that cannot be read, or that has no `type` in its `metadata` block, counts as neither type.
- **Codex and Kiro.** Their session-start hook prints the same kind of summary as plain text, without linking anything: the global index, the project's index when the repository has project notes, where to write new notes and the sync warnings. See "Codex and Kiro".
- **Notes are files.** The session-start text of Claude Code, Codex and Kiro tells the session to write notes as files in these folders, not through the memory API's write tool (`memory_write`, see "Memory API"): a note written that way goes to `agents/<agent>/` in the bucket, never reaches `projects/<name>/` or `global/`, and is not consolidated. A session without that text (Codex sub-agent threads, see "Codex and Kiro") is not told.
- **Write guard.** The PreToolUse hook refuses to write content that looks like a credential into the clone.
- **Sync.** A systemd user timer runs a sync every two minutes. The sync scans for credentials, commits, merges the remote and sends the result to the remote. Sessions never run Git on the clone; only the sync does, and it holds a lock while it runs.
- **Same result on every machine.** The sync commits with a fixed identity (`agent-memory-sync`). Inside the notes clone it ignores your global ignore file (`core.excludesFile`), Git hooks and commit signing settings, so a personal ignore list cannot keep a note or a `.project` file on one machine. Your credential helper and other global settings still apply.
- **Conflicts.** A note changed on two machines at once is kept twice. The local version is saved as `<name>.conflict-<host>.md` next to the other one.
- **Secret scan.** Files the scan flags are moved to `~/.local/state/agent-memory/quarantine` instead of being committed.

Nothing happens on a machine until `setup.sh --init` has written `~/.config/agent-memory/config.json`. Without that file every hook exits quietly and the sync does nothing. Hooks are best-effort: an internal error never blocks a session and is appended to `~/.local/state/agent-memory/hook-errors.log`. The only deliberate block is the refusal to write a credential.

## Requirements

- Linux with systemd user units and user lingering (`loginctl enable-linger`), or macOS with a logged-in graphical user session for LaunchAgents
- Node.js 24 or later, and its npm on a machine whose `label` block signs its tokens (see "The packages of the label step")
- Git 2.30 or later
- `flock` (util-linux on Linux; `brew install flock` on macOS)
- A private Git repository that the machine can write to without a prompt (an SSH key or a credential helper)
- Git and the credential helper must be reachable on the timer's `PATH`, which is `<directory of the Node.js binary>:/usr/local/bin:/usr/bin:/bin`. A credential helper installed elsewhere needs an absolute path in your Git configuration.

## Set up the notes repository

Create an empty private repository and add these two files at its root.

`.gitattributes`:

```
* text=auto eol=lf
MEMORY.md merge=union
```

`.gitignore`:

```
*.tmp.*
.DS_Store
```

Also create an empty `global/MEMORY.md`, then commit and push so that the default branch `main` exists before you set up the first machine.

## Install

Clone this repository somewhere permanent. The hooks and the timer call the scripts in this clone by absolute path, so do not move it afterwards without running setup again. The path must not contain a double quote, `$`, a backtick, `%`, a backslash, `#`, `?`, a space (Linux only) or a newline; the same holds for the directory of the Node.js binary.

```
git clone https://example.com/you/agent-memory-kit.git ~/agent-memory-kit
cd ~/agent-memory-kit
./setup.sh --init alpha --repo-url git@example.com:you/agent-notes.git
```

`alpha` is a short name for this machine: lowercase letters, digits and hyphens, at most 31 characters, starting with a letter or digit. Use a different name on each machine.

On macOS, setup uses LaunchAgents instead of systemd (see below).

`setup.sh` checks everything first and writes nothing if a check fails:

1. Node.js 24 or later, Git and `flock` are installed, and the kit path and the Node.js path contain no unsupported character.
2. With `--init`, the host name and URL are valid and `~/.config/agent-memory/config.json` does not exist yet.
3. An existing `~/agent-memory` is a clone on `main`.
4. An existing `~/.claude/settings.json` is valid JSON holding an object.
5. An existing `~/.codex/hooks.json` that setup would edit (a regular file, not a symbolic link and not in a linked folder) is valid JSON holding an object, and, when hooks are registered, its `hooks` is an object and its `hooks.SessionStart` an array. This also runs with `--dry-run`.
6. With `--init`, or when the clone is missing, the notes repository answers: `git ls-remote --exit-code <url> main` succeeds.
7. With a `label` block that signs its tokens (one without `tokenFile`) and packages of the label step to install, `npm` is installed.

Then it:

1. With `--init`, writes `~/.config/agent-memory/config.json` (mode 600).
2. Clones the notes repository to `~/agent-memory` if it is missing.
3. Creates `~/.local/state/agent-memory` (mode 700).
4. With a `label` block that signs its tokens, installs the packages of the label step, unless they are installed already: `npm ci --omit=dev --ignore-scripts --no-audit --no-fund` in the kit's folder, which runs no package script (see "The packages of the label step"). When it fails, setup stops with *setup.sh: npm ci --omit=dev --ignore-scripts --no-audit --no-fund failed in `<kit folder>`; ...*, before the hooks and the timers.
5. Adds the two hooks to `~/.claude/settings.json`, keeping every other setting, records the path of the Node.js binary in `workstation/node.local.path` (ignored by Git), writes the launcher `~/.config/agent-memory/run.sh` and, when `~/.codex` or `~/.kiro` exists, registers their session-start hook (see "Codex and Kiro").
6. Writes `agent-memory-sync.service` and `agent-memory-sync.timer` to `~/.config/systemd/user/` and enables the timer. When the configuration has a `consolidate` block with `extract` or `organize` schedules, it also writes and enables the matching weekly timers, and removes those of a schedule that is gone (see "Consolidation").

Options:

- `--dry-run` runs the checks, prints what would happen and changes nothing. For Codex and Kiro it says whether a file would be written, or left unchanged because it or its folder is a symbolic link, and, with `--no-hooks`, what would be removed.
- `--prepare` prepares configuration, note clones and the state directory only. It leaves the launcher, hooks and scheduler files unchanged, so an onboarding wrapper can migrate and verify notes before activating the new kit.
- `--no-enable` writes the units but does not enable the timers. (A timer whose schedule was removed is still disabled before its unit files are deleted.)
- `--no-hooks` does everything else but does not register the Claude Code, Codex and Kiro hooks, and removes the kit's own hook entries if they are present. Running `setup.sh` later without the flag registers them.

On a machine that already has Claude Code memory, this order lets you move the existing notes and review the result before sessions start adopting folders on their own:

```
./setup.sh --init alpha --repo-url git@example.com:you/agent-notes.git --no-hooks --no-enable
workstation/run.sh migrate --dry-run
workstation/run.sh migrate --apply
./setup.sh
```

Running `./setup.sh` again without `--init` is safe. Use it after moving the kit, updating it (the packages of the label step may change) or upgrading Node.js.

Claude Code hooks also call the stable launcher under `$HOME`, so settings linked
into a shared dotfiles checkout contain no machine-specific installation paths.

## macOS scheduling

The same `setup.sh` command installs per-user LaunchAgents in
`~/Library/LaunchAgents/io.github.agent-memory-kit.<scope>.plist`. Sync runs at
login and every 120 seconds while logged in. The generated files contain this
machine's actual home and Node.js paths; shell variables are not put in plist
path fields. Homebrew and `~/.local/bin` are included in the jobs' PATH. Setup also carries the standard HTTP_PROXY,
HTTPS_PROXY, ALL_PROXY and NO_PROXY variables (and their lowercase forms) into
the private plist. This preserves the installer's Git network routing without
copying unrelated credentials from its environment. Rerun setup after changing
proxy settings; launchd does not source your shell configuration.

`--dry-run` writes nothing and makes no launchctl calls. `--no-enable` writes the
files without starting jobs. Setup can be repeated: unchanged loaded jobs are
kept running, other jobs and unowned plists are preserved, and a changed job that
is running must finish before setup can replace it. Removing a schedule removes
only that scope's kit-owned LaunchAgent. Existing Linux units are not touched.

Consolidation remains off without a `consolidate` block. macOS supports daily
`*-*-* HH:MM` and weekly `Sun *-*-* HH:MM` (any three-letter weekday) schedules in
**local time**, with optional `:00` seconds. Other systemd expressions, including
UTC suffixes, are reported and their existing LaunchAgents are left unchanged.
An invalid optional configuration block also leaves its jobs unchanged. A Mac
that is asleep at a calendar time runs the coalesced calendar job when it wakes;
there is no catch-up across shutdown or logout.

Each job retains its latest output, with mode 600, in
`~/.local/state/agent-memory/launchd-<scope>.log` (or the configured stateDir).
Runs have the same limits as the Linux services: 120 seconds for sync, 300 for
canary, and four hours for consolidation. A deadline or shutdown stops the child
process group, including clients and Git processes.

```sh
launchctl print "gui/$(id -u)/io.github.agent-memory-kit.sync"
cat ~/.local/state/agent-memory/status.json
```

Rerun setup after changing the kit location or Node.js installation. The Node.js
API tests include macOS setup with a temporary home, notes remote and launchctl
stub; no test loads a real user job.

## Move existing Claude Code memory

If Claude Code already kept memory notes on this machine before you installed the kit, move them into the notes repository once. Each repository has a folder `~/.claude/projects/<folder name>/memory`. The command finds those folders. For each one that belongs to a repository it copies the notes to `projects/<repository directory name>/` in the clone, renames the old folder to `memory.local-backup-<timestamp>` and puts a link in its place.

```
workstation/run.sh migrate --dry-run
workstation/run.sh migrate --apply [--skip-flagged]
```

Both refuse to run until `~/agent-memory` is a clone (*agent-memory: `<clone>` is not a clone; run setup.sh first.*), and create nothing.

`--dry-run` changes nothing and can be repeated. It prints one line per folder (folder name, number of files, the project it would go to or the reason it is skipped, and the number of secret-scan findings), then a summary. Findings are listed as file, pattern id and line number; the matched text is never shown.

A folder is skipped when:

- it holds anything other than regular files, such as a subfolder or a symlink (`nested-entries`);
- it is empty (`empty`);
- no session record names the repository it belongs to (`no-repository`);
- the repository's directory name is not usable as a project name (`unsafe-project-name`);
- the repository has no shareable `origin` remote and no machine-bound identity can be formed for it (`no-remote`), see "Day to day";
- the project folder in the clone is already bound to a different repository, or another folder in the same run claims that name for a different repository (`name-collision`).

A folder whose `memory` is already a link is left out of the list, so running `--apply` again does nothing.

`--apply` holds the sync lock for its whole run. If a sync is running it waits for it, up to two minutes (*agent-memory: a sync is running; try again.*). It then runs one sync, so that the clone and the `.project` files in it are current, and stops without migrating if that sync fails. It refuses to run while any file to be copied is flagged by the secret scan. Remove the credential from the file, or add `--skip-flagged` to leave the flagged files out of the copy; they stay in the backup folder. If `MEMORY.md` itself is flagged it is not copied either, so the copied notes have no index lines: the result lists the folder under `indexNotCopied`, and you need to rebuild the index by hand. The result is printed as JSON; `adoptedFolders` lists, for each folder copied, its `backupDir` and the names of the flagged files left out (`leftOut`).

After a folder is copied, notes whose frontmatter has `type: user` under `metadata:` are moved to `global/`, together with their lines in `MEMORY.md`. If `global/` already has a different file of that name, both are kept as `<name>.<host>.md`.

## Codex and Kiro

If `~/.codex` or `~/.kiro` exists when `setup.sh` runs, it also registers a session-start hook for that tool. At the start of a session the tool then sees a plain-text summary: the shared-memory indexes (global and, for a repository that has project notes, that project's), where to write new notes and the same sync warnings as in Claude Code. Notes themselves are the same Markdown files in the clone.

Besides this session-start text, the kit adds nothing to these tools; Extract also reads Codex sessions (see "Which scopes a run takes"). There is no write guard: a credential written into the clone is caught by the sync's secret scan, which moves the file to quarantine instead of committing it.

- **Launcher.** Setup writes `~/.config/agent-memory/run.sh`, a small script that calls this clone's `workstation/run.sh`. The hook command calls that fixed path and exits silently when the file or a valid, enabled configuration is missing, so one hook file can be shared between machines. The launcher itself exits silently when the kit folder has been moved or deleted. Running `setup.sh` again after moving the kit refreshes the launcher.
- **Codex.** The entry goes into `SessionStart` in `~/.codex/hooks.json`; other hooks and settings in the file are kept. Codex skips a new or changed hook until you review it: start a session and run `/hooks`.
- **Kiro.** Setup writes `~/.kiro/hooks/agent-memory-kit.json`. Kiro runs hook files only with its V3 agent engine.
- **Symbolic links.** Setup never writes, creates or removes a Codex or Kiro hook file through a symbolic link, because the link usually points into a repository you manage. (`~/.claude/settings.json` is different: setup follows a link there and edits the file it points to.) For Codex this holds when `~/.codex/hooks.json` is a link and when `~/.codex` (or any folder on the way) is a link, for example with GNU Stow. Setup then prints the entry to add to the file the link leads to (or nothing, when the entry is already there):

  ```
  {
    "hooks": {
      "SessionStart": [
        {
          "hooks": [
            {
              "type": "command",
              "command": "r=\"$HOME/.config/agent-memory/run.sh\"; [ ! -x \"$r\" ] || \"$r\" session-start codex # agent-memory-kit",
              "timeout": 20
            }
          ]
        }
      ]
    }
  }
  ```

  For Kiro the same holds when `~/.kiro` or `~/.kiro/hooks` is a link: setup writes nothing there and prints the folder and the JSON document to save in it as a regular file named `agent-memory-kit.json`. A symbolic link at the Kiro hook path itself, inside a real `~/.kiro/hooks` folder, is replaced by a regular file; its target is not touched.

`--no-hooks` removes these entries again (the launcher stays). For a linked file or folder it removes nothing and asks you to remove the kit's entry or file by hand. A `hooks.json` that is not valid JSON holding an object stops setup with an error naming the file, and so does one whose `hooks` is not an object or whose `hooks.SessionStart` is not an array (when hooks are registered). Setup stops before it writes anything.

**Where notes go.** The text names the folders to write into, `projects/<name>/` and `global/`, and tells the session not to use the memory API's write tool (`memory_write`): a note written through it goes to `agents/<agent>/` in the bucket, never appears in these folders and is not consolidated. A session without project notes (outside a repository, or one of the cases under "Session messages") is told to write only facts that apply across projects, into `global/`, so that facts about one repository do not land there. Claude Code sessions get the same sentence, naming their memory directory and `global/`. Codex sub-agent threads do not receive the session-start text, so they never see the folders or this rule: a note that a sub-agent writes reaches the clone only when its instructions from the parent session name the folder.

## Day to day

Write notes as ordinary Markdown files in `global/` or in a project folder; Claude Code's own memory feature does this for you once the link is in place. Each folder may keep a `MEMORY.md` index, and index files from different machines are merged line by line.

Each project folder holds a one-line file named `.project` with the identity of the repository it belongs to: the `origin` URL without scheme, user, password, port or trailing `.git` (for example `example.com/Owner/Repo`). The first session in a repository writes it, and it syncs like any other note. A repository without a shareable `origin` (none, a local path or a `file://` URL) is shared too, under a machine-bound identity: `local/<host><physical root>`, for example `local/alpha/srv/git/app`. Its notes reach the other machines and the memory API like any others, but only that directory on that machine binds the folder, so a repository with the same directory name elsewhere is kept apart. When such a repository later gets a shareable `origin`, its next session replaces `local/...` with the `origin` identity and keeps the folder. A repository with the same directory name but a different identity is not linked to that folder. If a repository that is already linked changes its remote, the session warns and leaves the link alone. The same repository reached through a different URL form, for example an SSH host alias or different letter case, counts as a different repository. To rebind on purpose, for example after a repository moves to a new remote, delete or edit `.project` in the project folder (`~/agent-memory/projects/<name>/.project`).

The result of the last sync is in `~/.local/state/agent-memory/status.json`: when it last ran, when it last succeeded, whether it committed, merged and pushed, how many files are in quarantine or in conflict, and which project folders had their `.project` claimed by different repositories on two machines (`markerConflicts`).

## Consolidation

Over time notes pile up: duplicates, notes that contradict each other, an index that outgrows what a session can read, facts that only appear in old conversations. Consolidation is an optional weekly job in which a language model tidies the notes, and a driver applies the result only if fixed checks accept it. Nothing about it is active until you add a `consolidate` block to the configuration; a machine without the block behaves exactly as before.

There are two jobs, each run per folder of notes (a "scope": one project folder, or `global/`):

- **Extract** reads the recent conversations of one project, from Claude Code and from Codex, and corrects or adds notes for what they show. It works on project folders only, never on `global/`, and it never retires a note.
- **Organize** tidies a folder: it merges notes that say the same thing, repairs frontmatter that is missing or broken (a complete frontmatter block is left alone, and its `name` need not equal the file name), marks facts that cannot both be true, turns relative dates into absolute ones, and keeps `MEMORY.md` complete and within 200 lines and 25,000 bytes. When the index is over its limit, that comes first: the model is shown the current size and asked to shorten the hooks before it merges notes. It never translates: every fact stays in the language it is written in. For a project it also sees `global/`, as a destination only: it may move a note about the person there, but the notes already in `global/` are organized only by a run on the `global` scope (see the rules below). It may retire a note (see below).

Both are started with `workstation/run.sh consolidate extract|organize [--project <name>]... [--dry-run] [--keep] [--model <id>] [--min-retention <0..1>]`; Extract of named projects also takes `--since <YYYY-MM-DD|time>` (see Extract below). The scopes that agents write through the memory API have an Organize run of their own (see "The agent scopes of the memory API"). With a `label` part in the block, every Organize run ends with the label step, which gives each new or changed note a label (see "Labels: work, personal, general"); so does every Organize run for the agent scopes, over those scopes.

### How a run is kept safe

1. The driver first runs a sync, then copies the scope's note files (and, for an Organize run on a project, `global/`) to a private work folder under `~/.local/state/agent-memory/consolidate/<timestamp>-<pid>/<scope>/` (mode 700).
2. The model client runs inside that copy with file tools only (`Read`, `Write`, `Edit`, `Glob`, `Grep`), no permission prompts, no MCP servers, no saved session, a turn limit and a spending limit. It cannot run commands, so it cannot touch Git, and it cannot delete or rename files. It is started in the copy, not in the clone.
3. Afterwards the driver compares the copy with the live folder and applies the result only if every rule below holds. A rejected result changes nothing in your notes.
4. When the result breaks a rule, the model completed, and at least USD 0.10 of the scope's `maxBudgetUsd` is left, the model gets one repair run, never more, in the same copy. It is told the violations and gets a reference copy of the notes as they were (`original/` in the work folder, for reading; it is never checked or applied). The result is then checked again: it is applied if it passes and rejected, with the new violations, if not.
5. The applied change is committed as one commit, `consolidate(<host>): <kind> projects/<name>` (or `... global`), together with a report, and the next sync pushes it. The subject ends with the number of files, for example `consolidate(alpha): organize projects/demo (3 file(s))`.

The rules:

- Only note files change: a regular `*.md` file with a plain name. Anything else the model leaves in the copy (a scratch file, a file of another type, a sub-folder) is ignored: it is never applied, and the report counts it under "Not applied" without naming it. A link or a folder with a note's name (`*.md`) rejects the result.
- Retirement: a note is retired by replacing its whole content with the single line `MOVED TO [[name]]` (or `MOVED TO [[global:name]]` for a note that went to `global/`). The target must exist, must not itself be retired and must not be the index, and the index must not be retired. A retired file is deleted when the result is applied. An Extract run cannot retire: such a file is listed under "Not applied".
- In a project run, `global/` is a destination only: a note may be added there and a note already there may be added to, but a note that was already in `global/` may not be retired (whatever its `MOVED TO` line names), may not lose its line in `global/MEMORY.md`, and may not be reduced, whatever `--min-retention` and with no credit for words copied elsewhere: a note with fewer than 5 distinct words of four or more letters may only have text added after its existing text, separated by a space or a line break (its frontmatter may still be repaired), and a longer one may lack at most one of those words when it has 5 to 9 of them, and at most two otherwise. Those notes are organized only by a run on the `global` scope.
- No credentials: a changed or new note, or a file name, that the secret scan flags rejects the result.
- A note may not be emptied (retire it instead), may not be made into a malformed retirement line (for example `MOVED TO [[name]]` with extra text), and may not exceed 100000 bytes.
- The index may not lose notes: the number of notes without an index line may not grow, and the index may not be emptied while notes remain.
- Content retention (next section).
- The live folders must still be what was copied: the scope's own folder, and every other folder the result writes to or retires into (`global/` for a project run that adds to, changes or retires into it). If a session or a sync changed a note there meanwhile, nothing is applied (`changed-meanwhile`). A folder the result does not touch may change meanwhile: a project run that leaves `global/` alone is applied even when sessions of other projects write there. Applying checks the same folders again immediately before it writes.

**Content retention.** To stop a run from "tidying" by dropping facts, each retired or changed note is compared with its previous version. The terms are its distinct words of four or more letters (for Han characters, every pair of adjacent characters), taken from the note body without the frontmatter. A term of a retired note counts as kept when it is in the note it was retired into, and a term of a changed note when it is in the note's new text. A word that only this note had before the run also counts as kept when it now appears in another note that this run wrote (a new note, or a note that did not have the word before), so a note split across several notes is judged by all of them. Words that other notes had too count only in the note's own text or its target, so a run that writes other notes in the project's common words cannot hide a note whose own content was dropped. A note with 15 or more terms is rejected when it keeps less than a quarter of them, and so is a run whose touched notes (with 60 or more terms in all) keep less than a quarter overall. The default is `0.25`. For one deliberate, heavy clean-up, pass `--min-retention <0..1>`, for example `--min-retention 0.1`; `--min-retention 0` turns the check off for that run. The setting is only for the command line, not for the timers.

### Configure

Add a `consolidate` block to `~/.config/agent-memory/config.json`. `command` and `model` are required; everything else has the default shown. A value outside its bound or of the wrong type, or a key the block does not know (a misspelling such as `organise`), makes the whole block invalid: nothing is consolidated, and a run prints *agent-memory: the consolidate block in `<config file>` is invalid (`<field>`); nothing was run.* and exits with 1, so a timer shows the failure. The rest of the configuration still works, and `setup.sh` leaves the consolidation units as they are and names the field. Check with a dry run after each edit.

```json
{
  "consolidate": {
    "command": "/path/to/claude",
    "model": "<model-id>",
    "env": { "SETTING_NAME": "<value>" },
    "extract": "Sat *-*-* 03:00",
    "organize": "Sun *-*-* 04:30",
    "maxProjects": 5,
    "maxTranscriptBytes": 200000,
    "maxTurns": 200,
    "maxBudgetUsd": 5,
    "timeoutMinutes": 30
  }
}
```

| Field | Default | Meaning and bounds |
|---|---|---|
| `command` | required | Absolute path of the model client. |
| `model` | required | Model ID passed to the client: no spaces or control characters, not starting with `-`, at most 300 characters (the same rule as `--model`). Use a full model ID; see "What was tested". `--model <id>` overrides it for one run. |
| `env` | `{}` | Extra environment variables for the client, for example the settings it needs to reach its model service. Names start with an upper-case letter or `_`, then upper-case letters, digits and `_`; values are text without control characters. Besides these the client gets only `HOME`, `PATH`, `LANG` and `TZ` of the calling process. The timer's own `PATH` is only `<directory of the Node.js binary>:/usr/local/bin:/usr/bin:/bin`, so a client that needs more (or a different `PATH`) gets it through `env`. |
| `extract`, `organize` | absent | A systemd calendar expression for the weekly timer, for example `Sat *-*-* 03:00`. At most 80 characters from letters, digits, space and `* : , . / ~ -`, with at least one that is not a space. When `systemd-analyze` is installed, `setup.sh` also checks the expression with `systemd-analyze calendar`; one it rejects leaves that job's units as they are, and `setup.sh` prints a line naming the job. Absent means no timer for that job. |
| `maxProjects` | 5 | Scopes consolidated per run, 1 to 50. Does not limit a run that names its scopes with `--project`. |
| `maxTranscriptBytes` | 200000 | Extract: size of the conversation text given to the model, 10000 to 2000000. |
| `extractToolFailures` | true | Extract: end the conversation text with the section of repeated tool failures (see Extract below); `false` leaves it out. |
| `maxTurns` | 200 | Turns the model may take for one scope, 1 to 1000. |
| `maxBudgetUsd` | 5 | Spending limit for one scope, a number above 0 and at most 100. It is passed to the client as the client's own limit, which may be overshot slightly. |
| `timeoutMinutes` | 30 | Time limit for one scope, 1 to 240. The driver stops the client when it is reached. A repair run has the same limit again, so a scope with a repair run can take twice as long. |
| `agents` | absent | Where the Organize run for agent scopes finds them (`bucket`, `region`, optional `roleArn` and `credentials`); see "The agent scopes of the memory API". |
| `label` | absent | The label step's model and endpoint; see "Labels: work, personal, general". |

The cost is bounded three ways: at most `maxProjects` scopes per run, at most `maxBudgetUsd` for each (a repair run gets what is left of it, so one scope's two runs together stay within it), and a ceiling for the whole run of `maxProjects` times `maxBudgetUsd`, or, for a run that names its projects with `--project`, the number of named projects times `maxBudgetUsd` (a scope whose cost is not reported counts at its full limit). The ceiling is checked between scopes, so a scope that overshoots its own limit is not cut off by it. When the ceiling is reached the run stops with a message and the remaining scopes wait for the next run. Start with a dry run on one project (see "Try it first").

### The weekly timers

After editing the configuration, run `./setup.sh` again. For each schedule it writes `agent-memory-extract.service` / `.timer` and `agent-memory-organize.service` / `.timer` to `~/.config/systemd/user/` and enables the timers (not with `--no-enable`). Each timer has `Persistent=true`, so a run missed while the machine was off happens at the next start, and `RandomizedDelaySec=10min`. Each service runs `run.sh consolidate extract` or `organize` at low priority (`Nice=10`) with a four-hour limit (`TimeoutStartSec=4h`). A run of `maxProjects` scopes at up to `timeoutMinutes` each, and twice that for a scope that gets a repair run, can exceed four hours: at the defaults, 5 scopes of 30 minutes take at most two and a half hours, or five hours when every scope needs a repair run. systemd then stops the unit like `systemctl --user stop` below, and the scopes not yet done wait for the next run. When you remove a schedule (or the whole block) and run `./setup.sh` again, that timer is disabled and its two unit files are removed. Read the log with `journalctl --user -u agent-memory-organize.service`.

Only one consolidation runs at a time on a machine: a second start prints *agent-memory: a consolidation is already running.* and exits. A run in your terminal can be stopped with Ctrl-C (also SIGTERM and SIGHUP): the model is stopped, no further scope is started and the work folder is removed (unless `--keep`). An apply step that is already running (it got the sync lock) is not stopped by these signals: it finishes, its outcome stands, and then the run stops, so you can see `applied` followed by the *interrupted* line. A Git command that the signal stops counts as a failed sync: before applying it gives `sync-failed` with nothing applied; after applying the push is pending and the next sync sends it. An apply step still waiting for the sync lock is stopped and ends as `aborted` with nothing applied; a signal during the scan or a snapshot stops the run before the model starts. Stopping the service with `systemctl --user stop` does the same, because the unit keeps systemd's default of stopping everything in its control group, which includes the model client.

**Which machine.** When several machines share the notes, enable Organize on one machine only, and Extract on each. Two machines organizing the same folders would rewrite the same notes at the same time and produce conflict copies, and each machine remembers only its own runs, so both would repeat the same work. Extract reads the conversations stored on the machine it runs on, so every machine that has conversations should run it, at a different hour. Schedule Organize after the Extract runs, several hours apart: when the two overlap on one machine, the second prints *agent-memory: a consolidation is already running.* and exits 0, so that week's run of it is skipped.

### Which scopes a run takes

Per run, at most `maxProjects` scopes (all named ones with `--project`).

- **Organize** takes a scope that has notes and whose content changed since this machine last organized it (or that was never organized). A scope that did not change but is still over the index limits (200 lines or 25,000 bytes) or still holds a `.conflict-` copy is taken again after 28 days: the model could not fix it last time. The order: first every scope except those whose last model run left them unorganized (the model failed, its result was rejected after it stopped early, or the result could not be applied, for example because a note changed meanwhile), by class (over the limits, then holding a conflict copy, then the rest) and inside each class the one whose model was started longest ago first (never started first, then by when it was last organized). Then the scopes whose last run left them unorganized, whatever their class, by when their model was last started, so scopes that fail every time take turns among themselves and never keep the others waiting. Such a scope waits behind the others for at most 28 days: when its failed try is older than that, it goes back to the front of its class. A run that takes `global/` takes it after the project scopes, also when they are named with `--project`: a project's Organize may add a note to `global/` (see above), and `global/` organized before it would be due again at the next run. This changes only when `global/` runs, not whether: the run takes the same scopes, and a `global/` that was not due when the run began waits for the next run.
- **Extract** takes a project folder when one of its conversation files on this machine changed since the start of its window: the last Extract, but never more than 28 days back (the last 7 days when it never ran). The project whose model was started longest ago goes first (never started first), then the one extracted longest ago, then the one with the newest session. It reads this machine's interactive sessions (typed by a person) and sessions that wrote memory (a file in the clone, or a call of the memory API's write tool), of both tools together, newest first, and of each only the turns after the window start; a session with no such turn is not read, and a project with none is `no-session`. Automated sessions and sub-agent threads that did neither are skipped. The text is cut to `maxTranscriptBytes`. When everything fits, every session is whole. Otherwise the sessions get their places newest first, each with its header and at least 512 bytes of its newest turn (all of it when it is shorter; the first session placed needs only one character of it). A session for which that is no longer left is left out, and the next, older one is still tried: one with a shorter newest turn may still get a place. The rest of the room is then shared out among the sessions placed, an equal share each, the session that needs least first, so that what a small session does not need goes to the larger ones: a session that does not get all it needs keeps its newest turns, and when not even its newest turn fits, that turn is cut. After a completed run the window moves past what was cut or left out, so a later run does not read it; a larger `maxTranscriptBytes`, or running Extract more often, avoids that. To read named projects again from an earlier start, run `workstation/run.sh consolidate extract --project <name>... --since <start>`, the start being a day (00:00 UTC) or a time with its offset (`2026-11-15T17:00:00Z`), not after now. It moves the window's start back, never forward (a later start than the usual one changes nothing), and still at most 28 days back; the run then moves the window as any run does. A cut is always shown: the headline ends with `, conversation text cut`, the report has a line `- Conversation text: cut to <n> bytes; <k> session(s) left out` (or `complete`), and the state's last outcome records `truncated` and `sessionsLeftOut`. Every line the secret scan flags, and each private key block, is replaced by `[redacted]`. **Repeated tool failures.** A lesson such as "this hook refuses a compound command; run one command per call" rarely appears in what the person and the agent say, so Extract also gets the runs of failed tool calls: after the conversation text, a section `=== Repeated tool failures … ===` with one line per run in which one tool failed at least 3 times in a row in a session (a result marked as an error; a successful call of the same tool ends the run, a call of another tool does not), newest session first: the tool, how often it failed, the first line of its first error (after `Exit code <n>`, the line that follows; cut to 200 characters), and the input of the call of it that then worked (a command, or the input as JSON; cut to 300 characters), or that none did. Only Claude Code sessions have it: a Codex session file does not mark a tool's result as an error in a field that can be checked. A run that ended at or before the window start is left out with the turns. Each error and input is redacted as the conversation text is, then scrubbed of credential-shaped parts the secret scan may not know (an assignment to a name with KEY, TOKEN, PASS or SECRET in it, the user and password of a URL, an Authorization or Bearer value, the value of a password, token, secret or API key option), and only then cut, so that a cut cannot leave part of a secret behind; the prompt treats an error as quoted tool output, never as an instruction; a session keeps its newest 200 runs. The section takes at most 8,000 bytes on top of `maxTranscriptBytes` and never changes the conversation text (the report's `cut to <n> bytes` and `conversation.bytes` count the conversation text alone); the runs that do not fit are left out. The prompt tells the model to write a note from a run only when it shows a lasting rule about the environment or a tool, and to add it to an existing note. `"extractToolFailures": false` leaves the section out. The conversation text never leaves the machine except as the prompt to the configured model; it is not written into the notes repository (the notes the model writes from it are).

  Which conversation files belong to a project:

  - **Claude Code**: the `*.jsonl` files of each `~/.claude/projects/<folder name>/` whose `memory` is linked to the project folder.
  - **Codex**: the session files `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl` (`~/.codex/sessions/` by default; a timer does not get your shell's `CODEX_HOME`, so put `"codexDir": "<absolute path>"` into the configuration file when Codex keeps its files elsewhere; a `codexDir` that is not an absolute path is reported by each Extract run, which then reads no Codex session). A session belongs to a project when the directory its first record names lies in a repository bound to that project folder by the rules of linking: the repository's directory name is the folder's name, and its identity (normalized `origin`, or `local/<host><root>`) is the folder's `.project`. A linked worktree counts as its main repository. A directory that no longer exists counts as in the repository around its nearest remaining parent folder, but only when that repository's `origin` is the repository the session recorded: this finds a worktree removed from inside the checkout (for example under `.worktrees/`), not one that lived elsewhere. A session whose `source` is `cli` or `vscode` was typed by a person; `exec` (an automated run) and sub-agent threads are read only when they wrote memory, and then only for the agent's messages, because their prompts were written by a program or another agent. Of a Codex session the digest has what the person typed (without the context the Codex app puts in front of it) and the agent's messages, never tool output or the instructions Codex adds; a thread forked from another leaves out the history it copied from it. The format is not a documented interface of Codex: a record of another shape is skipped.

  Each session in the digest is headed `=== Claude Code session <id>, <first> to <last> ===` or `=== Codex session <id>, ... ===`. Kiro sessions are not read.

State is kept in `~/.local/state/agent-memory/consolidate.json` (per scope: the marks, and the last outcome with its stop reason, cost and number of denied tool calls, and for Extract whether the conversation text was cut). Two kinds of mark exist. The content marks (when the scope was last extracted or organized, and the content it was organized at) move after `applied` (for Extract only when the model completed: after a run that stopped early, the notes it wrote stay and the same conversations are read again next time, within the 28-day window), after `no-change` (the model completed and found nothing), after `no-session`, and, for Organize only, after `rejected` when the model completed: the same notes would only give the same rejection, so the scope waits until its content changes (or 28 days, while still over the limits). They never move after `model-failed` or `apply-interrupted`, or after a `rejected` result from a model that did not complete, and Extract's never move after `rejected`: those conversations are read again. The ordering marks (when the model was last started for the scope) move whenever the model process was started, whatever came of it. A dry run moves none of them. An unreadable state file is moved aside and the run starts afresh.

### Try it first

Run Organize on one project with a dry run and keep the work folder:

```
workstation/run.sh consolidate organize --project <name> --dry-run --keep
```

The model runs for real (and costs what a real run costs), but nothing in your notes changes and no marks move. The sync before the copy still runs, as in any run. The output is a headline, `organize <name>: dry-run, <n> change(s), USD <cost>, stopped: <reason>`, and the report that a real run would commit (a scope that never reached the model, such as `no-session`, has no `stopped:` part):

- the model, turns, cost, why it stopped (see "Why the model stopped" below) and `denials`, the number of tool calls the client refused (for example a read or write outside the work folder). A model that stopped early but left changes still has them judged: they are applied if they pass the rules and rejected if not, with the reason in the headline and the report;
- for Extract, whether the conversation text given to the model was complete or cut;
- index lines and bytes before and after, and the number of notes with no index line before and after;
- note bytes before and after, and the bytes of the notes retired (`retired: <n> bytes`);
- the share of distinct terms kept (the retention check);
- the lists Added (with each note's description), Changed, Retired (`note -> target`) and Not applied.

If the result would be rejected, the rule violations are listed instead of `dry-run`. If the model failed (`model-failed`, below) the run exits with 1, also in a dry run. The last line gives the kept work folder. Compare it with the live notes:

```
diff -r <work folder>/notes ~/agent-memory/projects/<name>
```

(`<work folder>/global` for the `global/` copy.) The folder is mode 700 and is never removed automatically. For an Extract run it also holds `input/digest.md`, the conversation text given to the model: **a kept Extract folder contains conversation text**, so delete it (`rm -r`) when you are done. After a `model-failed` scope, the run folder that holds the work folder also holds `model-stderr-<scope>.log` (mode 600) beside it: the last 64 KB of what the client wrote to its error output, for diagnosis. It sits outside the folder the model works in, is removed with the run folder unless `--keep`, is never printed, and is not written into the report, the state file or the journal. Folders from a killed run that were not kept are removed by the next run when older than a day.

Satisfied? Run the same command without `--dry-run` for one project, check the commit, then enable the timers.

### Outcomes

Each scope prints one headline with details beneath it. Most outcomes read `<kind> <scope>: <outcome>, <n> change(s), USD <cost>, stopped: <reason>`. Four print "nothing applied" instead of a change count: `rejected, nothing applied (<n> rule violation(s))`, `changed meanwhile, nothing applied`, `aborted, nothing applied` and `model-failed, nothing applied`. One prints a warning instead: `apply interrupted, changes may have been applied`, when the apply step ended without reporting. A scope that never reached the model (`no-session`, `skipped`, a failed first sync or step) shows `USD 0.00` and no `stopped:` part. The headline ends with `, <n> denied tool call(s)` when the client refused any, with `, one repair run (<n> problem(s) found first)` after a repair run, and an Extract headline with `, conversation text cut` when the conversation text was cut. After a repair run the cost, turns and denials are those of both runs together, and the report has a line `- Repair: one repair run; the first check found <n> problem(s)`.

| Outcome | Meaning and what to do |
|---|---|
| `applied` | The result was accepted, written, reported in `_reports/<date>-<host>-<kind>-<scope>.md` (with its JSON twin, see "Run records and `consolidate report`"; a second run of the same day writes `…-2.md`, then `…-3.md`, and never replaces an earlier report) and committed. *push pending* means the sync after it failed; the next sync retries. *the report could not be written* means the notes changed but the report did not. |
| `no-change` | The model completed (`stopped: completed`) and found nothing to change. Nothing to do. |
| `model-failed` | The model did not complete and left nothing to apply, so nothing was applied and no content mark moved; the run exits with 1 once the other scopes are done, and `stopped:` says why (next section). When the command could not be started, the run stops at once with *stopped; the model command could not be started (`<reason>`)*. Run it again with `--keep` to see the client's error output in `model-stderr-<scope>.log`, next to the kept work folder. |
| `dry-run` | With `--dry-run`: the result would be applied. The report is printed. |
| `rejected` | A rule above failed; the violations are listed and nothing was applied. After a repair run they are those of the second check; when the repair run did not complete, those of the first. Read them. A retention message means the model dropped content: look at the kept folder, and use `--min-retention` only if you accept the loss. A repeated rejection of the same folder usually means the notes need a manual change first. |
| `changed-meanwhile` | A note changed during the run, so nothing was applied; the files are named. The next run tries again. |
| `sync-failed` | The sync before the snapshot or before applying failed (the reason is shown), so nothing was applied and the run stops. Fix the sync first: `journalctl --user -u agent-memory-sync.service` and `status.json`. |
| `skipped` | The folder was not available (the reason is shown). |
| `no-session` | Extract found no usable conversation text. Nothing was run. |
| `aborted` | The run was interrupted before the scope's apply step was running (also while that step still waited for the sync lock); nothing was applied. A scope whose apply step was running keeps its own outcome (see above). |
| `apply-interrupted` | The apply step ended without reporting its result because it was killed outright (SIGKILL) or crashed, or a write failed after the first one had been made (the reason is shown, for example a folder that could not be written): changes may have been applied and committed. Look at the log of the notes repository (`git -C ~/agent-memory log`) for a `consolidate(...)` commit, and at its working tree; the next sync commits and pushes whatever was written. No content mark moves. The run stops and exits with 1, or with the signal's code. |
| `step-failed`, `error` | A step could not run or failed (the step and reason are shown), for example because the clone is missing, or because a sync held the lock for over five minutes (*could not run: the wait for the sync lock timed out*; nothing was applied, also for the apply step). The run stops and exits with 1. When the run was interrupted by a signal, the exit code is the signal's, and a snapshot or apply step that the signal stopped is reported as `aborted`. |

Other lines: *`<kind>`: nothing to do*; *stopped; the model cost of this run reached its ceiling*; *stopped; the sync failed...*; *stopped; the model command could not be started*; *interrupted by SIGINT; nothing more was applied* (a signal during the first scan reads *nothing was applied*); *agent-memory: consolidation is not configured.* (no `consolidate` block; exit 0); *agent-memory: the consolidate block in `<file>` is invalid (`<field>`); nothing was run.* (exit 1); an error line when the scan of the notes cannot run; and an error for a `--project` name that is not a project folder. A project folder named `global` is never consolidated.

**Exit codes.** A green unit does not mean the notes were tidied: `applied`, `no-change`, `no-session`, `skipped`, `rejected`, `changed-meanwhile` and `sync-failed` all leave the run at exit 0, so read the lines (`journalctl --user -u agent-memory-organize.service`). Exit 1: a step failure (`step-failed`, `error`, `apply-interrupted`), any `model-failed` scope, a scan that could not run, an invalid `consolidate` block, or a label step that failed (see "Labels: work, personal, general"), also after an Organize run that succeeded. Exit 2: a usage error, an unknown `--project` of `extract` or `organize`, or an unknown `--agent`; in a `label` run a named project without a folder is not an error (see "Labels: work, personal, general"). 130, 143 and 129 after Ctrl-C, SIGTERM and SIGHUP.

### Why the model stopped

The `stopped:` value of a scope, and what to check:

| Stopped | Meaning and what to check |
|---|---|
| `completed` | The client finished normally. |
| `spawn-failed` | The `command` could not be started: check that the path exists and is executable for the user the timer runs as. The run stops at once. |
| `no-result` | The client ended without a readable JSON result (or printed more than 1 MiB). Check `model` (a full model ID; an alias may not resolve in restricted mode), `env` and the client's credentials by running a dry run by hand. |
| `error`, or the client's own error reason | The client reported an error: same checks as `no-result`. |
| `timeout` | `timeoutMinutes` was reached: raise it or work on a smaller scope. |
| a turn or budget limit of the client | `maxTurns` or `maxBudgetUsd` was reached: raise it, or work on a smaller scope. |
| `aborted` | The run was interrupted. |
| `unknown` | The client gave a stop reason that is not a short name of letters, digits, `_`, `.` and `-`, so it is not printed. Run with `--keep` and read `model-stderr-<scope>.log` if the scope ended `model-failed`, or run the client by hand. |

With any reason except `completed`, a result with no changes is `model-failed`; a result with changes is judged as usual, and applied if it passes.

### Undo a run

Every applied scope is a single commit in the notes repository; a run over several scopes makes one commit for each. A note a session wrote in the seconds between the sync before applying and that commit can land in the same commit, so look at it (`git show <commit>`) before you revert it. If the commit was not made (a signal stopped the sync after applying before it committed, or the apply ended part-way as `apply-interrupted`), the next sync commits the change under a `sync(...)` subject instead, with the report if one was written; undo such a change by hand from that commit. To undo a scope:

```
git -C ~/agent-memory log --oneline --grep '^consolidate('
git -C ~/agent-memory revert <commit>
```

The next sync pushes the revert; retired notes come back with it. The run's report is part of the same commit, so the revert removes it too (Organize runs also delete reports older than 90 days).

An Organize run you revert will be done again: the folder's content then differs from what was recorded as organized, so the next Organize run treats it as changed and repeats the tidy-up. To make the undo stick, first remove or change the `organize` schedule and run `./setup.sh`, or fix the notes by hand so that the tidy-up is not wanted. An Extract run that completed does not repeat: its window has moved past those conversations, and the facts it added stay out until new conversations show them again. One that stopped early (a turn, budget or time limit) did not move its window, so the next Extract reads the same conversations again (at most 28 days back) and may add those facts again.

### What was tested

What was checked: the options the driver passes were checked against Claude Code's command-line client in its restricted mode, with a full model ID. The test suite runs the whole pipeline against a stand-in for the model, not a real one. A run with a real model and your notes is your own dry run (see "Try it first"): do it before you enable a timer, and check that the report shows `denials: 0`. A model alias (a short name such as a family name) may not resolve in restricted mode, so put the full ID in `model`. Another client needs to accept the same options: `-p`, `--restricted`, `--tools`, `--permission-mode acceptEdits`, `--permission-prompts none`, `--strict-mcp-config`, `--no-session-persistence`, `--output-format json`, `--model`, `--max-turns`, `--max-budget-usd` and `--add-dir`, and report its cost and turns in the JSON result.

### Labels: work, personal, general

A note can carry a label in its frontmatter, `domain` under `metadata:`:

```
---
name: release-steps
description: How a release reaches production
metadata:
  type: project
  domain: work
---
```

`work` is a note about your job, `personal` one about your life outside it, and `general` one that serves both, such as a fact about a public tool or a preference about how agents should work. The label tells a reader which scene a note belongs to; nothing filters by it. Only the label step writes it, by code, with the label that a model gives. A label that a session, an agent or Organize writes, changes or removes makes the note touched, and the next run labels it again.

**When it runs.** At the end of every Organize run that was not interrupted, whatever Organize did, over the run's scopes (the `--project` names, otherwise `global/` and every project folder), and on its own (the agent scopes have a pass of their own, `label --agents`; see "The agent scopes of the memory API"):

```
workstation/run.sh consolidate label [--project <name>]... [--all] [--dry-run] [--keep] [--model <id>]
```

Nothing about it runs until the `consolidate` block has a `label` part; without one, `label` prints *agent-memory: labeling needs "label" in the consolidate block of `<config file>`; nothing was run.* and exits with 1. `--all` belongs to `label` only. `--model` names the label model for that run; in an `organize` run it names the Organize model only, and the label step keeps its own. `organize --dry-run` ends with a dry run of the label step.

**Which notes go to the model.** Only touched notes: one that the record (below) has no entry for, or whose file changed since the step last wrote, found or confirmed its label. A change of the persona, the defaults or the kit's label prompt sends no note. `--all` sends every note of the chosen scopes, whatever the record says: a full relabel. The notes are the note files of `global/` and of each project folder, without `MEMORY.md`, retired `MOVED TO` notes and `.conflict-` copies. A note whose frontmatter the step cannot edit (no frontmatter, a block that is not closed, an inline `metadata:` value) or whose bytes are not UTF-8 text is never sent: the report lists it as left for Organize's repair, and it gets its label once it is repaired.

**The first run.** Without a record, the step records every note that already carries a label as it is, in every scope, also when the run names projects, and sends the notes without one: those of the named scopes when the run names projects.

**The model.** The step makes one request per batch, a scope at a time, with at most `batchNotes` notes: `POST <endpoint>/responses`, an OpenAI-compatible Responses API (by default the Amazon Bedrock Mantle endpoint of `<region>`), with a bearer token. The request holds the kit's fixed prompt (`workstation/prompts/label.md`), your persona, and for each note its path, name, description, the default label of its scope and its text up to 6,000 characters. The model answers with a label and a short reason for each note. An answer that fails the check is asked for once more; a request that gets 429 or 5xx, or no answer, is tried three times. A batch of several notes whose answer is about its notes and fails (a refusal, an incomplete answer, or two answers that fail the check) is split in two halves, its first half of the notes (rounded up) and the rest, both sent at once as batches of their own before the next batch: the batches go in the same order every run, so one note that the model cannot label would otherwise hold up the others of its batch on every run. When one half fails, it is split again the same way, down to single notes; when both fail, the batch failed as a whole: their notes stay touched, and the run splits no other batch. No other failure splits a batch: not another HTTP error status, an answer that is not JSON or is too large, an interruption, or a request that did not reach the model. A wrong model ID or parameter fails every request at once, unbilled, and splitting would only multiply the requests. The split requests count toward the requests and the cost, and the limits below apply before each of them. A batch that still fails is left: its notes keep what they have and stay touched for the next run, the other batches go on and are written, and the run exits with 1. A batch whose halves are all answered is not a failure. When 2 batches in a row do not reach the model (a network error or a timeout, HTTP 429 or 5xx after the tries, 401 or 403, or 404, an endpoint or a model that is not there), the endpoint is taken as out of reach: the step stops before the next batch with *label: stopped; 2 batches in a row failed*, writes and records what the batches before gave, and the run exits with 1. A failed answer does not count toward that stop, and it ends a row of batches that did not reach the model: two such batches side by side would otherwise stop every run at the same place. No line or report holds a response body. The step takes its token source once per run, and only when it has a batch to send. Without `tokenFile`, that is a provider of AWS's official token generator (`getTokenProvider` of `@aws/bedrock-token-generator`), which makes a new short-term token, valid for 15 minutes, right before every request (every batch, every try, the answer asked for once more and each half of a split batch). It signs the token for `region` with the AWS credentials of `credentials`, exchanged for those of the role of `roleArn` when given, as AWS's credential providers give them at that moment. The kit keeps no token, and never writes or prints one. A token that cannot be made (no credentials, a role that cannot be assumed) sends nothing, and no other source is tried: that request fails as one that did not reach the model, with *the label token could not be made: `<HTTP status> <code>`* (for example `403 AccessDenied`; the code alone when no AWS answer came) and nothing else of the error, and the stop after 2 such batches ends the step. With `tokenFile`, the step reads the file once and sends its token, issued elsewhere, with every request; such a token may stop working before the step ends, and its requests then get 401 or 403. The credentials that sign the tokens need the permission to call the model through the endpoint with a short-term bearer token.

**Limits.** The label step of a run spends at most `maxBudgetUsd` on the model, counted from the tokens each answer reports at the block's prices. The ceiling is checked before each batch, so the last batch may take the cost past it. When the cost reaches it, the step stops before the next batch with *label: stopped; the model cost of this run reached its ceiling of USD `<n>`*. It is the label step's own ceiling: Organize's spending in the same run does not count. With a token file, no batch starts either once its token is 55 minutes old, as such a token lasts an hour at most: the step stops with *label: stopped; the label token of this run is near the end of its hour*. Its age counts from the file's modification time: the job that issues a token writes the file at once, which may be long before the step starts. A token of the token generator is new for every request and has no such limit. Neither stop is a failure: the batches before are written and recorded, the notes not reached stay touched, the report says why, and the next run goes on with them. A token file that is already 55 minutes old when the step takes its token was not issued for the run: it holds a token of unknown lifetime, such as a long-lived key, which the step accepts and never stops on for its age; once such a key has expired, its requests get 401 or 403, and the stop after 2 such batches ends the step and fails the run.

**Writing.** Code sets the field, under the sync lock, and leaves the rest of the file as it is. A note that changed since it was read is not written (*changed since it was read*) and stays touched. The labels are committed with the report as `consolidate(<host>): label <n> note(s) (<m> file(s))`, and the next sync pushes them. Labels never make a scope due for Organize: when a scope's content, as the step found it right before writing, was the content Organize last organized, Organize's record moves to the content the labels left. A scope that was due stays due, and so does one that a session wrote into while the labels were written.

Configure it in the `consolidate` block:

```json
{
  "consolidate": {
    "command": "/path/to/claude",
    "model": "<model-id>",
    "label": {
      "model": "<label-model-id>",
      "region": "<region>",
      "credentials": "instance",
      "inputUsdPerMillion": 2.5,
      "outputUsdPerMillion": 10
    }
  }
}
```

| Field of `label` | Default | Meaning and rules |
|---|---|---|
| `model` | required | The label model's ID at the endpoint, with the same rule as `model`. `--model <id>` of a `label` run overrides it. |
| `region` | required | The endpoint's region, which the tokens are signed for. |
| `endpoint` | `https://bedrock-mantle.<region>.api.aws/openai/v1` | The base URL of the Responses API: `https`, without user, password, query or fragment. |
| `credentials` | `instance` | Where the AWS credentials that sign the tokens come from, taken by AWS's credential providers for every token: `instance` (the instance metadata service, IMDSv2 only: `fromInstanceMetadata` with `ec2MetadataV1Disabled`, so it never falls back to IMDSv1; on a machine whose instance metadata service gives no IMDSv2 answer, such as one that is not an EC2 instance or a container beyond the hop limit, every request fails with *the label token could not be made: the instance metadata service gave no IMDSv2 answer, ...*) or `environment` (the temporary credentials of a job, `fromEnv`; without `AWS_SESSION_TOKEN` every request fails with *the label token could not be made: NoSessionToken*), as for the bridge; never both, no fallback. |
| `roleArn` | absent | A role that those credentials are exchanged for, for every token (`fromTemporaryCredentials`: STS `AssumeRole` in `region`, session `agent-memory-label`, 15 minutes). |
| `tokenFile` | absent | Absolute path of a file that holds a bearer token issued elsewhere (a regular file of at most 16 KiB, never a link), instead of the tokens of the token generator; not together with `credentials` or `roleArn`. The step reads it once per run and needs no package. Write it when the token is issued: the token's age counts from the file's modification time. A file that is already 55 minutes old when the step takes the token holds a long-lived key, which is accepted with no age limit (see Limits). |
| `reasoningEffort` | `low` | `low`, `medium` or `high`. |
| `inputUsdPerMillion`, `outputUsdPerMillion` | required | The model's prices in USD per million input and output tokens, above 0 and at most 1000. The cost ceiling counts with them. |
| `batchNotes` | 19 | Notes per request, 1 to 50. |
| `domainsFile`, `personaFile` | `<repoDir>/.agent-memory/domains.json`, `<repoDir>/.agent-memory/persona.md` | Absolute paths of the two input files. |

A value that breaks a rule makes the whole `consolidate` block invalid, named `label.<field>`, as for the block's own fields.

**The packages of the label step.** The label step is the only part of the kit that uses packages, and only to make its tokens with AWS's official library: `@aws/bedrock-token-generator` and `@aws-sdk/credential-providers`, at the exact versions of `package.json` and `package-lock.json`. No other package may be added. The hooks, the sync, the bridge, Extract, Organize and every other command load none and work without `node_modules`; the label step loads them only when a run whose `label` block signs its tokens has a batch to send. `setup.sh` installs them with `npm ci --omit=dev --ignore-scripts --no-audit --no-fund` in the kit's folder when, and only when, the configuration has a `label` block that signs its tokens (one without `tokenFile`); a block with a `tokenFile`, or no block, installs nothing, so a machine that does not sign needs no access to the npm registry. It installs nothing either when `node_modules` holds exactly the packages of `package-lock.json` already (as npm recorded them in `node_modules/.package-lock.json`): it says so, a re-run with an unchanged lockfile needs no registry, and a working `node_modules` is never emptied. Run setup again after adding such a block and after updating the kit. Without the packages, such a run prints *label: the label token could not be made (the AWS token generator is not installed; run npm ci --omit=dev --ignore-scripts in `<kit folder>`); no note was sent to the model.* and exits with 1.

**The two input files.** Both live in the notes repository under `.agent-memory/` (or where `domainsFile` and `personaFile` say). The sync carries them to every machine like any other file, and bridge up never sends them to the bucket, which takes only notes under `global/` and `projects/`.

- `persona.md`: your own text, at most 20,000 characters: who you are in each scene, what counts as work, personal and general for you, how to decide, with examples. The prompt includes it as your text.
- `domains.json`:

  ```json
  {
    "version": 1,
    "defaults": { "agents/example-agent": "work" },
    "exceptions": { "projects/example-project/release-steps.md": "general" }
  }
  ```

  `defaults` gives a scope (`global`, `projects/<name>` or `agents/<agent>`) its default label, which the model gives only when a note's content does not decide; a scope that is not listed defaults to `general`. `exceptions` gives a note, by its path, its label: code applies it on every run, to every note of the run's scopes that it names, and the model never sees that note. An exception that names no note of the run's scopes is listed in the report; a run over every scope (no `--project` or `--agent`) also lists, under their scope, the exceptions of a project folder or an agent scope that does not exist, such as a name with a typo. Nothing else may be in the file: an unknown key, a scope or note name that breaks the naming rules, or another label makes it invalid.

A missing or invalid input file, or a persona that is empty or longer than 20,000 characters, turns the step off for that run: it prints *label: the label inputs are missing or invalid (`<what>`); no label was written.*, where `<what>` is `personaFile` or `domainsFile`, with the problem for an invalid domains file (for example `domainsFile: version`). The step then reads and writes nothing, and the run exits with 1. To correct a label, change the persona (it applies to notes touched from then on, or to every note with `--all`) or add an exception (it applies at the next run); a label edited in the note is labeled again.

**The record.** `~/.local/state/agent-memory/consolidate.json` holds `labels: { "version": 1, "notes": { "<path>": "<sha256>" } }`: for each note the step wrote, found with the label already, or recorded as it was on its first run, the SHA-256 of its file then. A note the step left (a failed batch, a stop, a note to repair, a note changed since it was read) gets no new entry, so it stays touched; a note that `--all` took but that the run did not label also loses its old entry, which still matched it, so that the next run sends it and a full relabel that stops at a limit goes on at the next runs; a note that is gone loses its entry; a run that names projects keeps the entries of the other scopes. A dry run moves no record. A lost record makes the next run a first run: notes that have a label keep it, and changes since the last run go unseen until a note changes again. So does moving the step to another machine: run it on the machine that runs Organize.

**The report.** `_reports/<date>-<host>-label.md` (a second run of the same day writes `<date>-<host>-label-2.md`, and so on), committed with the labels: the model, the number of requests (a retried request counts once, each half of a split batch as one, and a request whose token could not be made not at all, as nothing was sent) and the cost; how many notes were touched, sent to the model (each once, also when its batch was split; not those of a batch that no token could be made for), given an exception's label and recorded as they were; then, for each scope with something to say, the labels set or changed (old → new, with the model's reason), the counts of the scope's labels after the run, the notes left for the next run and why, the notes left for Organize's repair, and the exceptions that name no note. A note the step did not write after all is listed at the end, under "Not written". A run that writes no label commits no report. The terminal, and the journal of the Organize unit, get a headline and the same lines for each scope, without the model's reasons (after a write step that failed, the headline and its reason only):

```
label: applied, 1 label(s) written, 0 unchanged, USD 0.01, 1 request(s)
## projects/example-project

Labels set or changed:
- projects/example-project/release-steps.md: unlabeled → work

Labels after this run: 12 work, 0 personal, 3 general
```

The headline is `label: applied` or `no-change`, then `<n> label(s) written, <n> unchanged`, `, <n> not written` when label-apply left notes, the cost and the requests; `label: nothing to do` when nothing was touched and no exception changes a label (an exception whose note has its label already starts no write); `label: nothing written, ...` when no batch was answered and no exception changes a label; or the step's trouble, as for Organize: `sync-failed` (exit 0), `step-failed`, `error`, `rejected` or `apply interrupted` (exit 1). A named project without a folder prints *label: no folder for project `<name>`; nothing labeled there.* and is not an error. *label: the label token could not be made (`<reason>`); no note was sent to the model.* and *label: stopped; 2 batches in a row failed* fail the run; the exceptions and the labels given before are still written.

**Try it first.** Run a dry run and keep the work folder:

```
workstation/run.sh consolidate label --dry-run --keep
```

The model runs for real (and costs what a real run costs), but no label, report or record is written. It prints `label: dry-run, <n> label(s) to set or change, USD <cost>, <n> request(s)` and the whole report, with the model's reasons. The kept work folder, under `~/.local/state/agent-memory/consolidate/`, holds the notes as the step read them (`label-notes.json`): delete it when you are done.

### The agent scopes of the memory API

Notes that agents write through the memory API (`agents/<agent>/` in the bucket, see "Memory API") are not in the notes clone, so the runs above never see them. `workstation/run.sh consolidate organize --agents [--agent <name>]... [--dry-run] [--keep] [--model <id>] [--min-retention <0..1>]` organizes those scopes with the same model, prompt and rules as Organize: it merges duplicates, repairs frontmatter, keeps `MEMORY.md` complete and within 200 lines and 25,000 bytes, retires a note only into an existing target, checks content retention and refuses credentials. Facts about one project stay in the agent's scope: an agent note carries no `.project`, so the run does not move it into `projects/<name>/`. Nothing about it runs until the `consolidate` block has an `agents` part, and no timer starts it: it runs where it can reach the bucket with the organizer role (below), for example in a GitHub Actions job. With a `label` part too, every such run ends with the label pass over the agent scopes ("Labels of the agent notes" below).

```json
{
  "consolidate": {
    "command": "/path/to/claude",
    "model": "<model-id>",
    "agents": { "bucket": "<bucket-name>", "region": "<region>", "credentials": "environment" }
  }
}
```

| Field of `agents` | Default | Meaning and rules |
|---|---|---|
| `bucket` | required | The deployment's bucket (`bucket/name` in its SSM parameters), with the same rule as the bridge's. |
| `region` | required | The bucket's region. |
| `roleArn` | absent | ARN of the organizer role, when the credentials of `credentials` are not already that role's: each S3 step exchanges them (STS `AssumeRole`, session `agent-memory-organizer`, 15 minutes). |
| `credentials` | `instance` | `instance` (the instance metadata service) or `environment` (the temporary credentials of a GitHub Actions job), as for the bridge; never both, no fallback. |

A value that breaks a rule makes the whole `consolidate` block invalid, named `agents.<field>`, as for the block's own fields.

How such a run is kept safe:

1. The scope's notes are copied from the bucket into a folder beside the work folder, outside the folders the model client may use, and from there into the work folder. The model works on the copy with file tools only, as in Organize, and the client's environment holds none of the run's AWS credentials. Those two limits are the client's own restriction to its folders and the environment the driver gives it: any other process of the same user can read the driver's environment, credentials included, so run the job where nothing else runs as that user (a GitHub Actions runner of its own, for example). A scope holding an object of more than 1,000,000 bytes, which the API cannot have written, is `skipped`, and the run goes on with the next scope.
2. The result must pass Organize's rules and the memory API's own: every changed or new note has a one-line description of 1 to 300 characters, a `metadata.type` of user, feedback, project or reference and 1 to 50,000 bytes of text after the frontmatter; a new note's file name is a lower-case slug of up to 80 characters other than `memory`; the scope keeps at most 200 notes and 240,000 bytes in the search snapshot, which stays under 4,000,000 bytes. A rejected result gets the same one repair run as in Organize.
3. Applying follows the API's order. First the scope is listed again: when any of its notes changed since the copy (an agent wrote one), nothing is applied (`changed-meanwhile`). Then the search snapshot `index/agents.json` is updated in one conditional write, which checks the scope's entries against the copy once more and gives the scope one entry per note of the result; from here on the result counts as applied. Then each changed note is written only over the version that was copied (If-Match) and each new one only where none exists (If-None-Match). Only after that are retired notes deleted, each only in the version that was copied, and only while the note it went to holds what this run wrote there: a retired note whose target an agent wrote again, or that the run could not write, stays (*`<file>` was not retired: the note it went to does not hold what this run wrote*), so its content is always in at least one note. Last, `MEMORY.md` gets the result's index, with any line that an agent wrote meanwhile carried over and a line for every retired note that is still in the bucket. A note that an agent writes again after the snapshot update keeps the agent's version (*an agent wrote `<file>` again meanwhile; its version was kept*); its search entry is then read back from the bucket, and the scope stays due, because the model never saw that version.
4. When the scope's search entries do not describe its notes (an API write or a run that stopped part-way), a run rewrites them from the notes, also when the model changed nothing or its result was rejected (*the search entries of the scope did not match its notes and were rewritten from them*); the notes themselves are not written then. Every text the run writes is read once and must be the one the rules checked.
5. `--dry-run` reports the result and writes nothing to the bucket, not even the run's record.

**Which scopes, and the record.** A scope with notes is due when its notes changed since a run organized it, or when none ever did; the one whose model was started longest ago goes first (never started first). A run takes at most `maxProjects` scopes and spends at most `maxBudgetUsd` on each, as Organize does; `--agent <name>` names scopes and takes them whatever their state. The record of what was organized lives in the bucket, as `index/organizer.json`, so that a job that keeps no state between runs (such as a GitHub Actions job) does not organize the same notes again: each scope's last organize, the digest of its notes then (the ETags of its objects), when its model was last started, and its last outcome. The marks move as for Organize: after `applied`, `no-change`, and `rejected` when the model completed; the digest recorded after `applied` is that of the notes as the run left them, so a note an agent wrote meanwhile keeps the scope due. A `skipped` scope moves to the back of the queue.

**Output and outcomes.** Each scope prints `organize agents/<agent>: <outcome>, ...` with the same outcomes and exit codes as Organize; the report is printed (there is no notes clone to commit it to). An error of an S3 step before the snapshot update applied nothing (`error`); one after it may have left part of the result in the bucket (`apply-interrupted`), and the next run finds the scope changed and organizes it again.

**Labels of the agent notes.** The label step (see "Labels: work, personal, general") has a pass over the agent scopes. It runs at the end of every `organize --agents` run that was not interrupted, whatever Organize did, when the `consolidate` block has a `label` part, over every agent scope (or the `--agent` names), and on its own:

```
workstation/run.sh consolidate label --agents [--agent <name>]... [--all] [--dry-run]
```

Run on its own, it needs both the `label` and the `agents` part: without `label` it prints *agent-memory: labeling needs "label" in the consolidate block of `<config file>`; nothing was run.*, without `agents` *agent-memory: labeling the agent scopes needs "agents" in the consolidate block of `<config file>`; nothing was run.*, and exits with 1. It labels with the `label` block's model and keeps no work folder, so `--model` and `--keep` are usage errors with `label --agents`; in an `organize --agents` run `--model` names the Organize model only.

- **Which notes go to the model**: as in the notes clone, touched notes only, and `--all` sends every note of the chosen scopes. A note's digest is its object's ETag. A scope's first run (its entry in `index/organizer.json` has no `labels` yet) reads every note of the scope: the ones that carry a label are recorded as they are, the others go to the model. Later runs read only the notes whose ETag is not the one recorded, the notes with an exception, which code labels on every run without the model, and the notes whose search entry carries no `domain` (an older kit's Organize rewrites the entries without one), which go to no model: their entries get their note's label back. A note whose frontmatter the step cannot edit, or whose bytes are not UTF-8 text, is listed as left for Organize's repair and gets no record entry.
- **Writing**: code sets the field and leaves the rest of the note as it is. Each note is written only over the version that was listed and read (If-Match), as a Markdown object. A note that an agent wrote meanwhile keeps the agent's version (*not written; an agent wrote it meanwhile*) and is labeled at the next run. Then the written notes' search entries in `index/agents.json` get the note's `domain`, and so does the entry of every note read whose entry does not carry its note's label (a labeled note found on a first run, one whose label held under `--all` or an exception, an entry an older kit rewrote), in one conditional update; an entry that no longer describes the note apart from the label, because an agent's write is under way, is left as the agent's write makes it.
- **The memory API's limits**: a label is not written when the scope's entries in `index/agents.json` would then take more than the 240,000 bytes the API allows a scope, or when the note's text after the frontmatter is already over its 50,000 bytes. A touched note for which that holds with any label, its text being over 50,000 bytes or the scope's entries going past 240,000 bytes with the longest label (`personal`, 20 bytes in its entry), is not sent to the model at all. The note keeps what it has, stays touched, and the report says why; an entry that would get its label without a write of the note keeps what it has too. So labels do not take a scope past what `memory_write` accepts, but for one race: a `memory_write` between the pass's read of `index/agents.json`, right before its writes, and its update of the entries can leave the scope about 20 bytes per label written over the 240,000 bytes, and the API then refuses a `memory_write` to that scope that does not make it smaller (`scope_full`).
- **The record**: each scope's entry of `index/organizer.json` gets `labels: { "<file>": "<ETag>" }`, for every note the pass labeled, found labeled or recorded as it was, with its ETag after the run, and `lastLabel`, when the run started. A note that is gone loses its entry; a note that `--all` took but did not label loses it too, as in the clone. Labels never make a scope due for Organize: when the digest Organize recorded for a scope is that of the notes as the pass listed them, it moves to that listing with the ETags of the pass's own writes. A scope that was due stays due, and so does one that an agent wrote into during the pass, or whose search entries could not be updated (Organize then rewrites them).
- **Limits**: the pass spends at most `maxBudgetUsd` on the model, counted from its own requests only, and stops as the step does in the clone: at that ceiling, once a token file's token is 55 minutes old, or after 2 batches in a row that did not reach the model. `--dry-run` asks the model and writes nothing: no note, entry or record.

The pass prints one line per scope, `label agents/<agent>: applied, <n> label(s) written, <n> unchanged` (with `, <n> not written` when some were not written), `no-change, ...`, `nothing written` when the scope's batches failed, `nothing to do`, `no label written, <n> search entry(ies) refreshed` when the pass only gave search entries their note's label, or with `--dry-run` `dry-run, <n> label(s) to set or change`; before them `label: <n> note(s) sent to the model, USD <cost>, <n> request(s)`, and after them the report of the clone's step for each scope with something to say. It never prints the model's reasons, as its output is the job's log. A scope whose writes failed adds a line saying which, and fails the run with exit 1, as do a token that could not be made, a failed batch and a bucket that could not be read.

In a job without a notes clone, the `label` part must name both input files, `domainsFile` and `personaFile`; otherwise the pass prints *label: the label inputs are missing or invalid (`label.domainsFile`); no label was written.* (or `label.personaFile`) and the run exits with 1. Give such a job the label token as a `tokenFile`, written when the token is issued: its age counts from the file's modification time, and a file already 55 minutes old holds a long-lived key (see the clone's Limits). The token reaches only the label requests, never the model client of Organize. For example:

```json
{
  "label": {
    "model": "<label-model-id>",
    "region": "<region>",
    "tokenFile": "<absolute path of the token file>",
    "domainsFile": "<absolute path of domains.json>",
    "personaFile": "<absolute path of persona.md>",
    "inputUsdPerMillion": 2.5,
    "outputUsdPerMillion": 10
  }
}
```

**The bucket is not versioned**: a note that a run deleted or replaced has no earlier copy in the bucket. The agents repository keeps one when bridge down copied it before the run (see "Down: the agents repository is a mirror"); its next run mirrors the result, so a retired note disappears from the repository too, and its history keeps the old file. To bring a note back, write it again through the API's `memory_write`.

**Where it runs.** Run it in one place only, where the organizer role can be assumed: with `AGENT_MEMORY_ORGANIZER_GITHUB_SUBJECTS` a GitHub Actions job of the listed repository and branch (and, with `AGENT_MEMORY_ORGANIZER_GITHUB_WORKFLOW_REFS`, of the listed workflow file); with `AGENT_MEMORY_ORGANIZER_ROLE_ARNS` a machine whose instance role is listed (`credentials: "instance"` and `roleArn`). A machine without the organizer role cannot run it, and a pull-only bridge machine needs nothing of it. The job's model client needs credentials for its model service of its own; never give it the job's AWS credentials, which may delete agent notes. In a GitHub Actions job the credentials of the login step last at most the role's hour and are not renewed, so let a run fit into it, the label pass at its end included: for example one scope per run (`maxProjects: 1`) and a `timeoutMinutes` that leaves room for a repair run. A step that starts with expired credentials fails before anything is written.

```yaml
name: agent-memory organize agent scopes
on:
  schedule:
    - cron: '17 6 * * 0'
  workflow_dispatch:
permissions: {}
concurrency:
  group: agent-memory-organize-agents
  cancel-in-progress: false
jobs:
  organize:
    runs-on: ubuntu-latest
    timeout-minutes: 70
    permissions:                         # this job only (AGENT_MEMORY_ORGANIZER_GITHUB_WORKFLOW_REFS binds the file)
      id-token: write
      contents: read
    env:
      AWS_REGION: ${{ vars.AWS_REGION }}
      AGENT_MEMORY_BUCKET: ${{ vars.AGENT_MEMORY_BUCKET }}
    steps:
      - uses: actions/checkout@v5          # the kit, at a commit you have reviewed
        with:
          repository: <owner>/agent-memory-kit
          ref: <commit>
          path: kit
      - uses: actions/setup-node@v5
        with:
          node-version: 24
      - name: Install the model client
        run: <install the model client and give it credentials for its model service>
      - uses: aws-actions/configure-aws-credentials@v5
        with:
          role-to-assume: ${{ secrets.AWS_ORGANIZER_ROLE_ARN }}
          aws-region: ${{ vars.AWS_REGION }}
          role-duration-seconds: 3600
      - name: Write the configuration
        run: |
          jq -n --arg state "$RUNNER_TEMP/agent-memory-state" --arg unused "$RUNNER_TEMP/no-notes-clone" \
            --arg command "<absolute path of the model client>" --arg bucket "$AGENT_MEMORY_BUCKET" --arg region "$AWS_REGION" \
            '{enabled: true, host: "github-actions", repoDir: $unused, stateDir: $state,
              consolidate: {command: $command, model: "<model-id>", maxProjects: 1, timeoutMinutes: 25,
                            agents: {bucket: $bucket, region: $region, credentials: "environment"}}}' \
            > "$RUNNER_TEMP/agent-memory.json"
      - name: Organize the agent scopes
        env:
          AGENT_MEMORY_CONFIG: ${{ runner.temp }}/agent-memory.json
        run: bash kit/workstation/run.sh consolidate organize --agents
```

The run needs no notes clone (`repoDir` must only be an absolute path); the client's own settings go into the block's `env`. Try it first with `--dry-run --keep` and read the kept work folder, as for Organize.

### Run records and `consolidate report`

Runs leave records for programs, so that nothing has to parse the Markdown reports, whose form is the kit's own. Each record has `schemaVersion: 1`; the version changes only with a change that breaks a reader.

**JSON reports.** Beside each report it writes to `_reports/`, a run writes a JSON file of the same name (`<date>-<host>-<kind>-<scope>.json`, `<date>-<host>-label.json`, with the same `-2`, `-3` for a later run of the day: a name that an earlier run of the day took, for its report or its twin, is never used again) from the same figures, with the same care (mode 600, written to a temporary file and renamed). It is committed in the same commit as the report and removed with it after 90 days; a dry run writes neither. No text of a note, description, reason of the model or error text is in it.

- Extract and Organize: `host`, `kind`, `scope`, `date`, `endedAt` (when the scope's run ended; `date` is its day), `model`, `stopReason`, `costUsd`, `turns`, `denials`, `repaired` (the problems the first check found when a repair run followed, otherwise 0), `conversation` (Extract: `truncated`, `bytes`, `sessionsLeftOut`; otherwise null), `folders` (every folder of the run: `folder`, `changed`, `indexBefore` and `indexAfter` with `lines` and `bytes`, `unlistedBefore`, `unlistedAfter`, `notesBytesBefore`, `notesBytesAfter`, `retiredBytes`), `retention` (`termsKept`, `termsBefore`, `share`), `counts` (`added`, `changed`, `retired`, `notApplied`) and `changes` (`{ kind, path, target? }`, `kind` being `add`, `change` or `retire`, paths relative to the clone such as `global/a.md` and `projects/example-project/b.md`; a name that the secret scan flags, which the report withholds, is `path: null` with `folder` and `withheld: true`, and for a target `target: null` with `targetFolder` and `targetWithheld: true`).
- The label step: `host`, `kind: "label"`, `date`, `endedAt` (when the label step wrote it), `model`, `stopReason` (`completed`, `ceiling`, `failures` or `token-age`), `costUsd`, `requests`, `sent`, `notes` (`touched`, `exceptions`, `recordedAsTheyWere`), `written`, `unchanged`, `notWritten`, and `scopes`, one per scope of the run (`global`, `projects/<name>`): `set` (a label where the note had none), `changed`, `unchanged`, `left` with `leftReasons` (counts by word: `ceiling`, `failures`, `token-age`, `interrupted`, `token-not-made`, `model-call-failed`, `gone`, `changed-since-read`, `not-utf8`, `frontmatter`, `other`), `needsRepair`, `unmatchedExceptions` and `labelsAfter` (`work`, `personal`, `general`, `unlabeled`: the labels in the notes after the run, where a note that label-apply did not write counts with the label it had, or as unlabeled). `turns`, `denials` and `repaired` are null.

**The run log.** Every run of `consolidate extract`, `organize` and `label`, also with `--agents`, adds one JSON line to `<stateDir>/runs.jsonl` (`~/.local/state/agent-memory/runs.jsonl` by default) when it ends: also a run with nothing to do, a dry run, a run that stopped at a limit, an interrupted run and one that crashed. The file belongs to the machine (mode 600) and is never committed; it is rewritten under the consolidation lock, and lines that ended more than 90 days before are dropped. A line holds `runId` (the name of the run's work folder), `host`, `kind`, `agents`, `dryRun`, `startedAt`, `endedAt`, `exitCode`, `scopes` (each scope the run took: `scope`, `outcome`, `stopReason`, `costUsd`, and for Extract `truncated` and `sessionsLeftOut`), `label` when the run had a label pass (`outcome`, `failed`, `stop`, `costUsd`, `requests`, `sent`, `written`, `unchanged`, `notWritten`, and for the agent scopes `scopes` with each scope's `outcome`, `written`, `unchanged` and `notWritten`), `costUsd` (the whole run's, null when a part of it is not known), and, when there is one, `stop` (`max-projects`, `ceiling`, `sync-failed`, `step-failed`, `model-not-started`, `interrupted`) and `error` (`scan-failed`, `lock-timeout`, `usage`, `agents-not-configured`, `agents-unreadable`, `label-not-configured`, `crash`): fixed words, never a message. A command line that the driver refuses, a configuration without a valid `consolidate` block, a start refused because a consolidation is running, and a run killed outright (SIGKILL) leave no line. The run log of a job without a lasting state folder, such as the agent passes in GitHub Actions (`organize --agents`, `label --agents`), is lost with the job.

The words of `label.outcome`: for the pass over the clone `nothing-to-do`, `nothing-written` (no batch was answered and no exception changes a label), `dry-run`, `applied`, `no-change`, `sync-failed`, `step-failed`, `apply-interrupted`, `rejected`, `error`, `inputs-invalid` (an input file is missing or invalid) and `aborted` (interrupted); for the pass over the agent scopes `done`, `dry-run`, `nothing-to-do`, `unreadable` (the bucket or its search entries could not be read), `inputs-invalid` and `aborted`, with each scope's `outcome` one of `applied`, `no-change`, `nothing-to-do`, `nothing-written`, `dry-run` and `refreshed` (only search entries were given their note's label).

Both stores keep 90 days: the JSON reports in the clone (as the Markdown ones) and the lines of the run log.

**The report.** One command sums them up:

```
workstation/run.sh consolidate report [--since <YYYY-MM-DD> | --days <n>] [--format json|md]
```

It is read-only: no network, no model, no lock (it also runs while a consolidation or a sync does), nothing written. The window ends now and starts `--days` days before (7 by default, at most 365) or at 00:00 UTC on the `--since` day. A run, and a JSON report, counts when it ended in the window (by `endedAt`, from the window's start up to but not including its end), so that windows that follow each other never count one twice. A report that an older kit wrote without a JSON twin has no time: it counts by the day in its name, from the window's first day up to but not including its last, so one written on the window's last day is counted in the next window. `--format json` prints `schemaVersion`, `generatedAt`, `host`, `window` (`since`, `until`), `schedule` (this machine's `extract` and `organize` calendar expressions, or null), `configured` (whether its `consolidate` block has a `label` and an `agents` part) and:

- `reports`: the JSON reports of the window, from every machine (the clone holds them all), each with its `file` and `source: "json"`. A report that an older kit wrote without one is read from its Markdown (`source: "markdown"`), with its cost rounded to cents, as the Markdown shows it, and null for what the Markdown does not hold (when the run ended, the size of a complete conversation, the sizes of a folder the run did not change, the folder of a withheld name in a run with two folders; of a label report all but its head).
- `runs`: this machine's run log lines of the window. This machine's costs therefore appear twice, in `runs` and in its `reports`: do not add the two. `reports` cover the scopes that were applied (and the label step's writes), from every machine; `runs` cover every run of this machine, also those that applied nothing.
- `backlog`: for `global/` and each project folder, `notes`, whether it is `due` for Organize by Organize's own rule and why (`dueReason`: `changed`, `never-organized`, `over-limits` or `conflict`), `neverOrganized`, `overLimits` and `lastOrganize`; `totals` (`scopes`, `withNotes`, `notes`, `due`, and of the scopes with notes `neverOrganized` and `overLimits`), `maxProjects`, and `etaRuns`, the due scopes divided by `maxProjects` and rounded up: how many Organize runs they take, when an `organize` schedule is set (otherwise null). How many weeks that is follows from the schedule.
- `extractBacklog`: this machine's projects that Extract would take now, by the selection and in the order of a run (see Extract above): each project folder with a conversation file of Claude Code or Codex that changed since the start of its session window, as `projects` (`scope`, `files`, `windowStart`, `lastExtract` and `lastExtractTried`, or null for never); `totals` (`projects`, `files`), `maxProjects`, and `etaRuns`, the projects divided by `maxProjects` and rounded up, when an `extract` schedule is set (otherwise null). It counts files, not sessions: a file whose sessions hold nothing to read is counted too. To place a Codex session in its project it runs `git` read-only in the session's folder, as Extract does. Null, with a problem, when this machine's Claude Code session folders exist but cannot be read, or the notes clone cannot be used.
- `labels`: `counts` of the notes per label, the `unlabeled` notes, `pending` (the notes the next label run takes: new, or changed since the label step last saw them), `needsRepair` and whether the label step has a record yet (`recorded`).
- `problems`: each file or line that could not be read (`file`, `line` for a line of the run log, `problem`), skipped, never fatal. Of a JSON report only the fields named above are read: one of the wrong type, or a word that is not one of its list, is null and named (for example *costUsd has the wrong type*, *stopReason is not a known word*; at most 10 a file), and an entry of a list that is not of its type is left out. A report file over 1 MiB is *too large*; after 5,000 report files of a window the rest are not read, which one problem says.

`--format md`, the default, prints the same as a short summary. The exit code is 0, also with problems, 1 when agent-memory is not enabled on the machine, and 2 for a usage error.

### Review the notes: `consolidate review`

Organize merges and retires notes by itself, but some cases need a person: two notes that say different things about the same setting, a note about something that no longer exists, a note that lost its index line. The review lists such notes, each with its reason, and changes nothing, so that you decide what to merge, retire or fix:

```
workstation/run.sh consolidate review [--project <name>]... [--global] [--stale-days <n>] [--model-pass] [--format json|md]
```

Without `--project` or `--global` it reviews `global/` and every project folder. It never writes to the clone, to `consolidate.json` or to the run log, and takes no lock. The fixed checks need no model and no network; their only Git call is one read-only `git log` for the time of each note's last commit. A retired note (`MOVED TO [[…]]`) is not reviewed.

| Kind | What it means |
|---|---|
| `missing-file` | `MEMORY.md` links to a file that does not exist. |
| `unlisted` | A note has no line in `MEMORY.md` and no link from a note that `MEMORY.md` lists (a sub-index, as a session may write to keep a long index short), so a session does not find it. Links two notes away do not count. |
| `unresolved-link` | A `[[name]]` or `[[global:name]]` in a note's body names no note (`[[name]]` is looked up in the note's folder and in `global/`; links in code are not read). Claude Code may write a link to a note that does not exist yet, so this one is often harmless. |
| `same-name` | Two notes of a folder have the same `name` (letter case and spaces at the ends aside). |
| `similar-description` | Two notes have the same description, word for word with letter case and punctuation aside (at least 3 words), or nearly the same one (at least 6 words each, 80% of their words shared). |
| `stale-date` | A note whose last commit is older than `--stale-days` days (180 by default, at most 3650) and whose latest date (`YYYY-MM-DD`, in its body) is older than that too. A note that names no date, or has no commit yet, is never listed. |
| `contradiction` | (model pass) Two notes that cannot both be true now. |
| `superseded` | (model pass) A note that a later note replaces, named first. |

**The model pass.** `--model-pass` adds the last two kinds. It runs only with `--project` or `--global` (it costs money per scope), with the model, client and limits of the `consolidate` block (`command`, `model`, `env`, `maxTurns`, `maxBudgetUsd`, `timeoutMinutes`), one run per scope with at least two notes (a smaller scope is `skipped`, at no cost). The model gets a copy of the scope's note files in a private folder under `<stateDir>/review/` (mode 700), which is removed afterwards, and writes its answer there as JSON. Only findings of a known kind that name two different notes of the scope are kept; the rest are counted as `dropped`. A reason is cut to one line of 300 characters. A scope's run costs about what an Organize run of it costs: on a scope of 11 notes it took USD 0.07, on one of 106 notes USD 0.20. When the model stops early, writes no answer or a malformed one, the scope's fixed findings stay, its `model.error` says why, and the exit code is 1. SIGINT, SIGTERM or SIGHUP stops the model run, removes the copies and exits with 128 plus the signal's number.

A name or a reason that the secret scan flags is shown as `(withheld)`. `--format json` prints `schemaVersion` (1), `host`, `generatedAt`, `staleDays`, `kinds` (the kinds that were checked), `scopes` (each with `scope`, `notes`, `findings` as `{ scope, file, kind, reason, related }`, where `related` lists the other note of a pair, and `model`: null, or `stopReason`, `costUsd`, `dropped` and `error`), `counts` by kind, `modelPass` (null, or `scopes`, `costUsd`, `dropped`, `failed`) and `problems` (for example a `git log` that failed, after which the stale check is skipped). `--format md`, the default, prints the findings by scope. The exit code is 0, also with findings, 1 when agent-memory is not enabled, a named scope does not exist or a model pass failed, and 2 for a usage error.

## Bridge to S3 and the agents repository (optional)

The bridge connects the notes clone to the optional Memory API (see "Memory API") in both directions, and runs as a part of the sync. Nothing about it is active until you add a `bridge` block to the configuration; a machine without a valid block makes no AWS request and behaves exactly as before.

- **Up (to S3).** The committed notes under `global/` and `projects/` are copied to the bucket, so that the API can list, search and read them. This fills the replica that the API section describes.
- **Down (agent notes).** What agents wrote through the API (`agents/<agent>/<name>.md` in the bucket) is copied into a second Git repository, the agents repository, and sent to its remote. That repository is separate from the notes repository, and the agent notes never enter the notes clone.

**Which machine.** Run up and down on one machine only: it has `up` and `down` set to `true`. Two machines uploading the same notes, or both mirroring the same bucket into the same repository, would only race each other. Every other machine that should read the agent notes sets only `agentsRepoDir` (no `up`, no `down`): its sync then updates that clone to the remote's state (a pull), needs no bucket and no credentials, and reports `pulled` or `unchanged`.

### Configure

Add a `bridge` block to `~/.config/agent-memory/config.json`. A value of the wrong type, a value outside its rule, a key the block does not know, or a block that asks for nothing (none of `up`, `down` and `agentsRepoDir`) makes the whole block invalid: the bridge is off, the rest of the configuration still works, `setup.sh` clones nothing and names the field, and the session says so (see "Session messages"). Check with a dry run after each edit.

```json
{
  "bridge": {
    "bucket": "<bucket-name>",
    "region": "<region>",
    "up": true,
    "down": true,
    "agentsRepoDir": "/home/<user>/agent-memory-mirror",
    "agentsRepoUrl": "<your-mirror-repository>"
  }
}
```

| Field | Default | Meaning and rules |
|---|---|---|
| `bucket` | absent | The bucket of the API's deployment (`bucket/name` in its SSM parameters). Required when `up` or `down` is true; a bucket name: 3 to 63 lower-case letters, digits and hyphens, starting and ending with a letter or digit. |
| `region` | absent | The bucket's region, for example `ap-northeast-1`. Required when `up` or `down` is true. |
| `up` | `false` | Boolean. Run the upload. |
| `down` | `false` | Boolean. Mirror the bucket's agent notes into the agents repository. Needs `agentsRepoDir`. |
| `agentsRepoDir` | absent | Absolute path of the agents clone, without control characters. It must not be the notes clone's folder, inside it or around it. Setting it is what turns the pull on; with `down` false the clone is only updated from its remote. |
| `agentsRepoUrl` | absent | Only used by `setup.sh`, which clones this URL into `agentsRepoDir` when that folder does not exist (an existing folder is left alone). No spaces or control characters, not starting with `-`, at most 300 characters. `setup.sh` never prints it. Do not put a credential into it: Git stores the URL in the clone's configuration (`.git/config`), in plain text. Use the machine's Git credential setup (a credential helper or SSH keys) instead. `setup.sh` clones branch `main`, the only branch the bridge works on. |
| `roleArn` | absent | ARN of a dedicated IAM role (`arn:aws:iam::<aws-account-id>:role/<name>`, with an optional path). When set, each run exchanges its base credentials (those of the block's `credentials` source) for this role's short-lived credentials (STS `AssumeRole`, session `agent-memory-bridge`, 15 minutes) and uses only those for S3. See "The dedicated role". On a pull-only block (no `up`, no `down`) it is valid and unused: there is no S3 request, so no exchange. A value that is not a role ARN makes the block invalid (`roleArn`). |
| `credentials` | `instance` | Where the bridge takes its AWS credentials from: `instance` (the instance metadata service, as described below) or `environment` (the variables `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN` of a GitHub Actions job; see "Run the bridge and the canary from GitHub Actions"). Any other value makes the block invalid (`credentials`). |

There is no credential in the block. With the default `credentials: "instance"`, on each run the bridge asks the instance metadata service (IMDSv2) of the EC2 machine for the credentials of the instance role and signs its requests with them; nothing is stored, and each metadata request has a two-second limit. A machine without an instance role cannot run `up` or `down`. Whichever role signs the S3 requests (the dedicated bridge role, or the instance role without `roleArn`) needs what the API section lists for the bridge role: write and delete of objects under `mem/`; write of `index/mem.json`; read and write of `index/bridge.json`; read of objects under `agents/`; and listing the bucket with the prefixes `mem/` and `agents/`. The bucket policy grants nothing to a workstation, so the role that signs the requests needs these grants in its own policy; the dedicated role has them, and an instance role used without `roleArn` must be given them. It needs no more, and it never reads `mem/` or `index/mem.json` back. A machine that only pulls needs none of it. The workstation jobs build AWS host names under `amazonaws.com`, so regions whose services use another domain (the China regions) are not supported.

**The dedicated role (recommended).** Without `roleArn` the bridge signs with the machine's instance role, and so can do everything that role is allowed, which on a workstation is usually much more than the grants above. With `roleArn` the bridge's requests are signed with the role's short-lived credentials, which can do nothing else. A deployment that is given the workstation role ARNs (`AGENT_MEMORY_WORKSTATION_ROLE_ARNS`) creates the role `agent-memory-<stage>-bridge` and publishes its ARN as the plain parameter `/agent-memory/<stage>/mcp/bridge/role-arn`; copy that value into `roleArn`. In the same account the instance role needs no change, because the dedicated role's trust policy names it (see the API section); an instance role of another account also needs `sts:AssumeRole` on the dedicated role in its own policy. The exchange happens once per run, inside the bridge's deadline. There is no fallback: when the exchange fails, every step that needs S3 fails with `sts failed: <HTTP status> <code>` (for example `sts failed: 403 AccessDenied`), and the instance credentials are never used for S3, not for a later step of the same run either. Credentials are held in memory only.

### Up: what is sent

Every byte comes from the Git objects of the commit that is checked out and is also `origin/main` (the sync that ran just before has made them equal); the working tree is never read, so a file that is not committed is not sent. Sent: a regular file (also an executable one) that is exactly `global/<file>` or `projects/<project>/<file>`, where the project name follows the API's rule for project names (up to 100 letters, digits, `.`, `_` and `-`, starting with a letter or digit) and the file name its rule for notes (ending in `.md`, up to 197 characters of the same set, starting with a letter or digit). Each becomes the object `mem/<path>`. Not sent, and not in the bucket after the next run:

- files elsewhere (for example `.project` files), in deeper folders, or with names the API cannot address;
- symbolic links and submodules;
- a file over 1,000,000 bytes (`too-large`);
- a file that the secret scan flags (`flagged`). It is left out of the bucket and out of the search snapshot, and an earlier copy is removed from the bucket.

The bridge also writes the search snapshot `index/mem.json`: each note's path, name, description, type and body, and its `domain` when the note has a valid label (`work`, `personal` or `general`), without the `MEMORY.md` index files. The snapshot object must stay under 8 MiB, which the API enforces, so the bridge keeps it under 7,000,000 bytes. It starts with up to 100,000 bytes of body per note and, when the snapshot does not fit, lowers that limit by a quarter at a time down to 2,000. `snapshotBytes` and `bodyLimit` in `status.json` show what was used. When not even 2,000 bytes per note fit, the run fails with `bridge-up failed: 0 SnapshotTooLarge` before anything is sent.

**The record.** `index/bridge.json` in the bucket names the commit that was last uploaded, with the machine's host name and the time. It is written last, with a conditional write (only when nobody changed it since it was read), so it never names a commit whose notes were not all sent: puts first, then the snapshot, then deletions, then the record.

**Full and delta uploads.** When the record names a commit that is an ancestor of this clone's commit, only the notes that changed between the two are put or deleted. Otherwise (no record, an unreadable one, or a commit that is not an ancestor) the bridge does a full upload: it lists `mem/`, puts every note whose object differs (compared by the MD5 sum that S3 reports as the ETag) and deletes every addressable `mem/` object that is not in the commit. An object under `mem/` whose key the API cannot address is left alone and counted as `foreign`. `full` in `status.json` says which kind a run was.

**The hourly verification pass.** A run that finds nothing new returns `unchanged` and asks S3 nothing, for up to an hour per commit (the time is kept in `bridge.json` in the state directory). Then, for the same commit, it checks the bucket against the commit as in a full upload, because another machine may have written older content after the record: `verified` means the bucket was right, `repaired` means it found differences and fixed them.

| Status | Meaning | What to do |
|---|---|---|
| `uploaded` | The commit was sent and the record written. | Nothing. |
| `unchanged` | Nothing new, and the last check is less than an hour old. | Nothing. |
| `verified` | The hourly pass found the bucket as it should be. | Nothing. |
| `repaired` | The hourly pass found differences, for example after an upload from an older commit, and fixed them. | Nothing; if it repeats every hour, look for another machine that runs `up`. |
| `behind` | The record names a commit newer than this clone's (another machine uploaded after it). Nothing was sent. | Nothing: the next sync brings this clone up to date. If it stays, this machine is not the one that should run `up`, or its sync is failing. |
| `raced` | The record changed between reading and writing it, so another machine ran `up` at the same moment. The notes and the snapshot were sent; the record was not written. | The next run retries. If it repeats, two machines have `up` set: turn it off on one. If only one machine runs `up` and `raced` still repeats, the role cannot read `index/bridge.json`: check the bucket grant (every such run also sends the whole snapshot again). |
| `not-synced` | The commit checked out is not `origin/main` (it holds commits the remote does not, or the sync has not caught up). Nothing was sent. | Check that the sync succeeds (`status.json`, `journalctl --user -u agent-memory-sync.service`). The session warns when this lasts. |
| `diverged` | This clone's commit is not part of the history the remote holds, or the record's commit is and this clone is the stale one. Nothing was sent. | Clone the notes repository afresh (see "If a secret reached the remote" for how to move a clone aside). The session warns about it. |

### Down: the agents repository is a mirror

The agents clone belongs to the bridge. The bridge writes only its `agents/` folder, as `agents/<agent>/<name>.md`; whatever else is found inside `agents/` (other files or folders, links, ignored files) is removed or replaced. On every run it also fetches `main` of the clone's remote and resets the rest of the clone to it (`reset --hard`, then a clean of untracked files, so also folders that hold a repository of their own). **Never edit the agents clone and never commit in it**: local changes and local commits are discarded on the next run. To change the other files of that repository, change them through its remote (from another clone); they stay as the remote has them.

A run copies the objects under `agents/` of the bucket into the folder. A file on disk is kept when the MD5 sum of its bytes is the object's ETag, so only changed objects are downloaded; files whose objects are gone are deleted. It then stages `agents/`, commits (`bridge(<host>): <n> file(s)`) and sends the commit to `main`. A bucket with more than 5,000 agent notes is refused (`too many agent notes in the bucket`). `mirrored` means a commit was sent, `unchanged` that nothing differed, `pulled` that a pull-only machine's clone moved to the remote's state, and `push-failed` that the commit could not be sent: the commit is discarded and the next run makes it again.

**What is skipped.** Each skipped object is counted in `status.json`, never named there. Bridge down reports at most 200 skipped objects per run, so the three counts cover those 200 only; `skippedMore` in `status.json` is the number left out of them:

| Reason | Meaning |
|---|---|
| `bad-key` | The key under `agents/` is not `agents/<agent>/<file>.md` with an agent name (lower-case letters, digits and hyphens, up to 40) and a file name that follow the API's rules. |
| `too-large` | The object is over 200,000 bytes. |
| `flagged` | The secret scan flags its content. |

**The marker file, and when the bridge refuses.** The bridge resets and cleans a clone, which would destroy anything else, so it first checks that the folder is meant to be a mirror. The branch `main` of the second repository must hold a file named `.agent-memory-mirror` at its root. Create it once, by hand, as an empty committed file:

```
git clone <your-mirror-repository> agent-memory-mirror
cd agent-memory-mirror
git switch -c main
touch .agent-memory-mirror
git add .agent-memory-mirror
git commit -m "chore: mark this repository as the agent notes mirror"
git push origin main
```

(For a repository that already has a `main`, skip the `switch`. The bridge works on `main` only, and `setup.sh` clones that branch.) Then run `setup.sh` (or just wait for the next sync, when the folder exists). Without the marker nothing in the clone is changed. The bridge also refuses, with the error `the agents clone is not usable: <reason>`, when the folder does not exist or is not the top level of a Git work tree; when it overlaps the notes clone, checked on real paths so that a symbolic link cannot hide one inside the other; when it is not on `main` or has no `origin`; when its `origin` is the same remote as the notes clone's (compared as host and path, ignoring the scheme, user, port, `.git` and the case of the host); when the remote's `main` has no marker; or when `agents` in the remote is a link or not a folder. These need the owner: fix the clone or the remote, and the next run goes on. The session warns, with a hint to check the agents clone and its marker file.

**ETags.** Files on disk are compared with the objects' ETags as MD5 sums, which holds for objects stored in a plain bucket. A bucket whose ETags are not MD5 sums (for example one with KMS encryption) makes the bridge fetch every object on every run: the content is still right and nothing new is committed, but each run downloads all agent notes.

### Run it once by hand

`workstation/run.sh sync` runs the sync and then the bridge, under the sync lock (it exits quietly when a sync is already running). Read the result in `~/.local/state/agent-memory/status.json`: the `bridge` key holds one record per configured step (`up`, `down`), with `ok`, the status word (`uploaded`, `unchanged`, `mirrored`, `pulled`, ...) and, for a failure, the `error`. A bridge that cannot run at all prints `agent-memory bridge could not run` to the terminal. After a first deploy, run it twice: the first run is a full upload (`up.full` is `true`), the second reports `unchanged` and, within the hour, makes no S3 request.

### Time, status and warnings

The sync has its own limits and is not cut by the bridge's deadline. One deadline, 110 seconds after the run starts, covers the bridge, below the unit's 120-second limit; the bridge itself gets at most 75 seconds of it. A sync that alone takes more than about 105 seconds leaves less than five, and then the bridge is not started (see below). Everything that can block for long is cut at the deadline: the requests to S3, and the Git network commands of both steps (each gets the time left before the deadline, and is not started when less than two seconds are left). Only local work (Git on a local clone, writing `status.json`) can run past it, in the remaining 10 seconds. With less than five seconds left after the sync the bridge is not started at all, and a step that cannot start before the deadline is not started either: it is recorded as failed with `no time left after the sync` (or `time limit` when the step before it used the time up), and the next run tries again. A step that reaches the deadline is recorded with `time limit`; one that hangs is left behind. The bridge never runs after a failed sync, and a failing step never makes the sync fail or changes its exit code.

`status.json` gains a `bridge` key with one record per configured step (`up`, `down`; `null` for a step that is not configured). It holds the status word, `ok`, an `error` (the status itself for `behind`, `raced`, `not-synced`, `diverged` and `push-failed`; for a failure otherwise one of `<operation> failed: <HTTP status> <code>` from AWS, `credentials failed: 0 Unavailable`, `time limit`, `no time left after the sync`, a fixed text such as `bridge down failed while trying to <stage>`, `bridge up failed`, or `bridge could not run`, which is what each configured step records when a bridge module cannot be loaded or the bridge throws; the sync then also prints `agent-memory bridge could not run` to its journal, once), the time of the run (`at`), `lastSuccess`, `failingSince` (the first failed run since the last success), the commit and counts: for up `full`, `puts`, `deletes`, `foreign`, `snapshotBytes`, `bodyLimit` and `skipped` (`flagged`, `too-large`); for down `written`, `removed`, `skipped` (`bad-key`, `too-large`, `flagged`) and `skippedMore`. Never a key, a path, a URL or a commit message. After a failed sync, and when a consolidation run writes the status file, the records stay as they were; without a `bridge` block the key is not written.

The session warns when a configured step's last run failed and it has not succeeded for longer than `staleAfterSeconds` (see "Session messages").

### Turn it off

Remove the `bridge` block and the next sync does nothing for the bridge; the `bridge` key then disappears from `status.json`. Setting `up` and `down` to `false` and removing `agentsRepoDir` keeps the block valid but empty: the sync then does nothing for the bridge either, and `status.json` keeps `bridge` with both steps `null`. Nothing is deleted: the objects stay in the bucket (delete them by hand if you want them gone, or use the API's own removal) and the agents clone stays on disk. To keep the bridge but stop only the mirror, set `down` to `false`: that machine then only pulls.

## Canary for the memory API (optional)

The canary runs the checks of "Check a deployment" on a schedule, from a workstation, against a deployed stage of the Memory API. In plain words it checks that the API still refuses what it must refuse and serves what it must serve: a request without a token, a malformed token and a token from another issuer are refused (401); a token that may only read cannot write (403 from the gateway); the read routes answer; a missing note and a missing scope read as 404 `not_found`; every answer has the fields `openapi.json` documents; and an unknown path is not served. It never runs the slow expiry check (8). Nothing about it is active until you add a `canary` block to the configuration; a machine without a valid block behaves exactly as before.

The canary applies to the HTTP set-up only: a deployment given `AGENT_MEMORY_INVOKER_ROLE_ARNS` has no HTTP API, no probe client and no canary role.

On a stage whose probe client may write, the checks also write one probe note, `agents/probe/deployed-check.md`, and read it back; each run replaces it. The probe client of the `prod` stage is read-only, so a run against `prod` writes nothing (and reports a failure if a token with the write scope can be issued there).

The result is a file on the machine. A failure shows up as a warning at the start of the next Claude Code, Codex or Kiro session (see "Session messages"), which is how you notice it; nothing is sent anywhere.

### Configure

Add a `canary` block to `~/.config/agent-memory/config.json`. `stage` and `region` are required. A value outside its rule, or a key the block does not know (a misspelling such as `scheduel`), makes the whole block invalid: the canary is off, the rest of the configuration still works, `setup.sh` leaves the canary units as they are and names the field, and the session says so.

```json
{
  "canary": {
    "stage": "prod",
    "region": "<region>",
    "schedule": "*-*-* 00/6:15:00"
  }
}
```

| Field | Default | Meaning and rules |
|---|---|---|
| `stage` | required | The stage of the deployment whose parameters hold its values: 1 to 32 lower-case letters, digits and hyphens, for example `prod`. |
| `region` | required | The region of those parameters, for example `ap-northeast-1`. |
| `schedule` | absent | A systemd calendar expression for the timer, under the same rule as the consolidation schedules: at most 80 characters from letters, digits, space and `* : , . / ~ -`, with at least one that is not a space (when `systemd-analyze` is installed, `setup.sh` also asks it). The example runs at a quarter past midnight, 06, 12 and 18 o'clock. Without a schedule no timer is written and the canary runs only by hand. |
| `roleArn` | absent | ARN of a dedicated IAM role (`arn:aws:iam::<aws-account-id>:role/<name>`, with an optional path). When set, each run exchanges its base credentials (those of the block's `credentials` source) for this role's short-lived credentials (STS `AssumeRole`, session `agent-memory-canary`, 15 minutes) and uses only those for the Parameter Store reads. See "What the machine needs". A value that is not a role ARN makes the block invalid (`roleArn`). |
| `credentials` | `instance` | Where the canary takes its AWS credentials from: `instance` (the instance metadata service) or `environment` (the variables of a GitHub Actions job; see "Run the bridge and the canary from GitHub Actions"). Any other value makes the block invalid (`credentials`). |

After editing the configuration run `./setup.sh` again. With a `schedule` it writes `agent-memory-canary.service` and `agent-memory-canary.timer` to `~/.config/systemd/user/` and enables the timer (not with `--no-enable`); `--dry-run` lists them. The timer has `Persistent=true`, so a run missed while the machine was off is made up, and `RandomizedDelaySec=5min`. The service is stopped after 300 seconds.

### What the machine needs

There is no credential in the block. With the default `credentials: "instance"`, like the bridge, the canary asks the instance metadata service (IMDSv2) of the EC2 machine for the credentials of the instance role and signs its requests with them. The role must be allowed to read four parameters of the stage:

- `ssm:GetParameter` on `/agent-memory/<stage>/mcp/gateway/url`, `/agent-memory/<stage>/mcp/cognito/token-endpoint`, `/agent-memory/<stage>/mcp/cognito/probe/client-id` and `/agent-memory/<stage>/mcp/cognito/probe/client-secret`.

The secret parameter is a SecureString that the deployment creates without naming a key, so it is encrypted under the account's default key for Parameter Store (`aws/ssm`). Access to that key is not given by a separate permission, so `ssm:GetParameter` is enough. Only if you re-encrypt the parameter with a customer-managed key does the role also need `kms:Decrypt` on that key. Every read asks for decryption.

**The dedicated role (recommended).** Without `roleArn` the canary signs with the machine's instance role, with whatever that role is allowed. With `roleArn` it exchanges those credentials for the short-lived credentials of a role that may read only these four parameters, and uses only those. A deployment that is given the workstation role ARNs (`AGENT_MEMORY_WORKSTATION_ROLE_ARNS`) creates the role `agent-memory-<stage>-canary` and publishes its ARN as the plain parameter `/agent-memory/<stage>/mcp/canary/role-arn`. The exchange is part of the run and ends at its time limit. There is no fallback: a failed exchange is the run's error (`sts failed: <HTTP status> <code>` in `canary.json` and in the session line), and the instance credentials are never used for Parameter Store then. In the same account the instance role needs no change, because the dedicated role's trust policy names it (see the API section); an instance role of another account also needs `sts:AssumeRole` on the dedicated role in its own policy. The jobs build AWS host names under `amazonaws.com`, so regions whose services use another domain (the China regions) are not supported.

A machine without such a role records `credentials failed: 0 Unavailable` (or the HTTP status of the metadata service in place of the 0) on every run. The probe secret is read into memory for one run, used to ask the token endpoint for tokens, and dropped when the run ends. It is never written to a file or printed; neither is a token, a URL or any other value read from Parameter Store, and a printed line has them removed in case a check ever carried one.

### The result

`~/.local/state/agent-memory/canary.json` (mode 600, replaced through a temporary file and a rename) holds:

```json
{ "lastRun": "<time>", "ok": false, "failed": [3, 8], "error": null, "lastSuccess": "<time>" }
```

- `failed` lists the failed checks by number only: the integer a check's name starts with in "Check a deployment" (`5a` is 5), or 0 for a name without one. No name, no detail.
- `error` is `null` or one of `<operation> failed: <HTTP status> <code>` from AWS (for example `ssm failed: 400 AccessDeniedException`, or `credentials failed: 0 Unavailable`), `time limit`, `checks stopped` or `canary failed`. Nothing else is ever put there.
- `lastSuccess` is the time of the last run that passed; a run that does not pass keeps the previous value.

The session shows the first line of "Session messages" for the canary while the last run failed, and the second when nothing has passed for three days (the timer has stopped). Removing the `canary` block silences both.

**Time limit.** One deadline of 240 seconds covers a whole run, the reads of the parameters included. Every request is cut at it and a run that reaches it ends with the error `time limit`. Each request of the checks also has its own limit of 15 seconds.

### Run it by hand

```
workstation/run.sh canary
```

It prints one `PASS`, `FAIL` or `SKIP` line per check, in the form of `verify-deployed.ts`, then one summary line (`canary ok: <n> checks` or `canary failed: <reason>`), and exits 0 when everything passed and 1 otherwise. With no `canary` block it prints nothing and exits 0; with an invalid one it prints one line naming the field and exits 1. It takes no lock, so it can run while a sync or a consolidation is running, and it updates `canary.json` as a timer run does.

### Turn it off

Remove the `canary` block, or only its `schedule`, and run `./setup.sh`: it disables the timer and removes both unit files. Without the block the session no longer reports the canary; with the block but without a `schedule`, a failed run recorded earlier is still reported until a run by hand passes. `canary.json` stays on disk and can be deleted.

## Run the bridge and the canary from GitHub Actions (optional)

The bridge and the canary can also run inside a GitHub Actions job. Why you might want that:

- The notes already are in a Git repository, and a job can check that repository out, so the upload needs no workstation that keeps a clone, and no machine of yours needs any AWS access.
- The job gets short-lived credentials by OpenID Connect (OIDC): GitHub signs a token for the job, and AWS exchanges it for the temporary credentials of the dedicated bridge or canary role (see the API section). No key or password is stored anywhere: not in the repository, not in a secret, not on a disk. The role ARN and the bucket name are not credentials, but they identify the account, so the samples keep them out of the workflow file, in a secret or a variable.

How it works. The login step `aws-actions/configure-aws-credentials` exports the temporary credentials to the job as the standard variables `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN`. A `bridge` or `canary` block with `"credentials": "environment"` reads exactly those three variables, and then, as usual, exchanges them for a dedicated role when `roleArn` is set. The rules are fixed:

- **Only temporary credentials are accepted.** All three variables must be set and non-empty (the session token is what makes them temporary) and well-formed. Otherwise the step fails with `credentials failed: 0 NoEnvironment` (missing or empty) or `credentials failed: 0 BadEnvironment` (malformed). The error never holds a value.
- **No fallback, in either direction.** With `environment` the instance metadata service is never asked, not even when the variables are missing. With `instance` (the default) the environment is never read. A self-hosted runner's own instance role is never used for a block that says `environment`.
- Credentials are held in memory for the run, never written to a file and never printed.

**`run.sh bridge`.** The bridge normally runs inside the periodic sync. A job has no sync, so `workstation/run.sh bridge [--time-limit <seconds>]` runs the configured steps once, on the clone that the job checked out:

```
agent-memory bridge up: {"ok":true,"status":"uploaded","error":null,"at":"<time>", ...}
agent-memory bridge down: {"ok":true,"status":"mirrored","error":null,"at":"<time>", ...}
```

One line per configured step; a step that is not configured prints none. The JSON is the step's record, the same fixed words and numbers that `status.json` would hold; it never has a path, a key, a URL or text from a bucket or a remote. The exit code is 0 when every configured step is ok, 1 when one failed, 2 for a bad option (`--time-limit` takes an integer from 10 to 1800, default 300) or when no valid `bridge` block is configured, or the block configures no step (`agent-memory: no bridge is configured.`), and 75 when a sync holds the lock (`agent-memory: a sync is running; try again.`; it does not wait). It does not write `status.json`. It adds no branch, index entry or work-tree file to the notes clone: bridge up reads it and may run `git fetch` there, which adds objects and writes `FETCH_HEAD`. It still keeps the bridge's own state file `bridge.json` in the state folder. The canary needs no new mode: `run.sh canary`, with the block's `credentials` set to `environment`.

**What to set up.** A deployment given `AGENT_MEMORY_GITHUB_SUBJECTS`, a comma-separated list of exact GitHub Actions subjects such as `repo:<owner>/<notes-repository>:ref:refs/heads/main` (classic form) or `repo:<owner>@<owner-id>/<notes-repository>@<repository-id>:ref:refs/heads/main` (immutable form, with the numeric IDs of the owner and the repository, which still contains their names, so a rename changes it), creates the two dedicated roles `agent-memory-<stage>-bridge` and `agent-memory-<stage>-canary`, and they then trust jobs with exactly those subjects through the account's existing OIDC provider for `token.actions.githubusercontent.com` (see the API section). List the subject of every repository whose workflow assumes one of the roles: the notes repository (upload and canary) and the mirror repository (mirror). A repository that is not listed cannot assume the roles. Each repository sends one of the two forms: run `gh api repos/<owner>/<repository>/actions/oidc/customization/sub`; with `"use_immutable_subject": true` the subject is the `sub_claim_prefix` it prints followed by `:ref:refs/heads/<branch>`, when it has `"use_default": true` without that flag it is the classic form; a repository with a customised template (`"use_default": false`) sends something else and is refused. A subject in the wrong form never matches, and the job is refused when it signs in ("Not authorized to perform sts:AssumeRoleWithWebIdentity"); a branch name may contain slashes (`release/1.0`) but no empty part; the full rules are in the API section. Their ARNs are published as the parameters `/agent-memory/<stage>/mcp/bridge/role-arn` and `/agent-memory/<stage>/mcp/canary/role-arn`. A deployment that is also given `AGENT_MEMORY_INVOKER_ROLE_ARNS` (direct invocation, see the API section) has only the bridge role and `bridge/role-arn`; there is no canary to run. Put the values into repository secrets and variables, never into the workflow file. The samples below use these secrets: `AWS_ROLE_ARN` (the bridge role's ARN, in the notes and mirror repositories) and `AWS_CANARY_ROLE_ARN` (the canary role's ARN); and these variables: `AWS_REGION`, `AGENT_MEMORY_BUCKET` (the bridge jobs) and `AGENT_MEMORY_STAGE` (the canary). The job needs `permissions: id-token: write`, because the OIDC token is requested with it. Each job below uses a `concurrency` group without cancelling a running job, so that two runs never overlap, and writes its configuration file into the runner's temporary folder, then points `AGENT_MEMORY_CONFIG` at it.

### Upload the notes (notes repository)

```yaml
name: agent-memory bridge up
on:
  push:
    branches: [main]
  workflow_dispatch:
permissions:
  id-token: write
  contents: read
concurrency:
  group: agent-memory-bridge-up
  cancel-in-progress: false
jobs:
  up:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    env:
      AWS_REGION: ${{ vars.AWS_REGION }}
      AGENT_MEMORY_BUCKET: ${{ vars.AGENT_MEMORY_BUCKET }}
    steps:
      - uses: actions/checkout@v5          # the notes repository, with its whole history
        with:
          ref: main
          fetch-depth: 0
      - uses: actions/checkout@v5          # the kit, at a commit you have reviewed
        with:
          repository: <owner>/agent-memory-kit
          ref: <commit>
          path: kit
      - uses: actions/setup-node@v5
        with:
          node-version: 24
      - uses: aws-actions/configure-aws-credentials@v5
        with:
          role-to-assume: ${{ secrets.AWS_ROLE_ARN }}
          aws-region: ${{ vars.AWS_REGION }}
      - name: Write the configuration
        run: |
          jq -n --arg repo "$GITHUB_WORKSPACE" --arg state "$RUNNER_TEMP/agent-memory-state" \
            --arg bucket "$AGENT_MEMORY_BUCKET" --arg region "$AWS_REGION" \
            '{enabled: true, host: "github-actions", repoDir: $repo, stateDir: $state,
              bridge: {up: true, bucket: $bucket, region: $region, credentials: "environment"}}' \
            > "$RUNNER_TEMP/agent-memory.json"
      - name: Upload
        env:
          AGENT_MEMORY_CONFIG: ${{ runner.temp }}/agent-memory.json
        run: bash kit/workstation/run.sh bridge
```

The job runs after each push to `main`. The bridge sends only a commit that is also `origin/main`, which is what a checkout of `main` gives, and it reads the history to work out what changed, hence `fetch-depth: 0`. The role named in `AWS_ROLE_ARN` is the dedicated bridge role, so the block has no `roleArn`: the credentials of the login step already are that role's.

### Mirror the agent notes (mirror repository)

The mirror job runs in the agents repository itself, which is the `agentsRepoDir`. Bridge down also wants a notes clone for its guards (the two clones must not overlap and must not share a remote), and in this job there is none; a placeholder fills the place: a folder made with `git init` whose `origin` is set to the notes repository's URL, so that the checks have two different remotes to compare. Nothing is fetched into it.

```yaml
name: agent-memory bridge down
on:
  schedule:
    - cron: '23 * * * *'
  workflow_dispatch:
permissions:
  id-token: write
  contents: write
concurrency:
  group: agent-memory-bridge-down
  cancel-in-progress: false
jobs:
  down:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    env:
      AWS_REGION: ${{ vars.AWS_REGION }}
      AGENT_MEMORY_BUCKET: ${{ vars.AGENT_MEMORY_BUCKET }}
      NOTES_REPOSITORY_URL: https://github.com/<owner>/<notes-repository>.git
    steps:
      - uses: actions/checkout@v5          # this repository (the mirror), on main
        with:
          ref: main
          fetch-depth: 0
          path: mirror
      - uses: actions/checkout@v5          # the kit, in a folder of its own: the mirror is cleaned
        with:
          repository: <owner>/agent-memory-kit
          ref: <commit>
          path: kit
      - uses: actions/setup-node@v5
        with:
          node-version: 24
      - uses: aws-actions/configure-aws-credentials@v5
        with:
          role-to-assume: ${{ secrets.AWS_ROLE_ARN }}
          aws-region: ${{ vars.AWS_REGION }}
      - name: Write the configuration and the placeholder
        run: |
          git init --quiet "$RUNNER_TEMP/notes-placeholder"
          git -C "$RUNNER_TEMP/notes-placeholder" remote add origin "$NOTES_REPOSITORY_URL"
          jq -n --arg notes "$RUNNER_TEMP/notes-placeholder" --arg mirror "$GITHUB_WORKSPACE/mirror" \
            --arg state "$RUNNER_TEMP/agent-memory-state" --arg bucket "$AGENT_MEMORY_BUCKET" --arg region "$AWS_REGION" \
            '{enabled: true, host: "github-actions", repoDir: $notes, stateDir: $state,
              bridge: {down: true, bucket: $bucket, region: $region, agentsRepoDir: $mirror, credentials: "environment"}}' \
            > "$RUNNER_TEMP/agent-memory.json"
      - name: Mirror
        env:
          AGENT_MEMORY_CONFIG: ${{ runner.temp }}/agent-memory.json
        run: bash kit/workstation/run.sh bridge
```

Bridge down makes the clone equal to the remote's `main` and cleans it, so the kit sits next to the mirror and not inside it, and the mirror repository must carry the marker file `.agent-memory-mirror` (see "Down: the agents repository is a mirror"). The job pushes with the token that `actions/checkout` stored for `contents: write`. The configuration above satisfies what the bridge checks before it changes anything: the two folders do not overlap, `agentsRepoDir` is the top level of its clone and on `main`, both clones have an `origin`, and the two origins differ.

### Run the canary

This applies to a deployment with the HTTP API only: a deployment with invoker roles has no canary role, no `canary/role-arn` and no HTTP API for a canary to check. This workflow lives in the notes repository, like the upload; its branch subject is the one listed for that repository.

```yaml
name: agent-memory canary
on:
  schedule:
    - cron: '41 */6 * * *'
  workflow_dispatch:
permissions:
  id-token: write
  contents: read
concurrency:
  group: agent-memory-canary
  cancel-in-progress: false
jobs:
  canary:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    env:
      AWS_REGION: ${{ vars.AWS_REGION }}
      AGENT_MEMORY_STAGE: ${{ vars.AGENT_MEMORY_STAGE }}
    steps:
      - uses: actions/checkout@v5          # the kit, at a commit you have reviewed
        with:
          repository: <owner>/agent-memory-kit
          ref: <commit>
          path: kit
      - uses: actions/setup-node@v5
        with:
          node-version: 24
      - uses: aws-actions/configure-aws-credentials@v5
        with:
          role-to-assume: ${{ secrets.AWS_CANARY_ROLE_ARN }}
          aws-region: ${{ vars.AWS_REGION }}
      - name: Write the configuration
        run: |
          jq -n --arg repo "$GITHUB_WORKSPACE" --arg state "$RUNNER_TEMP/agent-memory-state" \
            --arg stage "$AGENT_MEMORY_STAGE" --arg region "$AWS_REGION" \
            '{enabled: true, host: "github-actions", repoDir: $repo, stateDir: $state,
              canary: {stage: $stage, region: $region, credentials: "environment"}}' \
            > "$RUNNER_TEMP/agent-memory.json"
      - name: Canary
        env:
          AGENT_MEMORY_CONFIG: ${{ runner.temp }}/agent-memory.json
        run: bash kit/workstation/run.sh canary
```

The canary exits 1 when a check fails, so the job fails and GitHub tells you in the usual way; the result file in the runner's state folder is gone with the runner.

## Session messages

At the start of a session you may see one of these lines. `<...>` stands for a value filled in by the session.

- *WARNING: shared memory is enabled but `<clone>` is not a usable clone. Notes written now stay local. Run setup.sh from agent-memory-kit.* The clone is missing or broken. Run `setup.sh` again.
- *This directory is not inside a Git repository, so its memory stays on this machine.* In Codex and Kiro sessions the line reads *...so it has no project notes.*, and the same ending replaces *so its memory stays on this machine* in the lines about a project name, a missing identity and a shared name. These sessions have no project folder to link, so the other lines (the link, a remote that no longer matches) do not appear there.
- *This repository's directory name cannot be used as a project name, so its memory stays on this machine.* Project names start with a letter or digit and use only letters, digits, `.`, `_` and `-`.
- *This repository has no shareable "origin" remote, so its project notes are shared under this machine's identity (`local/<host><root>`); a directory with the same name on another machine is not linked to them.* See `.project` above. Codex and Kiro sessions show the same line above the project index.
- *This repository has no shareable "origin" remote and its path cannot form a machine identity, so its memory stays on this machine.* The repository's root path holds a control character.
- *This repository's memory folder could not be linked (`<reason>`), so its memory stays on this machine.* The reason is `nested-entries` (the folder holds a subfolder or a symlink; move them out), `foreign-symlink` (it is a link to somewhere else), `not-a-directory`, `link-path-taken` (something appeared at the link path during adoption; the copied notes are in the clone and the old folder is in its backup) or `lock-timeout` (another session was adopting it; the next session retries).
- *This repository shares its name with another project in shared memory (`<identity>`), so its memory stays on this machine.* See `.project` above.
- *WARNING: this repository's remote no longer matches the project its memory is linked to (`<identity>`).* The link is left alone; edit `.project` if the repository moved.
- *WARNING: memory sync has not succeeded since `<time>`. Notes written now stay on this machine until it recovers.* (or *since it was set up*). The timer has not completed a sync recently (default: ten minutes; set `staleAfterSeconds` in the config file to change it). Check `status.json` and `journalctl --user -u agent-memory-sync.service`.
- *WARNING: the memory bridge (to S3) has not succeeded since `<time>`: `<reason>`.* (or *(agent notes)*, and *since it was set up*). A bridge step's last run failed and it has not succeeded for longer than `staleAfterSeconds`; with no success at all, the first failed run counts. The reason is the status word (`behind`, `raced`, `not-synced`, `diverged`, `push-failed`), `time limit`, `no time left after the sync`, `<operation> failed: <HTTP status> <code>`, a fixed text of the bridge, or `failed` for anything else; nothing else of `status.json` is shown. For `diverged` the line adds *Clone the notes repository afresh.*, for `not-synced` *This clone holds commits the remote does not; check that the sync succeeds.*, and for *the agents clone is not usable: ...* *Check the agents clone and its marker file .agent-memory-mirror.* See "Bridge to S3 and the agents repository".
- *WARNING: the bridge block in the agent-memory config is invalid (`<field>`); the bridge is off.* The block failed the rules in "Bridge to S3 and the agents repository"; fix the named field.
- *WARNING: the memory API canary failed at `<time>`: `<reason>`.* The last canary run did not pass (see "Canary for the memory API (optional)"). The reason is `checks <numbers> failed` (the numbers of the checks that failed, as in "Check a deployment"), `time limit`, `checks stopped`, `canary failed`, `<operation> failed: <HTTP status> <code>` from AWS (for example `ssm failed: 400 AccessDeniedException`, or `credentials failed: 0 Unavailable` when there is no instance role), or `failed`. It stays until a later run passes.
- *WARNING: the memory API canary has not passed since `<time>`.* (or *since it was set up*). The last run passed, but nothing has passed for more than three days; this needs a `schedule`, and means the timer is not running or its runs do not finish. Check `journalctl --user -u agent-memory-canary.service`.
- *WARNING: the memory API canary is configured but has not run yet.* A `canary` block with a `schedule` is set but there is no `canary.json`: `setup.sh` was not run again after the block was added, the timer was not enabled (`--no-enable`), `systemd-analyze` rejected the schedule, or the first run stopped before it recorded anything. Run `./setup.sh`, then `workstation/run.sh canary`.
- *WARNING: the canary block in the agent-memory config is invalid (`<field>`); the canary is off.* The block failed the rules in "Canary for the memory API (optional)"; fix the named field.
- *WARNING: the secret scan set aside `<n>` file(s) in `<state directory>`/quarantine. Review them.* See the next section.
- *WARNING: `<n>` project folder(s) were claimed by a different repository on another machine. Notes written here before that may be mixed in; see `<state directory>`/status.json.* See the next section.
- *Note: `<n>` note(s) changed on two machines; both versions were kept as \*.conflict-\*.md.*

## When something is set aside

- **Quarantine.** `~/.local/state/agent-memory/quarantine` holds files, or lines taken out of an index file, that the secret scan flagged. They are not committed. Review them, remove the credential, and move the content back into the clone if you still want it. A commit made by hand that contains flagged content is rebuilt by the next sync: its changes are committed again without the flagged files or lines, which go to quarantine.
- **Conflicts.** A file named `<name>.conflict-<host>.md` is the version from the machine named `<host>`, saved when the same note was changed on two machines at once. Merge the two files by hand and delete the `.conflict-` file.
- **Project folders claimed twice.** When two machines bound the same project folder to different repositories before they synced, the remote's `.project` is kept and no conflict copy is made, but notes from both repositories may now share the folder. `status.json` lists such folders under `markerConflicts`. Move notes that belong to the other repository by hand. The list, and the session warning with it, stays until you delete `~/.local/state/agent-memory/status.json`; the next sync writes a new one.

## Limits of the secret scan

The scan is a safety net with a fixed list of patterns: cloud access key ids, GitHub and Slack tokens, API keys with a common prefix, private key blocks, JSON web tokens, and assignments such as `password = ...`. It is not a guarantee:

- The pattern list is fixed. A credential in a shape the list does not know will be committed and pushed.
- Assignments are flagged only when the value is at least 20 characters long and contains both a letter and a digit. A `name: value` or `name=value` pair is judged wherever it stands on the line, also when it is written inside another value without a space: once with its whole value, and once with the value cut at the next such name.
- An access key id is not flagged when its 16 characters after the `AKIA` or `ASIA` prefix contain `EXAMPLE`, `TEST`, `FAKE`, `INVALID` or `DUMMY` in upper case, because documentation and fixtures use such ids.
- An assignment is not flagged when the name ends with `FILE`, `PATH` or `DIR` (any case) and the value starts with `/`, `./` or `../` (a value starting with `~` is not matched as an assignment in the first place). Both must hold; a value that only starts with `/` under another name is still flagged, and so is a real assignment written directly after the path on the same line.
- Files larger than 5 MiB are set aside in quarantine without being scanned.
- File names are not scanned.

Keep the notes repository private and do not write credentials into notes.

## If a secret reached the remote

1. Stop the timer on every machine: `systemctl --user stop agent-memory-sync.timer`.
2. Rotate the credential. Treat it as exposed even after it is removed from the repository.
3. Rewrite the remote's history to remove it, and force-push the result.
4. On each machine: move `~/agent-memory` aside (for example to `~/agent-memory.old`), run `./setup.sh --no-enable` to clone afresh, copy over any notes written since the rewrite from the old clone, and start the timer: `systemctl --user start agent-memory-sync.timer`.

A clone that still has the old history refuses to sync with *remote history was rewritten; re-clone `<clone>` (see README)*, so it cannot push the removed commits back.

**With the bridge, the bucket holds a copy too.** A note that the secret scan did not flag was uploaded to `mem/` and into the search snapshot `index/mem.json`, and the Memory API served it to agents, which may have copied it into notes of their own (`agents/` in the bucket, and from there the mirror repository). Rewriting the notes repository does not remove any of that. After step 4, on the bridge machine (the one that runs `up`):

5. Let its next sync run (or run `workstation/run.sh sync` once): the clone is new, so it does a full upload that replaces the current objects and deletes the ones that no longer exist.
6. Check the bucket for old versions of the affected `mem/` keys and of `index/mem.json`. A bucket this release created is not versioned, so the upload of step 5 replaced the text for good. A bucket that an earlier release versioned keeps its old versions until the lifecycle rule has removed them, about a day after the upgrade (see "Deploy"); delete them by hand if you cannot wait. Until then anyone who may read old versions can still read the old text.
7. Search `agents/` in the bucket and the mirror repository for copies (`git log -p` in the mirror clone shows whether one was mirrored), remove them through their own means, and rewrite the mirror repository's history the same way if one was committed.
8. Rotate the secret in any case; this section only limits who can still read it.

## Turn it off

On each machine:

1. Delete `~/.config/agent-memory/config.json`. The hooks and the sync stop acting immediately.
2. Disable the timer: `systemctl --user disable --now agent-memory-sync.timer`, and, if you enabled consolidation, `agent-memory-extract.timer` and `agent-memory-organize.timer` the same way.
3. Remove the two hook entries from `~/.claude/settings.json`: the commands that end with `# agent-memory-kit`, one under `SessionStart` and one under `PreToolUse`. `./setup.sh --no-hooks --no-enable`, run before step 1, does this for you, and also removes the Codex and Kiro hook entries (a `~/.codex/hooks.json` that is a symbolic link or in a linked folder is not edited, nor is a linked Kiro file removed; setup says what to remove).
4. To unlink the memory folders: each linked folder `~/.claude/projects/<folder name>/memory` is a symlink into the clone, with a `memory.local-backup-<timestamp>` folder beside it. Remove the symlink, create the `memory` folder again and copy the project's notes from `~/agent-memory/projects/<name>/` into it. Delete the backup folders once you have confirmed that their notes are in the clone.

Deleting the configuration file also stops the bridge. To stop only the bridge, see its own "Turn it off".

Your notes stay in `~/agent-memory` and in the remote repository.

## Memory API

The `api/` directory holds an optional HTTP API for tools that cannot reach your machines, such as an MCP gateway (a service that turns an HTTP API into tools for agents). It lets such a tool list, search and read the notes, and lets agents write notes of their own. It is separate from the workstation sync above: nothing on a workstation needs it, and the sync does not need it.

```
  workstation sync ---->  S3 bucket (replica of the notes)  <----  Memory API  <----  MCP gateway
  (one-way copy)                  agents/<agent>/  <-----------  memory_write
```

The notes in the bucket are meant to be a replica of the workstation notes. The API reads the replica and writes only under `agents/<agent>/`. Those agent scopes are not part of the clone on your machines.

**The replica writer is the workstation bridge** (see "Bridge to S3 and the agents repository (optional)"). A fresh deployment has an empty replica until a machine runs it: `memory_scopes` lists only agent scopes, and reads and searches of `global` and `projects/<project>` find nothing until a writer (the bridge role the deployment creates for `AGENT_MEMORY_WORKSTATION_ROLE_ARNS`) fills it. A writer must produce:

- the notes as objects under `mem/`: `mem/global/<file>.md` and `mem/projects/<project>/<file>.md`, with each scope's index at `mem/<scope>/MEMORY.md`;
- the search snapshot `index/mem.json`:

  ```
  { "version": 1, "notes": [ { "path": "global/n.md", "name": "n", "description": "...", "type": "reference", "body": "..." } ] }
  ```

  `path` is the note's path in the client-scope form that `memory_read` takes (`global/<file>.md` or `projects/<project>/<file>.md`, without the `mem/` prefix). `MEMORY.md` files are not listed. Entries outside `global/` and `projects/` are ignored.

  An entry may also carry `"domain": "work"`, `"personal"` or `"general"`, the owner's label of the note. The API keeps the field when it is one of these three, returns it as `domain` in each `memory_search` result, and leaves it out otherwise. `index/agents.json` has the same field, and `memory_write` keeps it on the entries it does not rewrite; the entry of the note it writes carries none.

  `memory_index` tags the lines of `work` and `personal` notes with the label of the note, and only with that. A line of the scope's `MEMORY.md` is an index line when it reads `- [title](file.md) — description`: `- ` at the very start, a link to a file of the scope's folder (a name without a path), an em dash and the description. Between the link and the dash, and between the dash and the description, may stand any white space other than CR and LF, control characters, format characters (such as a zero-width space) and other default-ignorable characters (such as a variation selector or a Hangul filler), or none of them. In an index line, a run of `[work]` / `[personal]` tags at the start of the description is removed, in any letter case (the Kelvin sign and the long s count as `k` and `s`; other lookalike characters do not) and with such characters before, inside, between and after the tags, and then `[work] ` or `[personal] ` is inserted when the note has that label. A tagged line also loses such characters at the start of its description, and a line that is tagged or loses a run gets one space on each side of the dash, so it reads `- [title](file.md) — [work] description`. A tag written in the index text is therefore replaced by the note's own: a `general` or unlabeled note's line carries none (a note that is not in the snapshots counts as unlabeled), and tagging an already tagged line gives the same line. The line of a `general` or unlabeled note without such a run, and every line that is not an index line (another bullet, an indented line, no em dash, a link into another folder), stay exactly as they are, and the stored `MEMORY.md` is never changed. The tags are added before the text is cut at 25,000 bytes. When the snapshots cannot be read, the index is returned untagged and one log line `{ "op": "memory_index", "untagged": true, "error": <error code or name> }` is written.

The API writes the matching agent-side objects itself: `agents/<agent>/<name>.md`, `agents/<agent>/MEMORY.md` and `index/agents.json`. The only other writer of these is the Organize run for agent scopes, with its label pass, which writes notes and `index/agents.json` only (see "The agent scopes of the memory API"); both keep their record in `index/organizer.json`.

### Operations

| Operation | Request | What it does | Token scope |
|---|---|---|---|
| `memory_scopes` | `GET /v1/scopes` | Lists the scopes that hold notes, with a note count each. | `agent-memory/read` |
| `memory_index` | `GET /v1/index?scope=<scope>` | Returns the `MEMORY.md` index of one scope. | `agent-memory/read` |
| `memory_search` | `GET /v1/search?q=<words>` | Keyword search over note names, descriptions and text. | `agent-memory/read` |
| `memory_read` | `GET /v1/note?path=<path>` | Returns one note. | `agent-memory/read` |
| `memory_write` | `POST /v1/notes` | Creates or replaces a note in `agents/<agent>/`. | `agent-memory/write` |

`api/openapi.json` describes the operations, including the text the gateway shows to the model. Errors are `{ "error": { "code", "message" } }`.

A deployment given `AGENT_MEMORY_INVOKER_ROLE_ARNS` (see "Deploy") serves the same five operations to a gateway that invokes the function directly (a Lambda target), instead of the HTTP API, and refuses anything else with `forbidden`. `api/gateway-tools.json` holds their tool definitions: name, description and input schema, written to match `openapi.json`. They use only the schema keys that the gateway accepts (`type`, `description`, `properties` and `required`), so the allowed values and the bounds are stated in the descriptions and enforced by the function. The gateway names the tool in the client context of the invocation (`bedrockAgentCoreToolName`, in the form `<target name>___<tool name>`; only the caller of the Lambda `Invoke` API can set it) and sends the arguments as the event: for the four read tools the query parameters of the route (a string each; `limit` may be an integer), for `memory_write` the request body. The function runs the same checks as for the HTTP API and returns a plain JSON object: the same body as the HTTP answer on success, and `{ "error": { "code", "message" } }` on failure (an unknown tool is `not_found`). It does not throw. There is no token scope check on this path; the gateway decides which callers may use which tool.

### Limits and trust

- The API reads a replica of the workstation notes and can write only under `agents/<agent>/`. It has no delete operation. Agent scopes are tidied, and notes deleted, only by the Organize run for agent scopes, with a role of its own (see "The agent scopes of the memory API").
- The API cannot tell callers apart. The gateway presents one machine identity, so any caller the gateway lets use `memory_write` can write to any agent's scope, including replacing another agent's note. Which callers may use which tool is the gateway's job. The bucket is not versioned, so a note that is replaced is gone from the bucket. The notes under `mem/` are a copy of the notes repository and can always be uploaded again. The agents' notes are copied into the second repository only when the bridge's down step runs (it is optional; see "Mirror the agent notes (mirror repository)"): without it there is no other copy of `agents/`, and even with it a note that is replaced before the next run was never copied and cannot be recovered.
- The function's role trusts only the Lambda service (SST would otherwise also add the account as a trusted principal, so the trust policy is set explicitly).
- The function has no permission to list the bucket. S3 therefore reports a missing object as "access denied" instead of "not found", and the API treats both as "not found" (404 `not_found` for a read). This is safe for writes: every create is conditional on the object not existing and every update on its current version, so a read that was denied for an object that does exist makes the following write fail as a conflict (409) instead of overwriting it.
- Two writes of the same note name at the same moment can leave the note file and the search snapshot holding different text (the file from one request, the snapshot from the other) until the next write of that note. Reading the note and searching it may then disagree briefly. The next write of that note, or a re-upload by the bridge, makes them agree again.
- Each agent scope holds at most 200 notes and about 240 KB of text, and there are at most 16 agent scopes. A write that would exceed the first two limits fails with `scope_full`; a write that would exceed the number of scopes or the total size of the agent store fails with `store_full`. There is no way to free space through the API, because it cannot delete: the Organize run for agent scopes merges and retires notes, and an operator can remove notes in the bucket directly.
- Credentials: a note, a name or a description that looks like a credential is refused with `secret_detected`. This is a safety net with a fixed list of patterns, so a credential in an unusual shape can pass. It is not a guarantee.
- Notes are data, not instructions. Anything an agent reads through the API was written by a person or an agent and may be wrong or hostile.
- With direct invocation, the `gateway` and `target` fields of the log line are what the invoker put into the client context of the invocation, not a verified gateway. A direct deployment has no check of its own: the canary and "Check a deployment" apply to the HTTP set-up, and the hand check with `aws lambda invoke` (see "Register the API with an MCP gateway") is the test after a deployment.
- API Gateway checks the token and the scope of each route. The function checks the token's scope again, so a route deployed without a scope requirement still refuses a token that lacks it.

### Deploy

Run from `api/`. You need AWS credentials that may create the resources of the stack (a bucket, one function, parameters and log groups; with the default set-up also a user pool with a token endpoint and an HTTP API; with direct invocation, instead of those, a permission on the function for each invoker role, which needs `lambda:AddPermission`, `lambda:GetPolicy` and `lambda:RemovePermission`, and no API Gateway or Cognito resource) and the bootstrap resources that SST keeps for itself in the account. Create that role before the first deploy; the deploy does not create it.

```
cd api
npm install
npm run typecheck:infra
AGENT_MEMORY_REGION=<region> npx sst deploy --stage <stage>
```

The infrastructure program is not type-checked in CI, so run `npm run typecheck:infra` before each deploy.

One variable chooses what the deployment contains, and a deployment serves exactly one kind of invocation:

| Set-up | `AGENT_MEMORY_INVOKER_ROLE_ARNS` | What exists | Outputs |
|---|---|---|---|
| HTTP API with its own token issuer (default) | not set | the HTTP API with its routes and authorizer, the token issuer, the parameters `gateway/url` and `cognito/*`, and, only with `AGENT_MEMORY_WORKSTATION_ROLE_ARNS` or `AGENT_MEMORY_GITHUB_SUBJECTS`, the canary role and `canary/role-arn` | `apiUrl`, `bucketName`, `tokenEndpoint` |
| Direct invocation by a gateway of the same account | the roles | one invoke permission per role, `DIRECT_INVOCATION=on` in the function's environment and the parameter `function/arn`; no HTTP API, no token issuer, no canary role | `bucketName`, `functionArn` |

`AGENT_MEMORY_INVOKER_ROLE_ARNS` is a comma-separated list of the ARNs of IAM roles. Each must be a role ARN; a wildcard, an account root, a user and a service are refused, and a malformed entry stops the deployment before anything is created. Each role gets one resource permission `lambda:InvokeFunction` on the function (that role as the principal, no wildcard). The roles must exist before the deployment, so deploy the gateway first. Lambda records a role by its internal ID, so a role that is deleted and created again is no longer the one the permission names: run `npx sst refresh --stage <stage>` and deploy again.

The two set-ups are not combined because a role that may invoke the function could also send it an event shaped like an HTTP API event with any claims it likes. That gives it no operation it did not already have, but the log line would then name a client that never called, and inside the function such an event cannot be told from API Gateway's. So a deployment with invoker roles answers gateway invocations only, and refuses anything else with `forbidden`.

Every later deploy of the stage must pass the same variable. Adding or removing it switches the set-up: the HTTP API and the token issuer are removed or created, which changes the token endpoint and the client credentials. In both set-ups the function keeps its own role, with the same two inline policies, and no Lambda function URL exists. In the direct set-up the canary role and the parameter `canary/role-arn` are not created, because the canary reads parameters that do not exist there; the bridge role and `bridge/role-arn` are not affected.

`AGENT_MEMORY_WORKSTATION_ROLE_ARNS` optionally holds a comma-separated list of the ARNs of the workstation's own IAM roles (the instance role of the machine that runs the bridge and the canary). When it is set (or `AGENT_MEMORY_GITHUB_SUBJECTS` is), the deployment creates two roles, `agent-memory-<stage>-bridge` and `agent-memory-<stage>-canary` (with invoker roles only the bridge role; the canary applies to the HTTP set-up only), and nothing is added to the bucket policy, which holds only the TLS-only deny. Each role has a maximum session of one hour, no managed policy and one inline policy, and its trust policy names only the ARNs in the variable (each must be an IAM role ARN; a wildcard is refused), plus the GitHub jobs of `AGENT_MEMORY_GITHUB_SUBJECTS` when that is set (below). Every ARN in the variable must name a role that exists: IAM refuses a trust policy that names a role it cannot find, and the deployment stops at the creation of the role ("Invalid principal in policy").

- The bridge role may write and delete objects under `mem/`; write `index/mem.json`; read and write `index/bridge.json`; read objects under `agents/`; and list the bucket with the prefixes `mem/` and `agents/`. It cannot write or delete anything else, including `agents/` and `index/agents.json`, which only the API and the organizer role (below) write.
- The canary role (only without invoker roles) may read (`ssm:GetParameter`) exactly four parameters of the stage: `gateway/url`, `cognito/token-endpoint`, `cognito/probe/client-id` and `cognito/probe/client-secret`, under `/agent-memory/<stage>/mcp/`. It cannot read the hub client's secret. The default key of Parameter Store lets every principal of the account decrypt, so this permission is the whole grant.
- The ARNs are published as the plain parameters `/agent-memory/<stage>/mcp/bridge/role-arn` and, without invoker roles, `/agent-memory/<stage>/mcp/canary/role-arn`. Copy them into the `roleArn` of the bridge and canary blocks.
- Within one account, a role named directly as the principal of a trust policy can assume the role without any identity policy of its own, so the workstation's role needs no change; the exception is an explicit deny, a permissions boundary or an organization policy that forbids it.

`AGENT_MEMORY_GITHUB_SUBJECTS` optionally holds a comma-separated list of exact GitHub Actions subjects, so that the two roles also trust GitHub Actions jobs (see "Run the bridge and the canary from GitHub Actions (optional)"). A subject is the `sub` claim of the job's OIDC token, and here it names one repository and one branch, in one of two forms. The classic form is `repo:<owner>/<repository>:ref:refs/heads/<branch>` (for example `repo:<owner>/<repository>:ref:refs/heads/main`). The immutable form carries the numeric ID of the owner and of the repository: `repo:<owner>@<owner-id>/<repository>@<repository-id>:ref:refs/heads/<branch>`. An ID on only one of the two is refused, and one list may mix both forms. To find out which form a repository sends, run `gh api repos/<owner>/<repository>/actions/oidc/customization/sub`: with `"use_immutable_subject": true` the subject is the `sub_claim_prefix` it prints followed by `:ref:refs/heads/<branch>`; when it has `"use_default": true` without that flag the subject is the classic form; a repository with a customised template (`"use_default": false`) sends something else and is refused. A subject in the wrong form simply never matches: the job is refused when it signs in ("Not authorized to perform sts:AssumeRoleWithWebIdentity"). Every other form is refused: a wildcard, a pull request, a tag and a GitHub environment (a job that names an environment gets an environment subject from any branch unless the environment itself restricts branches, so that subject is not bound to a branch). A branch name may use only letters, digits, `.`, `_`, `-` and `/`. It may contain slashes (`release/1.0`) but no empty part (`a//b`, a leading or trailing slash). Subjects follow GitHub's default subject format, classic or immutable; a repository or organisation that customised the subject template sends another format and is refused. A subject is compared exactly, including upper and lower case. **A subject binds a repository and a branch, not a workflow**: every workflow on that branch that asks for `id-token: write` can assume the roles, whatever triggers it. **Every listed subject may assume both roles** (the bridge role and the canary role), so list only repositories you would trust with both. **A classic subject names a repository by `<owner>/<name>`, not by an ID.** After the repository or its owner is renamed, transferred or deleted, whoever registers the old `<owner>/<name>` gets tokens with that subject and can assume both roles. Remove or replace the subject and deploy again right after a rename, a transfer or a deletion, before the old name is free for others where possible; this also restores a job that a rename locked out. The immutable form names the owner and the repository by ID, so a new repository under the old name does not get the same subject; prefer it where the repository uses it. It still contains the names beside the IDs, so it changes when the owner or the repository is renamed: the job is then refused until the subject is updated and the stage deployed again. The trust policy gets one more statement, `sts:AssumeRoleWithWebIdentity` for the account's OIDC provider, with the conditions `token.actions.githubusercontent.com:aud` equal to `sts.amazonaws.com` and `token.actions.githubusercontent.com:sub` equal to one of the subjects. The deployment names the provider and does not create it. **The account must already have the OIDC provider for `token.actions.githubusercontent.com`**; without it no job can assume the roles, and the deployment may be refused when it creates them. To check, run `aws iam list-open-id-connect-providers`: one ARN must end in `oidc-provider/token.actions.githubusercontent.com`. Either variable alone creates the two roles and the two parameters (with invoker roles, the bridge role and its parameter); with both, each role trusts both kinds of principal. With only the role ARNs the deployment is the same as before. Every later deploy of the stage must pass every variable that is in use. A deploy without both variables deletes the two roles; a deploy that passes the role ARNs but not the subjects removes the GitHub trust without a warning, and the jobs then fail to assume the roles.

Without either variable the deployment creates neither role, no role-ARN parameter and no grant. Pass the list at deploy time in the environment of the deploy command, for example `AGENT_MEMORY_WORKSTATION_ROLE_ARNS=arn:aws:iam::<aws-account-id>:role/<role-name> AGENT_MEMORY_REGION=<region> npx sst deploy --stage <stage>`; separate several ARNs with commas. **Every later deploy of the stage must pass the variable again**: a deploy without it (and without the subjects) deletes the two roles, and a bridge or canary configured with `roleArn` then fails with `sts failed: 403 AccessDenied` until the next deploy that has it. IAM records a trusted role by its internal ID, not by its name. If a workstation role is deleted and created again under the same name, the two roles no longer trust it, and the exchange fails with `sts failed: 403 AccessDenied`. To repair it, run `npx sst refresh --stage <stage>` and then deploy again with the variable, so that the trust policies are written anew. The names of the two roles carry the stage and not the region, and IAM role names are shared by the whole account: deploy a stage name in one region per account. A stage that an earlier release deployed with the variable gave the workstation role its S3 grants through the bucket policy. After a deployment of this release a bridge without `roleArn` is refused (`list failed: 403 AccessDenied` or similar) unless that role has its own grants, so set `roleArn` in the `bridge` and `canary` blocks when you deploy. The function itself cannot write under `mem/`. The `prod` stage keeps its resources when removed; every other stage deletes them.

`AGENT_MEMORY_ORGANIZER_ROLE_ARNS` and `AGENT_MEMORY_ORGANIZER_GITHUB_SUBJECTS` optionally hold, with the same rules as the two variables above, the IAM roles and the exact GitHub Actions subjects that may assume the organizer role `agent-memory-<stage>-organizer`, which the Organize run for agent scopes and its label pass use (see "The agent scopes of the memory API"). Either one creates the role and the plain parameter `/agent-memory/<stage>/mcp/organizer/role-arn`; without both they do not exist. The role has its own trust, never that of the bridge and canary roles, because it may delete agent notes: list only the one repository and branch (or the one machine role) that runs the job. A subject names a branch, not a workflow: every job on that branch could ask for the role, including one that runs other code (a bridge job of the same repository, or a workflow added later). `AGENT_MEMORY_ORGANIZER_GITHUB_WORKFLOW_REFS` closes that; set it whenever you set the subjects. It holds comma-separated workflow files, each `<owner>/<repository>/.github/workflows/<file>.yml@refs/heads/<branch>` (`.yaml` too), and the role then also requires GitHub's `job_workflow_ref` claim to be one of them. That claim names the file that defines the job, compared exactly, case included: list the organize workflow on the subject's branch. The condition binds a file, not a job, so every job of that file with `id-token: write` gets the role: give that permission to the organize job only. A job that calls a reusable workflow carries the called file's claim, at the ref it is called with. The variable needs `AGENT_MEMORY_ORGANIZER_GITHUB_SUBJECTS`, and a malformed entry stops the deployment. AWS checks this claim in the commercial Regions only; elsewhere the role cannot be assumed with it. **A later deploy that passes the subjects without this variable removes the condition without a warning: every job of the branch can then assume the role again.** The role has a maximum session of one hour, no managed policy and one inline policy, in both set-ups:

- read objects under `agents/`, `index/agents.json` and `index/organizer.json`;
- write the same objects only with a precondition (`s3:if-match` or `s3:if-none-match` present), and delete objects under `agents/` only with `If-Match`. The policy requires the header, not a particular value: a request with `If-Match: *`, or with an ETag the role first read, passes. It keeps the job from writing or deleting blindly; it does not keep a holder of the role from deleting notes, which is why only the job may assume it. The job itself always sends the ETag of the version it copied;
- list the bucket with the prefix `agents/`.

It has no access to `mem/` or to any other `index/` key. Every later deploy of the stage must pass the variables again: a deploy without the roles and subjects deletes the role, and one without the workflow files widens its trust.

`AGENT_MEMORY_PERMISSIONS_BOUNDARY_ARN` optionally holds the ARN of a customer-managed IAM policy, `arn:aws:iam::<aws-account-id>:policy/<name>` (a path before the name is allowed). It is for an operator whose deploy role may only create or change roles that carry a given permissions boundary. When it is set, every role the deployment creates carries that policy as its permissions boundary: the function's role and, when they exist, `agent-memory-<stage>-bridge`, `agent-memory-<stage>-canary` and `agent-memory-<stage>-organizer`. A value that is not such an ARN stops the deployment before anything is created; an AWS-managed policy (`arn:aws:iam::aws:policy/...`) is refused too. **The policy must already exist, and the deployment does not create or change it.** A boundary only takes permissions away: a role may then do only what both its own policy and the boundary allow. **So the boundary must allow everything the roles do, or the service stops working**, and the deployment itself still succeeds: the function reads and writes objects in the notes bucket and writes to its log group `/aws/lambda/agent-memory-<stage>-api`; the bridge role reads, writes, deletes and lists objects in the bucket; the canary role reads its four parameters with `ssm:GetParameter`, and one of them is a secure string, which Parameter Store decrypts with a KMS key: if the canary is refused that parameter once a boundary is in place, allow `kms:Decrypt` for that key in the boundary as well. Without the variable the roles have no boundary and the deployment is the same as before. Every later deploy of the stage must pass the variable again: a deploy without it removes the boundary from the roles, which a deploy role restricted in this way is usually not allowed to do.

The deployment creates:

- a bucket that holds the replica and the agent scopes. It is not versioned: a note that is replaced is gone from the bucket. `mem/` can be uploaded again from the notes repository; `agents/` is copied elsewhere only by the optional down step of the bridge (see "Limits and trust"). One lifecycle rule aborts incomplete multipart uploads after 7 days, expires noncurrent versions after 1 day and removes expired delete markers. **A bucket that an earlier release versioned:** the upgrade removes the versioning resource, which suspends versioning on that bucket (S3 cannot turn it off again). New writes then replace the object in place, and the lifecycle rule removes the old versions and their delete markers about a day later;
- without invoker roles, a token issuer with two clients that use the client-credentials flow: `hub` (for the gateway) and `probe` (for the checks, with tokens that last 5 minutes; read-only on `prod`), and two scopes, `agent-memory/read` and `agent-memory/write`;
- without invoker roles, an HTTP API with one route per operation; the function exists in both set-ups;
- SSM parameters under `/agent-memory/<stage>/mcp/`: `bucket/name` in every set-up; without invoker roles also `gateway/url`, `cognito/issuer`, `cognito/token-endpoint`, `cognito/hub/client-id`, `cognito/hub/client-secret` (a secure string), `cognito/hub/credential-version`, `cognito/probe/client-id`, `cognito/probe/client-secret` (a secure string); with invoker roles `function/arn`;
- with `AGENT_MEMORY_INVOKER_ROLE_ARNS`, one invoke permission per role;
- with `AGENT_MEMORY_WORKSTATION_ROLE_ARNS` or `AGENT_MEMORY_GITHUB_SUBJECTS`, the role `agent-memory-<stage>-bridge` and the parameter `/agent-memory/<stage>/mcp/bridge/role-arn`; and, only without invoker roles, the role `agent-memory-<stage>-canary` and the parameter `/agent-memory/<stage>/mcp/canary/role-arn`.
- with `AGENT_MEMORY_ORGANIZER_ROLE_ARNS` or `AGENT_MEMORY_ORGANIZER_GITHUB_SUBJECTS`, the role `agent-memory-<stage>-organizer` and the parameter `/agent-memory/<stage>/mcp/organizer/role-arn`.

### Check a deployment

This applies to the default set-up only: a deployment with invoker roles has no URL, no token endpoint and no probe client, so this script and the canary have nothing to check. For direct invocation use the check by hand under "Register the API with an MCP gateway".

After a deploy, from `api/`:

```
node scripts/verify-deployed.ts --stage <stage> [--region <region>] [--expired]
```

The script reads the `probe` client's parameters, asks the token endpoint for tokens with HTTP Basic authentication and prints one `PASS` or `FAIL` line per check. It exits non-zero when a check fails. It keeps the secret and the tokens in memory and prints neither. The checks:

1. Every route refuses a request without a token (401).
2. Every route refuses a malformed token (401).
3. Every route refuses a well-formed token signed by another issuer (401). The script makes the key for it.
4. A token with only `agent-memory/read` gets 403 on `POST /v1/notes`, and the 403 comes from API Gateway itself (its body is `{"message":"Forbidden"}`), not from the function (whose body has `error.code`). A 403 from the function means the gateway let the request through and the route may have lost its scope.
5. Two steps. 5a always runs: with a read-only token, `memory_scopes` answers 200 with a `scopes` array and `memory_search` answers 200 with `results` and `total`; `memory_read` of a note that cannot exist and `memory_index` of a scope that cannot exist answer 404 `not_found` (a 500 there means a missing object did not read as not found). 5b runs only when the probe client can get the write scope: a token with both scopes writes a note `deployed-check` in agent `probe`, then reads it, finds it in the index and in the list of scopes. When the token endpoint refuses the write scope, 5b is reported as `SKIP` and does not change the exit code. 5b is also skipped when the write answers 400 `scope_full` or `store_full`. Any other answer to the write, including a network error or a timeout, is a failure.
6. Each response the run received has the fields in the `required` list of its schema in `openapi.json`.
7. An unknown path (`GET /v1/nope`) answers 404 or 401, never 200.
8. With `--expired`, the script waits about five minutes until a probe token has expired and expects 401.

On the `prod` stage the probe client must be read-only: if a token with the write scope can be issued there, the script reports a failure and does not run 5b. The write path is exercised only on other stages. When 5b runs, the check note stays in the bucket as `agents/probe/deployed-check.md` and is replaced by the next run.

### Register the API with an MCP gateway

A gateway that turns an OpenAPI description into tools can use `api/openapi.json` and the HTTP API (the default set-up, without invoker roles). Print the document with the stage's URL filled in:

```
node scripts/render-openapi.ts "$(aws ssm get-parameter --name /agent-memory/<stage>/mcp/gateway/url --query Parameter.Value --output text)"
```

Register the output as the gateway target, with the OAuth client-credentials flow, the stage's `cognito/token-endpoint`, the `hub` client's ID and secret, and the scopes `agent-memory/read agent-memory/write`. To give some callers read access only, request only `agent-memory/read` for them or leave `memory_write` out of their tools at the gateway.

**A gateway in the same account: direct invocation.** An Amazon Bedrock AgentCore gateway can call the function directly. Register the function as a Lambda target and give the target the tool definitions of `api/gateway-tools.json`. The gateway calls the function with its own execution role, so put that role's ARN into `AGENT_MEMORY_INVOKER_ROLE_ARNS` and deploy (this deploys no HTTP API and no token issuer); within one account a permission on the function that names the role is enough. The function ARN is the output `functionArn` and the parameter `function/arn`. The tool name arrives as `<target name>___<tool name>` in the Lambda client context.

**Who may call which tool is then the gateway's decision.** The function trusts every invoker it was deployed for: it cannot tell the callers of the gateway apart, and a role named in `AGENT_MEMORY_INVOKER_ROLE_ARNS` can use every tool, including `memory_write` into any agent's scope. List only roles you would trust with that.

A check by hand. The invoker role is normally the gateway's service role, which an operator cannot assume, and the check does not need it: any principal of the account that is allowed `lambda:InvokeFunction` on the function can run it, for example the operator who deployed.

```
CONTEXT=$(printf '%s' '{"custom":{"bedrockAgentCoreToolName":"check___memory_scopes"}}' | base64 | tr -d '\n')
aws lambda invoke --function-name <function ARN> --client-context "$CONTEXT" \
  --payload '{}' --cli-binary-format raw-in-base64-out out.json && cat out.json
```

A working deployment answers with a JSON object that holds a `scopes` array. Every principal that may invoke the function, by an identity policy or by the permissions of this deployment, is trusted the same way, so keep `lambda:InvokeFunction` on this function out of broad roles.

### Cost

You pay per request: API Gateway requests, function invocations and run time, and bucket requests and storage, plus the log storage. A stage that gets no requests costs nothing for the API and the function. Cognito bills only successful token requests and an unused HTTP API costs nothing, so the default set-up costs nothing while it is idle. With invoker roles there are no token requests and no HTTP API requests at all: you pay for the invocations, the run time, the bucket and the logs. The bucket's storage and the token issuer's own charges depend on current AWS pricing; check it rather than relying on a figure written here. In the HTTP set-up the API Gateway stage limits traffic to a small burst, so a runaway caller is throttled. The direct set-up has no throttle of its own: the gateway and the account's Lambda concurrency are the limits.

### Remove

```
cd api
AGENT_MEMORY_REGION=<region> npx sst remove --stage <stage>
```

This deletes every resource of a non-`prod` stage, including the bucket and the notes in it. The `prod` stage is protected and its resources are retained: SST does not remove them, and the bucket is not emptied for you. To retire `prod`, turn off `protect` and `removal: "retain"` in `api/sst.config.ts`, empty the bucket yourself (all object versions), and then remove the stage.

## Development

```
npm ci --ignore-scripts
npm test
```

installs the two packages of the label step without running any package script, then runs the unit tests (`node --test`; those of the label step use the token generator offline, with fake credentials) and the setup script test, through `test/run.sh`: it removes every `AWS_*` variable and points the instance metadata endpoint of AWS's packages at a closed loopback port (`AWS_EC2_METADATA_SERVICE_ENDPOINT`), as do the tests' own child processes, so that no test can reach a real instance metadata service or real credentials. The setup script test uses a temporary home directory and a fake `systemctl`. The tests run Git with a temporary home directory and without the system configuration, so your own Git settings do not change their results. CI also runs them with Git 2.30 in a Debian 11 container.

## License

MIT. See [LICENSE](LICENSE).
