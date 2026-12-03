# Fidelity checklist

The real-vs-replica fidelity loop (find and fix differences, state by state) is `scenecast fidelity` (docs/cli.md);
run it before the checklist.

Every replica gets the same checks before it goes on a stage. `scenecast check` runs the automatic ones (it starts
the replica server if it isn't running) and writes `.out/fidelity.md` and `.out/fidelity.json`. Each item passes
(✅), fails (❌), warns (⚠️, look at it), is skipped (➖, nothing to check) or is for a person (👤).
`--only id,id` or `--skip id,id` picks items.

**Fast and in parallel.** The replica runs on a fast clock (`?speed=10`: hover delays, stream pace and timers are
10× shorter) and the items run side by side in up to `--jobs` browsers (default: CPUs − 2, at most 6). On the kit's
fixture the full checklist takes about 25 s (168 s before 1.3.0). Each item's time is in `fidelity.json`.

**Full or quick.** The full checklist is for a release (`replica release` runs it). While changing a demo, use
`replica quick` (`fidelity --quick`): it fingerprints what each screen serves (its capture, the streams that end on
it, its app's layout and hovers, the beats) against the last passing run (`.out/check-base.json`) and checks only
the screens that changed: transitions, composer and render on those, lists, clicks, groups and chips that live
there, hovers for an app whose hovers changed, keys if the beats did. It skips two-run, zoom, drags, pan-zoom, reset and the
contact sheet. Focus points run for screens that changed, or all of them if the focus points or the beats changed.
The presenter guide (`notes`) runs when its notes, script, pictures, the beats or the focus points changed; `quick`
makes the notes again from the script first. A wording tweak on one screen: about 10–30 s on the fixture (the
selftest fails over 3 minutes). Nothing changed: about 2 s. `--states a,b` checks the named screens the same way.

In scenecast, `scenecast quick` is this, and the desktop app runs it on its own after a build, a script or an edit;
the full checklist (`scenecast check`, `release`, and the app's Export) runs once, before a release. Without `--url`,
the checks serve the replica on a free port of their own, so the editor or the stage can open while they run.

| Id | Check | Fails when | Usual fix |
|---|---|---|---|
| `secrets` | Secret scan of the demo folder | Any JWT, bearer token, GitHub/AWS/Google/Slack/OpenAI-style key, Azure account key, private key, signed URL parameter with a value, password in a URL, or a `<script>` in a capture. | `replica build` scrubs most; find where the rest came from (a capture script, an override) and remove it. Never commit around it. |
| `redact` | Redacted for good | A text marked in `redact.json` (or one from a marked element or region) in any form anywhere in `data/` or `manifest.json`, or a redaction marker such as `[REDACTED]`. Lists `file:offset` and the mark by first letter, length and hash. | `scenecast build` (it swaps every form and fails if one is left); if it's in an image or font, mark a region over it. |
| `presenter` | Who's presenting: every built page, stream frame and hover or click part, run through the replica's swap with a test name (presenter.json `now`, else Avery Quinn) | The recorded presenter's name, "Last, First", email, initials as an avatar or photo file is still there (it lists the file and the words around it). Names in presenter.json `keep` are left out. A bare first or last name a kept name shares, and names inside pictures, videos or fallback scenes, are warnings: they can't be swapped. In `quick` only when someone else presents now. | A form the build didn't find: add it to presenter.json `recorded` (`aliases`, `emails`) with `"set": true`. A story character: add it to `keep` (`scenecast presenter --keep "Jessica Park"`). |
| `overlap` | No text over text, on every screen, at the recorded size and in narrower stage windows (62.5% and half), scrolled through its main list | Text drawn over other text: a row placed where the recording measured it, under one whose text got longer or wraps more. | The player restacks a list's rows; a failure is a list it doesn't know, or a text rule that made a row much longer. |
| `renames` | A name a rename produced (`flow.edits` `replace`) is on one item of any list or table on each screen | Two rows with the same name: the rename gave the live item the name of an older, real one (an agent, a file). | Drop the older one's rows with `{ dropRow: 'name' }` before the rename, and fix the list's count with a `replace`. |
| `stale` | No screen shows the product not done or failed: an error banner ("Network Error", "couldn't be loaded", "Something went wrong"), a spinner or progress bar still turning; an empty state ("No results") is a warning | A screen captured before it loaded, or in a window whose reads were held (quick record's background windows now make the reads the guard allows, and won't save a stale screen). | Record that screen again; one the demo means goes in `checks.known`. |
| `click-shift` | On each click of the path, the control clicked stays where it is from the press until the next screen | A link or button that jumps on the click: a scroll, focus or active style the capture had and the presenter's click doesn't make (a cell scrolled by the recorder's automated click). | The build drops captured cell scrolls; a move the real product makes too goes in `checks.known`. |
| `render` | Every screen of the path renders (`.out/render/<state>.png`) | A screen throws, or doesn't render. | Look at the picture; usually a missing capture or a broken override. |
| `cold-start` | Three fresh clones (the files git keeps, or would keep), each with its own server and a browser that has never seen the replica | A first run's DOM differs from the warm two-run's, pixels differ by 0.01% or more, or there's an error, console message or failed request (a file that isn't in the repository). Not in `--quick`. | A missing file: commit it (check `.gitignore`). A difference only on a first start: something depends on timing (fonts still loading, styles added at a hover): an engine bug, report it with the demo. `--cold N` sets the number of clones. |
| `two-run` | The recorded path, twice, in parallel, in headless Chrome at the demo's viewport | A screen's DOM differs between runs, pixels differ by 0.01% or more, a step lands on a different state than recorded, a step's element isn't there, or there's an error, console message or off-site request. | A timer or date in a capture (edit it out), a hover left open (the path parks the pointer), a missing asset (recapture). |
| `light` | Theme | A replica screen doesn't read in the theme it was recorded in, or (with demo.json `"theme"`) a screen was captured in the other one. | Set each app's theme to the demo's (Light or Dark, not System) and record again. |
| `transitions` | Every recorded control, from its own screen | A click, Enter, typing or Escape lands on another state, or its element isn't on screen. On the recorded path: panes closing and reopening, the send arrow. | A matcher that finds a different element (`nth`, `in`), or a state recorded twice (merge in overrides). |
| `composer` | Cursor, ⌥P, send | The cursor isn't in the field the real app focuses (`focus`), ⌥P doesn't reach the typed state or leaves anything but the script's words in the box (at the recorded size and in narrower windows, which play other captures), or the send arrow sends an empty box. | Add `focus` for screens that put the cursor in a field; check `fill` values. |
| `keys` | Presenter keys | ⌥0–⌥9 don't land on their beats, or an app key doesn't switch. | Fix `beats` in overrides. |
| `walk` | Presenter walk ([walk.mjs](../../packages/checks/walk.mjs)): the replica used as a presenter uses it, with the real mouse and keyboard only, in headless Chrome at the demo's viewport. **Walk**: from a cold start, the path (`flow.path`) step by step: the app's ⌥ key, a click at the step's control, the script typed, Enter. **Reach**: every visible control on the path's screens and the ones its recorded clicks reach (`--all`: every screen), clicked from a fresh arrival; at most `--cap` (30) per screen, `--no-cap` for all. **Exits**: every screen she opened (a menu, dialog or drawer, an `esc`, a detail page with a breadcrumb), from a fresh arrival: Escape, a click outside, each close and back, the breadcrumb. **Composer**: each field the path types in and sends from, reached by its app key from a cold start, its New control, and coming back from another app; the script typed, then Send, then Enter. Writes `walk/report.md` (dead clicks grouped by control, the ones she'll hit first on top) and `walk/report.json`. | A step doesn't land on its checkpoint or errors; a click does nothing (the player draws nothing for a click it has no recording of, so a silent click is dead: it fails on the path's screens and the ones its clicks reach, and is listed elsewhere); a close or back does nothing, or nothing gets her out of what she opened (a trap); typing the script doesn't leave exactly it in the box, or Send or Enter doesn't reach the screen the path's send did. In `--quick`: controls and exits on the changed screens only. | A dead click she'll hit (a row, the nav, New, Send, one that works on another screen): record it (`record side clicks`) or a transition in `flow.overrides.mjs`. A trap: an `esc` for the screen or a click on its close. A composer that's dead from one way in: the same `type` and send transitions on that screen. Disabled, covered and window title-bar controls are skipped. |
| `focus` | Focus points (`focus.mjs`, `focus.json`; script points follow wording and date edits), each reached with ⌥F on its first screen, twice; reverse focus is also checked | A point isn't found, its zoom passes the zoom factor, its mark isn't on screen with an 8% margin (or, where the page puts it against the screen's edge, at least on screen), Esc leaves it zoomed, a second run lands differently, or the mark is over something else: its target covered (the message box over a list's end) or clipped by its list, at any size, from the screen as loaded or with the target just past its list's end. Then: a beat key and ⌥F don't start at that beat's first point on screen, ↑/↓ don't step the zoom, or ⌥0 leaves it zoomed. Skipped with no points. | A text that isn't on that screen (check `states`, or the wording after an edit); a target too big for the screen (point at part of it, or `union` of two smaller parts); `beat` (the key that lands just before it). |
| `lists` | Virtualized lists in full | Fewer rows than captured, or the last row doesn't scroll into view. | `replica record side list` on that screen; pass `sel`/`row`/`index` if it picked the wrong list. If something resized the window after the list was placed (a headless run), the rows are lost: recapture. |
| `zoom` | Every screen at each zoom in `demo.json` (50–200%) | Errors, or a screen's field off screen. Warns when the page scrolls sideways or differs from the real page at that zoom by more than 3%. Writes `zoom-sheet.png`. | `replica record side zoom` on screens whose layout changes by script; `layout` rules for what the app re-places (pin, set, gridfit). |
| `clicks` | Panes, sections and menus (from `record side clicks`), resting on each control first (its hover showing) | A control doesn't open in the replica on its screen, doesn't close the real page's way (Escape, again, a click elsewhere, a control in its place, by itself), leaves the page different after closing, or (a sticky pane) doesn't stay through a morph. A control that's the path's own next step on its screen goes there and isn't counted. One with a rule of its own (a flag, a scoped part) fails if the click changes nothing. Warns if no clicks were captured. Writes `clicks/click-sheet-NN.png`. | An unstyled popup: its styles loaded late (see vendorCss in the flow format). A control that does nothing: its shape differs on that screen (`clickFit` in the console). Wrong close: `restore` in `clickPages`. A control not on its screen was recorded on another take of it: `scenecast record side clicks` on that screen. |
| `drags` | Resizing panes (from `record side drags`) | A handle changes nothing, follows the pointer when the real one waits for release (or the other way), stops at other limits than the real page, or loses its size after a morph. | Recapture the drag audit; edit the rule in `flow.overrides.mjs` (`drags`). |
| `pan-zoom` | Maps that pan and zoom (`flow.panZoom`) | The wheel doesn't zoom a map, drifts from under the pointer, scrolls the page or stops at other limits than the entry's `min` and `max`; a rule finds nothing, isn't shown at max or is at min (its labels too); a drag doesn't pan by the pointer's move or clicks through; or a morph doesn't put the captured view back. Skipped with no maps. | Check `pane`, `sel` and each rule's `sel` against the capture (the app's source for the numbers). |
| `groups` | Step groups (from `record side groups`) | A collapsed group on a screen of the path doesn't open with its list, or the page differs after closing it; or a group opened while an answer is still coming in isn't open (with its list) when the answer ends. | No list: capture the group open (`record side groups` on that screen), or check `groups.button` / `label` in demo.json. A group that closes mid-answer: its button has no `aria-controls` (it's matched by label, which changes as it counts). |
| `chips` | "+N" chips (from `record side chips`) | At a width where "+N" shows, it doesn't show every chip and become "Show less" (or the real label), doesn't stay so through a morph, or "Show less" doesn't put the page back. | A pane pinned at a fixed width doesn't narrow with the window: recapture the chips (and zoom) on a screen before any drag; check `rows` and `gap` in the rule. |
| `reset` | ⌥0 and a beat jump | After opening panes, menus, a step group and "+N", and resizing, ⌥0 or ⌥1 leaves any of them changed, or ⌥0's page differs from a fresh start. | An engine bug: report it with the demo. |
| `notes` | The presenter guide (⌥G; [presenter.md](../presenter.md)): script ↔ guide ↔ replica, in headless Chrome | `presenter/notes.json` isn't current with the script; the guide doesn't show a beat's words, clicks, focus points or watch-outs; a picture is missing or isn't its beat's screen; a focus point is on no script beat; the guide doesn't open with ⌥G, follow the stage through every beat key, browse without moving it, move it with "Go to this beat on stage", step over a beat with no screen of its own; or the timer doesn't start, run and reset. Skipped with no guide. | `scenecast notes` (the check runs it first anyway), `scenecast guide-shots`; demo.json `presenter.beats` for a beat that isn't on its key. |
| `hovers` | Hover states | Fewer than 90% of the captured hovers show. Warns if any don't. Warns too if no hovers were captured. | The automatic pass covers every screen; a screen it capped (`record stop` says) gets `replica record side hovers`. |
| `contact-sheet` | Real vs replica, every screen of the path | It can't be made. Warns over 5% of pixels different. | Look at the pair: a missing font, a stale capture, a state that didn't settle before capture. |
| `manual-theme` 👤 | Theme set to Light, not System, in every app, before recording | | |
| `manual-look` 👤 | The contact sheet and zoom sheet looked over: nothing missing, cut off or out of place | | |
| `manual-pace` 👤 | The pace feels right on stage (`flow.pace`, try `?pace=`) | | |
| `manual-differences` 👤 | The demo's README lists every difference from the live product, every edit and composed part | | |
| `manual-rehearse` 👤 | Rehearsed on the venue display, full screen (⌃⌘F), with the presenter keys | | |

The checklist in one line each, for a run sheet:

- [ ] zoom variants, 50–200%
- [ ] hover states
- [ ] panes closing, sections collapsing, menus opening (clicks)
- [ ] panes resizing (drags)
- [ ] maps panning and zooming (pan-zoom)
- [ ] step groups, also mid-answer
- [ ] "+N" chips and "Show less"
- [ ] clicks right after resting on a control
- [ ] ⌥0 and jumps put every pane back
- [ ] virtualized lists captured in full
- [ ] composer and send behaviour
- [ ] presenter walk: the path with the real mouse and keys, no dead clicks or traps, the composer from every way in
- [ ] theme (each screen as recorded)
- [ ] secret scan (fail on any token)
- [ ] two-run identical DOM
- [ ] cold start: three fresh clones, each identical on its first run
- [ ] focus points (⌥F) land on screen, the same every time
- [ ] presenter guide (⌥G): follows the stage, browses, goes to a beat, times
- [ ] real-vs-replica contact sheets
- [ ] README: path, keys, differences
- [ ] rehearsed on the venue display
