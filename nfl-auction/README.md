# NFL Auction Draft

A game for 2 to 4 players, served at `/nfl-auction/`. It is separate from the PAM app and shares only the server.

Spin a wheel of all 32 teams. The spinner opens the bidding for that team's pick or passes it to the next player.
Everyone else raises or passes in turn, and the last bidder left chooses any player on that team who fits their lineup.
Fill QB · RB · 3 WR · TE · OL · K · DST with $22. Then the lineups play a head-to-head game (a round robin with 3 or 4
players), a 17-game season against the real league, and the playoffs.

Play it three ways: online (the host plus up to 3 friends on one link), on one device, or against 1 to 3 computer
players (each extra seat on a device can be a person or the computer). A tutorial runs before a player's first draft,
and again for the new rules the first time they play with 3 or 4.

## Files

- `data.mjs`: team metadata, logos, and both roster pools (`CURRENT`, `ALLTIME`).
- `engine.mjs`: rules for 2 to 4 seats, seeded randomness, game/season/playoff simulation, Elo-style legacy rating
  (pairwise for 3 or 4 players). Pure, so it runs in Node tests.
- `cpu.mjs`: computer players (Rookie, Pro, Hall of Fame).
- `tutorial.mjs`: the first-run tutorial.
- `net.mjs`: online play over PeerJS (WebRTC). `?transport=bc` swaps in BroadcastChannel so tabs on one machine can
  play (used for testing).
- `app.mjs`: UI and game flow.
- `share.mjs`: the 1080×1350 results graphic.
- `faces.mjs`, `faces-index.json`: verified ESPN headshots.
- `tools/check-rosters.mjs`: compares the Current rosters with ESPN's live rosters, injuries and depth charts
  (`NODE_USE_ENV_PROXY=1 node nfl-auction/tools/check-rosters.mjs --depth`). Rebuild photos after roster edits with
  `node nfl-auction/tools/build-faces.mjs`.
- `tester/`: the old vs-computer page; it now forwards to the practice setup.
- `og.jpg`: link-preview image for challenge links.
- Tests: `tests/nfl-auction.test.mjs`.

## How online play works

The challenger's browser hosts the game. It runs the rules and sends each guest the starting setup, the list of moves
and their seat. Each guest's browser rebuilds the game from those moves with the same engine instead of trusting the
host's copy, so everyone enforces the rules and gets identical results from the shared seed. Guests keep their seat if
they refresh. There is no game server and no database. The host has to keep the page open, and a draft can't finish
if someone leaves partway.

Legacy ratings live in each player's browser (localStorage). That's fine for friends, but it is not tamper-proof.
A shared leaderboard would need a server-side table.

## Updating rosters

Edit `CURRENT` in `data.mjs`. Each position is a list of `[name, ovr]`; OL and DST are units:
`[unitName, ovr, "Notable · Players"]`. Every team needs at least one QB, RB, TE, OL, K, DST and three WRs
(the tests check this). OVR values are this game's own estimates on a 0–99 scale, not an official ratings source.

`CURRENT` was checked against ESPN rosters and depth charts on Dec 1, 2026 (Week 13). Players on injured reserve or
no longer with the team are left off; week-to-week injuries stay. Run the roster check again before sharing widely.
