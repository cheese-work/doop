# S4 real-path harness, items 3 to 8 (CHE-13190)

Plan CHE-13044 r2, section "X99 real-path check (S4, required evidence)". Items 1 and 2 stay with
`tests/mountRealComposeBrowser.test.ts` (CHE-13067).

Each script starts this checkout's production server (`withLocalDoop`, so run `bun run build` first) on a temp
database, with `MOUNT_UPSTREAM_URL` set to a real Compose mount host, and drives the full app in Chrome through its
own UI: the zoom pill's typed percent, the `V` and `H` keys, a click on the frame title, the Inspector's Export
button. No mock and no store access. It runs at both S4 windows (1920 x 1080 and 2560 x 1440) with
`--force-device-scale-factor=2`, prints the measured values as JSON with the head SHA and the Chrome version, and
exits 1 when a criterion fails.

| Item           | Script                 | Pass rule                                                                                                                                              |
| -------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 3 pan          | `item3-pan.ts`         | 400%, 800%, 1600%: 0 iframe loads, 0 `/tile?`, no more blank 32 px cells in the burst than at rest                                                     |
| 4 export       | `item4-export.ts`      | 334% PNG is frame x scale, SSIM 0.98 or more vs the 100% PNG, crop the same after                                                                      |
| 5 pointer      | `item5-pointer.ts`     | Select overlay within 2 px at 334%, same node as at 100%; Hand click reaches the mount within 2 dp                                                     |
| 6 back to 100% | `item6-back-to-100.ts` | crop cleared, SSIM 0.98 or more vs before; keep-alive picture after a first load while zoomed                                                          |
| 7 memory       | `item7-memory.ts`      | 12 stacked mounts, 1600% and 334%: 48 MP, GPU RSS growth 512 MB, no `webglcontextlost`, no blank stage; again with `--force-gpu-mem-available-mb=1024` |
| 8 fallback     | `item8-webkit.ts`      | iPhone Safari user agent: `/tile?` requests and tile elements above the threshold, no live crop                                                        |

```sh
bun run build
DOOP_REAL_MOUNT_UPSTREAM_URL=http://127.0.0.1:18910 sh scripts/mount-zoom-s4/run-all.sh
# one item, one window:
S4_ONLY_WINDOW=1920x1080 npx tsx scripts/mount-zoom-s4/item5-pointer.ts
```

Environment: `DOOP_REAL_MOUNT_UPSTREAM_URL` (default `http://127.0.0.1:18910`), `DOOP_REAL_MOUNT_URL` (default
`/api/mounts/apps/showcase/main/?preview=MediaPlaybackShowcase`), `DOOP_REAL_MOUNT_VIDEO_RECT` and
`DOOP_REAL_MOUNT_ANIMATION_RECT` (frame dp), `S4_WINDOWS`, `S4_ONLY_WINDOW`, `S4_BLANK_COLOR`, `CHROME_PATH`,
`CHROME_NO_SANDBOX`. Item 7 reads the GPU process RSS from `/proc`, so it runs on Linux only.

The pure parts (SSIM, pixel difference, blank cells, crop cost, `/proc` parsing, pan plan) are unit-tested in
`tests/mountZoomS4Lib.test.ts`. The browser parts need a Chrome and the mount host and are not part of CI.

Cleanup: the rig removes its temp database and download directory. Record `df -B1` before and after a run.

## Environment knobs

- `S4_ONLY_WINDOW=1920x1080|2560x1440` runs one window; `S4_ITEM7_ONLY=plain|capped` runs one half of item 7.
- `S4_CHROME_ARGS` replaces the default GPU flags; `S4_DUMP=<dir>` makes item 6 write its before and after PNGs.
- `MEASURE_HEALTH_TIMEOUT_MS` raises the server health wait (default 90 s) on a loaded host.
- Item 3 samples the compositor with `Page.startScreencast` and fails on a median gap above 200 ms or under 90% of the planned travel. Item 6 part B fails until the mount host answers `host:captureSnapshot` (CHE-13211).
