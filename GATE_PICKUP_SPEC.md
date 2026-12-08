# Foodent deliver to redesign and main gate pickup (Sam, 2026-12-04)

## Deliver to page (Sam's design, from his screenshot 12:36 IST)
- Map stays OPEN in the background at all times. Selecting a place moves the map to it and shows the pin at once. Selecting my location shows the user's own location on the map.
- Bottom sheet over the map, blue, heading pill: "WHERE DO YOU WANT THE FOOD TO DELIVER"
- Three tabs: HOSTELS | PG | MAP
- HOSTELS tab: black pill buttons in two columns, BH01 to BH08 and GH01 to GH08.
- PG tab: 10 PG names near LPU for now (Sam said put random names, onboarding of outside areas comes later). Placeholder names: Sharma PG, Guru Nanak PG, City View PG, Green Valley PG, Sunrise PG, Royal Stay PG, Campus Edge PG, Star PG, Aman PG, Highway PG. Sam will replace with real onboarded PGs.
- MAP tab: full map, centre pin with a DELIVER HERE pill. Where the pin stops is the delivery point.

## Main gate pickup (Sam, 2026-12-04 12:39 IST)
- Outside food can only be brought inside the campus by a student. Students have timing limits for going out of and coming into campus, and the system must respect those timings.
- When the customer selects delivery to an INSIDE HOSTEL, the food can only be collected at the MAIN GATE, from the Zomato or Swiggy delivery person (the customer orders on Zomato or Swiggy; their rider stops at the main gate).
- New request type in the app: main gate pickup. The customer raises a request: my food is arriving at the main gate, deliver it to my hostel. Same customer set delivery charge as normal orders (Rs 15 minimum, rider receives the full amount).
- ONLY a verified rider can take these: a rider whose Student ID, Aadhaar, PAN and live face (selfie video) verification is approved by admin. Unverified riders never see gate pickup requests.
- Code flow: if the Zomato or Swiggy person asks for a code to hand over the food, the rider taps ASK FOR CODE in the app; the customer gets the request and sends the code in the app; the rider uses it to collect the food. No code is stored before pickup time.
- After collection, the normal flow applies: pickup photo for the customer to see, delivery to the hostel, delivery photo, money releases after 2 minutes if the customer does not raise a not delivered issue.
- Timing: gate pickup requests are only offered inside the campus allowed hours. The hours live in an admin setting so Sam can set the real hostel timings. Default placeholder until Sam gives the real times: 7:00 AM to 10:00 PM.
- PG deliveries are outside campus, so the main gate rule does not apply to them; normal rider flow.

## Delivery timer, live ETA and 500 metre delivery gate (Sam, 2026-12-08, replaces the drop deadline and late deduction model of 2026-12-04)
- The moment food is picked up, a 10 minute delivery timer starts for the rider.
- There is NO late deduction, ever. The rider always receives the full delivery charge, however long the delivery takes.
- The time shown to the customer and the rider is a live ETA that recalculates from distance: the rider's last shared location to the drop point, straight line distance times a road factor of 1.3, at an assumed speed of 12 km/h (200 metres per minute), rounded up to whole minutes, never below 1. Before the first location fix after pickup, the ETA shows the target time itself.
- The rider can mark Delivered ONLY when he is inside a 500 metre radius of the customer (the app checks his live location; outside the radius the Delivered button stays locked). Inside the circle the ETA display reads as arriving.
- Applies to the delivery leg of every order, shop orders and main gate pickups alike.
- The target time is an admin setting so Sam can change it any time (stored in the settings field dropLimitMinutes, its old name). Default: 10 minutes from pickup. There is no deduction setting any more. The customer sees the live ETA on the tracking screen; the rider sees the same on his order card, with the remaining distance to the 500 metre circle.

## Build order
1. Current deploy (fresh app with the free dark map) finishes first. DONE 2026-12-04 12:39 IST, live at https://law-gate-app.onrender.com.
2. Then this redesign is built locally, tested end to end, screenshotted for Sam page by page, and deployed on his go.
