# Morshu Sentence Mixer

Morshu sentence-mixes your stream: chat, follows, donations, subs, raids, goals and your own timed messages, as an OBS browser source.

Every sound is a slice of Morshu's two original lines ("Lamp oil? Rope? Bombs?…" and "Sorry Link, I can't give credit…"). There's no AI or synthetic voice. The engine is a JavaScript port of [MorshuTalk](https://github.com/n0spaces/MorshuTalk) by n0spaces, and it picks the same audio segments as the original Python program (see [Tests](#tests)).

It's a static site with no server and no build step, so it can be hosted free on GitHub Pages.

## Pages

| Page | What it's for |
|---|---|
| `index.html` | Setup page: connections, events, custom messages, look, voice and speed. Includes a live preview, **Test Current Settings**, and **Generate Browser Source Link**. |
| `overlay.html#c=…` | The browser source. All settings live in the link itself (the `#…` part, which browsers never send to the server). Add `&debug=1` to the link to see a connection log on screen. |

## Hosting on GitHub Pages (free)

1. Create a new public repository on GitHub, e.g. `morshu-mixer`.
2. Upload everything in this folder. The site needs `index.html`, `overlay.html`, `favicon.png`, `css/`, `js/`, `assets/` and `.nojekyll`. `tools/` and `tests/` are optional.
3. Open the repo's **Settings → Pages**, set **Source** to "Deploy from a branch", choose the `main` branch and the `/ (root)` folder, then Save.
4. After a minute your setup page is live at `https://<your-username>.github.io/morshu-mixer/`.

To try it locally instead, run `python -m http.server 8000` in this folder and open <http://localhost:8000>. Opening `index.html` straight from disk won't work, because browsers block module scripts on `file://` URLs.

## Adding Morshu to OBS

1. On the setup page, click **Generate Browser Source Link**, then **Copy link**.
2. In OBS: **Sources → + → Browser**, paste the link into **URL**, and set the width and height to the canvas size shown on the setup page (800 × 500 by default).
3. Tick **Control audio via OBS** to give Morshu his own volume slider in the audio mixer.
4. Whenever you change settings, generate a new link and paste it into the source again.

Tips:
- Double-clicking Morshu in OBS's **Interact** window skips the line he's saying. Mods can type `!morshuskip` in chat to do the same.
- **The link contains your tokens/keys.** Don't show it on stream or share it.

## Connecting platforms

### Twitch

- **Chat, subs, resubs, gift subs, raids and bits:** enter your channel name. No login needed (it reads chat anonymously, like a viewer).
- **Follows, creator goals, hype trains and charity donations** need a Twitch login:
  1. Register an app at <https://dev.twitch.tv/console/apps/create> (free). Pick Category "Broadcaster Suite" and Client Type "Public".
  2. Set the app's **OAuth Redirect URL** to the exact URL the setup page shows (your GitHub Pages URL). For local testing you can add `http://localhost:8000/` as a second URL.
  3. Paste the **Client ID** into the setup page and click **Connect Twitch**.
  4. Log in as the broadcaster. Goals, hype trains and charity events only work with the broadcaster's own login, while follows also work with a moderator's.
  - Twitch logins from this flow last about 60 days. When yours expires, the setup page and the debug log say so: click **Reconnect** and generate a new link.

### YouTube

