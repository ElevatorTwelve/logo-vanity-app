![Vertice-3D](docs/vertice-3d-header.png)

# Vertice-3D

Vertice-3D is a local app that turns a logo (SVG, EPS or PNG) into an extruded 3D title sequence. You pick a cinematic preset, adjust camera, lights, environment, materials and animation, and export alpha video. The app runs as an Express server on 127.0.0.1 with a Three.js front end. Every pixel is rendered by the Three.js WebGL engine in the browser; no AI-generated imagery or assets are used anywhere.

## Features

- Logo import from SVG, EPS or PNG. Stroked artwork is outlined to filled parts.
- 25 built-in presets. Each sets camera, lights, environment, materials, animation and post settings. Save your own look as a user preset.
- Scene objects: groups and primitives (cube, sphere, cylinder, cone, torus) that you move, rotate and scale with a gizmo and keyframe. Rename groups and shapes.
- Geometry: 8 bevel profiles, or draw your own bevel curve and save it as a preset, with bulge, inward or outward mode, miter or round join, and a separate back cap. Geometry can be set for the whole logo, or per group or per object.
- Materials per part, per group, or for the whole logo.
- Emission: emissive materials with glow, flicker and pulse. An option lets emissive surfaces light the scene.
- Lights: area, spot, point, directional, sky (hemisphere) and ambient (flat fill). Sky, ambient and environment light act on every material, metals included. Spot lights can project a gobo. Lights can show a visible volumetric beam, with haze and dust. 7 light rigs and a light sweep.
- Environment: procedural or HDR, an optional backdrop image, and environment diffuse light.
- Camera: keyframed position, target, field of view and roll. The target can be keyed on its own, or set to follow a scene object.
- Animation: 17 intro styles and `none` (the default), an optional exit animation, and a curve editor for eases.
- Keyframes on most numeric controls (see Keyframes).
- Camera exchange: export the shot camera as glTF (`.glb`, `.gltf`) and import a camera from Blender or the Fireworks app, still or animated.
- Export to ProRes 4444, 16-bit PNG sequence or WebM, all with alpha.

## Walkthrough videos

Click a picture to watch. Each video runs about a minute.

