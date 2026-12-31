# Last Light — Santorini

A desktop-browser first-person zombie survival prototype, built with Three.js.
An original, stylized, post-apocalyptic Greek island square: blue domes, sun-worn
plaster, abandoned market stalls, volcanic cliffs, an animated sea, and drifting ash.

## Run

Requires Node.js 20.19+ or 22.12+.

```sh
npm install
npm run dev
```

Open the localhost URL printed by Vite. Choose solo or two, three or four players,
then deploy. A desktop browser with WebGL and hardware acceleration is required.
`npm run build` makes a deployable static site in `dist`. `npm run preview`
serves that build locally. `npm test` runs the focused gameplay tests.

## Controls

| Action | Player 1 keyboard | Player 2 keyboard | Controller | GameCube controller |
|---|---|---|---|---|
| Move | WASD | Arrow keys | Left stick | Control stick |
| Look | Mouse | I/J/K/L | Right stick | C-stick |
| Jump | Space | N | A | A |
| Fire / slash | Left click | P | RT | R |
| Aim / stab | Right click | Right Shift | LT | L |
| Reload | R | U | X | X |
| Weapon | 1 / 2 / 3 | O | Y | Y |
| Station / revive | E | Enter | LB | B |
| Sprint | Left Shift | — | Left stick click | Z |
| Pause | Esc | Esc | — | — |

The controller columns are defaults and work for every player; players three and four have no keys on the keyboard
and need a controller. Settings (main menu, or Esc during a round) → Controls
chooses for each player what they play with, reassigns every button and stick, and sets look speed (horizontal, vertical,
while aiming), dead zone, stick response, inverted look, vibration and aim assist. Sprint on a controller is a click: it lasts until the stick is let go.

Click the game to capture the mouse; Esc releases it and pauses. During a round the game swallows browser
shortcuts (Ctrl+A, Ctrl+R, F5, ...) and asks before the page is closed. With the "Fullscreen in game" setting
(on by default) Chrome and Edge also leave Ctrl+W and Ctrl+T to the game. A blocked mouse
capture falls back to left-click dragging to look. Shared-keyboard play is included,
but keyboard key-rollover limitations can interfere with simultaneous inputs.

### Controllers

Every player can use any controller the browser reports (Xbox, PlayStation, Switch Pro, generic USB pads); press a
button on it once so the browser shows it. Player one starts on keyboard and mouse, the others on any free controller;
player two has the arrow keys as fallback, players three and four need a controller. So three can play with one
controller and four with two, or everybody with one each. One controller never plays for two: with "any free one" each
player keeps theirs, and pressing a button on a spare one switches to it. When there are too few, the players without
keys get one first. A certain controller can also be chosen; whoever had it gets another free one. The keys keep working
next to a controller. Pads with an unknown layout start with a guess and are corrected by reassigning their buttons.
Each player keeps one layout per kind of controller.

Nintendo's GameCube adapter (WUP-028) with the WinUSB driver that Dolphin needs (installed with Zadig) is invisible to
browsers, so the game server reads it: `gamecube-bridge.js` is a Vite plugin using the `usb` package, and
`src/gamecube.js` turns its reports into pads. It works with `npm run dev` and `npm run preview` on the computer
the adapter is plugged into. Only one program can hold the adapter: the game takes it while its page is in front and
gives it back when the page is in the background or closed; while Dolphin has it, the settings say so.

Aim assist (off, light, strong; `src/aimAssist.js`) slows the look near an infected and drifts towards it while a
stick is in use. It needs a clear line of sight and only ever considers the infected, never the other player.

### CS2-inspired air-strafing

Movement uses horizontal velocity, ground acceleration/friction, gravity, and
projection-limited air acceleration. Jumping preserves takeoff momentum. To
air-strafe, build speed, jump, release forward, then hold A while smoothly turning
left or D while turning right. Correct strafing can gain speed rather than
overwriting velocity. Air input only limits acceleration along the desired
direction; it does not clamp existing momentum. Landing restores ground friction.
Each jump requires a fresh press; automatic bunnyhopping is not enabled.
Speed (metres/second) and grounded/airborne status appear below the health bar.

This is tuned for this arena, not a frame-exact reproduction of CS2 physics.
Collision is height-aware: you step up kerbs and stairs (up to 0.36 m), can jump
onto crates, barrels, walls and the caldera terrace and walk off ledges.
The infected path-find across the same heights.

## Survival

- Split-screen for up to four on one computer: two players sit above each other, of three the first has the upper
  half and the others share the lower one, four get a quarter each.
- Every further player adds half a solo wave (6, 9, 12, 15 infected in wave one). At most 38 are in the village at
  once, three more per extra player than alone; the rest of the wave follows as they fall.
- All players start with a handgun, an automatic rifle and a knife; ammunition is individual.
- Each gun has a fixed spray pattern (`src/gameplay.js`): the first bullet is true, then the aim climbs and
  sways. It can be pulled against and returns once the trigger rests. Aiming reduces it.