1. In [Google Cloud Console](https://console.cloud.google.com/apis/library/youtube.googleapis.com), create a project and enable **YouTube Data API v3**.
2. Go to **Credentials → Create credentials → API key**. Restricting the key to the YouTube Data API is recommended.
3. Paste the key and your channel (`@handle` or `UC…` ID) into the setup page. Morshu finds your live stream automatically and checks again every minute until you go live. If he can't find it (for example on an unlisted stream), paste the live video link instead.

What you get: chat, Super Chats and Super Stickers (as donations), new members (as subs), membership milestones (as resubs), gifted memberships, and subscriber-count milestones.

**Quota:** the free key allows 10,000 units a day, and each chat check costs 5. At the default 10-second interval that covers about 5.5 hours of live chat per day. Raise the interval for longer streams; the setup page shows an estimate.

### Donation services

- **Streamlabs:** Dashboard → Settings → API Settings → API Tokens → *Socket API Token*.
- **StreamElements:** Dashboard → avatar → Channel settings → Show secrets → *JWT Token*.

YouTube Super Chats and Twitch charity donations arrive through those platform connections.

## Features at a glance

- **Events:** chat (every message, or only `!command` messages, or only channel-point redemptions; filter by role, first-time chatters, cooldowns), follows, donations (with a minimum amount), bits, subs/resubs/gifts/community gifts, raids (with a minimum viewer count), Twitch goals and hype trains, and milestones (e.g. "every 10 new followers", or "at 1000, 5000 YouTube subs"). Every line has its own **delay** in seconds, counted from the event.
- **Custom messages:** repeat every N minutes, say at a time of day, say once after start-up, or respond to a chat command, a keyword, or every N chat messages. Each one can have its own delay too.
- **Filters:** links become "link" (configurable), Twitch emotes are removed, bot accounts and `!commands` are ignored, there's a list of words to drop (for 7TV/BTTV emote names), and censored words become Morshu's "mmm".
- **Look:** transparent, solid-color or image background (Morshu's effects never touch it); size, position and mirroring; separate **idle** and **active** states (brightness, size, X/Y movement, opacity); transition time and easing; how long he stays after talking; an optional hop; and two presets: **Jump into frame** (idle 25% darker, active at normal brightness, 4% bigger, with a quick hop up and back down) and **Fade in** (invisible until he has something to say, fades in, says it, fades out). Optional captions too.
- **Voice:** speed from 0.01× to 2× (slider in 0.1 steps plus a number box that takes two decimals), either keeping Morshu's pitch (WSOLA time-stretch) or tape-style; volume, pause lengths, a delay before filled-in `{variables}`, maximum message length, queue size, and alerts-before-chat.
- **Test Current Settings:** says your own text from the message box, or a simulated event of any alert type, picked in the **Simulate** drop-down. The simulated chat message runs Morshu's two signature lines through your chat template, alternating between them. While he talks, the button pauses and resumes him.

## How the sentence mixing works

The same pipeline as MorshuTalk:

1. **Text → phonemes:** numbers are expanded ("$25.50" → "twenty-five dollars, fifty cents"), then each word is looked up in the CMU Pronouncing Dictionary (the same copy `g2p_en` uses). Unknown words, like most usernames, go through the NRL letter-to-sound rules.
2. **Phonemes → Morshu audio:** for each word, the mixer finds the longest runs of phonemes that Morshu actually says in his two lines and uses those clips. When there's no run, it picks the single-phoneme clip whose neighbouring sounds match best. Sounds Morshu never makes are swapped for close substitutes (e.g. "SH" → "CH").
3. **Animation:** each clip remembers where it came from in the original 10 fps video, so the sprite frames follow the audio.

Intentional differences from MorshuTalk, all limited to pronunciation:

- **Morshu's own words** (you, want, it, as, can't, credit, back, you're, little, richer) are played whole from his lines. Their positions are in `js/engine/words.js`.
- **"Rupee" and "rupees"** are read as "ruby" and "rubies", the way Morshu says them.
- **Homographs** ("read", "live") use a small context heuristic instead of NLTK's part-of-speech tagger.
- **Hyphenated words** ("twenty-five") are looked up piece by piece instead of being guessed letter by letter.
- **NRL rules** match left context the way the original NRL paper intended, which fixes silent-E words like "pokimane". Set `options.NRL_FAITHFUL = true` in `js/engine/g2p.js` to get MorshuTalk's rule matching back; it also turns off the two word rules above.

## Tests

```sh
node tests/app.test.mjs        # IRC parsing, event routing, filters, milestones, link encoding, rendering
node tests/parity.test.mjs     # JS mixer vs. the original Python MorshuTalk (needs tests/reference.json)
```

`tests/reference.json` is generated from the original Python program by `tests/make_reference.py`. That script needs the `../MorshuTalk` folder and its requirements, plus `audioop-lts` on Python 3.13+. Random segment choice is pinned so both programs must pick exactly the same audio clips.

`tools/build_assets.py` regenerates `assets/` from the original MorshuTalk folder and `g2p_en`.

## Known limitations

- **YouTube:** Google's documentation doesn't say clearly whether reading live chat works with only an API key. Most overlays do it this way, but if the YouTube status reports a permission error, please open an issue. The YouTube API also has no events for raids or new channel subscribers; subscriber milestones come from the public subscriber count, which YouTube rounds.
- **Twitch follows, goals and hype trains** need the login described above. Chat-based events don't.
- Settings live in the link, so an uploaded background image makes the link longer. Images are shrunk automatically, and "Image URL" keeps the link short.
- "This stream" milestone counts are kept in the browser source's storage and reset after 6 hours without activity.

## Credits and licenses

- Sentence mixing engine, phoneme timings, `morshu.wav` and the sprite frames come from [MorshuTalk](https://github.com/n0spaces/MorshuTalk) © 2021 Matt Schwartz (n0spaces), MIT.
- Number expansion and homograph table: [g2p_en](https://github.com/Kyubyong/g2p), Apache-2.0.
- Pronunciations: [CMU Pronouncing Dictionary](http://www.speech.cs.cmu.edu/cgi-bin/cmudict), BSD-style license.
- Letter-to-sound rules: [p5-NRL-TextToPhoneme](https://github.com/greg-kennedy/p5-NRL-TextToPhoneme) (Unlicense), after Elovitz et al., NRL Report 7948 (1976).
- Morshu and his lines are from *Link: The Faces of Evil* (1993). This is a non-commercial fan project with no affiliation to Nintendo or Philips.

This project's own code is MIT licensed (see `LICENSE`).
