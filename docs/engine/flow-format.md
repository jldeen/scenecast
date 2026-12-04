# Flow format (version 1)

A demo folder holds:

| File | Written by | What |
|---|---|---|
| `demo.json` | you (from `replica new`) | The demo's settings: apps, viewport, Chrome profile, ports, recorder settings. |
| `recording.json` | the recorder (`replica build --from-raw`) | What happened when the demo was recorded. Don't edit. |
| `flow.fixes.json` | `scenecast fidelity` | The fidelity loop's per-demo patches (fonts, assets, click CSS, pin, set, rows), each with its cause and evidence. Applied before the overrides. Remove one to undo it. |
| `flow.overrides.mjs` | you | Hand edits, applied after the recording. Keep every edit here, with why. |
| `flow.editor.json` | the editor (`scenecast edit`) | Wording and date changes and beat starts made in the replica. Applied after `flow.overrides.mjs`. |
| `focus.mjs`, `focus.json` | you; `scenecast script` and the editor | Focus points (below). |
| `flow.json` | `replica flow` / `replica build` | What the replica runs. Never edit by hand. |
| `data/` | `replica build` | `snaps/` (pages), `streams/` (answers' frames), `assets/` (CSS, fonts, images). |

## demo.json

```json
{
  "kit": 1,
  "name": "ignite-demo2",
  "title": "Ignite Demo 2",
  "port": 4720,
  "viewport": { "width": 1920, "height": 1080, "dpr": 2 },
  "chrome": { "profile": "Profile 10" },
  "raw": "~/.replica-kit/ignite-demo2/raw",
  "receiverPort": 47621,
  "apps": [
    { "id": "teams", "key": "T", "title": "Teams", "url": "https://teams.cloud.microsoft/", "match": "teams.cloud.microsoft" }
  ],
  "record": { "busy": [{ "text": "Working on it" }, { "sel": "[aria-label=\"Stop\"]" }], "settleMs": 2500, "typeIdleMs": 1200, "streamMinMs": 1500, "streamMaxMs": 10000 },
  "zooms": [50, 67, 75, 90, 110, 125, 150, 175, 200]
}
```

- `apps[].match`: text in the app tab's URL (or a `sessionStorage.d1tab` mark set with `replica cmd mark`). `key`:
  one letter for ⌥ + key (not P or N).
- `raw`: where raw captures go. They hold real URLs, some with tokens: keep it outside the demo folder.
- `record`: `busy` markers (`{ sel, text? }` or `{ text }`) that mean an answer is still coming; `settleMs` (no
  change this long = settled), `typeIdleMs` (a pause in typing this long captures the typed screen), `everyMs`
  (how often a streaming page is read), `streamMinMs` / `streamMinFrames` (a change that keeps going at least this
  long, over this many frames, is a stream), `streamMaxMs` (longest replay at pace 5), `maxS` (stop waiting for a
  screen to settle after this many seconds, 240), `ignore` (selectors whose text changes on its own, like a clock,
  presence or a typing indicator: not counted as the page changing).
- `record.auto`: the side states captured on every new screen as the demo is recorded. On by default; `false` (or
  `record start --no-auto`) turns it off. Fields, all optional: `hovers`, `clicks`, `groups`, `chips`, `lists`,
  `drags`, `zoom` (each `true`/`false`), `maxS` (seconds per screen, all kinds together, before the rest is skipped and
  named in the report, 90), `hoverMax` / `hoverMaxS` (at most this many hover candidates, this long, per screen: 40,
  45), `clickMax` / `clickMaxS` (25, 45), `zoomMinS` (zoom only starts with this many seconds of the screen's budget
  left: 30), `chipWidths` (window widths tried for "+N": `[1366, 1100]`), `zooms`
  (default: `zooms` below). Hovers and clicks are captured once per control; zoom, chips and drags once per kind
  of screen (its landmarks and layout); groups on every answer; lists on every screen with a scrolling list.
- `zooms`: what zoom captures and `fidelity` checks.
- `engine` (optional): `{ dir, modules }`, the demo's own engine modules: `dir` (default `app`) is served as `/demo/`,
  and each of `modules` is imported by the replica at start. Its default export gets an API: `on('key' | 'activate' |
  'jump', fn)` (a key hook returns true to take the key), `expose(name, value)` (on `window.d1`, for checks), and
  `flow`, `stage`, `apps`, `docsOf`, `current()`, `groupButton(app, label)`, `openGroup(app, label)`, `speed`.
  Focus points are a built-in module of this kind.
- `liveApps` (optional): `{ "<app id>": { command, port, path, steps, knownErrors } }`, apps shown live instead of captured: the
  app's real frontend, served by a backend the demo brings (`command`, started by the replica server on `port`), in the
  app's frame at `path`. `{port}` and `{dir}` fill in, `~/` is home, and a relative path in the demo folder is made
  absolute; a `.mjs` command runs with the server's node. The backend loads `SCENECAST_LIVE_AGENT` (the player's
  `app/live-agent.js`) first in its page. `steps` names a JSON list (or `{ steps }`) that ⌥N does in order:
  `{ click: "words" | { text, nth, role, name, sel } }` (`nth: -1` is the last; it waits for the control),
  `{ type: "words", ms }`, `{ press: "Enter" }`, `{ wait: ms }`. ⌥P types the prompt (plays the next step when it's
  a `type` step, else does nothing), ⌥N plays the next step; no key steps back. Clicks and typing are the app's own.
  `knownErrors` lists substrings of harmless messages the real app logs on every start: the walk doesn't count them,
  and any other error from the app still fails it.
