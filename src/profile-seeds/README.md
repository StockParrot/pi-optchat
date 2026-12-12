# Local profile generators

Selecting **local profile** creates `<current project>/optid/`. It is a complete
OptChat profile: memory, view, config, instructions, imports, runs and backtrack
snapshots stay there. Other projects' local profiles never enter the global menu.
`--optchat-profile local` and `/optchat profile local` select the current project
explicitly, including in noninteractive sessions. Only that explicit selection
creates a profile; merely opening the picker creates nothing in the project.

## Editable files

- `names.json`: bird names (a JSON list).
- `colors.json`: color names mapped to `#RRGGBB`.
- `fills.json`: random persona details, extended simply by adding a new key.
- `AGENTSgen.md`: Markdown template, using `{{shoes}}`, `{{pants}}`, etc.
- `registry.json`: allocated names, UUIDs and absolute project folders. The folder
  is the project, not its `optid/` subdirectory. Do not edit it while creating profiles.

These files are seeded once. Updates fill in missing files, but never overwrite
your edits. New draws affect **new profiles only**: an existing persona is never
rerolled. Edit its own `optid/AGENTS.md` to change it.

## Add a generator

In `fills.json`, add `"pendant": ["sea glass", "a copper washer", "a tiny key"]`.
Then put `Your pendant is {{pendant}}.` anywhere in `AGENTSgen.md`.
Every generator is drawn once per persona: repeated placeholders reuse that draw.
Choices may contain other placeholders, such as `"a {{pendant}} on a cord"`.
Cycles, unknown keys, empty lists and malformed placeholders fail before `optid/`
is created. This is substitution, not a scripting language: no code executes.

For conditional choices, use:

```json
"pants": {
  "by": "gender",
  "choices": { "woman": ["jeans", "a skirt"], "man": ["jeans", "loose trousers"] }
}
```

The keys must match the possible values of the `gender` generator. Extend both
lists together if you add another value.

## Identity placeholders

Reserved: `{{profileName}}` (Blue Robin), `{{profileUUID}}`, `{{profileColor}}`
(#0029FF), `{{profileColorName}}` / `{{Color}}` (Blue), `{{Name}}` (Robin),
`{{color_lowercase}}`, `{{name_lowercase}}`, `{{profile_color}}` (blue).
The config saves `profileName`, `profileUUID`, `profileColor`, `profileColorName`.
The directory name `optid` is never the persona's name.

With the supplied lists there are 400 names. Exhaustion asks you to extend a list;
it never reuses a registered name. Creation holds a shared registry lock. If a
second creator is already running, retry after it finishes.

Moving a profile preserves its UUID and updates its registration when selected
in the new folder, provided the old `optid/` no longer exists. Copying a profile
to a second live project is refused as a duplicate identity: create a fresh local
profile there instead. Do not delete old registrations just to recycle names.

Local sockets live in a private directory under `/tmp` (named pipes on Windows),
so deeply nested project paths do not exceed Unix socket limits. All persistent
profile data stays in `optid/`. Do not use one profile on two machines at once.
Like global profiles, a new local profile uses OptChat's default compactor and
subagent models; choose them in Settings before chatting if those are not wanted.

Session bindings store the profile's absolute path. After moving a project, start
a fresh Pi session and select its local profile again; the OptChat memory survives.
An enclosing project's Git should normally ignore `optid/`: it contains private
conversation data and has its own checkpoint repository. OptChat does not edit
your project's `.gitignore` automatically.
