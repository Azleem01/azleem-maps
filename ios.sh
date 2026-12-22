#!/bin/bash
# Builds the app, runs its self test, then takes a real ride in the simulator.
B=com.azleem01.maps; mkdir -p shots
xcodebuild -version; uname -m
xcodebuild -project ios/AzleemMaps.xcodeproj -scheme AzleemMaps -configuration Debug -destination 'generic/platform=iOS Simulator' -derivedDataPath build CODE_SIGNING_ALLOWED=NO build > build.log 2>&1 || { echo '## BUILD FAILED'; grep -E 'error:' build.log | sort -u | head -30; tail -30 build.log; exit 1; }
echo '## built'; grep -E 'warning:' build.log | sort -u | head -20
id=$(xcrun simctl list devices available -j | python3 -c "import json,sys; d=json.load(sys.stdin)['devices']; L=[(k,x['name'],x['udid']) for k in sorted(d) if 'iOS' in k for x in d[k] if x['name'].startswith('iPhone')]; w=[x for x in L if x[1]=='iPhone 15 Pro'] or [x for x in L if x[1].endswith('Pro')] or L; print(w[-1][2]); print('using',w[-1],file=sys.stderr)")
xcrun simctl boot "$id"; xcrun simctl bootstatus "$id" | tail -1
xcrun simctl install "$id" build/Build/Products/Debug-iphonesimulator/AzleemMaps.app || exit 1
xcrun simctl launch --console "$id" $B -selftest | tee selftest.txt
grep -q 'SELFTEST OK' selftest.txt || { echo '## SELFTEST FAILED'; exit 1; }
(brew tap wix/brew && brew install applesimutils) > brew.log 2>&1 || tail -3 brew.log
applesimutils --byId "$id" --bundle $B --setPermissions "notifications=YES, location=inuse" || xcrun simctl privacy "$id" grant location $B
xcrun simctl boot "$id" 2>/dev/null; xcrun simctl bootstatus "$id" | tail -1
xcrun simctl status_bar "$id" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3
xcrun simctl location "$id" set 51.4626,-0.1145
(SIMCTL_CHILD_AZLEEM_JS="$(cat flow.js)" xcrun simctl launch --console "$id" $B > app.log 2>&1) &
seen() { for i in $(seq 1 "$2"); do grep -q "LOG $1" app.log && return 0; sleep 1; done; return 1; }
shot() { xcrun simctl io "$id" screenshot "shots/ios-$1.png" > /dev/null 2>&1; }
seen HOME 150; shot home
seen 'ROUTE\|LOG NOBUS\|LOG FLOW' 60; shot route
seen 'RIDE\|LOG NOBUS\|LOG FLOW' 60; shot ride
if seen STOPS 20; then
  python3 - <<'P' > path.txt
import re,json
L=json.loads(re.search(r'LOG STOPS (\[.*\])',open('app.log').read())[1]); print(' '.join(f'{a},{b}' for a,b in L)); import sys; print(len(L)-1,'stops',file=sys.stderr)
P
  sleep 8; xcrun simctl launch "$id" com.apple.Preferences; echo '## app sent to the background'; sleep 3; shot away
  xcrun simctl location "$id" start --speed=22 --interval=1 $(cat path.txt)
  for i in $(seq 1 330); do sleep 1; if grep -q 'RING 1' app.log && [ ! -f one ]; then touch one; shot ring1; sleep 1; shot ring1b; fi; if grep -q 'RING 2' app.log; then shot ring2; sleep 2; shot ring2b; break; fi; done
  xcrun simctl launch "$id" $B; sleep 4; shot back
fi
echo '## app log'; cut -c1-900 app.log
grep -c RING app.log
