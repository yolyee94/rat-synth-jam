# Rat Synth Jam

A playable 3D web toy: a lab-coat rat with orange headphones runs between twenty synths, drums, a guitar and a vocal mic, and jams. Built in Blender, then ported to three.js with a halftone ink shader, A* pathing over the studio floor and WebAudio synths.

## Controls

| Keys | What they do |
|---|---|
| Z X C V B N M , | low notes |
| A S D F G H J K | high notes |
| 1 to 0, -, = | run to an instrument (the strip on screen has all 20) |
| ← → | previous / next instrument |
| Q / E | turn the tone knob |
| Space | hop |
| P | drum beat |
| Tab | auto jam |
| L | day / night light show |
| O | look around freely |
| Esc | hide the controls |

## Run locally

Browsers will not load the 3D model from a double-clicked file. Serve the folder instead:

```
python -m http.server
```

then open http://localhost:8000.

## Files

- `index.html` page and UI
- `main.js` scene, shader, rat animation, camera, game logic
- `audio.js` the synths
- `scene.json` colours, instrument spots, floor map, lights
- `meadow.json` the procedural meadow: grass and flower shapes plus where each copy sits (drawn with GPU instancing)
- `scene.glb` the studio (exported from Blender, Z-up)