- `build` (optional): `{ hook, hookFiles }`, the demo's own text pass. `hook` is a module whose default export takes
  `{ elementEnd }` and returns `{ html(text, ctx, opt), plain(text, ctx), leftovers(text, ctx), unused(), report() }`;
  `html` runs after the edits on every page (ctx: its snap id), stream frame (`stream:<name>`, `{ partial: true }`)
  and hover and click part (`hover:<app>`, `click:<app>`), `plain` on their plain text. The build fails on anything
  `leftovers` or `unused` reports. `hookFiles` (what it reads) are part of the build key.
- `fidelity` (optional): `{ diagnosers: ["file.mjs"] }`, the demo's own diagnosers for `scenecast fidelity`, run
  before the rule-based one (interface in `packages/checks/fixer/index.mjs`).
- `theme` (optional): `"light"` or `"dark"`, the theme the demo should be recorded in. Only a note when a screen
  isn't (preflight, record stop, `fidelity`); either theme records.
- `preflight` (optional): `{ theme, reset, resetFix, prep }` for `stunt preflight` (from replica-kit).
  - `theme`: `"light"` or `"dark"`. An app tab in the other theme fails preflight.
  - `reset`, `resetFix` and `prep` are capture scripts in the demo folder. They run in the recorder as `stunt run`
    runs them, with `ARGS.apps`.
  - `reset` returns `{ ok, detail }`: is everything as the show starts?
  - When `reset` fails, `resetFix` (the demo's reset) runs, then `reset` again.
  - `prep` gets the tabs to their start screens when loading the app's address isn't enough (a channel to open). It
    runs only when a tab is missing or off its start screen.
- `checks` (optional): `known: ["text a failure starts with", …]` makes those accepted differences warnings.

## flow.json

```js
{
  version: 1, kit: '1.0.0', name, title,
  pace: 5,            // seconds-per-answer scale: 5 = recorded speed; ?pace=N in the URL overrides
  apps: [ { id, key, title, layout: {…}, on: [transition…] } ],
  states: { <id>: state },
  streams: { <name>: stream },
  beats: [ { label, active, states: { <app>: <state> } } ],   // beats[0] is ⌥0 (reset)
  path: [ step… ],    // the recorded run-through, for the checks
  hoverPages: [ { page, app, base, frame?, only?, cssFrom?, delayMs? } ],
  clickPages: [ clickPage… ],  // panes, sections, menus off the path (record side clicks)
  drags: [ drag… ],            // resize handles (record side drags)
  panZoom: [ map… ],           // maps that pan and zoom (from overrides)
  groups: [ group… ],          // collapsed step groups in answers (record side groups)
  variants: [ snapId… ],       // captures used only as sources (zoom bands, composed parts)
  lists: [ { app, state, list, seen, count, placed } ],
  zoomRefs: [ { app, state, z, snap, vw, vh, dpr, landmarks } ],
  compose: [ … ], edits: [ … ], chipCards: [ … ], lateItems: [ … ],   // from overrides
  notes: [ "…" ]      // what the recorder or compiler wants a person to look at
}
```

### States

```js
'chat-03-plugins': {
  app: 'chat',
  snap: 'chat-03-plugins',            // data/snaps/<snap>.html (+ <snap>.<frame>.html for each iframe)
  title: 'Plugins | Fixture',         // the window title while it shows
  focus: { sel: 'span[aria-label="Message"]' },   // where the real app put the cursor when it opened
  on: [ transition… ],
  fill: [ { sel: '…', value: 'the scripted text', ms: 24 } ],     // ⌥P types value into that field
  next: { click: matcher } | { enter: matcher } | { app: 'admin' }, // ⌥N
  esc: 'chat-01-message',             // Escape goes here
}
```

### Transitions

Each has one trigger: `click`, `enter`, `type` or `hover`, whose value is a **matcher**. Then:

| Field | What |
|---|---|
| `to` | The state it goes to (the page morphs into that capture). |
| `stream` | A streamed answer (`streams[name]`) plays, then lands on its `to`. |
| `query` | Enter in a search box: `{ 'iq': 'state-a', 'supply': 'state-b', '': 'default' }`, by the typed text. |
| `scope` | Only part of the page changes (a switch, an expander): `{ closest: 'li' }` or `{ up: 3 }`, morphed to the same place in `on`/`off` (states) or `snap` (a capture, `'@self'` for this screen's own). |
| `empty` | (`type`) the state when the field is emptied again. |
| `keep`, `keepAlso` | Matchers for fields kept as they are while the page morphs around them (text she's typing). |
| `typedFrom` | (`click`) a send button: carries that field's text into the stream, like Enter; does nothing on an empty field. |
| `scroll` | `'target'` (default: scroll offsets as captured) or `'keep'` (as they are now). |
| `app` | Switches to another app after. |
| `flag` | (`click`) toggles a flag on the app (a Collapse sidebar button); a `responsive` rule with that `flag` swaps its part for `flagVariant` while it's on. |
| `when` | (app-level `on`) only on these states. |
| `delay`, `within` | (`hover`) ms before it shows (350); a selector the pointer can move into without it closing. |

### Matchers

`{ sel, in, text, textStarts, textRe, label, labelStarts, testid, frame, nth, up }`: `sel` a CSS selector, `in` an
ancestor selector it must be inside, `text` / `textStarts` / `textRe` its visible text (whitespace collapsed),
`label` its aria-label, `frame` the iframe key (`f0`, `f1`, … stable across captures), `nth` which of several
look-alikes (only that one fires), `up` how many ancestors a click may climb to match (14). The recorder writes
`sel` from data-testid, data-tid, aria-label, role, placeholder or name, plus `text` when that's what tells it
apart, and `in` only when it needs a landmark. Never a generated class.

### Streams

```js
s001: { raw: 's001', frames: [0, 14], to: 'chat-01-message', prompt: 'Summarize …', timing: 'real', ms: 4211 }
```

`raw`: the raw frames' folder; `frames`: first and last used (inclusive); `to`: the state it ends on; `prompt`: the
text she sent (if she types something else, her words show in the replica's message instead); `ms`: how long
the replay takes at pace 5. `timing: 'real'` places each frame at its recorded time, scaled to `ms`. Without it,
frames are spread evenly, and `answerAt` (the raw frame where the answer starts) with `split` (0.6) gives the steps
that share of the time.

### Beats and the path

`beats[0]` is where ⌥0 resets to; ⌥1 … ⌥9 are `beats[1…9]`. The compiler makes one at the start and at each app
switch and streamed answer. The path is what was done, step by step: `{ app }`, `{ click, dx }`, `{ type, text }`,
`{ clear }`, `{ enter }`, `{ key }`, each with the `checkpoint` state it reached; `checks/path.js` replays it.

### Layout rules (`apps[].layout`)

The real apps place some things with script, in pixels, and redo it when the window changes size. Captures hold
those pixels from one size, so these rules redo that work on every resize and scroll:

Most of these are an app's, not a demo's: they live in its app pack (`packages/apps`), named. A demo's rule can be
`{ use: '<name>', …its own fields }` (the captured variants, a frame key), and rules the pack marks `always` are added
to every demo of the app. Drags work the same way. Flow compile writes `packs` (`[{ app, pack }]`): the packs it used.

| Rule | What |
|---|---|
| `responsive` | Below a width, a part of the page is swapped for the same part captured at that width: `{ part: { sel, css, up }, below, variant: { default, <state>: snap } }` or `bands: [{ below, variant }]` (the narrowest band the width falls under wins; a band's variant is a snap or `{ default, <state>: snap }`). `record side zoom` writes bands for zooms above 100%. With `flag` and `flagVariant` (a snap or `{ default, <state>: snap }`), the part is also swapped while that flag is on (a sidebar she collapsed). |
| `set` | Inline styles the script would have written: `{ sel, style: { flex: '0 0 25%' } }`. |
| `pin` | A fixed element kept over its placeholder: `{ el, anchor, sync }` (a script-pinned composer; `sync` keeps the placeholder as tall as the box when it grows). |
| `float` | A popup kept against its anchor: `{ el, anchor: matcher, place: 'bottom-start', gap, arrow, arrowHalf }`. |
| `stick` | A list that stays scrolled to its newest item unless she scrolls up: `{ el }`. |
| `gridfit` | A data grid that fits its columns to its container: `{ columns, ideal, min, extra }`. |
| `chips` | A chip list that shows N rows, then "+N": `{ list, item, rows, gap, plus: { from, marker, tag, less, labelMore, labelLess, noun } }`. `from` is a capture with the real "+N" (marked `data-d1-plusmark`, or found by its text); clicking it shows every chip and it says `less` ("Show less"), with aria-label `labelLess`; closed, its aria-label is `labelMore` with `{n}` ("+{n} more plugins"; or `noun`). It stays open through morphs until ⌥0 or a jump. `record side chips` writes this. |

### Clicks (`clickPages`)

`record side clicks` runs the click audit on a screen: it clicks each control that opens, closes, expands or toggles
something (the ones listed in `controls`, and with `pick` every visible button with `aria-expanded` or
`aria-haspopup`; never Send, Delete, Approve, menu items or links, nor labels matching `block`), records what
changed (in place, from an ancestor of the control; and new layers placed against it), and puts it back the page's
own way. The build stores each one in `data/snaps/hovers-<app>.json` (`clicks`); the replica plays it on any screen
where that control is, when the click isn't on the recorded path.

```js
{ page: 'chat-01-message', app: 'chat', base: 'chat-01-message', frame: 'f4',
  sticky: ['Projects'],                 // stays as she left it when the page morphs (panes, sections)
  restore: { 'Our process': 'toggle' }, // how it closes, where the audit misread it: toggle | escape | reopen | auto
  reopen: { 'Close panel': { sel: 'button[aria-label="Show panel"]' } },   // the control that appears in its place
  drop: ['…'], copies: { 'Collapse Our process': ['Our numbers', 'Our people'] },   // the same control elsewhere
  css: ['snap-id'], vendorCss: ['capture/vendor/menu.css'] }
```

The compiler makes a page sticky for each control that closes by `toggle` or `reopen` without a popup. Menus and
popups close with Escape, a click elsewhere, a menu item or a Close button; ⌥0 and beat jumps close everything.

**Styles that load late.** A menu's styles can arrive only when it first opens (and some apps remove them when it
closes). The click CSS comes from, in order: the page as it was at the end of the click audit; every stylesheet a
click brought in (the audit keeps them with that click); Griffel's atomic rules for the same class names in any other
capture; and `vendorCss`, files in the demo folder of plain rules, one per line, kept when every class they name is
used by the clicked parts (for a library's published rules, or rules measured from the real page's screenshot).
`lateItems: [{ placeholder: 'data-testid="…-loading"', role: 'menuitem', text: 'Give feedback' }]` swaps an item
caught while it was still loading for the loaded one from another capture.

### Step groups (`groups`)

Answers often fold their steps into a group ("21 items complete", "Approved 1 action") that opens on click, even
while the answer is still coming in. `record side groups` opens every closed group on a screen (the page's own
click), captures the screen with them open, and closes them again; the compiler writes one entry per app:

```js
{ app: 'chat',
  button: 'button[aria-expanded][aria-controls]',   // simple selectors (a tag, [attributes], .classes, commas)
  label: '.glabel', chevron: 'svg',                  // its label (else its text without aria-hidden parts)
  template: { closed: 'chat-01-message', open: 'grp-chat-01-message', label: '3 steps' },
  open: [{ open: 'grp-chat-01-message', closed: 'chat-01-message' }],   // real open captures, per screen
  streams: ['s001', 's009'],                         // runs whose frames still had a closed group's list
  dropLines: '<output [^>]*>[^<]*, Completed</output>',   // lines the product shows only while it runs
  grid: { closed: ['row-closed'], open: ['row-open'] } }  // groups whose list stays in the page
```

How a button changes when it opens (attributes, with the label as `{label}`; classes; children it drops, such as
icons), its chevron's classes and its region's classes come from the template pair. A *list* group's list is put in
when it opens (from the open capture for this screen, else the last frame of the run that ends on it where the
group was still filled) and its region slides open to the list's height; a *grid* group keeps its list in the page
and opens by swapping its region's classes. An open group stays open through the next frames and prompts (matched by
its region's id, else its label) until she closes it, or ⌥0 or a jump. A click the recorded path has on a group
button wins when nothing is playing. `record.groups` in demo.json sets `button`, `label` and `chevron` for the
recorder (the click audit leaves those buttons out).

### Drags (`drags`)

`record side drags` runs the drag audit: it holds each resize handle (a separator, a slider named for resizing,
anything with a resize cursor), moves it both ways, lets go, and puts it back. Only a handle a person could press: one
with something else on top at its middle (a grid's column separator under a modal drawer) is skipped, as "covered". From what the page wrote, the recorder
writes the rule:

```js
{ app: 'chat', frame: undefined, handle: 'div[role="separator"][aria-label="Resize workspace"]',
  mode: 'live',            // live: follows the pointer; release: applied when she lets go
  write: 'px',             // px (target's width) | flexPercent (the pane after the handle's flex share; its CSS
                           // min/max) | cssVar (name on target, unit px or vw) | teamsSlot (Teams' layout)
  target: 'aside[aria-label="Workspace"]', name, unit,
  dir: -1,                 // +1: dragging right makes it bigger; -1: dragging left does
  min: 250, max: 480, cursor: 'col-resize' }
```

Sizes stay through morphs and go back on ⌥0 and beat jumps.

### Maps (`panZoom`)

A map the app pans and zooms by script (React Flow's viewport, a circle pack's layer) is still in a capture. A
`panZoom` entry, written in `flow.overrides.mjs` from the app's own source, gives it back: the wheel zooms around the
pointer, a drag pans (the click that ends a pan clicks nothing), and the parts that change with the zoom follow the
app's rules. Nothing changes until she wheels, drags or presses a zoom button (or the screen has its own `views`
entry); a morph puts the capture's view back.

```js
{ app: 'waypoint', frame, states,      // states: only these screens (default: wherever pane is)
  pane: '[aria-label="Zoomable agent map"]',               // takes the wheel and the drag
  sel: '[aria-label="Zoomable agent map"] > div.origin-top-left',  // its transform: translate(x, y) scale(k)
  fit: 0.96,                 // fitted scale = fit × min(pane / sel size); min, max and `at` are × it (else absolute)
  min: 0.5, max: 3, wheel: { perPx: 0.0018, maxStep: 0.12 }, drag: 4,
  dots: 18,                  // the pane's first background layer is a dot grid that moves with the map
  release: 1.08,             // held rules let go below this
  counter: { pow: 0.5, min: 0.9, max: 1.2 },               // {counter} = clamp(rel^pow, min, max) / k
  buttons: { in: '<selector>', out: '<selector>', step: 1.25 },  // zoom buttons off the recorded path
  reset: { sel: 'button', text: 'All agents' },  // puts the view back as the screen came, after a wheel or a drag
  empty: { as: { sel: 'button[aria-label="Zoom out"]' } },  // a click on empty map space: what `as` does on this
                             // screen (its recorded step), else the view put back
  views: { 'waypoint-05-zoom-into-caldova-iq': { zoom: 1, dx: 0, dy: -40 } },  // this screen comes zoomed and moved
                             // so, with every rule applied (labels held there show on arrival)
  rules: [ { sel, at: 0.8 | [from, to], step: 0.5, hold: '<selector>', inert: true,
             style: { opacity: '{0..1}', transform: 'scale({counter}) translate(-50%, {-14|-21}px)' },
             swap: ['h-5 w-5', 'h-[34px] w-[34px]'],
             label: { attr: 'aria-label', match: '^(.*?) \\(', class: '…' } } ] }
```

A rule's `t` is 1 at or above `at` (a number) or the smoothstep over `[from, to]`; `step` makes it 0 or 1 at that
value; no `at` is 1. `hold`: 1 while that selector matched when she started (a bubble she'd clicked into), until she
zooms out below `release`. In styles, `{a..b}` is a to b by t, `{a|b}` is a below t 0.5 and b from it, `{k}` the
scale, `{rel}` the zoom × the fitted view; an empty value takes the style off. `swap` puts the first classes below t
0.5 and the second from it; `inert` sets `inert` below it; `label` adds a span with the attribute's text (the regex's
first group) from it. The `pan-zoom` check wheels each map to its max and min and drags it.

### Shared controls (`shareControls`)

On by default (`flow.shareControls`, set before the hand edits run; `false` in demo.json `engine.shareControls` or in
the hand edits turns it off). The recording walks each control once, on one screen; the real app's controls work on
every screen that shows them. After the hand edits, the compiler (`compile/controls.mjs`):

- **pairs equivalent controls** on each screen: a recorded Enter in a field gets the form's Send button (`click`,
  with `typedFrom` the field) where the screen's capture has a Send button, a recorded Send click gets Enter in its
  field; a recorded `esc` gets the overlay's
  own Close (X) button (`aria-label` Close, Dismiss, Close dialog or Close + the overlay's own name or its first
  words, such as Close details in the Details dialog or Close run detail in "Run detail for INV-…", inside a dialog, menu or popover: `overlayClose` in its matcher); a recorded Close
  click gets `escClose: { click, to }`, which Escape presses only while that button is the open overlay's own Close
  ("Close issue" on an issue's page never is). Each added transition has
  `paired: 'enter' | 'click' | 'esc' | 'toggle'`. An in-place toggle (Toggle, Collapse, Expand) recorded one way
  works back: on the screen it made, the same control goes back to the screen it was clicked on (`paired: 'toggle'`).
- **shares each recorded click and typing** with the app's other screens: `apps[].shared`, transitions with
  `from` (the screen it was recorded on), `when` (the screens it's shared with) and `alt` (the same control's other
  matchers). The same control is the same matcher, or the same role and name (a link "Agents" by its label or its
  text). A screen's own transition for the control wins (it isn't in `when`), and so does a recorded click on that
  screen (`clickPages`). Not shared: in-place controls (Toggle, Collapse, Expand, Show, Hide, Close, More, Copy …),
  scoped and flag transitions, and sending (Enter, Send): typing on another screen goes to a typed screen, which
  sends. Typing is shared only forward in the story (a follow-up typed on an answer doesn't jump back to the first
  prompt's typed screen); clicks go where they were recorded to. A control recorded to different places takes the
  nearest recording before the screen (else the first after it), and only forward in the story.

- **groups in-place toggles recorded as a pair of screens** (Toggle sidebar, Collapse, Expand): `apps[].toggles`
  `[{ click, alt, pairs: [[before, after]] }]`. On a screen with the same control and no transition of its own for
  it, the player makes the other half from a pair: every attribute the recorded toggle changed (classes, styles) on
  elements at the same place with the same tag, changed the same way where this screen has the pair's starting
  value (`player/app/nav.js` `togglePatch`; the pair most of whose changes fit, either way). The same control undoes
  it; it stays as she left it while the app moves between screens, until ⌥0 or a beat. `d1.clickAt` says `toggle`;
  `d1.toggles(app)` lists the pairs and `d1.toggleWith(app, a, b, dir)` applies one (the check that compares a
  made-up half with a real capture: Copilot's collapsed sidebar from section 3's pair on section 2's New page, 0.23%
  of pixels off the real one).

The player fires a shared transition only where its control is on screen and not outside an open overlay, and a
shared click only in the region it was recorded in: the nearest landmark or labelled region (`nav`, `aside`, `main`,
a labelled `section` or `region`, a `tablist`, `toolbar`, `dialog` …, `player/app/nav.js`), read from the capture it
was recorded on (navigation is one region: the sidebar's Issues and a breadcrumb's Issues are the same). A recorded exit (Escape, Close) back to the screen an overlay was opened from shortens the trail
there, so Back doesn't reopen it. It adds
the **default exits** at run time, from the page as it is: on a screen with an open dialog, drawer or menu that has
no `esc`, Escape, its Close (X) and a click outside it (its dimmed backdrop too) go back to the screen it was opened from (the last screen
before it without one; after a jump, the nearest recorded screen before it without one); a click outside a dialog on
a control with a transition of its own (the left nav under a drawer's backdrop) does that instead. **Back** controls
(`aria-label` Back or Go back, with nothing recorded) and the browser's Back go to the app's screen before (after a
jump, the screen the recording reached this one from: a detail page's list). A control whose recorded click lands on
the screen already showing (the open chat's row, the selected span) does nothing and isn't a miss
(`d1.clickAt` says `current`). A Send button whose field is empty is `aria-disabled`, as the app draws it. A click
on a control with none of these does nothing, on screen or in the console; it's listed in `d1.dead` (`d1.misses`) for
the checks.

### Overrides-only fields

| Field | What |
|---|---|
| `edits` | `{ remove: 'sentence' }` takes text out of every page and frame (fails the build if any is left); `{ replace: [a, b], in: [snaps] }`; `{ dropTooltip: 'label', in: [snaps] }`. `{ dropRow: 'name' }` (build only) removes every table row, list item, option or menu item that holds that name on its own; put it before a `replace` that renames another item to that name, so the older, real item's rows go and the renamed one's stay (the `renames` check fails when a renamed name is on two items of one list); a count the list shows is a `replace` with `in`. In `in`, `stream:<name>` is every frame of that stream. `whole: true` replaces whole values only (`$0`, never inside `$0.50`). `story: '<key>'` is a story rule (Scenecast's claims): the build fails if `a` is left in those captures. The editor's `flow.editor.json` edits keep `in`, `whole` and `story`. |
| `compose` | A part from one capture put into others: `{ from, marker, tag, anchor, text: [[a, b]] }` (a card that only appears in a throwaway run). |
| `chipCards` | Hover cards built for chips the hover audit couldn't reach (Copilot's Workspace chips). |
| `variants` | Extra captures used only as sources. |
| `edits` `replace` | `{ replace: [a, b] }` with no `in`: a text replaced in every page and frame (fails the build if any is left). |

### Focus points (`focus.mjs`)

The demo's `focus.mjs` (the scaffold makes one) is compiled into `flow.focus`, and its `options` export into
`flow.focusOptions` (`{ zoom: 2, pen: 5, color: 'rgb(255, 56, 60)' }` by default, Jessica's ZoomIt settings). Its
default export is the list, or a function of the flow that returns it. With any points, `flow.modules` starts with
`/app/focus-module.js`. Edits show on reload, like overrides. A point:

```js
{ id: 'the-cost', beat: 9, app: 'copilot', states: ['cop-payoff'],
  find: '$35,073 chargeback',                       // text on screen, or:
  union: ['Workflow', { sel: 'aside ul[role=list]' }, { text: 'Northwind IQ', up: 'button' }],   // the box around all
  mark: 'arrow', dir: 'sw', len: 150,               // default a rectangle; an arrow's head on it, its tail to dir
  open: ['21 items complete'], grow: [26, 0, 0, 0], maxZoom: 1.5, line: '7.5' }
```

`beat` is the ⌥ key that lands just before it: after that key, ⌥F starts at the beat's first point that's on the
screen, and skips points that aren't. `{ text, up }` is the element around a text (`up`: a selector for `closest()`,
or a number of parents). `open` opens step groups first. `via: { from: [states], to: state }` is a point one step on from where the
presenter is (a tab, a panel): on a `from` screen, ⌥F counts it as next, moves the app to `to` the way that click
would, and frames it. At a beat's last point ⌥F stays put. The view zooms to fit the target and its mark with a 9%
margin, never past `zoom`; a target against the screen's edge gets the most zoom that keeps the mark on screen.

### `focus.json` and `flow.editor.json`

`scenecast script` and the editor write these; by hand is fine too. `focus.json` is `{ version: 1, script, points }`:
points as above, each with `source` (`script`, `dot` for the editor's, `edited` for a script point moved in the
editor) and `label` (what it points at, for people); `scenecast script` replaces only its own (`script`) points.
They're merged with `focus.mjs`'s into `flow.focus` in order: by beat, then where the screen comes in the
run-through, keeping the order within a screen (`packages/player/app/focus-order.js`).

```js
// flow.editor.json
{ "version": 1,
  "edits": [{ "replace": ["Friday", "Monday"] }],                       // added to flow.edits (served live, built in)
  "beats": { "2": { "active": "chat", "states": { "chat": "chat-02" } } } }  // where ⌥2 starts (a new beat may follow the last)
```

A beat with a `label` (the finish writes the plan's beats so) is named by it, and named beats are the show's: the
recording's beats after the last of them go, so ⌥n never jumps to a screen that isn't one of its beats.

### Serve-time tweaks and `data/build.json`

`replica serve` re-reads `flow.overrides.mjs` (and the demo's other `.mjs`/`.json`) on every reload and recompiles
`flow.json` when it changed. Text `edits` that aren't in `data/` yet are applied as pages, stream frames and hover
data are served, so a wording or date change shows without a build. `replica build` bakes them in;
`replica serve --release` serves `data/` exactly as built.

`data/build.json` is the build's manifest: `{ kit, at, key, inputs, ms, changed, files }`. `key` hashes every input
(the kit's capture code, the raw captures' listing, vendor CSS, the flow and the edits): a build with the same key
is skipped (`--force` builds anyway). `changed` lists the files the last build rewrote. `replica status` compares
the overrides with it and says whether anything needs a build (a removed built-in edit, a composed part, new
captures) or is only served live.

## The replica in the page

`window.d1` is there for the checks only (nothing on screen): `state`, `errors`, `jump(n)`, `activate(app)`,
`go(app, state)` (a fresh load: panes and sizes reset), `morph(app, state)` (like a transition: they stay),
`locate(matcher, app)`, `reveal(matcher, app)`, `focused(matcher, app)`, `idle()`, `doc(app)`, `fill()`, `next()`,
`hovers(app)`, `hoverAt(x, y, app)`, `clicks(app)`, `clickAt(x, y, app)`, `openAt(name, app)`, `clickFit(name, app)`,
`groups(app)`, `groupButtons(app)`, `flags(app)`, `dead` (controls clicked with nothing to do), `trail(app)` (the
screens Back goes through),
`sizes(app)`. `?speed=N` in the URL runs the replica's clock N× faster (hover delays, stream pace, timers), for
the checks; `?pace=N` sets the stream pace for a person.

## Presenter keys

All keys use ⌥ and show nothing: **⌥0** reset, **⌥1–⌥9** beats, **⌥ + an app's key** switch app, **⌥← ⌥→**
previous / next app, **⌥P** type the scripted text into the field she's in (in a live app: the next prompt), **⌥N**
the screen's next step, **⌥F**
the next focus point (**⌥⇧F** the one before; while zoomed, **Esc** zooms out and **↑ ↓** or the wheel step the zoom).
**⌥⇧E** turns the editor on and off where the replica is served for authoring (docs/cli.md).

## Changes

- **1** (frontier-7382-map): added, optional: `panZoom` `reset`, `empty` and `views`. A click on a dialog's own
  see-through box around its panel, or on a hidden backdrop layer inside it, is a click outside it.
- **1** (frontier-7382-nav): added, optional: `shareControls`, `apps[].shared` (`from`, `when`, `alt`),
  transitions' `paired`, states' `escClose`. `d1.clickAt` reports `how` (`transition`, `shared`, `through`, `click`, `exit`, `back`, `current`, `zoom`) and
  `to`, and `disabled` (the control is); `d1.dead`, `d1.trail`.
- **1** (after scenecast 0.5.7): added, optional: `panZoom` (maps that pan and zoom: Caldova's agent map).
- **1**: added, optional: focus points' `via` (from replica-kit's LTG1189/LTG1194 replicas); `source: "plan"` points
  in `focus.json`, from Make it from my script.
- **1** (scenecast 0.5, stage E): added, all optional: `{ use }` in `apps[].layout` and `drags`, `packs` in
  flow.json, `pack:<id>/<file>` in `clickPages[].vendorCss`; demo.json `packs` (`false`, or `{ off, offRules }`) and
  `apps[].pack` (a pack id, or `false`).
- **1** (scenecast 0.2, Phase 4): added, all optional: `focus.json` (with `source`, `label`) and
  `flow.editor.json` in the demo folder; focus points `line` may be a script line id (`"2.1"`).
- **1** (kit 1.4.0): added, all optional: `focus`, `focusOptions`, `modules` (from `focus.mjs` and demo.json
  `engine`); demo.json `engine`, `build`, `checks` (from the Demo 1 replica, Nov 16).
- **1** (kit 1.3.0): no format change. Added `record.auto` in demo.json, `data/build.json`, serve-time edits and
  `?speed=`. `recording.json` side paths now come from the automatic pass, so a screen can have zoom, hover and
  click pages of its own without anything run by hand.
- **1** (kit 1.2.0): added, all optional: `groups`, `chips` `plus.tag` / `less` / `labelMore` / `labelLess` /
  `noun`, `edits` `replace` everywhere (from the Demo 1 replica, Nov 15 evening).
- **1** (kit 1.1.0): added, all optional: `clickPages`, `drags`, `lateItems`, `t.flag` with `responsive` `flag` /
  `flagVariant`, `pin.sync`, `hoverPages` `only` / `cssFrom` / `delayMs` (from the Demo 1 replica, Nov 15).
- **1** (kit 1.0.0): first version, from the Demo 1 replica's format, plus `version`, `kit`, `apps[].key`,
  `states[].esc`, `typedFrom`, `nth`, `timing: 'real'`, per-state band variants, `path`, `lists`, `zoomRefs`, `notes`.
