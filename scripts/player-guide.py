"""Rebuild the public player guide with Python 3 and reportlab."""
from pathlib import Path
from reportlab.lib.colors import HexColor
from reportlab.lib.utils import simpleSplit
from reportlab.pdfgen.canvas import Canvas

out = Path(__file__).resolve().parents[1] / 'public' / 'squawk-guide.pdf'
pdf = Canvas(str(out), pagesize=(600, 800), invariant=True)
pdf.setTitle('SQUAWK | Munich Airport player guide')
pdf.setAuthor('SQUAWK')
ink, teal, sky, grey, pale = '#102636', '#006883', '#74D7FF', '#415967', '#EAF5F8'
regular, bold, mono = 'Helvetica', 'Helvetica-Bold', 'Courier-Bold'

chapters = [
    'Munich Airport', 'Your first clearance', 'Choose a mode', 'Read the screen',
    'Apron and Ground', 'Tower', 'Approach', 'Departure', 'Continuous operations',
    'Radio and troubleshooting', 'Command reference',
]


def box(x, y, w, h, color):
    pdf.setFillColor(HexColor(color))
    pdf.rect(x, y, w, h, stroke=0, fill=1)


def text(x, y, value, size=12, font=regular, color=ink):
    assert x + pdf.stringWidth(value, font, size) <= 563, value
    pdf.setFillColor(HexColor(color))
    pdf.setFont(font, size)
    pdf.drawString(x, y, value)


def paragraph(x, y, value, width=505, size=12, color=grey):
    for line in simpleSplit(value, regular, size, width):
        text(x, y, line, size, regular, color)
        y -= size + 5
    return y


def page(n, topic, intro):
    title = chapters[n - 1]
    pdf.bookmarkPage(str(n))
    pdf.addOutlineEntry(title, str(n))
    box(0, 650, 600, 150, ink)
    text(44, 761, 'SQUAWK    /    ' + topic.upper(), 11, mono, sky)
    text(44, 711, title, 34, bold, '#FFFFFF')
    assert paragraph(45, 682, intro, 510, 12, '#DCECF5') >= 646
    box(44, 52, 512, 1, pale)
    text(44, 30, 'CONTENTS', 10, mono, teal)
    pdf.linkRect('', '1', (40, 20, 108, 48), thickness=0)
    text(157, 30, 'Game use only. Never use for real navigation.', 10, regular, grey)
    text(516, 30, f'{n:02} / {len(chapters)}', 9, mono, teal)


def lesson(n, topic, intro, steps, label, tip):
    page(n, topic, intro)
    y = 606
    for i, (heading, body) in enumerate(steps, 1):
        text(44, y, f'{i:02}', 14, mono, teal)
        text(82, y, heading, 17, bold)
        bottom = paragraph(82, y - 22, body, 467)
        assert bottom >= y - 98, heading
        y -= 110
    box(44, 79, 512, 90, pale)
    text(60, 146, label, 11, mono, teal)
    assert paragraph(60, 124, tip, 476, 11, ink) >= 75
    pdf.showPage()


page(1, 'Player guide    /    EDDM', 'Run the radio, route traffic and keep the runways clear. Start with one pilot at Delivery, then follow a flight all the way from pushback to Center.')
box(44, 474, 512, 139, ink)
for y, name, units in [(577, 'OUTBOUND', ['DEL', 'APR', 'GRD', 'TWR', 'DEP', 'CTR']),
                       (516, 'INBOUND', ['APP', 'TWR', 'GRD', 'APR', 'STAND'])]:
    text(61, y, name, 11, mono, sky)
    for i, unit in enumerate(units):
        x = 151 + i * 70
        text(x, y - 2, unit, 14, mono, '#FFFFFF')
        if i < len(units) - 1:
            text(x + 35, y - 1, '->', 13, mono, sky)
text(44, 433, 'Jump to a lesson', 19, bold)
for i, title in enumerate(chapters[1:], 2):
    y = 394 - (i - 2) * 34
    text(44, y, f'{i:02}', 12, mono, teal)
    text(83, y, title, 13, bold)
    text(532, y, '->', 12, mono, teal)
    box(44, y - 11, 512, 1, pale)
    pdf.linkRect('', str(i), (44, y - 10, 556, y + 20), thickness=0)
pdf.showPage()

