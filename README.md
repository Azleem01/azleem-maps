# Azleem Maps

A London bus app that answers one question: **should I get on this one?**

Stand at a stop and it lists every bus coming that would get you there, not just the one you had in mind, with the time each one gets you to the door. It keeps the whole trip inside one £1.85 fare whenever London's bus network allows it, and rings before your stop.

**Open it:** https://azleem01.github.io/azleem-maps/ (on iPhone: Share, then Add to Home Screen)

## What it does

- **Any useful bus.** At Clapham Common, the 155 and the 88 both get you to Camden. The app says so, and says when to let one go because a quicker bus is right behind.
- **One fare.** A Hopper fare covers every bus you tap onto within an hour of the first tap. The app plans changes so every tap falls inside that hour, with three minutes held back for bad luck. A trip too far for one hour gets the fewest fares that will do it, and says so. If you have an hour running, it finds free trips first. After £5.55 in a day it knows the rest are free.
- **Your legs count.** It walks you up to 30 minutes at a stretch if that saves a fare, and if the whole trip is a walk, it says to walk.
- **The alarm.** Two stops before you get off, and again as you arrive.
- **Any place, any time.** Every TfL bus route, day and night. Leave now, leave later, or arrive by. Stops that TfL has closed are left out.

In the app, red means a bus worth getting on. Yellow means the hour you have paid for.

## How it works

There is no server. The phone does the work.

`web/js/engine.js` works backwards from your destination. For all 20,000 bus stops in London it finds the expected time to your door for every two-minute slice of the Hopper hour, so a change of bus only counts if you could still tap in free. That takes about a third of a second. When several buses would do, it treats them as a group: more useful buses means a shorter wait.

`web/js/planner.js` puts live buses through those answers. TfL's feed says when each bus reaches each stop for the next half hour, including your change. `web/js/worker.js` runs it all off the main thread.

| | |
|---|---|
| Live buses, routes, timetables | [TfL Unified API](https://api.tfl.gov.uk) |
| Walking times on real streets | [OSRM](https://routing.openstreetmap.de), FOSSGIS |
| Map | [OpenFreeMap](https://openfreemap.org), drawn by MapLibre |
| Addresses | [postcodes.io](https://postcodes.io), [Photon](https://photon.komoot.io) |

## The iPhone app

iPhones don't let web apps ring reliably once the screen locks. `ios/` is a small native app around the same web app that does. It keeps location and an audio channel open during a ride, so the alarm works locked, on silent, and over your music.

1. Install Xcode from the Mac App Store and open it.
2. Choose *Clone Git Repository*, paste `https://github.com/Azleem01/azleem-maps`, then open `ios/AzleemMaps.xcodeproj`.
3. Click AzleemMaps at the top of the left column, then *Signing & Capabilities*, and pick your Apple ID under Team.
4. Plug in the iPhone. On it, turn on *Settings > Privacy & Security > Developer Mode* and let it restart.
5. Pick your iPhone at the top of the Xcode window and press Run.
6. The first time, the iPhone won't open it until you trust it: *Settings > General > VPN & Device Management*, tap your Apple ID, then Trust.

With a free Apple ID the app stops opening after 7 days. Press Run again to renew it.

## Keeping it up to date

TfL changes routes most weeks. The *Refresh bus routes* workflow downloads all of them every Sunday night and publishes the result. A free TfL key saved as a repository secret called `TFL_KEY` cuts that from 45 minutes to 5.

```
node --test                          # checks the engine against real London journeys
node tools/fetch-network.mjs raw     # download routes and timetables
node tools/pack.mjs raw web/data     # build the bus map the app uses
```

## Privacy

There is no account and no analytics. Your saved places, trips and taps stay in the phone's own storage. To answer you, the phone asks a few public services for only what each one needs:

- TfL gets bus stop and bus numbers, never your address.
- The walking service (OSRM, run by FOSSGIS) gets the two ends of each walk.
- The address services (postcodes.io, Photon) get what you type in the search box and roughly which part of London you are in.
- The map service (OpenFreeMap) gets the area of the map on screen.

## Credits

Powered by TfL Open Data. Contains OS data © Crown copyright and database rights. Map data © OpenStreetMap contributors. Lettering is [Cabin](https://github.com/impallari/Cabin) by Impallari Type, under the Open Font License.