- Lighter weapons make you faster: knife, then handgun, then rifle. The knife slashes quickly or stabs hard.
- Zombie waves mix shamblers, fast runners, and sprinters that rush for about a second before recovering.
  Some carry a long pipe wrench: they wind it back over the shoulder into an overhead blow, and from a couple
  of strides out they charge in with two steps and a swing on each. Every wrench blow takes 34 health, so three
  kill. Disarming their weapon hand stops the swing.
- From wave 5, one Burster per wave wears a vest of C4 with a blinking detonator lamp. It locks on to a player
  it can see from up to 26 m away, runs at them after less than half a second and gives a final audible warning. The blast
  takes 95 health right next to it and less further out, up to 6 m; solid cover protects. Killing it with a hit to the
  body sets the vest off 80% of the time; a headshot never does. The blast hits the infected too:
  100 damage within 3.6 m, which kills every plain zombie of the first five waves, while those further out lose arms
  and legs and keep coming.
- Headshots deal double damage. In the first five waves a plain zombie falls to three handgun body shots or two to
  the head, and to two rifle body shots or one to the head. After every five waves plain zombies have 20% more
  health (100, 120, 144, ...); armed zombies and Bursters get tougher every wave. Every rifle headshot
  bursts the head, and nothing keeps walking without one. Reloading and aiming are supported.
- Every kill scores points, counted per player at the top right of their view: plain zombies 1, wrench carriers 2,
  Bursters 4, doubled when the killing hit was to the head. The gain rises from the crosshair ("+1", "+2 ×2").
  Whoever sets off a Burster's vest also gets the infected its blast kills.
- Green medical and amber ammunition stations are free, with individual
  20-second / 15-second cooldowns. Stand close and interact.
- Hold interact within reach of a downed partner for three seconds to revive.
  Surviving until the next wave also revives a downed partner.
- The match ends when no survivor is standing. Retry starts a fresh match.
- Settings have four tabs: Graphics, Sound (master, effects and ambience volume), Controls and Game (field of view,
  fullscreen). Graphics follow an Apex-style layout: a quality preset (Low, Medium,
  High, Ultra, Custom) plus anti-aliasing, texture filtering, ambient occlusion
  quality, moon shadow coverage and detail, volumetric lighting, map detail and
  effects detail, render scale and post-processing. Changing any of the detail options switches to Custom.
  Every setting, the controller layouts and the squad choice are saved after each change: into `settings.local.json`
  next to the game when it runs from `npm run dev` or `npm run preview` (`settings-store.js`), so they are the same
  in every browser and on every port, and into the browser's own storage, which is all there is on a plain web host.
  FOV is a 16:9 vertical reference; horizontal world coverage is
  preserved in wide split-screen viewports (65–110°). The first-person arms keep their
  vertical framing so reloading is visible in both views.

## Art and rendering

- Locally bundled 1K Poly Haven plaster, cobblestone and weathered wood base-color, OpenGL normal,
  and roughness maps, with physical texture scale rather than stretched wall UVs.
- Prefiltered HDR night sky for metal reflections, cool ambient fill, shadow-casting
  moonlight, and quality-dependent shadow resolution.
- Optional depth-based screen-space contact shading, restrained bloom, color
  grading, and multisampled scene rendering. Each split-screen view has isolated
  depth sampling. Low quality bypasses this pass entirely.
- `src/architecture.js` generates Oia-style cave and village houses: thick
  hand-plastered lime walls with real, deep window and door openings, louvred
  shutters, paneled doors with fanlights, barrel vaults, blue church domes,
  bell gables, Cycladic chimneys, exterior stairs, dead bougainvillea and ruins
  with rebar. Each house is damaged differently (closed, hanging, broken,
  boarded or burnt openings; rescue spray codes; soot).
- A lime shader adds world-space mottling, rising damp, rain streaks and
  spalled plaster exposing photographed stone, so neighbouring houses never
  repeat. Proportions follow Apex Legends: 3.5 m storeys and 1.4 × 2.55 m doors.
- `src/town.js` holds the village street plan as an ASCII grid, 64 × 64 m: the church
  square in the middle, a yard on either side (medical supplies west, ammunition east),
  a market lane in the north, a promenade in the south and three flights of stairs up to
  the caldera terrace with its windmill and taverna. The plan states which way every house
  faces. Every block can be circled, no lane ends dead, and no door opens onto a wall;
  `test/town.test.js` enforces this. The infected come out of nine dark, red-lit gateways.
- `src/night.js` is the night: stars, drifting cloud, a full moon with NASA's lunar map,
  moonlit sea, villages glinting across the caldera and about a dozen working street lamps
  and wall lanterns. The lamp beside the barrels on the church square shines steadily;
  one near the east yard still flickers. Failed lamps leave islands of light alternating
  with real darkness. Muzzle flashes and blasts light up the street.
- The walk-through masonry vault's two piers block movement; the span stays open.
- One pair of gloved arms carries both guns and the knife (`src/viewmodels.js`): switching puts
  one weapon away and draws the other with the same hands. Idle, walk, sprint, fire,
  two reloads (with and without a round chambered), draw and holster are clips;
  aiming levels the gun and puts the iron sights on the camera axis.
