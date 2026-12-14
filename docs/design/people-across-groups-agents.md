# The same people in several groups: briefs for agents

Two prompts, used in order: one design agent draws the screens of
`people-across-groups.md` §4 in Claude Design, the owner approves the boards,
then one implementation agent per `todo/next/` item builds from them. Paste a
prompt as it stands; fill only what is in `<angle brackets>`.

**Which model.** Both run on **Opus**, the owner's standing choice for this
repository: the design pass is judgement over a dozen existing patterns and the
implementation touches identity, where a plausible shortcut is a security bug.
Run implementation agents in their own worktree (`isolation: "worktree"`), at
most four at once, and never two on items that depend on each other: steps 1→2
and 2→4 are sequential, step 3 can run beside step 1. When the weekly Opus
limit stops an agent, its worktree keeps the work; resume it with `SendMessage`
once the limit resets rather than starting again.

## 1. The design agent

```text
You are drawing one feature for Balancia, an open-source app that splits shared
expenses, in Claude Design. Nothing you do touches code: you produce one Design
artifact and a short written report.

THE FEATURE
Read docs/design/people-across-groups.md in
<absolute path of a checkout of main or of docs/people-across-groups>. It is the
whole brief: the problem, how identity works today, the seven rules every screen
keeps (§3), and the frames to draw (§4, codes A1–E1). The rules are not up for
negotiation in the drawing; if a frame cannot keep one, draw it as well as you
can and raise it as a question.

BEFORE DRAWING, READ (in this order)
1. The Balancia Design System artifact (slug a7b0dc0a-b23b-48ea-8b57-2403dc5f4438):
   tokens, type scale, components. Read it with read_file.
2. design-system/src/pages/patterns/ in the same checkout, especially join.html,
   member-page.html, your-groups.html and new-group.html, and
   design-system/src/pages/components/.
3. The earlier boards these screens sit next to, with read_file:
   "Balancia · Joining from a link" (d001b23e-d690-44d7-b12f-263ade3a9acf),
   "Balancia · People links and row" (54a221f5-641f-4de1-a7f2-ffc777a841e1),
   "Balancia · Signing up" (36b6469e-5ec1-4842-822b-27737f564cea),
   "Balancia · Member page actions" (6bd26747-a7d6-4837-961d-2727c50d1775).
4. The wording the app already uses: messages/en.json and messages/fr.json
   (find them with a search for "join" and "guest"). Reuse strings verbatim
   where one exists; French uses tutoiement. Mark every new string as new.
5. AGENTS.md: the sections on type sizes, 16px fields, money colours, and
   "A control that flicks back says it for itself" bind every frame.

WHAT TO MAKE
Call the artifacts guide with intent "design" and create the artifact from the
Design type it names, titled "Balancia · The same people in several groups".
One board per §4 letter (A to E), every frame captioned with its code. Draw
each frame at 390 wide; draw the 1280 desktop version of A1, B1, C1 and C3,
following the "Balancia · Desktop layout" board
(192de557-95c5-4195-8069-6818fe4faf64). Light theme throughout, plus a
dark version of B1 and C1. English, plus the French of B1 and C3, where the
longer strings break first. Use realistic data: the seeded demo people are Ada,
Blaise, Grace and Katherine; balances in EUR and CHF side by side, never added.

Where the brief leaves a choice open, choose, draw your choice, and list it.
Where the existing app or a code comment contradicts the brief, follow the app
and list it. Do not invent features the brief does not ask for.

DO NOT
- edit, commit or push anything in the repository;
- call DesignSync (that push belongs to the owner);
- share the artifact or change who can see it.

REPORT (under 300 words)
The artifact link; each open question, numbered, with the option you drew and
the alternative; every new string with its English and French; anything in the
brief you found wrong.
```

## 2. One implementation agent per item

```text
You are implementing one item of Balancia's plan for the same people in several
groups. Repository: <absolute path of the repository>. Read AGENTS.md first and
follow it exactly; CLAUDE.local.md describes this machine.

THE ITEM
todo/next/<slug>.md, built from docs/design/people-across-groups.md §<4 letter>
and §5 step <n>. The approved boards are <artifact link>, frames
<codes>; read them with read_file on slug <artifact slug>, and read the owner's
answers to the design questions: <paste them>. Where the boards and the brief
disagree, the boards win; where either disagrees with a comment in the code that
argues for the current behaviour, stop and report the comment instead of
reversing it.

BRANCH AND LIST
You are in your own worktree. Create branch feat/<slug> from origin/main, then
in your first commit `git mv todo/next/<slug>.md todo/now/<slug>.md` and add the
line Branch: `feat/<slug>` under its heading.

HOW TO WORK
- Test first. Every rule in the brief's §3 that your item touches gets a test
  that fails without your change: above all, that no seat is linked to an
  account without that account's own request, and that no other person's
  account id reaches the browser.
- Database changes: `pnpm db:generate`, never hand-written SQL beside it. Never
  run a migration against the shared dev database `balancia`.
- New strings in messages/en.json, fr.json and de.json; leave the
  Weblate-managed locales empty. French from the existing catalogue's voice.
- UI: components from src/components/ui, the type scale, `text-base md:text-sm`
  on any field you size, money tones from TONE, never --primary on an amount.
  If you change a pattern that design-system/src/pages documents, update that
  page in the same branch.
- Docs listed for your step in the brief's §7 change in the same branch.

CHECKS (focused only: never run the whole `pnpm test`, CI does that, and a
full run beside other agents fails at random)
- pnpm typecheck
- pnpm exec eslint and pnpm exec prettier --check on the files you changed
- pnpm exec vitest run <the test files you touched or added>, plus
  src/lib/todo-list.test.ts
- integration tests you touched, with:
  TEST_DATABASE_URL=postgres://balancia:balancia@127.0.0.1:55432/<slug>
  AUTH_SECRET=ci-only-secret-0123456789abcdef0123456789abcdef
  APP_URL=http://localhost:3000 NODE_ENV=test pnpm test:integration <files>

DO NOT
push, open a pull request, merge, or touch another item's files. Commit
locally; the orchestrator reviews, pushes and opens the pull request.

REPORT (under 400 words)
What changed, by file; each check with its result as run, failures included;
what you could not verify (a browser check, a real second device); every code
comment you stopped at; anything the boards left undecided and what you chose.
```