| [![Tour of Vertice-3D](docs/video-1-tour.png)](https://github.com/user-attachments/assets/1367faaf-c5aa-4e30-9649-c5cda1347903) | [![EPS to render](docs/video-2-eps-workflow.png)](https://github.com/user-attachments/assets/e83bb5ab-b375-4c71-890c-11fd991d46d4) | [![Animate and export the camera](docs/video-3-camera.png)](https://github.com/user-attachments/assets/837dbf06-3e57-4fbc-8541-99b5b8c82bb0) |
| --- | --- | --- |
| **1. Tour.** Every tab and where to find things. | **2. EPS to render.** Import, custom bevel, materials, preset, export. | **3. Camera.** Keyframes, volumetric light, camera out to Fireworks. |

## Requirements

- Node.js 20.9 or newer (required by `sharp`).
- Google Chrome, or another browser with WebGL2.
- ffmpeg on `PATH` or at `/opt/homebrew/bin/ffmpeg`, for video export. `FFMPEG_PATH` overrides the location.
- For EPS input only: `brew install ghostscript poppler`.
- Google Chrome at `/Applications/Google Chrome.app` for the browser-based tests.

## Run

```sh
npm install
npm start
```

Open http://127.0.0.1:4173 in the browser. The port can be changed with the `PORT` environment variable.

### Just recipes

If [just](https://github.com/casey/just) is installed, `just` lists these recipes. `PORT` is honoured.

| Recipe | What it does |
| --- | --- |
| `just install` | `npm install` |
| `just start` | Starts the server in the background. PID in `.run/server.pid`, log in `.run/server.log`. Says so and does nothing if it already runs. |
| `just open` | Opens http://127.0.0.1:4173 in the default browser. |
| `just stop` | Stops the server started by `just start`. Safe when nothing runs. |
| `just test` | Runs the test suites in order, then `tests/r3-*.test.mjs`. |
| `just loops` | Renders the preset rollover loops (`npm run loops`). |
| `just list` | Lists the recipes (also the default). |

`npm run vendor` rebuilds the bundled geometry libraries in `public/src/vendor/` (`clipper2.js`, `cdt.js`) and `public/src/vendor/LICENSES.txt`. The app does not need it to run.

## Workflow

1. Upload an SVG, EPS or PNG logo. Stroked artwork is converted to filled outlines.
2. Inspect the logo. Inspect mode shows the logo as grey clay (`Clay`), or with the sequence lights, materials and environment (`Full look`). The viewport toolbar has wireframe and part-ID views and a ground grid.
3. Pick a preset, or start from scratch (`@scratch` in the preset list). Your own presets are under `my presets`.
4. Add objects. The parts tree has `+ Add` for cube, sphere, cylinder, cone and torus shapes. Select objects and press Cmd/Ctrl+G to group them. Rename a group or shape with F2, the Rename button, double-click or the right-click menu. Drag rows to regroup.
5. Move, rotate and scale with the gizmo (W, E, R). Press I or the Key button to write position, rotation and scale keys at the playhead. Keys show on the timeline.
6. Geometry: pick a bevel preset (Round, Chamfer, Step, Double Step, Cove, Pillow, Engraved Inset, Deco Ridge). For your own profile, use "Edit as custom curve": drag the points in the curve editor, click the curve to add a point, double-click a point to remove it, and Alt-click to make a corner. "Save as preset" keeps the curve with its size, depth and segments. Then set bulge, inward or outward mode, miter or round join, and whether the back cap is linked to the front. The Geometry panel edits the selected object or group when one is selected. Otherwise it edits the whole logo. The panel shows `Editing: ...`. Reset to inherited removes the overrides of the selection.
7. Background: in the Environment panel, turn on the backdrop. Its source is an uploaded PNG or JPG, or the environment. Blur, brightness, rotation and span are adjustable. While the backdrop is on, the render is opaque.
8. Lights: add area, spot, point, directional, sky or ambient lights, apply a light rig, or add a light sweep. A spot light can project a gobo: one of six generated patterns or an uploaded PNG or JPG. Spot, point and directional lights can show a volumetric beam. Global haze thickens every beam.
9. Materials: in the Emission section, set the colour, intensity, glow, glow radius, flicker and pulse of a material. Turn on `Emission lights the scene` to make emissive surfaces cast light and reflections on their neighbours. Choose a quality (Low, Medium or High) and a strength.
10. Animation: pick an intro style. The default is `none`. Turn on the exit animation to play a separate out-animation with its own start, duration and stagger. Eases are edited in the curve editor, by dragging the handles or picking one of six starting shapes (Linear, Ease out, Ease in, In-out, Overshoot, Anticipate).
11. Camera and post settings: adjust them in the Camera and Post tabs. Camera keys hold position, target, field of view and roll.
12. Save your look: in the Export tab, use `Save as new preset` (see Presets).
13. Export.

## Export

Formats:

- ProRes 4444 with alpha (`.mov`, 10-bit `yuva444p10le` source, `prores_ks`).
- 16-bit PNG sequence with alpha (`frame_00001.png`, ...).
- WebM with alpha (`.webm`, VP9, `yuva420p`).
- `all` writes all three.

Files are written to `exports/<name>-<YYYYMMDDHHMMSS>-<n>/`, where `<name>` is the export name cleaned to letters, digits, `.`, `_` and `-` (60 characters maximum), and `<n>` is a per-process counter. The export panel defaults to 16 samples per frame and a 180 degree shutter. The API default is 8 samples. Frames are 16-bit by default.

Colour tags: BT.709 primaries, BT.709 matrix, sRGB transfer (`iec61966-2-1`), limited (TV) range.

## Mouse and views

### Mouse mapping

The gesture is decided by where the press starts and which buttons are held. The table lists the Perspective view, the axis views (Top, Bottom, Left, Right, Front, Back) and the Camera view.

| Input | Perspective | Axis views | Camera |
| --- | --- | --- | --- |
| Left click | Pick one object. Shift, Cmd or Ctrl click adds or removes it from the selection. | Same | Same |
| Left-drag on empty space | Marquee select: objects whose screen bounds touch the box are selected. Shift adds, Cmd/Ctrl removes. | Same | Same |
| Left-drag on a gizmo handle | Moves, rotates or scales the object. The view does not move. | Same | Same |
| Alt + left-drag | Orbit. With objects selected, the view turns around the centre of the selection. | Pan | Marquee (Alt removes) |
| Right-drag | Orbit (same pivot) | Pan | None |
| Middle-drag | Pan | Pan | None |
| Alt + Shift + left-drag | Pan | Pan | Marquee |
| Wheel | Zoom | Zoom about the pointer | None |

Export always uses the shot camera.

Drag the inner edge of the left or right panel, or the top edge of the timeline, to resize it. Double-click the edge to reset its size. Sizes are kept in the browser.

### View menu

The view menu is at the top right of the viewport. It has eight views:

- Perspective (1). The default. Free orbit camera.
- Camera (2). The shot camera. This is what export renders. It is available in sequence mode only. Inspect mode returns to Perspective.
- Top (3), Bottom (4), Left (5), Right (6), Front (7), Back (8). Orthographic axis views.

`C` toggles between Camera and Perspective. "Reset view" (Cmd/Ctrl+0) frames the whole scene again in Perspective, or re-fits the current Top, Front or other axis view. It does nothing in the Camera view.

## Keyboard shortcuts

Shortcuts are ignored while a text or number field has focus, and during an export. Cmd/Ctrl+Z also works in number fields.

| Key | Action |
| --- | --- |
| Space | Play / pause |
| Left / Right | Previous / next frame (Shift: 10 frames) |
| Home / End | Go to start / end |
| Delete / Backspace | Delete the selected keyframe. Otherwise delete the selected objects. Deleted logo parts can be brought back with Restore deleted parts. Parts inside a deleted group move to its parent. |
| Escape | Clear the selection, the gizmo and the selected keyframe |
| C | Toggle between Camera and Perspective views |
| 1 to 8 | Views: 1 Perspective, 2 Camera, 3 Top, 4 Bottom, 5 Left, 6 Right, 7 Front, 8 Back |
| Numpad 0 / 5 / 1 / 3 / 7 | Camera / Perspective / Front / Right / Top. With Shift: Back / Left / Bottom |
| F2 | Rename the selected object |
| F | Toggle fly navigation |
| K | Set camera key at the current time |
| I | Key the selected objects (position, rotation, scale) at the playhead |
| H | Hide or show the selection in the viewport only. It still renders in the export. Alt+H shows everything again. |
| W | Move tool (not while flying) |
| E | Rotate tool (not while flying) |
| R | Scale tool (not while flying) |
| Cmd/Ctrl+0 | Reset the Perspective view (or the current axis view). It does nothing in the Camera view. |
| Cmd/Ctrl+G | Group the selection |
| Shift+Cmd/Ctrl+G | Ungroup the selected group |
| Cmd/Ctrl+Z | Undo |
| Shift+Cmd/Ctrl+Z | Redo |
| Cmd/Ctrl+Y | Redo |
| Cmd/Ctrl+S | Save project |

## Presets

All 25 built-in presets live in `public/src/presets/`, and are listed in `public/src/presets/index.js`.

| Id | Name | Feel | Animation style |
| --- | --- | --- | --- |
| hero-gold | Hero Gold | Polished gold, dark strip-light studio, bezier push-in, key sweep | unit-arrive |
| shatter-steel | Shatter Steel | Voronoi shards converge into brushed steel, orbiting camera | shatter-assemble |
| midnight-reveal | Midnight Reveal | Black glass with chrome bevels, one softbox sweep, slow creep | slow-reveal |
| saturday-morning | Saturday Morning | Glossy candy plastic, bright palette, playful arc camera | pop-bounce |
| toy-box | Toy Box | Matte pastel clay, soft palette, top-down tilt to front | flip-up |
| crimson-epic | Crimson Epic | Beaten bronze, hard dusty key, red rim, low hero angle | drop-impact |
| arcane-academy | Arcane Academy | Aged gold under cold moonlight, flickering candles, crane camera | drift-converge |
| night-terror | Night Terror | Rusted iron under a swinging flickering bulb, handheld creep-in | flicker-in |
| neon-noir | Neon Noir | Emissive neon tubes on black glass, bloom, lateral dolly | flicker-in |
| blockbuster-trailer | Blockbuster Trailer | Mirror chrome, aggressive push, anamorphic strip sweeps | assemble-fly-in |
| prestige-drama | Prestige Drama | Matte black with pearl edges, one huge soft source, slow track | tracking-in |
| deep-space | Deep Space | Cold titanium and chrome, hard sun, big orbit | orbit-swarm |
| molten-forge | Molten Forge | Glowing letters cool to forged iron, heat light to cold rim | rise-from-below |
| carved-monument | Carved Monument | Carved stone grows out of the wall under a rising sun | extrude-grow |
| luxury-pearl | Luxury Pearl | Pearlescent faces, rose-gold edges, soft wrap light, turntable | drift-converge |
| heavy-impact | Heavy Impact | Brushed steel slabs slam in with shake and strobe flashes | slam-in |
| retro-chrome | Retro Chrome | Chrome over a banded sunset dome, slice-wipe reveal | slice-wipe |
| clean-documentary | Clean Documentary | Off-white ceramic, soft neutral light, slow reveal | slow-reveal |
| kingdom-rising | Kingdom Rising | Patinated bronze rises from below against a warm back light | rise-from-below |
| glass-gallery | Glass Gallery | Clear glass with dispersive bevels, spots turn on one by one | spin-lock |
| countdown-gold | Countdown Gold | New-Year broadcast gold, Deco Ridge bevels, magenta rim, glints on the ridges | rise-from-below |
| spotlight-haze | Spotlight Haze | Volumetric spot through haze and dust, the logo casts a shaft, slow arc | slow-reveal |
| venetian-noir | Venetian Noir | Window-blind gobo shafts across dark gunmetal letters, drifting slats | slice-wipe |
| stadium-fly-through | Stadium Fly-Through | Chrome step-bevel letters fly in from behind the camera and out past it | tracking-z |
| soft-clay-pop | Soft Clay Pop | Inflated pastel clay with sky, ambient and environment bounce light | pop-bounce |


## Area light and camera exchange

### Area light

Add an area light in the Lights tab. It is a rectangle or a disc (the Shape row). A disc is an ellipse, and a circle when width and height are equal.

- Rotation: the light turns freely (Aim: Rotation), or it keeps facing a point (Aim: Aim at target). At 0, 0, 0 it shines along -Z.
- Handles: in the Perspective and other free views, the selected light shows dots on its edge. Drag them to change the size. Shift keeps the proportion, Alt scales from the centre. The Rotate and Scale tools work on the light too.
- Visible in render: tick it to draw the light as a glowing surface in renders and exports. It follows the intensity, so a light keyed to 0 disappears.
- Up to 4 disc lights are lit as true discs. A fifth is lit as a rectangle of the same area, and the Lights tab says so.
- The outline and handles are not shown in the Camera view. Switch to Perspective to see and drag the light.

### Blender camera exchange

The Camera tab exports the shot camera as a .glb or .gltf, and imports a camera from a glTF file (from Blender or the Fireworks app).

- Export: every frame of the shot camera is written, with the field of view of each frame in the file. A camera that never moves is written as a still.
- Import: the camera plays back frame by frame (an "imported camera"). Camera keys and the target are not used while it is there. "Convert to keys" turns it into about 30 keys. "Clear" removes it. If the file has several cameras you choose one. If several animations move the camera, the first one is used. If the length differs from the shot, the tab offers "Set shot length".
- Scale and origin: "1 unit = X m" and Origin say how the units of this app map to metres and where the app origin sits in the other program. A file written by this app brings its own scale, origin and sensor height. A camera made in Blender does not, so the settings you chose stay.
- Sensor height: the vertical sensor size in mm (20.25 by default). It only decides the focal length shown in the lens labels. The picture comes from the field of view.
- Blender scripts: the Camera tab downloads `import_camera.py` and `export_camera.py`. Run `import_camera.py` in Blender to load a camera from this app with its frame rate, frame range, resolution and animated focal length. Run `export_camera.py` to save the active Blender camera for this app. A camera that came from this app keeps its scale, origin and sensor height on the way back.
- Check with a real Blender: `npm run verify:blender` (set `BLENDER_PATH` if Blender is not in /Applications). It exports, imports and compares the camera in both directions.
- Large imports: the per-frame numbers are rounded (positions to 1e-6, rotation to 1e-7, field of view to 1e-5). The imported camera is not saved in user presets. If the browser autosave is too small for it, the autosave leaves it out and tells you once. Save the project file to keep it.

### Lining up with the Fireworks app

1. In the Fireworks app, export its camera as a glTF file. An animated camera works too.
2. Here, set "1 unit = X m" and Origin in the Camera tab so they match how the Fireworks scene is scaled and where its origin is.
3. Import the glTF file in the Camera tab. Check the frame rate note and use "Set shot length" if offered.
4. Render or export as usual. The logo now sits in the same camera view as the Fireworks scene.

The Fireworks app reads an animated camera from this app: it imports the glTF as an imported animation, and "Convert to keys" turns it into keys. The same camera file gives the logo and the Fireworks plate the same view, so you can render both and stack them. Walkthrough video 3 shows this.

## Known limits

- PNG input is traced to vectors. Vector EPS or SVG gives sharper edges. Low-resolution PNGs get rounded corners.
- Live `<text>` and embedded `<image>` elements in SVG or EPS are skipped. Convert text to outlines first. Masks are ignored, and complex clip paths can be dropped. The import warnings list what was skipped.
- Dashed strokes become solid outlines. Stroked artwork is limited to 300000 flattened points per file. Denser files are rejected with an error.
- Gradients become one flat colour.
- Glass is a fake-refraction shader, not ray-traced.
- Area lights do not cast shadows.
- Emission proxy lights (`Emission lights the scene`) cast no shadows. Their number is capped by the quality setting (2, 4 or 8 emitters).
- Point-light beams are not shadowed by the logo. Spot and directional beams can be.
- Volumetric beams are not drawn in the orthographic axis views, and not in the Clay inspect look. They appear in sequence mode and in Full look.
- A camera target that follows an object follows its keyframed transform. It does not follow motion from the intro animation style.
- User presets are re-framed for a new aspect ratio by scaling camera distances. This assumes the built-in width-based framing, so a preset saved for a very different logo shape may not frame the new logo the same way.
- In the Camera view the viewport does not orbit, pan or zoom. Use the Perspective or axis views to navigate.
- While the backdrop is on, the render is opaque: the backdrop fills the frame, so there is no alpha.
- Depth of field appears only in exports (2 or more samples), not in the live preview.
- Lights show as dots in the free view.
- HDR files must be re-linked after loading a project; the project stores only the HDR name and format.
- Browser autosave leaves out embedded images (backdrop and gobo images). Use Save to keep them.
- Rendering is WebGL rasterisation with image-based lighting, not path tracing. A Blender Cycles hand-off is not built.