- Four infected and two survivors (`src/characters.js`), about 26,000 triangles up
  close and 6,500 beyond 13 m. Each infected walks and runs in its own way, taken
  from captures of people acting out a limp, age, exhaustion and drink. Attacks,
  crawling and the stagger on top are authored in `art/mocap.py`.
- Infected lose arms and legs (`src/dismember.js`). Limb hits do not reduce their
  health; enough of them take off the forearm or shin, or the whole limb. With one
  arm gone they strike with the other, with stumps or teeth they do less damage,
  and without a leg they fall and crawl. With nothing left to move they die.
  `src/gore.js` pools blood, stains, drag marks and loose limbs. Every hit also throws up a cloud of blood that
  faces each camera and keeps a minimum size on screen, so it reads from across the square.
- The explosive vest (`src/bomb.js`) is tailored in code: straps, wrapped blocks, tape, wires
  and trigger are laid onto the measured body and skinned to it. `src/explosion.js` renders
  the blast: fire that cools into smoke, a ground wave of dust, sparks, burning debris and a
  scorch mark, all from fixed pools.
- Survivors carry the rifle low when sprinting, turn their hips into the direction
  of travel, and crouch, jump and absorb the landing in step with the physics. In
  first person, camera and gun dip on take-off and landing.
- World units are metres: 1.80 m survivors, 1.76 m infected and a 1.66 m
  standing camera, with 2.55 m doors and 3.5 m storeys.

All downloaded art is bundled under `public/assets`, including its sources and
license notices in `public/assets/LICENSE.txt`. Assets are loaded before
deployment is enabled. A missing or corrupt asset is reported explicitly rather
than silently substituting blockout geometry.

Ultra: 4096-pixel moon shadows and 16× anisotropic filtering. High: 2048-pixel
shadows, high AO, light shafts, all effects. Medium: 1024-pixel shadows over a
smaller area, low AO, no light shafts or ash. Low: no shadows, post-processing,
smoke or small decor. Every option can be overridden individually.
The FPS readout measures actual elapsed frame time, including slow frames.

## Scope and next steps

This is a playable foundation, not a finished commercial game.
The environment is procedurally generated geometry, not
hand-sculpted AAA assets. Street props (crates, barrels, car, lamps, trees,
rocks, furniture) are CC0 Poly Haven photoscans; reproduce them with
`node art/fetch_props.mjs [ids]`, which downloads and repacks them into
`public/assets/props/`. Weapon
sounds are CC0 recordings (AR-15, Walther PPQ, magazines, slides, brass) cut and mastered by
`art/build_sounds.py` into `public/assets/audio`; reload sounds follow the magazine and bolt in the clips.
Body hits, bony headshot cracks and the head burst are CC0 impact recordings processed by the same script.
Everything else is synthesized in `src/audio.js` (Web Audio): footsteps, jump and
landing, hitmarker sounds (a low knock and tick for the body, a two-note ping for the head, played just after the
shot while its tail steps back), bullet impacts and ricochets, spatial 3D
zombie growls/attacks/deaths, station and revive cues, a church bell announcing
waves, plus wind, sea and a crackling fire. Positional sounds use cheap equal-power panning and a shared
voice budget: under heavy fire, background details are skipped first so the audio thread never falls behind.
Optional Google Fonts improve menu typography;
system font fallbacks work without that service.

### Rebuilding the models

Not needed to run the game. Requires Python 3.11 with `bpy` 4.5, NumPy and Pillow.

    python art/fetch_character_sources.py        # CC0 / CC BY inputs, about 1 GB
    python art/build_characters.py [name ...]    # a few minutes per character
    python art/paint_viewmodel_arms.py           # glove and sleeve textures
    node art/build_fps_rig.mjs                   # both packs from downloads/ and the knife -> one rig
    python art/build_sounds.py                   # weapon recordings, needs imageio-ffmpeg

The cast (body shape, outfit, colours) is the `CAST` table in
`art/build_characters.py`; wounds and dirt are in `art/character_paint.py`; clip
selection is in `art/mocap.py`. `art/legacy/` keeps the replaced models and code.

There is **no online/LAN networking yet**. The first milestone is local
split-screen. Player-specific inputs, inventory, cameras, and HUDs are separate;
a later networking milestone needs an authoritative server, replication,
interpolation, matchmaking/lobbies, and deployment. These are not implemented.

Source: `src/main.js` handles the game loop, rendering, local input, and UI;
`src/world.js` lays out the level; `src/architecture.js` generates the Oia
houses and lime shader; `src/characters.js` animates the skinned
characters; `src/viewmodels.js` drives the first-person arms and guns; `src/weaponLook.js`
provides the per-player reflection probe for
the viewmodel; `src/impacts.js` places pooled bullet-hole decals; `src/assets.js` loads
the bundled art; `src/presentation.js` implements
the optional screen-space presentation pass (AO, bloom, light shafts, sharpening, filmic grade); `src/gameplay.js` contains
renderer-independent inventory, collision, pathfinding, and wave logic.
