# Guide

Every screen of agentropy in detail. For what it is and how to install it, start with the [README](../README.md).

*Screenshots show built-in sample data, not a real machine.*

## Overview

What is on this machine in one glance: how many of each kind of item there are and in which scope, what needs attention (duplicated skills, items that are never used because another of the same name comes first, projects whose folder is gone, files that could not be read), which skills and MCP servers your sessions use most, a calendar of your sessions over the last 26 weeks, and which folders and which projects take the disk space. The counts are links: each opens its list already narrowed to what it counted.

## Projects

![Projects as cards, with the detail of one project](screenshots/projects-light.png)

Every folder where you have used one of the tools, as a card: its sessions, its size, when it was last used, and what it holds of its own. Select one to open its skills, hooks or sessions, to add something to it, or to delete the records a tool keeps of it. With the screens narrowed to one tool that is this tool's records and no other's; with every tool shown, the records of each tool that keeps some, each named in the plan. Double-click a card (or press Enter on the selected one) to go straight to its sessions.

agentropy reads the real path from inside each transcript, because Claude Code's transcript folder names cannot be decoded back into paths (`C:\a\b-c` and `C:\a\b\c` share one folder).

## Lists

![The skills list, grouped by project, with a Markdown preview](screenshots/skills-light.png)

One list per kind, grouped by the project each item belongs to: Global first, then each project, then each plugin. Filter by text or by scope, sort by name, size, date or use, and narrow to what has no recorded use, what needs attention, what is overridden, or sessions older than 30 days. The detail pane shows where the item lives, how often your sessions used it, and its content.

Tick several rows to delete them together: one plan to read, one trash entry that puts all of them back. What cannot be removed is left out, with the reason.

When the same name exists in several places, Claude Code uses one copy and ignores the other. Which one depends on the kind: your personal skill comes before a project's; a project's subagent before yours; a local MCP server before the project's, the project's before yours. agentropy marks the copy that is never used and tells you which one is used instead.

Select a session to open its conversation, the newest prompt first. It has two views:

- **Timeline** is a trace of the session. Every prompt is a row with how long the work on it took and a bar that shows what the time went to: thinking, writing, or a tool running. Open a prompt to see each step on a ruler that runs from the prompt to the end of the answer, left to right. A tool's row shows Claude writing the call and then the tool running. Point at a row for its numbers; open it for the details: the command or query, what came back, the tokens of that response, and whether it failed.
- **Messages** is the conversation to read: each prompt, the steps that followed (folded into one line when there are many) and the answer.

**Resume in terminal**, the first action of a session, takes you back into it. A new terminal window opens in the session's folder and runs the tool's own command, `claude --resume <id>`, `codex resume <id> -C .` or `agy --conversation <id>`, as you would type it. When the tool exits, the window stays open in your shell, in that folder. The command is shown in the session's details. A session of Claude Code whose folder is gone cannot be resumed, since Claude Code looks for a session in its own folder. Conversations of the Antigravity app and editor open in those, not in `agy`.

Both can show only your prompts, can be searched, and can be turned to oldest first. One button gives the conversation the whole width of the window. Older parts load a page at a time or all at once, so a transcript of any size opens at once.

The times are the ones Claude Code writes into the transcript: when each record was written, when a tool's result came back, and how long it says a turn took. A tool's time includes any wait for your approval. What a background task reports back is shown as a notice, not as a prompt of yours. Claude Code's transcript format is internal and changes between versions, so this view is marked experimental.

Markdown items (skills, subagents, commands, rules, `CLAUDE.md`) open in a preview with their frontmatter as a table, and in an editor that saves with `Ctrl+S`. A save keeps the previous version in the trash and refuses if the file changed on disk meanwhile. Text you have not saved stays with its item while you look at something else, and the item is marked in the list.

## The map

![The map: a project opened to its skills](screenshots/map-light.png)

A diagram you open step by step, left to right:

- **This machine** branches into **Global** (your `~/.claude`), **Plugins**, and **Projects**.
- **A project** holds its sessions, memory and rules, skills, subagents, hooks, MCP servers and settings, and an **Inherited** branch with the Global and plugin items that apply there too.
- **A session** shows the skills, MCP servers, subagents and plugins it used, each as a link to the real item.
- **A link works both ways.** Open a skill to see every session that used it.

The map is also a place to work. The **+** on Global, on a project or on one of its groups adds something right there: a new skill, subagent, hook, MCP server or rule, or one from the catalog. Right-click any box to edit, copy or remove it. What you add appears on the map, selected, as soon as it is written.

What a session used is read from marks Claude Code leaves in its transcripts. They are not documented, older sessions do not have them, and they do not cover commands, hooks or memory files. So "no recorded use" does not mean "never used".

## Several tools

agentropy looks for three tools and shows the ones it finds: **Claude** (Claude Code and the desktop app), **Codex** and **Antigravity**. Gemini CLI is not one of them: Google moved it into Antigravity, which reads the same `~/.gemini` folder, so what was Gemini CLI's alone (`settings.json`, `tmp`) is not listed. With more than one installed, a switch at the top of the sidebar chooses whose things the screens show: every tool's, or one tool's. With every tool shown, each row carries the marks of the tools that read it, and typing a tool's name in a filter finds what it reads.

