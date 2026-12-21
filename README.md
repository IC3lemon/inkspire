# inkspire

A small animation studio that runs in the browser and tries to feel like paper. Draw with a pen tablet, a finger or a mouse, flip through your pages, put sound under them, and send the film out as a video. Or leave it still: one drawing, or a comic of panelled pages with words in balloons. If you want company, open a room and draw in the same film together.

```
npm install
npm run dev
```

Needs Node 22.18 or newer, and a browser with WebGL2 and WebAssembly SIMD, which current versions of the big ones have. So far it has only been tested in Chrome.

## Using it

The first sheet is already on the desk, so just draw. `W` gives you the next one, `Space` plays. The tools lie along the edge and each drawing is a little sheet under a clear plastic rule. The desk sits under a window with a tree outside it. The light through the leaves follows your clock as it moves, from cool light at dawn to white at noon and gold and rose in the evening, and every shadow on the desk creeps round with the sun. Dusk falls slowly: the room goes blue, the lamp comes up, and the moon takes over the window; dawn undoes it. Now and then a breeze goes through the tree and the leaves' shadows stir. Settings → Light can keep the window or the lamp instead.

| | |
|---|---|
| `B` `E` `F` `G` `S` `V` `T` `C` `I` | brush, eraser, fill, shape, lasso, move, lettering, camera, pick a colour. Tap to switch, or hold one while you use it and let go to spring back |
| `S` then draw round something | lassos it and picks it up: drag it to move it, the corners size it, the knob on top turns it, `Alt`-drag carries off a copy. `Enter` sets it down, `Esc` puts it back |
| `T` then touch the page | type words where they go, in a hand, comic, plain or book face, bold or outlined. `Ctrl+Enter` sets them, held up to move, size and turn like a lasso; `Esc` throws them away |
| `C` | the camera: drag its frame to move it, a corner to bring it closer, the knob to turn it. Each change keys this frame; go to another frame and frame it again and the camera travels between (smooth, steady, snap or cut), with shake if you want it. Keys sit on the rule and slide along it. `Shift+C` looks through the camera, and exports always do |
| `1`–`9`, `[` `]` | brushes, brush size |
| `Q` or right click | colours and brushes at the pen |
| `W`, `Shift+W` | new drawing, new drawing copied from this one |
| `A` `D`, `←` `→` | by drawing, by frame |
| `=` `-` | hold a drawing longer or shorter |
| `Shift+1` `2` `3` | on ones, twos, threes |
| `O` | onion skin. Drag the red and blue dots under the rule to show more or fewer pages |
| `Ctrl+C` `Ctrl+V` | copies the selection if there is one, otherwise the frames |
| `Space`+drag, `R`+drag, wheel | pan, turn, zoom. `Alt`+wheel or `Alt+[` `Alt+]` turn in steps, a tap of `R` straightens. `0` fits the page, `M` mirrors the view. The dial at the edge of the desk does the same with a mouse |
| `\` | hides everything but the paper |
| `Shift+F` or `F11` | full screen |
| `?` | every key, and settings |

On a touch screen two fingers pan, zoom and turn. A two-finger tap undoes and a three-finger tap redoes. Once a pen has been used, fingers only move the page.

*Together* opens a room and gives you its link: everyone who opens it draws in the same film, and sees where the others' pens are. *Notes* (or `/`) passes short written notes around the room, and *Mic* lets you talk; the browser asks for the microphone only when you press it.

Drop sound, pictures or an image sequence anywhere on the window. Films save themselves in the browser. *Film file (.ink)* in the export panel makes a copy you can keep or pass on.

### Drawings and comics

*Shelf → Start a new* makes a film, a drawing or a comic, and *Settings → This film* can turn one into another.

- A **drawing** is one page, with layers but no frames, and exports as a PNG, JPEG or WebP at a quarter of its size up to twice it, with or without its paper.
- A **comic** is pages, each its own drawing on every layer. `W` (or *New page*) starts the next page, `Shift+W` a copy of this one, and `A` `D` turn them. *Panels*, beside the page count, lays panels out on the page from fourteen layouts, on this page or every page, and sets the gutter, margin, border, corners and colours. Strokes stay inside the panel you start them in; start one in a gutter to draw across panels, or turn this off under *Panels*.
- **Lettering** in a comic goes on its own Words layer, above the panels, so it can sit across a border. *Balloon* in the lettering strip puts the words in a speech, thought, shout or whisper balloon, or a caption box, with its tail pointing any of eight ways.
- A comic exports as a picture of each page (in a zip), one long strip of every page one under another, or a PDF.

## Putting it on the web

**Solo, on any static host.** `npm run build` and upload `dist`. The workflow in `.github/workflows` does this for GitHub Pages on every push to `main`. Set *Settings → Pages → Source* to *GitHub Actions* once.

**On your own computer.** Drawing together needs the small Node server, which also serves the app:

```
npm ci
npm run build
npm start
```

Open http://localhost:3000. Others on the same Wi-Fi can open `http://<this computer's address>:3000` (on Windows, `ipconfig` shows it as the IPv4 address) and join your rooms; allow Node through the firewall when asked. Over plain http the app can't install for offline use and Copy can't reach the clipboard, and everything else works.

