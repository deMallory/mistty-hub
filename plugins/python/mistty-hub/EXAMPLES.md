# mistty-hub, live

## Setup

Install from the hub root: `python3 scripts/install.py mistty-hub`, then start a new Vibe session and type `/hub`. Both skills are user-invocable; nothing else to configure.

## The demo

`/hub` loads the skill and opens one menu, four choices on a page:

```text
> /hub
□ Loaded 1 skill, ran 11 commands, thinking
│ What do you want from the mistty hub?
│   1. Browse the plugins - One table of every hub plugin: summary, install
│      state, twins offered.
│   2. Install a plugin - Pick a plugin and a language, python default; I
│      run scripts/install.py.
│   3. Plugin status - For every plugin in your Vibe home: folder, copy or
│      link, which twin.
│   4. Open the back office - Open the hub-tooling back office skill
│      (/hub-tooling).
```

Picking Browse renders the catalog table; the session log records the answer:

```text
"answers": [{"question": "What do you want from the mistty hub?",
             "answer": "Browse the plugins", "isOther": false}]
```

`/hub-tooling` probes each plugin's own store, read-only, and answers with one table. Two rows from the live run:

```text
mistty-decisions: installed; "No open decisions." in the latest session,
  D1 ratified at 10:45; one open line parked in session 7017b611.
mistty-gates: installed; mode unknown, no banner this session, run the mode
  command in your terminal.
```

## Why it works this way

The slash menu is the only surface a plugin can add, so the hub is two user-invocable skills and no hooks. The menu and the ask-once root modal come from ask_user_question, so every choice is visible instead of remembered. The back office reads each plugin's own store and never writes; gates state is unreachable by design, so its row names the terminal command. A missing sibling reads as not installed, so /hub works alone as a catalog.