Tools share more than it seems. A skill in a project's `.agents/skills` is read by Codex and by Antigravity; `AGENTS.md` in a project by Codex, Antigravity and, when there is no `CLAUDE.md`, Claude Code. Such an item is listed once, with every tool that reads it, and a project is one project however many tools have worked in it.

**Copy to…** on any item offers the other tools as well as the other places. What is copied is what the item *is*; how it is written is the business of the tool it goes to:

| | What happens |
|---|---|
| Skill | The whole folder is copied. Every tool reads skills in the same form. |
| Subagent | Its name, description and instructions are carried over and written in the other tool's form: Markdown with front matter, or TOML for Codex. Settings only one tool understands (a model's name, a list of that tool's tools) stay behind, and the plan names them. |
| Command | The prompt is carried over, with the place for your own words in the other tool's notation (`$ARGUMENTS` or `{{args}}`). Codex has no commands of this kind: the plan says so. |
| Memory file | The text goes into the other tool's own file: `CLAUDE.md`, `AGENTS.md` or `GEMINI.md`. |
| MCP server | The command or the address, with its environment and headers, in the other tool's words (`url`, `httpUrl`, `serverUrl`). Secret values are copied without being shown. |
| Hook | The command, the matcher and the timeout, at the moment that means the same in the other tool (before a tool is used, when a session starts, …). A moment only one tool has is not copied, and the plan says why. The command is copied as it is: check it, since each tool hands a hook its own input. |

New items can be made for any installed tool: the dialogs ask which, and show only what that tool has.

For the other tools agentropy edits the documented configuration files directly, one entry at a time, and leaves the rest of the file as it is: a TOML file keeps its comments and order. Sessions of Codex and Antigravity can be read, with the same timeline, and removed: one session, or all a tool keeps of a project. Their files go to the trash and can be put back. Removing everything Antigravity keeps of a project also takes the project out of its workspace list and prompt history. Otherwise agentropy does not change those tools' own lists of sessions, so a tool may still name a removed session until it looks again; a session written to in the last two minutes is taken to be open and is left alone. Their plugins and extensions are listed; installing and removing them is done in the tool.

## Discover

![The community catalog: popular skills, a preview, and the install controls](screenshots/discover-light.png)

A catalog of community skills, subagents and hooks, and of plugins. A skill or a subagent is installed for the tool you choose: the one the screens are narrowed to, unless you pick another beside the install button, and the path it will be written to is shown before anything is. The catalog's hooks and plugins are Claude Code's; to use such a hook in another tool, install it and copy it there. It opens on the most installed entries; type to search the open registries ([skills.sh](https://skills.sh) and [aitmpl.com](https://www.aitmpl.com)), tick a box to search GitHub repositories as well, or paste `owner/repo` to list what one repository offers.

The search follows your typing. Results come from the first letters, words can be in any order, a name can be written together or apart (`springboot`, `spring boot`), and a slip of the finger is forgiven (`pyhton`, `kubernets`). What is already in memory answers at once; the sources on the network are added when you pause.

Select an entry to read its `SKILL.md` in full, look at the files that come with it, and see the exact command a hook would run. A hook whose command runs a script is installed with that script, unchanged, and you can read it first. Choose Global or a project and install. Entries you already have are marked with where they are ("Installed · Global", a project's name, or the number of places), and offer a reinstall instead.

**Plugins** are the ones Claude Code itself lists, from the marketplaces it knows. An entry shows the plugin's README, its version and the commit its marketplace pins it to, and the hooks and MCP servers it would run on your machine, read from its files before anything is installed. Installing and uninstalling are done by Claude Code's own commands, behind a plan: for every project, for one project, or for you alone in one project.

## Duplicates

![Duplicate skills: identical copies, and same-name skills that differ](screenshots/duplicates-light.png)

Skills that exist more than once. Identical copies can be folded into one Global skill in a single step. Undo puts the project copies back; the Global copy stays until you delete it. Skills that share a name but not their content can be compared line by line.

## Trash

Everything agentropy removed or replaced, for 30 days. Restore puts an item back where it was and never overwrites what is there now. When something is in the way, such as the newer version of a file you saved, you can ask for the kept copy to take its place; what was there goes to the trash in turn. The report of every change offers the same as **Undo**.

## Light, dark, or follow the system

![The overview in the dark theme](screenshots/overview-dark.png)

## Keyboard

| Key | What it does |
|---|---|
| `Ctrl+K` (`⌘K` on macOS) | Search: find any item by name, jump to any screen or project, start creating something |
| `F5` | Scan again |
| `/` | Filter the current list |
| `↑` `↓` `PgUp` `PgDn` `Home` `End` | Move through a list |
| `Enter` or `Space` | Open or close a group; open or close a branch of the map |
| `←` `→` | Close or open a group; move between a map node and what it holds |
| `Space` on a row | Tick the row, to act on several at once; `Shift+Space` ticks a range |
| `Ctrl+A` in a list | Tick every listed row; `Esc` unticks them |
| `Del` | Remove the selected item, or the ticked ones (shows the plan first) |
| `Shift+F10` or the Menu key | Open the menu of actions for the selected item |
| `F` on the map | Put the selected item at the centre |
| `A` on the map | Add something at the selected place |
| `Ctrl+S` in the editor | Save |
| `Esc` | Close a dialog or a menu; clear a filter |

Every control can be reached and used with the keyboard, the focus is always visible, and state is never shown by colour alone.
