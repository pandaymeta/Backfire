# Backfire progress

The World runs ranked fights on the Decentraland Multiplayer Server. Scene Storage keeps completed fights and the global top 100. Player Storage keeps tutorial completion and weapon purchases by wallet. Signed-in players keep their progress when they rejoin and across redeployments. Owners can inspect saved data from the View Storage menu for the World in Creator Hub.

## Save progress in the local desktop preview

The Multiplayer Server uses separate preview storage. For existing local practice saves, run `npm run start:preview-save` from this folder before starting the scene preview. That helper keeps practice profiles in `server/.practice-progress`. The PostgreSQL service here is retained for standalone testing.

## Round behavior

- One coin appears when combat starts. After each pickup, the next coin appears at another arena location after 10 seconds, or when combat resumes if the delay expires during Reforge. The HUD counts pickups in the current fight. A completed fight banks the pickups on victory or defeat. A brief disconnect can resume the same fight.
- Victories award one base star per remaining heart, including a half-filled heart. Defeats award zero stars. Active combat time still breaks leaderboard ties.
- Boss attacks deal one heart of damage on all difficulties. Cooldown and recovery times are 20% shorter on Hard and 35% shorter on Extreme.
- The leaderboard ranks lifetime stars, then the highest star tier earned and the fastest win within that tier. Stars remain on the account when coins are spent.
- The server saves each result under its unique round ID so a write retry credits the result once. The trophy screen fetches the top 100, shows ten ranks per page, and displays your rank.

## Verification

Run `npm run typecheck` and `npm test` in this folder. The tests use an isolated PostgreSQL-compatible PGlite database and disposable signing keys. They check reward and pickup boundaries, score-free ranking, duplicate settlement and purchase protection, all 20 upgrades, and the shared encounter transitions.

## Foundry Pilot Shop

The live Backfire World accepts saved Backfire coins for the [Foundry Pilot collection](https://decentraland.org/shop/collection/0x650e32ca685639fdd05a2340e0a92150018ef594) on Polygon. The relay signs the mint and pays the gas from its dedicated wallet. The World reserves the coins, then settles the debit when the mint confirms or refunds a definite failure. The relay persists orders and signed transactions in PostgreSQL so they survive a restart.

### Deploy the mint relay

1. In Decentraland Create, open the collection’s **… → Senders** menu and add the public address of the dedicated minter. Fund that wallet with native POL on Polygon Mainnet.
2. Use the [Render Blueprint](../render.yaml) to deploy an always-on Node web service and a private, persistent PostgreSQL database. Supply the Polygon Mainnet RPC URL in `BACKFIRE_POLYGON_RPC` and the dedicated signer’s private key in `BACKFIRE_MINTER_KEY`. Render wires the database connection and generates `BACKFIRE_MINT_TOKEN`. Start with a new database for a fresh relay. Reuse the existing database and signer when redeploying a relay that has already accepted orders.
3. Check the relay’s `GET /stock` with its bearer token. A ready relay returns `trading: true` and `permitted: true` for each available item. This check reads stock without submitting an order.
4. In the Backfire World’s **View Storage → Environment** tab, set `BACKFIRE_MINT_URL` to the relay’s base HTTPS URL and copy its `BACKFIRE_MINT_TOKEN` into the matching environment key. Store the minter key and database credentials in the hosting service. Reopen the live Shop to refresh stock.

The Blueprint uses paid compute for the web service and database. Review the estimate in Render before creating the services.

For another host, run `npm --prefix server ci --include=dev && npm --prefix server run build:mint` from the repository root, then start the service with `npm --prefix server run start:mint`. Provide `DATABASE_URL`, `BACKFIRE_POLYGON_RPC`, `BACKFIRE_MINTER_KEY` and a randomly generated `BACKFIRE_MINT_TOKEN` of at least 32 characters. Set `HOST=0.0.0.0` if the host routes traffic to an exposed port. The relay honors the host’s `PORT` variable and defaults to `127.0.0.1:8742`.

The relay reads supply directly from the contract. If it becomes unavailable, the Shop may still show indexed Marketplace stock with buying disabled. A submitted transaction stays pending until the relay can verify a finalized result.
