# Weather mood

Weather mood draws a painted landscape for the weather where you are behind the start page (the
empty view, a New tab), in place of the arcade: rice terraces in sun, a basalt coast under cloud,
a Himalayan valley in snow, a rainforest in rain, and, from sunset to sunrise whatever the sky,
an oryx on a dune crest under the moon. It is a plugin, off by default, because it asks a service
on the internet for the weather.

## How it works

- **The landscapes are the owner's design system's** (`design-system/atmosphere/weather-mood/`,
  v3.5.0): one WebGL 2 scene per weather, ray marched once, painted once with a Kuwahara filter,
  then composited every frame with its motion and an ordered dither on a 2px grid. The binder and
  its five shader modules are copied into `renderer/landscape/` with only their imports changed and two framing options added;
  the design system holds their rules and tests, so a change is made there first and copied here.
- **The place** is the `place` setting (machine-local), or, left empty, the city of this machine's
  time zone (`Europe/Copenhagen` is Copenhagen): close enough for the weather, and it asks nothing
  of the operating system or of an IP lookup.
- **The weather is Open-Meteo's** (open-meteo.com, free and without a key). Main geocodes the
  place once, then asks the forecast for the weather now and the sunrises and sunsets of
  yesterday, today and tomorrow (`main/open-meteo.ts`). It is told the place name and its
  coordinates, and nothing else. A reading is used again for 15 minutes per place, and one request
  runs at a time per place, however many tabs ask.
- **The sky of a WMO code** (`shared/weather.ts`): clear to partly cloudy is sunny, overcast and
  fog cloudy, drizzle, rain, showers and thunder rainy, snow snowing. Night is any moment outside a
  sunrise-to-sunset span; on days the sun does not rise or set, the forecast's own `is_day` decides.
- **The backdrop** (`renderer/weather-backdrop.tsx`) asks `weather.now` when it mounts and again
  each 15 minutes, and works out the mood from the reading every 30 seconds by the clock, so it
  turns to the night within half a minute of sunset without asking again. Until the first answer
  the pane stays plain; when the weather cannot be read it guesses from this machine's clock
  (sunny from seven to seven, night otherwise) and tries again in five minutes. A new mood is a new
  canvas, baked afresh in one to four seconds. A scene that fails to draw leaves the pane plain.
- **Where it sits.** Behind the whole window while the start page shows, with the sidebar, the title band and the start cards as glass over it, and the day and the mark at the top ([tabs-panes](tabs-panes.md), The arcade). Unlike the design system's footer, words stand on it here, so the backdrop tells the start page when its picture is dark (the night, or any scene on a dark theme), and the words take light ink. The paper the sky melts into is the theme's `--background`, and on a dark theme the day is dimmed into dusk; the night's sky always melts into the dark theme's ground, so it deepens upward rather than fading to a pale page.
- **Framing.** A window is far taller than a footer, so the view is widened to 0.7 of the fitted frame (`zoom`, more sky above and more land to the sides), and the frog and the oryx rest in the open middle of the window (`rest`: a frame row at a height), clear of the mark above and the cards below. Both options are Holi's own, added to the copied binder.
- **It shows at once.** The canvas stays hidden until the scene's own fade from the paper is done, so an undrawn canvas's black never shows. Each landscape's last finished picture is kept, per theme, in memory and in IndexedDB (`renderer/snapshots.ts`), and lies under the canvas while it bakes, so coming back to the start page, or a new launch, shows the picture at once and the live scene takes over unseen. The last weather answer is kept in `localStorage`, so the landscape is known before the network answers.
- **The `show` setting** pins one landscape (sunny, cloudy, snowing, rainy or night) in place of
  following the weather.
- **The agent** reads the same answer with `holi weather now [place]`.

## Rules

- Motion stays gated as in the design system: it moves only while the canvas is on screen, the
  window visible and reduced motion off; under reduced motion one finished frame is drawn.
- Without WebGL 2 the canvas keeps the pane's background and nothing is drawn.
- Nothing is written to the vault. On this machine it keeps the last picture of each landscape
  and the last weather answer, both in the renderer's own storage.

## Code

- `apps/desktop/src/plugins/weather/shared/weather.ts`: the sky of a code, the night, the
  fallback, the time zone's city.
- `apps/desktop/src/plugins/weather/main/`: Open-Meteo (`open-meteo.ts`) and `weather.now`
  (`capabilities.ts`).
- `apps/desktop/src/plugins/weather/renderer/`: the backdrop and the copied landscape.