Or with Docker:

```
docker build -t inkspire .
docker run -p 3000:3000 -v inkspire-rooms:/data inkspire
```

**On a server, with https.** `deploy/` runs the app and Caddy, which gets and renews the certificate on its own. On any Linux machine with Docker, reachable on ports 80 and 443 at a host name:

```
git clone https://github.com/IC3lemon/inkspire.git
cd inkspire/deploy
echo "DOMAIN=your.host.name" > .env
docker compose up -d --build
```

`deploy/update.sh` pulls the latest and restarts; rooms are kept in a Docker volume. To have the GitHub Pages copy use this server for rooms, set the repository variable `VITE_SERVER` to `https://your.host.name` (*Settings → Secrets and variables → Actions → Variables*) and run the Pages workflow again.

| Variable | Default | |
|---|---|---|
| `PORT` | `3000` | |
| `ROOMS_DIR` | `./rooms` | where rooms are kept |
| `ROOM_DAYS` | `60` | untouched rooms are deleted after this many days, `0` keeps them |
| `FEED_DIR` | `ROOMS_DIR/feed` | where showcase posts are kept |
| `FEED_MAX_MB` | `5000` | the showcase takes no new posts once it holds this much |
| `ADMIN_TOKEN` | none | lets whoever has it take any showcase post down. Unset, only the people who posted can |
| `VITE_SERVER` | same site | at build time: the address of the inkspire server somewhere else, for rooms and the showcase |

There are no accounts. Anyone with a room's link can draw in it.

## Showcase

*Showcase*, along the top, is a feed of what people have posted: films play, without sound until asked, while they're on screen, a comic's pages turn sideways, and each browser can like or dislike a post. *Export → Post to the showcase* draws a film out as a short video (up to 20 seconds, 720 px on its longest side, MP4 or WebM where the browser can't make MP4), a drawing as a picture and a comic as its pages (up to 24, 1600 px on the longest side, WebP or JPEG), and posts it with a title and your name. A link to one post is the app's address with `?post=` and the post's id; *Link* under each post copies it.

The showcase lives on the inkspire server, next to the rooms, one folder per post. The browser that posted something keeps the key that takes it down, and *Take down* shows only there. Anyone can report a post; once three different people have, it's out of the feed. Posting, voting and reporting are limited per address, a post can be up to 15 MB, and the whole showcase up to `FEED_MAX_MB`. With `ADMIN_TOKEN` set, any post can be taken down from anywhere:

```
curl -X DELETE -H "x-admin: $ADMIN_TOKEN" https://your.host.name/api/feed/<id>
```

## How it works

- **`engine/`** is the paint engine: AssemblyScript compiled to a 32 KB WebAssembly module with SIMD. Brushes, paper grain, smudging, fill, selection and transforms all happen here, on 64 × 64 tiles. It's deterministic, so a stroke replayed on another machine gives the same pixels.
- **`src/gpu/`** puts the tiles on screen with WebGL2: layers, blending, onion skin and effects. It only redraws when something has changed.
- **`src/core/`** is the film itself. Documents are never modified, only replaced, so undo is a pointer swap, and saving and syncing find out what changed by comparing references. `camera.ts` is the camera: keys, the curves between them, shake, and the sums that take its frame to the page. A comic is the same document with a page to a frame; `panels.ts` lays the panels out, and `src/comic.ts` draws them and keeps strokes inside them.
- **`src/net/`, `server/`** are rooms. Edits travel as patches of the pixels that changed, so two people drawing over each other both keep their lines.
- **`src/ui/`** is the interface, in Preact. The tools on the desk are small height maps, shaded and inked in code (`objects.ts`), the desk and its light are a shader (`src/gpu/table.ts`), which way the light falls at each hour is `src/sun.ts`, and the typeface is drawn by `scripts/lettering.py`, which only has to run again if you change a letter.

`npm test` covers the engine, the film format, comics, merging, the room server and the showcase.
