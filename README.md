# BACKFIRE

BACKFIRE is a single-player Decentraland boss fight by Entenium for GAME OVER 2026. Pick a weapon and face the Iron Boss through three rounds. The Iron Boss equips the weapons you leave behind.

[Play BACKFIRE in Decentraland](https://play.decentraland.org/?realm=backfire.dcl.eth)

## Controls

- **WASD** to move and **F** to dash.
- Aim with the mouse and **left-click** to fire when the reticle is ready.
- Collect a weapon vial to charge your ultimate, then aim at the boss and fire.
- Hold **1** to zoom in or **2** to zoom out.
- **Mobile (Yet Optimized)** — Move with the on-screen joystick and tap **F** to dash. Tap **E** when the reticle is green to fire or use a charged ultimate. Tap **+** for camera controls. Hold **1** to zoom in, **2** to zoom out, **3** to orbit left, or **4** to orbit right.

## Source and preview

`src/` contains the encounter, HUD, and Decentraland server logic. `assets/scene/main.composite` contains the scene layout, and `assets/Scripts/` contains its editor scripts. `server/` contains the progression tests and optional local practice save service.

Use Node.js 22 or later. Run `npm ci` at the repo root. To reproduce the full local preview, copy the separately sourced assets listed in [Asset credits and notices](THIRD_PARTY_NOTICES.md) from an authorized copy of the Creator Hub project into their original paths. Import the folder into [Decentraland Creator Hub](https://decentraland.org/download/creator-hub) and choose **Preview**, or run `npm run start`. Run `npm run build` to compile the scene.

```sh
npm ci --prefix server
npm --prefix server run typecheck
npm --prefix server test
```

## Game jam revision

The `game-over-2026-submission` tag identifies the verified source snapshot for BACKFIRE in `backfire.dcl.eth`. The Decentraland deployment for this snapshot is `bafkreiaxanzwstkircitzhuuudurzslbvkw3ukplegi35coid7zksr2tj4`. [GAME OVER 2026 Terms & Conditions, section 6.3](https://confirmed-copper-f3a.notion.site/Game-Over-2026-Terms-Conditions-41b5f96e0b7080fca4c4cf05d29b8ac3#41b5f96e0b70801b83fefc481a97bf07)

## Licensing

The BACKFIRE source code is available under the [MIT License](LICENSE). Project art and audio have separate terms. See [Asset credits and notices](THIRD_PARTY_NOTICES.md).