lesson(2, 'Quick start    /    DEL', 'Your first job is to tell a departing pilot which route to fly. You can finish this exercise with just two commands.', [
    ('Open a quiet session', 'On the landing page choose Practice, then DEL · Delivery. Set Departures to Light and Pilot voices to Browser voices or Off under Audio, speech & seed. Arrivals are disabled. Click Start session.'),
    ('Take the call', 'Wait for a pilot to request clearance. Click the yellow calling strip to accept and select the flight. Match its callsign to the radio message. The strip is the flight record you will use throughout a session.'),
    ('Issue the clearance', 'Right-click the strip and choose Issue IFR clearance, or type CLR and press Enter. The game supplies the destination, departure route, runway, initial level and squawk (the aircraft identification code). Check the pilot’s reply.'),
    ('Send the pilot to Ground', 'After the readback, select the same flight and send GRD. Watch for the transfer. When you can do this for three flights in a row, try With AI at Delivery. There you send APR after CLR because Apron handles pushback.'),
], 'TYPING WITHOUT SELECTING', 'For a flight called DLH4AB, enter DLH4AB CLR. After the readback enter DLH4AB GRD. Substitute the actual callsign each time. Press F1 for the in-game reference.')

lesson(3, 'Session setup', 'Choose how much of the airport you want to run. The same command can lead to a different handoff depending on who controls the next part of the flight.', [
    ('Practice  /  One isolated position', 'Choose Delivery, Apron, Ground, Tower or Approach / Departure. Local flights start near your part of the journey. Ground includes apron work. For radar practice, turn off departures to learn arrivals, or turn off arrivals to focus on climbs.'),
    ('With AI  /  Share the airport', 'Choose any single station, both radar positions (APP/DEP) or Apron / Ground / Tower together. AI works the other frequencies. You can still see its traffic. The game may advance up to 30 simulated minutes to find your first call.'),
    ('Continuous  /  All six stations', 'You handle every transfer between stations, even when the next controller is also you. Begin with Light departures and no arrivals. Add inbound traffic in a later session. Page 9 follows both directions step by step.'),
    ('Set the conditions', 'Select at least one traffic flow. Light means roughly 22 arrivals or 24 departures per hour. From the wind chooses westerly 26 or easterly 08. Force a direction to practise one layout. Expand Munich METAR to read the airport weather report.'),
], 'REPEAT AN EXERCISE', 'Use Generated weather, a fixed runway direction and the same numeric seed and traffic settings. Save the game URL to reopen that setup. Live weather can change and falls back to generated conditions if the report is stale.')

lesson(4, 'Controls    /    All modes', 'Keep scanning the map, the flight strips and the radio log. A pilot needs time to read back an instruction before you see the result.', [
    ('Find your aircraft', 'Yellow means a pilot is calling. Click the strip or target to take the call. On radar, buff strips are arrivals and blue strips are departures. Selecting a flight highlights its route. Drag controlled strips to arrange the landing order.'),
    ('Read the map', 'Drag the background to pan and scroll to zoom. Drag overlapping labels apart or Alt-click a label to rotate it. On the local map, controlled ground traffic is green and airborne targets are cyan. Check the runway panel even when zoomed in.'),
    ('Measure before you turn', 'Shift-drag from a radar target to a fix or another flight. The ruler shows a wind-corrected heading and travel time. Shift-click removes one ruler. Shift-right-click clears all. Hover over a heading or direct route in the menu to see minute markers.'),
    ('Change views without losing the flight', 'In combined operations, clear the command line and press 1 for Surface, 2 for Tower or 3 for Radar. Click the mini map to open radar. Use Radar 2 for another view, or pop out strips and radio on a second screen. Close a window to dock it.'),
], 'WHEN THE RADIO GETS BUSY', 'Use Ctrl+Space to pause. Identify the nearest arrival, any runway occupant and the next pair of crossing tracks. Decide which problem needs attention first, then resume. The radar picture updates every four simulated seconds.')

lesson(5, 'Surface    /    APR + GRD', 'Apron handles the stands. Ground connects the apron boundary to the runways. The entry printed on the strip marks where these two jobs meet.', [
    ('Leave the stand', 'At Apron, select the departure and check the route and nearby traffic. Send PUSH to approve pushback. Wait for the ready-to-taxi call, then issue ENTRY. Near the apron boundary send GRD. In Apron practice this ends your outbound task.'),
    ('Reach the holding point', 'At Ground, issue TAXI after check-in to continue to the runway. Send TWR on the last stretch or when holding short. In isolated Ground practice you also handle pushback. Use PUSH, wait until ready, then TAXI for the entire route.'),
    ('Bring an arrival to its stand', 'In linked modes, Ground takes the flight after it vacates the runway. Send ENTRY, then APR near the boundary. Apron sends TAXI to park. In isolated Ground or Apron practice, use TAXI to reach the assigned stand from the starting point.'),
    ('Resolve a blocked route', 'Zoom in for taxiway names. Use HOLD to stop a taxiing aircraft and TAXI to resume. Let one flight clear a shared intersection first. If a pilot reports traffic ahead, check the route before sending another clearance.'),
], 'TRY A CUSTOM ROUTE', 'Select a flight and click taxiways on the map or type TAXI VIA W2 D1 where those taxiways connect. Check the preview. If the route is refused, check the entry and aircraft restrictions or use TAXI for the standard route.')

