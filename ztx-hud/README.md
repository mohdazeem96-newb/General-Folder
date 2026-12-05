# ZTX HUD: stream overlays for Magic Chess: Go Go

## One-time setup (Windows)

1. Install **Node.js** (the LTS version, 22 or newer) from nodejs.org. Use the default options.
2. Unzip this folder somewhere permanent, e.g. `Documents\ztx-hud`.
3. Double-click **start.bat**. A black window opens and shows your links.
   Keep it open while you stream. Close it when you're done.
   If Windows Firewall asks, click **Allow** (needed for the phone control panel).

## Add the overlays in TikTok LIVE Studio

Add each overlay as a **Link** (web/browser) source:

| Overlay | Link | Suggested size |
|---|---|---|
| Session bar | `http://localhost:3939/overlay.html?w=session` | 1080 × 200 |
| Camera frame | `http://localhost:3939/overlay.html?w=cam` | same size as your camera |
| Prediction / leaderboard | `http://localhost:3939/overlay.html?w=predict` | 460 × 350 |
| Comp strip | `http://localhost:3939/overlay.html?w=comp` | 1080 × 140 |
| Gift challenge pop-up | `http://localhost:3939/overlay.html?w=challenge` | 1080 × 400 |

### Suggested layout (portrait 1080 × 1920)

```
 0-140    keep clear (TikTok shows your name / viewer count here)
 150      Session bar
 360      Camera (580 × 334, 16:9)  |  Prediction / leaderboard
 720      GAME, full width (1080 × 608)  + challenge pop-up on top
 1340     Comp strip
 1480+    keep clear (TikTok chat and buttons cover this on phones)
```

**Camera:** add your camera source first, then put the camera-frame link on top of it,
at the exact same position and size. The frame is transparent inside.
Add `&tag=0` to hide the name plate or `&live=0` to hide the LIVE badge.

See the whole layout with TikTok's covered zones marked:
`http://localhost:3939/overlay.html?w=all&demo&guides`

Backgrounds are transparent. Drag each overlay where it doesn't cover the board.

**Auto-fit:** the session bar, comp strip and side panel stretch to fill whatever box you give them,
and the text scales so nothing is cut off. Just make the box the shape of the space you want filled.
(Add `&fit=0` to turn this off, or `&scale=0.8` for a fixed size instead.)

If your LIVE Studio version has no Link source, use OBS later. The same links work as OBS "Browser" sources.



## Control panel

- On the PC: `http://localhost:3939/panel.html`
- On your phone (same Wi-Fi): use the "phone" link shown in the black window.

Each game:
1. Early rounds: tap **Open voting**. Chat types `!top1`, `!top4` or `!bot4`.
2. Optional: tap **Lock votes** once the game gets obvious.
3. Game ends: tap your placement (1-8). Stats update, and predictions are scored and shown for 15s.

Points: correct `!top1` = 3 points, correct `!top4` / `!bot4` = 1 point. The leaderboard is all-time;
use **Show leaderboard** between games.

Comp: type synergy names once, set targets with 🎯, tap + / − while playing.
Save frequent comps as ★ presets.

## Wheel of Fate and Go Go cards

This is the first section of the control panel:
1. Match starts: tap the Wheel of Fate icon you rolled.
2. After each Go Go card pick in game: type a few letters (e.g. "mage"), then tap the card.
   It appears top right in its colour (orange / purple / blue). Tap ✕ to remove a mistake.
3. Entering your placement clears the Wheel of Fate and cards for the next match.

The side panel beside the camera switches by itself: **prediction** while voting is open,
then **Wheel of Fate and your Go Go cards** during the match, then the prediction **result**,
then the **leaderboard** between matches. Picking your first card also locks prediction votes,
so your cards always show.

Want the Wheel of Fate and cards as a separate source? Use `http://localhost:3939/overlay.html?w=fate` (460 × 350).

New season? Card names, colours and effects are in `public/cards.js` (from mcggdb.com/s8/cards).
Wheel of Fate names are in `public/fates.js`, and the icons are in `public/fate/`.

## Auto-detect (screen reader)

`start.bat` also opens a minimised **"ZTX Vision"** window. About once a second it reads a few small
areas of the game screen with Windows' built-in text recognition (Windows 10/11, nothing to install)
and fills in your overlays by itself:

- **Wheel of Fate**, from the banner at the start of a match
- **Go Go cards**: it reads the offered card names and uses **where you click** to know which one you took
  (the big card shown after picking confirms it)
- **Placement**, from the "You Placed 7th" screen or the winner's "1st" screen

It only looks at the screen and notes mouse clicks: it never clicks, types or touches the game.
The control panel's **Auto-detect** box shows what it saw. If it gets something wrong, fix it in the panel
as usual, or untick "Let the screen reader update my overlays" to turn it off.

- **Black screen warning?** Set the game to borderless / windowed full screen.
- **Testing:** close the normal "ZTX Vision" window, run `vision-test.bat`, play 1-2 games, then send
  the `vision-debug` folder to Claude so the screen areas can be fine-tuned (`vision-regions.json`).

## Automatic helpers

- **Keyboard shortcuts** (work while the game is focused). `start.bat` opens a small minimised
  "ZTX HUD shortcuts" window; keep it open. A beep confirms each press.
  | Keys | Does |
  |---|---|
  | Ctrl + Alt + 1 … 8 | Game finished: record your placement |
  | Ctrl + Alt + Z | Undo last placement |
  | Ctrl + Alt + V / L | Open / lock prediction voting |
  | Ctrl + Alt + C | Gift challenge done |
  Don't want them? Delete the `start "ZTX HUD shortcuts"` line in `start.bat`.
- **Voting opens by itself** when you tap the Wheel of Fate at the start of a match (switch in the
  Prediction section), and locks when you pick your first Go Go card.
- **New day, new session:** the first time you start the HUD on a new day, today's stats start at 0.
  Earlier days are kept in `data.json`.
- **Rank points:** in the Rank section, tick "Add rank points automatically" and enter the points
  for 1st to 8th (minus for losses). After each placement, progress updates by itself. Undo takes them back.
- **Recently picked cards** show first in the Go Go card search.

## TikFinity (gifts and chat)

The HUD listens to TikFinity on `ws://localhost:21213`. Keep the **TikFinity desktop app**
open and connected to your LIVE. The panel header shows `TikFinity: connected` when it works.

- Any gift worth at least the set value (default 30 coins) triggers a random challenge.
  You can edit the challenge list and the value in the panel.
- If it says disconnected while TikFinity is open: run `set DEBUG=1 && node server.js`
  in this folder to see raw events, and send that output to Claude.

Your data (games, leaderboard, presets) is saved in `data.json`. Delete it to start completely fresh.
