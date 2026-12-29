# Palworld Discord Bot

A private Discord bot that lets a trusted role start, stop, and reboot your own **Palworld** dedicated server from Discord. This is designed for players that use the Palworld dedicated server on their own machine, and want friends to be able to start or stop it without the host being around. As long as the PC is on and this app is running, your night shift friends can catch up on the grind.

This isn't a public bot you invite; it's code you run on the PC that hosts your server.

---

## Commands

All commands require the `palserver` Discord role. Commands marked *(admin)* require the `palserver-admin` role instead (configurable via `PALSERVER_ADMIN_ROLE_NAME`); admins can also use all base commands.

| Command | What it does |
|---|---|
| `/palstatus` | Show server state + player count |
| `/palplayers` | List connected players and their userids — the id `/palkick`, `/palban` and `/palunban` take |
| `/palstart` | Start the server |
| `/palstop` | Gracefully stop (only when 0 players online) |
| `/palbounce` | Graceful stop, wait, then restart — a clean reboot |
| `/palhelp` | List all commands |
| `/palannounce` | Broadcast a message to in-game chat *(admin)* |
| `/palsave` | Force a world save *(admin)* |
| `/palkill` | Stop the server even with players online — saves and shuts down cleanly, force-kills only if that fails *(admin)* |
| `/palkick` | Kick a player from the server by userid *(admin)* |
| `/palban` | Ban a player from the server by userid *(admin)* |
| `/palunban` | Lift a ban on a player by userid *(admin)* |
| `/palperf` | Server FPS trend from the current uptime window *(admin)* |

It also **auto-stops** the server after it's been empty for a while, and shows live server status as the bot's Discord presence — including a transitional "STARTING" or "RESTARTING" label while a boot or reboot is in flight.

### Announcements

Set `ANNOUNCE_CHANNEL_ID` and the bot posts a short line there whenever the server is started, stopped, rebooted or killed, when it auto-stops an empty server, and when a scheduled restart runs.

If that's the same channel your commands are run in, the bot **skips** the announcement for those commands — the command's own reply already told that channel what happened, so a second message is just a duplicate. Point `ANNOUNCE_CHANNEL_ID` at a *separate* channel to get both. Tray actions and the background monitor have no channel of their own, so they always announce.

### How starting works

After a start or restart brings the server up, the bot waits out a quiet `START_SETTLE_MS` window (60s by default, 0 disables) before the command reply and the announce-channel post go out. Players who pile in the second the server answers tend to hit warm-up bugs (pals stuck in the floor), so the bot gives the server a moment before telling anyone it's up. The command's reply deliberately does **not** update when the server comes up — any change at that moment would timestamp the settle window for everyone reading the channel, and they may be exactly the race-joiners the window exists to hold back. The reply just keeps showing its last progress state until the final message lands after the wait, and the bot's presence keeps reading "STARTING" (or "RESTARTING") the whole way through. Nothing reveals the server is joinable until the reply and announcement go out.

If the pre-start SteamCMD check (`UPDATE_ON_START`) actually installed a new server build, the reply and the announcement both say so and remind players to update their own game clients before joining.

With `DEDUPE_CHESTS_ON_START=true`, the bot then cleans up the world save. Some treasure chest spawners (seen on Oil Rigs) stack a new chest on the old one at every reset, and one spot can pile up thousands of them, which bloats the save and makes the server hitch. `palbot-save-cleanup.exe` (in each release; keep it beside the bot's exe) removes the duplicates, keeping one chest per spot. It replaces the save only after verifying the result and backing it up to `world-backups` in the server folder, and logs to `logs/save-cleanup.log`. If anything fails, the server starts on the save as it was. Its source is in [`tools/save-cleanup`](tools/save-cleanup), under the GPL-3.0 rather than MIT because it bundles a GPL save decompressor.

An optional `PRE_START_CMD` runs right after that, while the server is still stopped, for host-side maintenance such as cleaning up the world save. It is best-effort like the update: a failure is logged to `logs/prestart.log` and the server starts anyway.

### How stopping works

`/palstop` and `/palbounce` are polite: they refuse while anyone is online, save the world, wait `SAVE_SETTLE_MS` for that save to land on disk, and only then shut the server down. If someone joins during that settle window the stop aborts.

`/palkill` is the override. It never refuses — it works with players connected — but it is not a blind kill either: it saves and asks the server to shut down first, waits up to `STOP_TIMEOUT_MS` for it to actually exit, and only force-kills if that doesn't take (or if the server's REST API is already wedged, in which case it kills immediately). "Actually exited" means the REST API has gone quiet *and* no server process is left running.