lesson(6, 'Runway    /    TWR', 'Start Tower practice with Light arrivals only. Once you can land and transfer them, add departures and look for gaps between arrivals.', [
    ('Check each runway separately', 'Match the runway number and side on the strip. Look for OCCUPIED and check the nearest arrival on final. ETA estimates time to the threshold. DEP TO 6 NM counts down to the AI departure cutoff. CLOSED means the arrival is inside 6 NM.'),
    ('Land and clear the runway', 'If the runway will be clear, issue LAND before the arrival reaches 1 nautical mile (NM). Watch touchdown and rollout. Wait until the aircraft has vacated the runway before issuing GRD. LAND GRD schedules that transfer for you.'),
    ('Release a departure', 'Check the final approach, wake spacing and runway occupancy. LUAW puts a departure on the runway to line up and wait. TO clears takeoff directly or after lineup. ITO expedites runway entry and takeoff. Transfer with DEP once airborne.'),
    ('Recover a bad sequence', 'If the runway cannot clear in time, issue GA for a go-around and transfer to APP. An arrival will go around if the runway is still occupied at 1 NM. Avoid lining up a departure under a close arrival. A collision loses both flights.'),
], 'DECISION DRILL', 'An arrival is 2 NM out and a departure is holding short. Keep the departure off the runway, land the arrival and watch it vacate. Check for the next arrival before issuing TO. The countdown alone cannot guarantee a gap.')

lesson(7, 'Radar    /    APP', 'An arrival follows a published route (STAR) toward Munich. Your task is to place it on the instrument landing system (ILS) with enough space behind the preceding flight.', [
    ('Plan a sequence', 'Select an arrival from ROKIL, LANDU, NAPSA or BETOS. Trace its route onto downwind, the leg parallel to the runway in the opposite direction. Pick an active runway. Use 3 NM horizontal or 1,000 ft vertical separation and allow extra wake spacing on final.'),
    ('Descend and slow down early', 'Check the minimum vectoring altitude (MVA) overlay and nearby flights. Give lower levels in stages, for example F80 for flight level 80, then A50 for 5,000 ft where permitted. S180 requests 180 knots. Extend downwind for more space.'),
    ('Turn onto final', 'Turn across toward the extended runway centreline, then aim to join at 30 degrees or less. For 26R, a flight south of final heading north might use L290 ILS26R. Preview the turn first. Leave room to capture the glide path from below.'),
    ('Confirm capture and transfer', 'The localizer provides lateral guidance. Confirm the aircraft turns to follow it, then send TWR before 2 NM final. Watch the descent. If you also work Tower, wait for check-in and give LAND before 1 NM. In radar practice, Tower takes over.'),
], 'IF THE AIRCRAFT CROSSES FINAL', 'Check the runway side, angle and altitude. Give a new heading for a wider circuit and reissue the approach when aligned. If already too close on approach, use GA and monitor the missed approach before trying again.')

lesson(8, 'Radar    /    DEP', 'A departure initially follows a standard instrument departure (SID) toward its exit. Your job is to climb it through the inbound flows and transfer it to Center.', [
    ('Identify the exit', 'Choose With AI and DEP, or Practice and Approach / Departure with arrivals set to None. Accept a departing flight after liftoff. Click its strip to trace the SID. The initial climb ends at FL70, so plan the next level before it levels off.'),
    ('Find a climb window', 'Compare the projected ground tracks and levels of crossing arrivals. If an arrival is descending across the SID, maintain vertical separation until the tracks diverge. When clear, send F150 to climb to flight level 150. Check the readback.'),
    ('Keep or shorten the route', 'Leave the flight on the SID while it threads through traffic. Once clear, preview a direct route to a later fix. For example, D EVIVA flies straight to EVIVA. Use it only if that fix suits this flight. S- releases a speed assignment.'),
    ('Contact Center', 'Measure distance from the airport. Center accepts departures at least 15 NM out. Aim to have the flight climbing above FL100 and clear of arrivals, then send CTR. Confirm the transfer before the aircraft leaves your airspace.'),
], 'SCORING ON RADAR', 'A landing earns 100 points and a departure transfer earns 80. A low transfer can cost 40. A loss of separation costs 250 plus 2 per second. STCA warns of conflict. MSAW warns of low altitude. Check levels and act promptly.')

