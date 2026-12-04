# Checkpoint capture (experiment)

An isolated experiment, not production: Architecture B from the capture architecture review. It records what the presenter actually does in one live window and writes a replica as it goes. There are no sweeps, no background windows and no build step.

- **Each settled click or key** gives one complete checkpoint: the existing serializer, with recording-scoped node ids. Stylesheets and files are shared by content hash.
- **The trigger is the node she hit,** by its id in the page she hit it on, never a selector.
- **The player** shows checkpoints in two frames, swapping when the next one is ready.
  - ⌥N follows the recorded path; ⌥0 goes back to the start.
  - Overlays a script placed (menus, dropdowns) keep their offset from their control at any size.
- **Streamed answers** (`--rrweb`) replay rrweb's recorded changes with their timing, then land on the checkpoint.

## Run it

```bash
# record (a copy of the demo's capture profile; read-only guard on); --manual instead of --steps to click yourself
node experiments/checkpoints/record.mjs --demo <demo dir> --out <replica dir> --steps <steps.json>
# serve and check it the way QA does: real mouse, ⌥N only, her size, stage sizes, nothing leaving 127.0.0.1
node experiments/checkpoints/serve.mjs <replica dir> 47860
node experiments/checkpoints/walk.mjs --kind b --dir <replica dir> --port 47860 --steps <steps.json> --out <dir>
```

The production version is `"recorder": "checkpoints"` ([docs/recorder.md](../../docs/recorder.md#checkpoint-recording-opt-in)). To play a replica recorded here in the production build and player, and walk it with the production gate:

```bash
node experiments/checkpoints/to-raw.mjs <replica dir> <the demo it was recorded from> <new demo dir>
scenecast build --demo <new demo dir> && node packages/checks/readiness.mjs --demo <new demo dir>
```

- **Other tools:**
  - `edit.mjs` applies story edits with the build's own rules;
  - `rr-replay.mjs` checks an rrweb recording offline;
  - `shots.mjs` and `diffshot.mjs` take pictures.
- **Private files:** the raw rrweb recording and the address map go to `<replica dir>.private`, never into the replica.
- **Credentials:** every replica file goes through the build's credential rule and leak check before the recorder exits.
