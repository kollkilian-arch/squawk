"""Rebuild the public player guide with Python 3 and reportlab."""
import json
from pathlib import Path
from reportlab.lib.colors import HexColor
from reportlab.lib.utils import simpleSplit
from reportlab.pdfgen.canvas import Canvas

out = Path(__file__).resolve().parents[1] / 'public' / 'squawk-guide.pdf'
pdf = Canvas(str(out), pagesize=(600, 800), invariant=True)
pdf.setTitle('SQUAWK | Player guide')
pdf.setAuthor('SQUAWK')
ink, teal, sky, grey, pale = '#141F23', '#A93413', '#FF9568', '#415155', '#EFEFE8'
regular, bold, mono = 'Helvetica', 'Helvetica-Bold', 'Courier-Bold'

chapters = [
    'Your first shift', 'Your first clearance', 'Choose a mode', 'Read the screen',
    'Apron and Ground', 'Tower', 'Approach', 'Departure', 'Continuous operations',
    'Radio and troubleshooting', 'Command reference', 'Advanced radar',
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
    box(0, 650, 600, 5, "#FF572D")
    text(44, 761, 'SQWK    /    ' + topic.upper(), 11, mono, sky)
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


page(1, 'Player guide    /    All airports', 'Run the radio, route traffic and keep the runways clear. Start with one pilot at Delivery, then follow a flight all the way from pushback to Center.')
box(44, 474, 512, 139, ink)
for y, name, units in [(577, 'OUTBOUND', ['STAND', 'TAXI', 'TOWER', 'CLIMB', 'CENTER']),
                       (516, 'INBOUND', ['RADAR', 'ILS', 'TOWER', 'TAXI', 'STAND'])]:
    text(61, y, name, 11, mono, sky)
    for i, unit in enumerate(units):
        x = 143 + i * 83
        text(x, y - 2, unit, 14, mono, '#FFFFFF')
        if i < len(units) - 1:
            text(x + 51, y - 1, '->', 13, mono, sky)
text(44, 433, 'Choose a lesson', 19, bold)
for i, title in enumerate(chapters[1:], 2):
    y = 394 - (i - 2) * 31
    text(44, y, f'{i:02}', 12, mono, teal)
    text(83, y, title, 13, bold)
    text(532, y, '->', 12, mono, teal)
    box(44, y - 11, 512, 1, pale)
    pdf.linkRect('', str(i), (44, y - 10, 556, y + 20), thickness=0)
pdf.showPage()

lesson(2, 'Quick start    /    DEL', 'Your first job is to tell a departing pilot which route to fly. You can finish this exercise with just two commands.', [
    ('Open a quiet session', 'On the landing page choose Practice, then DEL Delivery. Choose Light traffic and Beginner realism. Delivery handles departures only. Click Start session. To mute pilots, open More settings and set Pilot voices to Off before you start.'),
    ('Take the call', 'Wait for a pilot to request clearance. Click the yellow calling strip to accept and select the flight. Match its callsign to the radio message. The strip is the flight record you will use throughout a session.'),
    ('Issue the clearance', 'Right-click the strip and choose Issue IFR clearance, or type CLR and press Enter. The game supplies the destination, departure route, runway, initial level and squawk (the aircraft identification code). Check the pilot’s reply.'),
    ('Send the pilot to Ground', 'After the readback, select the same flight and send GRD. Watch for the transfer. When you can do this for three flights in a row, try With AI at Delivery. Use APR if a separate Apron station is available, otherwise GRD.'),
], 'TYPING WITHOUT SELECTING', 'For a flight called DLH4AB, enter DLH4AB CLR. After the readback enter DLH4AB GRD. Substitute the actual callsign each time. Press F1 for the in-game reference.')

lesson(3, 'Session setup', 'Choose how much of the airport you want to run. The same command can lead to a different handoff depending on who controls the next part of the flight.', [
    ('Practice  /  One isolated position', 'Choose one of the available stations. Local flights start near your part of the journey. Ground includes apron work. Choose Custom traffic to adjust arrivals and departures separately. For arrival practice, set departures to None.'),
    ('With AI  /  Share the airport', 'Choose any single station, both radar positions (APP/DEP) or Apron / Ground / Tower together. AI works the other frequencies. You can still see its traffic. The game may advance up to 30 simulated minutes to find your first call.'),
    ('Continuous  /  All stations', 'You handle every transfer between stations, even when the next controller is also you. Choose Custom traffic with Light departures and no arrivals. Add inbound traffic in a later session. Page 9 follows both directions step by step.'),
    ('Set the conditions', 'Light, Medium and Busy set rates for your airport. Open More settings for weather, runways, audio and emergencies. From the wind picks a runway direction automatically. Force a direction to practise one layout. Expand METAR to read the airport weather report.'),
], 'REPEAT AN EXERCISE', 'Use Generated weather, a fixed runway direction and the same numeric seed and traffic settings. Save the game URL to reopen that setup. Live weather can change and falls back to generated conditions if the report is stale.')

lesson(4, 'Controls    /    All modes', 'Keep scanning the map, the flight strips and the radio log. A pilot needs time to read back an instruction before you see the result.', [
    ('Find your aircraft', 'Yellow means a pilot is calling. Click the strip or target to take the call. On radar, buff strips are arrivals and blue strips are departures. Selecting a flight highlights its route. Drag controlled strips to arrange the landing order.'),
    ('Read the map', 'Drag the background to pan and scroll to zoom. Drag overlapping labels apart or Alt-click a label to rotate it. On the local map, controlled ground traffic is green and airborne targets are cyan. Check the runway panel even when zoomed in.'),
    ('Measure before you turn', 'Shift-drag from a radar target to a fix or another flight. The ruler shows a wind-corrected heading and travel time. Shift-click removes one ruler. Shift-right-click clears all. Hover over a heading or direct route in the menu to see minute markers.'),
    ('Change views without losing the flight', 'In combined operations, clear the command line and press 1 for Surface, 2 for Tower or 3 for Radar. Click the mini map to open radar. Use Radar 2 for another view, or pop out strips and radio on a second screen. Close a window to dock it.'),
], 'WHEN THE RADIO GETS BUSY', 'Use Ctrl+Space to pause. Identify the nearest arrival, any runway occupant and the next pair of crossing tracks. Decide which problem needs attention first, then resume. The radar picture updates every four simulated seconds.')

lesson(5, 'Surface    /    APR + GRD', 'Where there is no separate Apron controller, Ground handles pushback and taxi all the way to the runway or stand. Skip the ENTRY and APR steps.', [
    ('Leave the stand', 'If Apron is staffed separately, select the departure and check the route and nearby traffic. Send PUSH to approve pushback. Wait for the ready-to-taxi call, then issue ENTRY. Near the apron boundary send GRD. In Apron practice this ends your outbound task.'),
    ('Reach the holding point', 'At Ground, issue TAXI after check-in to continue to the runway. Send TWR on the last stretch or when holding short. In isolated Ground practice you also handle pushback. Use PUSH, wait until ready, then TAXI for the entire route.'),
    ('Bring an arrival to its stand', 'With separate Apron, Ground takes the flight after it vacates the runway. Send ENTRY, then APR near the boundary. Apron sends TAXI to park. In isolated Ground or Apron practice, use TAXI to reach the assigned stand from the starting point.'),
    ('Resolve a blocked route', 'Zoom in for taxiway names. Use HOLD to stop a taxiing aircraft and TAXI to resume. Let one flight clear a shared intersection first. If a pilot reports traffic ahead, check the route before sending another clearance.'),
], 'TRY A CUSTOM ROUTE', 'Select a flight and click taxiways on the map or type TAXI VIA followed by connected taxiway names. Check the preview. If the route is refused, check the entry and aircraft restrictions or use TAXI for the standard route.')

lesson(6, 'Runway    /    TWR', 'Start Tower practice with Light arrivals only. Once you can land and transfer them, add departures and look for gaps between arrivals.', [
    ('Check each runway separately', 'Match the runway number and any side letter on the strip. Look for OCCUPIED and check the nearest arrival on final. ETA estimates time to the threshold. DEP TO 6 NM counts down to the AI departure cutoff. CLOSED means the arrival is inside 6 NM.'),
    ('Land and clear the runway', 'If the runway will be clear, issue LAND before the arrival descends through 200 ft, about 0.5 nautical miles (NM) out. Watch touchdown and rollout. Wait until the aircraft has vacated the runway before issuing GRD. LAND GRD schedules that transfer for you.'),
    ('Release a departure', 'Check the final approach, wake spacing and runway occupancy. LUAW puts a departure on the runway to line up and wait. TO clears takeoff directly or after lineup. ITO expedites runway entry and takeoff. Transfer with DEP once airborne.'),
    ('Recover a bad sequence', 'If the runway cannot clear in time, issue GA for a go-around and transfer to APP. An arrival will go around if the runway is still occupied at 200 ft. Avoid lining up a departure under a close arrival. A collision loses both flights.'),
], 'DECISION DRILL', 'An arrival is 2 NM out and a departure is holding short. Keep the departure off the runway, land the arrival and watch it vacate. Check for the next arrival before issuing TO. The countdown alone cannot guarantee a gap.')

lesson(7, 'Radar    /    APP', 'An arrival follows a published route (STAR) toward the airport. Your task is to place it on the instrument landing system (ILS) with enough space behind the preceding flight.', [
    ('Plan a sequence', 'Select an arrival on the radar. Trace its route onto downwind, the leg parallel to the runway in the opposite direction. Pick an active runway. Use 3 NM horizontal or 1,000 ft vertical separation and allow extra wake spacing on final.'),
    ('Descend and slow down early', 'Check the minimum vectoring altitude (MVA) overlay and nearby flights. Give lower levels in stages, for example F80 for flight level 80, then A50 for 5,000 ft where permitted. S180 requests 180 knots. Pilots keep it to 4 NM: above 210 kt on final they go around. Extend downwind for more space.'),
    ('Turn onto final', 'Turn across toward the extended runway centreline, then aim to join at 30 degrees or less. Type ILS followed by the full runway designator, including any side letter. Preview the turn first. Leave room to capture the glide path from below.'),
    ('Confirm capture and transfer', 'The localizer provides lateral guidance. Confirm the aircraft turns to follow it, then send TWR once established. Still on your frequency at 2 NM, it goes around. If you also work Tower, wait for check-in and give LAND before 200 ft. In radar practice, Tower takes over.'),
], 'IF THE AIRCRAFT CROSSES FINAL', 'Check the runway side, angle and altitude. Give a new heading for a wider circuit and reissue the approach when aligned. If already too close on approach, use GA and monitor the missed approach before trying again.')

lesson(8, 'Radar    /    DEP', 'A departure initially follows a standard instrument departure (SID) toward its exit. Your job is to climb it through the inbound flows and transfer it to Center.', [
    ('Identify the exit', 'Choose With AI and DEP, or Practice and Approach / Departure with arrivals set to None. Accept a departing flight after liftoff. Click its strip to trace the SID. The initial climb ends at FL70, so plan the next level before it levels off.'),
    ('Find a climb window', 'Compare the projected ground tracks and levels of crossing arrivals. If an arrival is descending across the SID, maintain vertical separation until the tracks diverge. When clear, send F150 to climb to flight level 150. Check the readback.'),
    ('Keep or shorten the route', 'Leave the flight on the SID while it threads through traffic. Once clear, preview a direct route to a later fix. Type D followed by the fix name shown on the route. S- releases a speed assignment.'),
    ('Contact Center', 'Measure distance from the airport. Center accepts departures at least 15 NM out. Aim to have the flight climbing above FL100 and clear of arrivals, then send CTR. Confirm the transfer before the aircraft leaves your airspace.'),
], 'SCORING ON RADAR', 'A landing earns 100 points and a departure transfer earns 80. A low transfer can cost 40. A loss of separation costs 250 plus 2 per second. STCA warns of conflict. MSAW warns of low altitude. Check levels and act promptly.')

lesson(9, 'Worked example    /    All stations', 'Follow the same strip after each handoff. In With AI, perform just the steps for your chosen stations and watch the other controllers take over.', [
    ('Outbound  /  Stand to runway', 'Send CLR. With a separate Apron, transfer with APR, approve PUSH, then ENTRY when ready and GRD near the boundary. Otherwise stay on Ground in Continuous and approve PUSH when requested. Once ready on Ground, issue TAXI, then TWR as the flight approaches the holding point.'),
    ('Outbound  /  Runway to Center', 'Tower checks for arrivals and clears takeoff with TO. After liftoff send DEP. At Departure, check the SID and climb through a clear gap. Once at least 15 NM out and climbing toward cruise, use CTR. That ends your outbound journey.'),
    ('Inbound  /  Approach to runway', 'Approach sequences the flight, descends it and clears the ILS for the active runway. Send TWR once established. Tower checks for traffic and issues LAND. After the flight leaves the runway send GRD. If it goes around, send APP instead.'),
    ('Inbound  /  Runway to stand', 'With separate Apron, Ground issues ENTRY. Transfer with APR at the boundary, then TAXI after check-in. If Ground handles the stands, issue TAXI directly. Watch the flight park. If no compatible stand is free, the flight may have to wait.'),
], 'FIRST SHIFT', 'Open Interactive tutorial on the start page for a guided exercise with two flights. The clock stops at each decision. Type in the text bar, compare the readback and use Next decision to skip a wait.')

lesson(10, 'Comms    /    Troubleshooting', 'Use the radio log to check what the game understood. You can play every position with menus and typed commands alone.', [
    ('Speak a clearance', 'Select the aircraft and empty the command line. Hold Space, speak in English and release to transmit. Esc cancels. Allow microphone access if prompted. Try “Cleared as filed” at Delivery or “Turn left heading two seven zero” on radar.'),
    ('Choose how speech works', 'Pilot voices controls playback. Neural voices require a separate download. Browser speech recognition may send audio to a provider. Local recognition downloads a model and runs on device. Type fix and SID names if local speech misses them.'),
    ('Combine compatible instructions', 'Give the callsign once and put the transfer last. TO DEP clears takeoff and schedules a transfer after liftoff. In Expert mode, use full Tower clearances. Right-click a strip to prepare one or use F2 to open the clearance builder. Check the assigned runway first.'),
    ('If the pilot does not respond', 'Check the callsign, station, phase and last readback. After a handoff, allow about five simulated seconds for retuning plus any radio queue. If the pilot says unable, read the reason, check occupancy or route, then use the right-click menu.'),
], 'NO FLIGHTS ON YOUR FREQUENCY?', 'Check that the simulation is running and the relevant traffic flow is enabled. In With AI, upstream controllers may still be moving aircraft to your position. Use Practice to start closer to the action.')

def advanced_sheet(standalone=False):
    if standalone:
        box(0, 729, 600, 6, '#FF572D')
        text(38, 754, 'SQWK    /    Advanced radar', 23, bold)
        text(425, 757, 'GAME USE ONLY', 12, mono, teal)
        y = 700
    else:
        page(12, 'Quick reference', 'Select a radar flight. Type a line below or use F2 and edit an Advanced template. Check Probe, transmit and listen for the readback.')
        y = 620
    for heading, lines in [
        ('SPEED AND ENERGY', [
            'Maintain 180 knots until 6 miles final',
            'Resume normal speed',
            'Reduce to minimum clean speed',
            'Maintain maximum speed',
            'Approximately 25 track miles to touchdown']),
        ('LEVELS AND ROUTING', [
            'Cross ROKIL at or above 5000 feet',
            'Cross ROKIL at or below FL100',
            "Descend at pilot’s discretion",
            'After passing 5000 feet, turn right heading 320',
            'Proceed direct AKINI when passing 5000 feet',
            'Turn immediately left heading 180',
            'Expedite climb through FL100',
            'Expedite descent through FL120']),
        ('APPROACH AND HOLDING', [
            'Expect ILS approach runway 26 right',
            'Hold at ROKIL as published',
            'Expect approach at 1435',
            'Cancel approach clearance, climb to 5000 feet']),
    ]:
        text(44, y, heading, 11, bold, teal)
        for line in lines:
            y -= 18
            text(44, y, line, 11, mono)
        y -= 29
    box(44, y-123, 512, 132, pale)
    text(55, y-11, 'PLAN BEFORE TRANSMITTING', 11, bold, teal)
    paragraph(55, y-33, 'Alt-drag on Radar to draft a turn. In Probe compare the green path with the gold glidepath. Give a level before expediting through it. Use a fix on the cleared route for crossing restrictions.', 480, 11)
    paragraph(55, y-84, 'Drag rows in Arrivals or DMAN to plan the sequence. Use Coord for restrictions and release decisions. To leave a hold, send a heading or direct clearance.', 480, 11)
    assert y-123 > 54
    pdf.showPage()


def command_sheet(standalone=False):
    if standalone:
        box(0, 729, 600, 6, '#FF572D')
        text(38, 754, 'SQWK    /    Text commands', 23, bold)
        text(425, 757, 'GAME USE ONLY', 12, mono, teal)
        y = 705
    else:
        page(11, 'Quick reference', 'Replace sample callsigns, fixes and runways with those on your strips. Use F1 for help and Ctrl+Space to pause.')
        y = 627
    for line in [
        'Select a flight or lead with its callsign (DLH123 LAND). Press Enter and check the readback.',
        'Expert Tower requires full runway or route wording for clearances. Use F2 to build one.',
    ]:
        text(40, y, line, 11, regular)
        y -= 16
    for title, rows in [
        ('SURFACE', [
            ('CLR / PUSH', 'Issue IFR clearance / approve pushback'),
            ('ENTRY / TAXI / HOLD', 'Taxi to apron boundary / taxi or resume / stop'),
            ('TAXI VIA W2 D1', 'Follow named taxiways in order where available'),
        ]),
        ('TOWER', [
            ('LUAW', 'Line up and wait for a separate takeoff clearance'),
            ('TO / ITO', 'Clear for takeoff / clear for immediate takeoff'),
            ('LAND / GA', 'Clear to land / go around'),
            ('CONTINUE', 'Continue approach without landing clearance'),
            ('BEHIND DLH123 LUAW', 'Line up behind the named full-stop arrival when clear'),
            ('CANCEL', 'Withdraw conditional line-up'),
        ]),
        ('VISUAL TRAFFIC', [
            ('JOIN / REPORT', 'Enter and join downwind / report final'),
            ('EXTEND / BASE', 'Extend downwind / turn base and report final'),
            ('ORBITL / ORBITR / RESUME', 'Orbit left / right / resume downwind'),
            ('SHORTAPP / TGO', 'Make short approach / clear for touch and go'),
            ('FOLLOW DLH123', 'Follow the named arrival from downwind'),
            ('CROSS CTR / FCA', 'Clear a zone transit / approve frequency change'),
        ]),
        ('RADAR', [
            ('H270 / L270 / R270', 'Fly heading / turn left / right to 270 degrees magnetic'),
            ('A50 / A5000', 'Assign 5,000 ft on QNH'),
            ('F150 / FL150', 'Assign flight level 150'),
            ('S210 / S- / SR', 'Assign 210 kt / either S- or SR releases speed'),
            ('D FIX / DCT FIX / HOLD FIX', 'Direct (D or DCT) / hold at the named fix'),
            ('ILS28 / C28', 'Clear ILS to runway 28. Include side where applicable.'),
        ]),
        ('TRANSFERS AND RESPONSES', [
            ('APR / GRD / TWR', 'Contact Apron / Ground / Tower'),
            ('APP / DEP / CTR', 'Contact Approach / Departure / Center'),
            ('TAXI TWR / LAND GRD', 'Transfer at holding point / after vacating'),
            ('TO DEP / ITO DEP / GA APP', 'Transfer after liftoff / immediate departure / go-around'),
            ('PRIORITY / SERVICES', 'Confirm priority / emergency services standing by'),
        ]),
    ]:
        y -= 9
        text(40, y, title, 11, bold, teal)
        for cmd, meaning in rows:
            y -= 16
            box(40, y - 4, 516, 1, pale)
            text(40, y, cmd, 10.5, mono)
            text(224, y, meaning, 10.5, regular, grey)
        y -= 11
    if standalone:
        assert y > 134
        box(40, 35, 520, 95, pale)
        text(54, 108, 'COMBINING INSTRUCTIONS', 11, bold, teal)
        text(54, 86, 'DLH123 L250 A50 S180', 11, mono)
        text(224, 86, 'Turn left to 250°, assign 5,000 ft and 180 kt.', 11)
        text(54, 66, 'DLH123 ITO DEP', 11, mono)
        text(224, 66, 'Immediate takeoff, then Departure after liftoff.', 11)
        text(54, 45, 'Use one instruction per type. Put a compatible transfer last and check the readback.', 10)
    else:
        assert y >= 44, y
    pdf.showPage()


command_sheet()
advanced_sheet()
pdf.save()


def document(filename, title):
    canvas = Canvas(str(out.with_name(filename)), pagesize=(600, 800), invariant=True)
    canvas.setTitle('SQWK | ' + title)
    canvas.setAuthor('SQUAWK')
    return canvas


pdf = document('commands.pdf', 'Text commands')
command_sheet(True)
advanced_sheet(True)
pdf.save()


def briefing(code, name, subtitle, notes, drill, sources):
    global pdf
    data = json.loads((out.parents[1] / 'src/data' / code / 'airport.json').read_text())
    pdf = document(code + '.pdf', name)
    box(0, 689, 600, 111, ink)
    box(0, 685, 600, 4, '#FF572D')
    text(40, 767, 'SQWK    /    ADVANCED    /    ' + subtitle.upper(), 11, mono, sky)
    text(40, 713, code.upper() + '   ' + name, 34, bold, '#FFFFFF')
    y = 655
    columns = [44, 99, 175, 241, 316, 398, 478]
    for x, label in zip(columns, ['RWY', 'ILS', 'MAG', 'FAF', 'ALT FT', 'TOWER', 'MISSED']):
        text(x, y, label, 10, mono, teal)
    for rwy, r in data['runwayData'].items():
        y -= 21
        box(40, y - 5, 520, 1, pale)
        fields = [rwy, r['ils']['ident'], f"{r['ils']['course']:03}°", r['faf']['fix'],
                  str(r['faf']['alt']), r['tower']['freq'], r['missed']['fix']]
        for x, field in zip(columns, fields):
            text(x, y, field, 11, mono)
    for title, body in notes:
        y -= 27
        text(40, y, title, 15, bold)
        y = paragraph(40, y - 19, body, 516, 11)
    assert y >= 184, (code, y)
    box(40, 93, 520, 90, pale)
    text(54, 161, 'SIMULATOR EXERCISE', 11, mono, teal)
    assert paragraph(54, 141, drill, 486, 11, ink) >= 88
    text(40, 70, 'Game use only. Runway table from the game data based on DFS AD 2, 26 Nov 2026.', 10, regular, grey)
    x = 40
    for label, url in [('DFS BasicIFR', 'https://aip.dfs.de/BasicIFR/'), *sources]:
        text(x, 44, label, 10, bold, teal)
        end = x + pdf.stringWidth(label, bold, 10)
        pdf.linkURL(url, (x, 39, end, 56), relative=0)
        x = end + 22
    pdf.showPage()
    pdf.save()


sops = 'https://knowledgebase.vatsim-germany.org/books/sops-fir-munchen/page/'
briefing('eddm', 'Munich', 'Parallel operations', [
    ('Read the pavement before the suffix',
     'Two 4,000 m runways sit 2,300 m apart. The north strip is 26R or 08L. The south strip is 26L or 08R. On a direction change, keep the same physical side in mind when matching Tower frequencies, A intersections in the north and B intersections in the south.'),
    ('Build two arrival sequences',
     'Feed ROKIL and LANDU to the north, BETOS and NAPSA to the south. The model uses FL130 / 280 kt at the western pair ROKIL and BETOS, FL100 / 250 kt at the eastern pair. Use the transition to absorb delay. Check NM / MIN for the follower on each final before shortening a base leg.'),
    ('Protect the space between finals',
     'Use intercepts of 30° or less. Keep 3 NM or 1,000 ft between turning arrivals until both capture separate localizers. The game then exempts the parallel pair. A cleared ILS alone does not count. After GA, expect a turn at 1,900 ft toward MIQ north or OTT south and a climb to 5,000 ft. Recheck crossing SIDs.'),
    ('Reverse the apron flow with the runways',
     'In 08 operations the game normally routes passenger departures via N1/N3 or S5/S7 and arrivals via N2/N4 or S6/S8. Reverse those groups for 26. Check the strip for wingspan exceptions at N2. Use ENTRY GRD outbound or ENTRY APR inbound, then TAXI after check-in to keep the aircraft rolling.'),
], 'Run APP/DEP on 26 with two arrivals abreast. Delay one turn until the other target captures. Compare the CPA ruler with the projected gap on each final. Repeat on 08 and identify which ILS command now sends the northern arrival toward MAGAT.', [
    ('Munich Airport', 'https://www.munich-airport.com/_b/0000000000000001983413bb593a8d51/ib2011-en.pdf#page=30'),
    ('VATSIM Germany Approach', sops + 'approach'), ('Ground', sops + 'ground'), ('Tower', sops + 'tower'),
])

briefing('eddn', 'Nuremberg', 'Mixed traffic', [
    ('One runway, one departure window',
     'Both directions share 2,700 m of pavement. The game normally sends jets to A for 28 or F for 10. Expect jet arrivals to leave at D on 28 or B on 10. Light GA uses B/C on 28 and E/D on 10 for departure/exit. In Continuous, issue CLR on Ground and wait for pushback on that frequency. There is no Apron transfer.'),
    ('Match the transition to the final',
     'DODAS and PIVIR feed the north side, LETKU and UPALA the south. Look for 1V transitions on 28 and 1T on 10. The simulator models FL80 and 230 kt at entry. Treat the crossing level and simplified MVA as game assumptions. Plan the extra 200 ft at VENUB when switching from 28 to 10.'),
    ('Keep NUB available for a missed approach',
     'Send GA APP and monitor runway track. On 28 expect a right turn at DN440 (9 DME NUB), on 10 at DN490 (8 DME NUB). Both return to NUB at 5,000 ft and hold left in the game. The model uses horizontal distance. Check the FL70 departure climb against the return track before issuing a direct.'),
    ('Fit the circuit around IFR traffic',
     'NOVEMBER and OSCAR are north of the field, SIERRA and FOXTROT south. Simulated circuits fly at 2,000 ft MSL. Check the strip for a transit before issuing JOIN. Use CROSS CTR for a crossing, then FCA at exit. For a circuit, EXTEND buys time on downwind. BASE restarts the turn. LAND or TGO still needs a separate call.'),
], 'Work Tower with AI, runway 28 and VFR enabled. With a jet on final and a visual arrival on downwind, compare FOLLOW with an extension. Watch the jet vacate before committing the next movement. If departures stack up, request spacing from Approach in Tower Ops.', [
    ('DFS BasicVFR 10 Dec 2026', 'https://aip.dfs.de/BasicVFR/'),
    ('Nuremberg Airport', 'https://www.airport-nuernberg.de/de/geschichte'),
    ('VATSIM Germany EDDN', sops.replace('page/', 'chapter/eddn-nurnberg-airport')),
])