lesson(9, 'Worked example    /    All stations', 'Follow the same strip after each handoff. In With AI, perform just the steps for your chosen stations and watch the other controllers take over.', [
    ('Outbound  /  Stand to runway', 'Delivery issues CLR then APR. At Apron, approve PUSH, wait until ready and send ENTRY. Transfer with GRD near the entry. At Ground, issue TAXI after check-in, then TWR as the flight approaches the holding point.'),
    ('Outbound  /  Runway to Center', 'Tower checks for arrivals and clears takeoff with TO. After liftoff send DEP. At Departure, check the SID and climb through a clear gap. Once at least 15 NM out and climbing toward cruise, use CTR. That ends your outbound journey.'),
    ('Inbound  /  Approach to runway', 'Approach sequences the flight, descends it and clears the ILS for the active runway. Send TWR once established. Tower checks for traffic and issues LAND. After the flight leaves the runway send GRD. If it goes around, send APP instead.'),
    ('Inbound  /  Runway to stand', 'Ground issues ENTRY toward the apron boundary. Transfer with APR near the entry. Once the pilot calls Apron, issue TAXI for the assigned stand. Watch the flight park. If no compatible stand is free, the flight may have to wait.'),
], 'COMBINED APRON / GROUND / TOWER', 'In With AI, choose Apron / Ground / Tower. AI delivers departures to you for pushback and arrivals for landing. You still issue GRD, APR and TWR between your frequencies. Wait for each check-in before continuing.')

lesson(10, 'Comms    /    Troubleshooting', 'Use the radio log to check what the game understood. You can play every position with menus and typed commands alone.', [
    ('Speak a clearance', 'Select the aircraft and empty the command line. Hold Space, speak in English and release to transmit. Esc cancels. Allow microphone access if prompted. Try “Cleared as filed” at Delivery or “Turn left heading two seven zero” on radar.'),
    ('Choose how speech works', 'Pilot voices controls playback. Neural voices require a separate download. Browser speech recognition may send audio to a provider. Local recognition downloads a model and runs on device. Type fix and SID names if local speech misses them.'),
    ('Combine compatible instructions', 'Give the callsign once and put the transfer last. At Tower, “Runway two six right, cleared for takeoff, when airborne contact Munich Radar” corresponds to TO DEP on 26R. The pilot changes frequency after liftoff. Check the assigned runway first.'),
    ('If the pilot does not respond', 'Check the callsign, station, phase and last readback. After a handoff, allow about five simulated seconds for retuning plus any radio queue. If the pilot says unable, read the reason, check occupancy or route, then use the right-click menu.'),
], 'NO FLIGHTS ON YOUR FREQUENCY?', 'Check that the simulation is running and the relevant traffic flow is enabled. In With AI, upstream controllers may still be moving aircraft to your position. Use Practice to start closer to the action.')

page(11, 'Quick reference', 'Select the aircraft first or prefix the command with its callsign. Send each instruction separately unless you are using a compatible combination.')
y = 612
for group, rows in [
    ('SURFACE', [('CLR', 'Issue the filed clearance'), ('PUSH', 'Approve pushback'), ('ENTRY', 'Taxi to the apron boundary'), ('TAXI / HOLD', 'Follow or resume the planned route / stop taxiing')]),
    ('RUNWAY', [('LUAW', 'Line up and wait'), ('TO / ITO', 'Take off / take off immediately'), ('LAND / GA', 'Clear to land / go around')]),
    ('RADAR', [('H270 / L270 / R270', 'Fly heading 270 / turn left to 270 / turn right to 270'), ('A50 / F150', '5,000 feet / flight level 150'), ('S210 / S-', 'Assign 210 knots / resume normal speed'), ('D DM425 / HOLD ROKIL', 'Proceed directly to a fix / hold at a fix'), ('ILS26R', 'Clear the ILS approach to runway 26 right')]),
    ('FREQUENCY CHANGES', [('APR / GRD / TWR', 'Contact Apron / Ground / Tower'), ('APP / DEP / CTR', 'Contact Approach / Departure / Center'), ('CLR APR / ENTRY GRD', 'Linked outbound handoffs at clearance or entry'), ('TAXI TWR / TO DEP', 'Transfer at the holding point or after liftoff'), ('LAND GRD / ENTRY APR', 'Transfer after vacating or at the inbound entry')]),
]:
    text(44, y, group, 12, bold, teal)
    y -= 26
    for cmd, meaning in rows:
        box(44, y - 6, 512, 1, pale)
        text(44, y, cmd, 11, mono)
        text(221, y, meaning, 11, regular, grey)
        y -= 24
    y -= 10
pdf.showPage()
pdf.save()