> Force-killing works by image name, so **`START_CMD` must point at `PalServer-Win64-Shipping.exe`**, not the top-level `PalServer.exe` launcher — killing the launcher would leave the real server running. The bot refuses that configuration rather than pretending the kill worked.

### Scheduled auto-restart *(optional, off by default)*

Set `AUTO_RESTART_ENABLED=true` in your `.env` and the bot reboots the server every `RESTART_INTERVAL_HOURS` of uptime (default 6, minimum 1). It warns in-game at **30, 20, 10, 5, 3, 2 and 1 minutes** before the restart, then saves the world and shuts the server down cleanly — with players online if need be — force-killing it only if the clean shutdown doesn't take. The warning schedule is fixed. A restart that fails isn't retried until a full interval has passed.

To restart sooner only when the server is actually struggling, set `RESTART_BELOW_FPS` (default 0, off). Once the server has been up 3 hours, FPS staying below that number for 30 minutes straight starts the same countdown early; a brief dip doesn't. `RESTART_INTERVAL_HOURS` then acts as the latest a restart can happen. For example, `RESTART_INTERVAL_HOURS=8` with `RESTART_BELOW_FPS=100` suits a server that normally runs at 120. Check `/palperf` for your normal FPS before picking a number.

### Performance log

While the server is up, every monitor poll (~10 minutes) appends one row to `logs/fps.csv` — timestamp, uptime, server FPS and player count, all read from the same sample. The log is a **running history across restarts**: whenever the uptime column goes backwards, a new server session began. `/palperf` summarizes only the latest session. It's plain CSV — copy it out and open it in a spreadsheet whenever you want to plot it yourself.

`/palperf` reads that file and summarises it in Discord: average, min and max FPS, average and peak players, and — once there's more than two hours of data — the first hour compared against the most recent one. That comparison is the point. FPS falling as players join is ordinary load; FPS falling while the player count stays flat is what a memory leak looks like.

---

## Install

You need: **Windows 10/11**, a Palworld dedicated server, its REST API enabled, and a Discord bot (with a `palserver` role for your admins).

Enable the REST API in your Palworld settings:
```ini
RESTAPIEnabled=True
RESTAPIPort=8212
AdminPassword=your_admin_password
```
> The REST API authenticates with your `AdminPassword`. Keep it bound to `127.0.0.1` — never expose it to the internet.

Then:

1. **Download** `exos-palworld-bot.exe` from the [Releases](../../releases) page and drop it in a folder. If you'll turn on the duplicate-chest cleanup (`DEDUPE_CHESTS_ON_START`), put `palbot-save-cleanup.exe` from the same release in that folder too.
2. **Create a `.env`** in that **same folder**: copy [`.env.example`](.env.example), rename it to `.env`, and fill in your values (Discord token, server path, REST API login). `.env.example` documents every setting.
3. **Run it** — double-click the exe. It runs silently in the background with a **system tray icon** (no console window); the bot logs in and registers its commands automatically. Right-click the tray icon to open logs, start/stop/reboot the server, force-kill it, or quit.

That's it. To update, download a newer exe and replace the old one — your `.env` stays put.

> If the window flashes and closes, you're missing a `.env` next to the exe. The bot now prints a clear message telling you so.

Your server path goes in `.env` like this — point it at the **Shipping** binary, not `PalServer.exe` (see [How stopping works](#how-stopping-works)), and wrap the whole value in single quotes:
```
START_CMD='"C:\Program Files (x86)\Steam\steamapps\common\PalServer\Pal\Binaries\Win64\PalServer-Win64-Shipping.exe" -USEALLAVAILABLECORES -NoAsyncLoadingThread'
START_CWD=C:\Program Files (x86)\Steam\steamapps\common\PalServer
```

---

## For developers

Run from source (Node.js 18+):
```bash
npm install
npm run dev
```
Build the exe yourself:
```bash
npm run build   # -> dist/exos-palworld-bot.exe
```
Cut a release: push a `v*` tag and GitHub Actions builds the exe and attaches it to a Release.
```bash
git tag v1.1.0 && git push origin v1.1.0
```
