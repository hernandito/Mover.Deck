<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="branding/moverlogo-animated-dark.svg">
    <img src="branding/moverlogo-animated.svg" alt="Mover Deck" width="478">
  </picture>
</p>

<p align="center">
  <b>A mover dashboard with a memory, for unRAID.</b><br>
  See what the mover is doing right now, and what it did while you&nbsp;slept.
</p>

<p align="center">
  <img alt="Community Applications" src="https://img.shields.io/badge/Community%20Applications-pending%20review-d45e0b">
  <img alt="unRAID 7.0+" src="https://img.shields.io/badge/unRAID-7.0%2B-f15a2c">
  <img alt="Every run recorded" src="https://img.shields.io/badge/history-every%20run-2ea043">
  <img alt="Read-only towards the mover" src="https://img.shields.io/badge/mover-read--only-555">
  <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-blue">
</p>

<p align="center">
  <a href="https://www.buymeacoffee.com/hernandito" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" width="122" height="34"></a>
</p>

---

<p align="center">
  <img src="screenshots/screenshot-history.png" alt="Mover Deck while the mover is idle: Last run, Last 9 days, Run history and Waiting on cache" width="900">
</p>

## What it is

The mover usually runs in the middle of the night, and unRAID shows little more than "Moving". Mover Deck adds a **Mover** tab that shows the mover live, and keeps a record of every run so you can look back at any time: how long it took, how fast it went, what it moved and to which drive, and what it left on the cache and why.

## Features

### While the mover runs
- **Moving now** - the file being moved, from which pool to which disk, with its progress and time left.
- **Speed graph** - array write speed over the last 15 minutes, with a green **files per second** line, so a run of many small files never looks stalled at 0 MB/s.
- **This run** - files and data moved so far, and the files just moved.
- **Next up** - the mover's queue.
- **Drive cage** - read and write on every drive, with the apps using them.

### History
- **Every run is recorded**, scheduled runs overnight included. A small recorder follows the mover's own schedule; a run it missed is rebuilt from the mover's log.
- **Last run** - a summary with its speed graph.
- **Last days chart** - the data moved by each run and its average speed, over the days you keep (9 by default).
- **Run history** - every run you keep (3, 7, 9, 14 or 30 days).
- **A page for each run** - its speed graph, the files grouped by folder, the drive each one went to, and what was not moved and why (in use, or already on the array).
- Stored in appdata, gzipped, a few KB per run. The history is never written to the flash drive.

### Waiting on cache
- What is still on each cache pool, and why.
- The **next scheduled run**, with an estimate of how long it will take.
- Each pool's space: what stays there for good (shares set to stay on it), what is waiting, other files, and free space.

### Left on the cache: "why didn't this move?"
Shown only while the mover has left files on a cache pool, with the reason in plain words. These are the real reasons a file stays on the cache; the mover runs as root, so file permissions never stop it.
- **Already on the array.** The mover never overwrites, so a file that exists on both stays on the cache every run (often artwork or .nfo files rewritten by a scraper). After each run Mover Deck compares each one with its array copy, by size and date: **identical**, **newer on the cache** or **newer on the array**.
  - With **Fix files left on the cache** on (Options, off by default): **Remove** identical copies (both are read and must match byte for byte), **Replace** older array copies with the newer cache copy (copied, checked byte for byte, swapped in, and only then removed from the cache), or **Look at them** to compare the two copies side by side (pictures and text files are previewed) and keep either one, file by file. Every action opens a window that says what will happen and what can't be undone, and nothing runs while the mover does.
- **In use, run after run**: files a program kept open 3 runs in a row (a torrent seeding from the cache, for example), with the program or container that held them, and **Check again now**.
- **Couldn't be moved**: the mover's own reason, such as no space left on the array drive.
- **Files the mover will never move**: for shares set to move from a pool to the array, files sitting where the mover never looks (on another pool, or in a folder whose name differs only in upper/lower case).
- **Why didn't a file move?** A short checklist of the usual reasons (share settings, open files, apps writing to `/mnt/cache` directly, Mover Tuning rules, full drives), linked from the files waiting on the cache.
- **Leave it** stops mentioning a file without touching it. Run history tags each run that left files behind, and an optional **unRAID notification** tells you when something new is left.

<p align="center">
  <img src="screenshots/screenshot-left.png" alt="Left on the cache: files already on the array with Remove, Replace and Look at them, and folders the mover will never move" width="900">
  <br><sub>Left on the cache (the folders the mover will never move are examples)</sub>
</p>

### Options
- **Hide the Mover tab** from the menu bar. Mover Deck stays under **Settings → Utilities → Mover Deck**.
- **A Mover Deck button beside Move** on the Main page.
- **How long to keep the history.**
- **Notify me** when a run leaves something new on the cache.
- **Fix files left on the cache**: shows Remove and Replace for files that are also on the array (off by default).

<p align="center">
  <img src="screenshots/screenshot-main.png" alt="The Mover Deck button beside Move in the Array Operation section of unRAID's Main page" width="700">
  <br><sub>The Mover Deck button beside Move, on the Main page</sub>
</p>

### Light on the server
While the mover is idle the page checks every 10 seconds and skips the expensive checks that only matter during a run. Mover Deck only ever reads what the mover does: it never starts, stops or changes it. It changes files only when you use **Fix files left on the cache** (off by default), and only after you confirm.

<p align="center">
  <img src="screenshots/screenshot-live.png" alt="Mover Deck while the mover runs: This run, Moving now, the speed graph, Just moved and Next up" width="900">
  <br><sub>While the mover runs</sub>
</p>

<p align="center">
  <img src="screenshots/screenshot-run.png" alt="One run in Mover Deck: its speed graph, the files it moved grouped by folder, and where they went" width="900">
  <br><sub>One run, opened from Run history</sub>
</p>

## Install

> **Community Applications: pending review.** Mover Deck has been submitted to Community Applications and is waiting for approval. Until it is listed in **Apps**, install it by URL as below; it updates the same way either way.

In **Plugins → Install Plugin**, paste:

```
https://raw.githubusercontent.com/hernandito/Mover.Deck/main/mover.deck.plg
```

Requires unRAID 7.0 or later.

**Coming from Mover Dashboard?** Mover Deck does everything it does. Both add a Mover tab, so remove Mover Dashboard under **Plugins** once Mover Deck is installed. Your old run history (appdata/mover.dashboard) is not removed by either plugin.

## Credits

Mover Deck is based on **[Mover Dashboard](https://github.com/RapidMark/unraid-mover-dashboard) by RapidMark**, which built the live view: the file being moved, the queue, the drive cage and the speed graph. Thank you!

Mover Deck adds the run history, the details page for each run, the chart of recent days, Waiting on cache, the options, and a new layout.

Both are released under the MIT licence (see [LICENSE](LICENSE)).

## Support

- **Questions, help and discussion:** the [Mover Deck thread on the unRAID forum](https://forums.unraid.net/topic/201605-plugin-mover-deck-watch-the-mover-live-and-see-every-run-it-made-while-you-slept/).
- **Bug reports and requests:** [GitHub issues](https://github.com/hernandito/Mover.Deck/issues).
