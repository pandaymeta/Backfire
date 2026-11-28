# Backfire progress

The World runs ranked fights on the Decentraland Multiplayer Server. Scene Storage keeps completed fights and the global top 100. Player Storage keeps tutorial completion and weapon purchases by wallet. Signed-in players keep their progress when they rejoin and across redeployments. Owners can inspect saved data from the View Storage menu for the World in Creator Hub.

## Save progress in the local desktop preview

The Multiplayer Server uses separate preview storage. For existing local practice saves, run `npm run start:preview-save` from this folder before starting the scene preview. That helper keeps practice profiles in `server/.practice-progress`. The PostgreSQL service here is retained for standalone testing.

## Round behavior

- One coin appears when combat starts. After each pickup, the next coin appears at another arena location after 10 seconds, or when combat resumes if the delay expires during Reforge. The HUD counts pickups in the current fight. A completed fight banks the pickups on victory or defeat. A brief disconnect can resume the same fight.
- Victories award one base star per remaining heart, including a half-filled heart. Defeats award zero stars. Active combat time still breaks leaderboard ties.
- Hard boss attacks deal 1.5 hearts of damage and have 20% shorter cooldown and recovery times. Extreme boss attacks deal 2 hearts of damage and have 35% shorter cooldown and recovery times.
- The leaderboard ranks lifetime stars, then the highest star tier earned and the fastest win within that tier. Stars remain on the account when coins are spent.
- The server saves each result under its unique round ID so a write retry credits the result once. The trophy screen fetches the top 100, shows ten ranks per page, and displays your rank.

## Verification

Run `npm run typecheck` and `npm test` in this folder. The tests use an isolated PostgreSQL-compatible PGlite database and disposable signing keys. They check reward and pickup boundaries, score-free ranking, duplicate settlement and purchase protection, all 20 upgrades, and the shared encounter transitions.
