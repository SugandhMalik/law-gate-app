# Foodent Order and Payment Flow
Sam, 5 Dec 2026. Status: LOCKED by Sam on 5 Dec 2026: Option B, and the customer gets 3 minutes to pay after a rider accepts.

## The flow
1. Customer makes a request: shop order, or a main gate pickup.
2. The request broadcasts to riders whose Rider Mode is on.
3. A rider accepts, or counters. He is now only a waiting candidate, not locked in. The customer sees a confirmation card for that rider and must agree before anything moves. See the confirmation gate below.
4. The customer agrees: the rider locks in at the agreed charge (his counter price when he countered, agreed in the same single step). The delivery charge is now final.
5. The customer pays the complete money into the app: order price plus the final delivery charge. The app holds it. The 3 minute payment window starts at the agree, not at the rider's tap.
6. Only after the payment shows in the system, the app tells the delivery partner to buy. Until then the rider waits and does NOT buy or pay at the shop.
7. The rider buys at the shop, takes the pickup photo and enters the amount paid.
8. Delivery as today: live location, the 10 minute delivery timer with a live ETA that recalculates from the rider distance to the drop point (no late deduction, ever; the rider always receives the full delivery charge), delivery photo, 500 metre gate.
9. Money releases to the rider after 2 minutes unless a not delivered issue is raised: order amount plus the full delivery charge.

## The confirmation gate (Sam, 5 Dec 2026)
* A rider who taps accept or sends a counter becomes a pending candidate. The order stays in broadcast with that one candidate on it.
* The customer's confirmation card shows the rider's name, the delivery charge (or his counter amount), his distance to the pickup point, and his rating block (see the 5 delivery rule below).
* Agree locks the rider in. For shop orders the 3 minute payment window starts at this moment. For prepaid gate parcels the rider proceeds to the gate at this moment, because the parcel money is already held.
* Decline (shown to the customer as "No, find another") passes that rider over for this request. He sees on his own list that he was not confirmed, and the request stays open in broadcast for other riders.
* While one candidate is waiting, no other rider can accept or counter on that request. Other riders see it as waiting for customer confirmation.
* The waiting rider can withdraw his accept at any time before the decision, which frees the request at once. Withdrawing is not a pass: he is not passed over.
* A counter is agreed in the same single step as the rider. There is no separate counter acceptance.
* There is no time limit on the customer's decision.

## Rider rating display: the 5 delivery rule (Sam, 5 Dec 2026)
* Customers still rate the rider 1 to 5 stars after every delivery, once per order.
* The average star rating is shown only once the rider has completed at least 5 deliveries. It shows on the confirmation card, on the customer's rider line during a delivery, and in the partner block.
* Below 5 completed deliveries, the words "New delivery partner" show in place of stars on the confirmation card, and the partner block tells the rider his rating appears after 5 completed deliveries.

## Payment timing, one choice for Sam
* Option A: customer pays the order price before the rider search starts. If no rider accepts, the money is refunded.
* Option B: customer pays the complete money after a rider has accepted. If no rider accepts, nothing was paid and no refund is needed. The charge is final only after acceptance and counters, so B collects the exact amount in one payment.
* If the customer does not pay within 3 minutes after agreeing to a rider, the rider is freed and the request goes back to broadcast or is cancelled. The 3 minute window is Sam's number (5 Dec 2026), replacing a suggested 5.
* While the 3 minutes run, the rider sees that the customer has not paid yet and waits. The moment the payment lands, the rider gets the confirmation to buy.

## Main gate pickups
* Food and delivery items (parcels) can both be picked from the main gate.
* The customer picks the item size: small, medium or large, and can mark a parcel FRAGILE.
* The delivery charge is set by the system from the size and the distance. Rider counters stay possible as today.

### The gate charge rule (built in redesign 4)
* Size base: Small Rs 15, Medium Rs 25, Large Rs 40.
* Distance part: Rs 10 per kilometre from the Campus Main Gate to the drop point, measured straight line and rounded to the nearest rupee.
* Fragile adds a care fee of Rs 10, shown as its own line.
* The total is the size base plus the distance part plus the fragile fee, and is kept between Rs 15 and Rs 300.
* The customer sees every line before raising the request (size, distance, fragile), and the same parts travel with the order.

### Gate parcels: pay first, Ask more at the gate (Sam, 5 Dec 2026, final model)
* A parcel request is paid FIRST: the customer pays the expected amount (declared size charge, plus the Rs 10 fragile line if marked) when creating the request, before any rider search. The app holds it. Riders never see an unpaid parcel.
* A food gate pickup follows the normal flow above: broadcast first, then the 3 minute payment after a rider accepts.
* At the gate the rider verifies the real size and takes the pickup photo as proof. Same size or smaller: nothing changes, the charge stays as paid, no difference is refunded.
* Bigger than declared: the rider taps Ask more. The customer sees the pickup photo and the exact extra amount (actual size charge minus declared size charge by the same rule above). The rider waits at the gate.
* Customer pays the extra: the rider proceeds and the final charge is the higher one.
* Customer refuses the extra: the order is cancelled and the customer is refunded the amount paid minus Rs 5. The Rs 5 is the rider effort fee for travelling to the gate, and it is payable to the rider at once. This rule is printed on the parcel request screen before payment. The request does not rebroadcast; the customer may create a fresh request with the correct size.
* A parcel that truly cannot be carried at all can be declined at the gate (Too big to carry, Cannot carry safely). It returns to broadcast for another rider, the customer is told the reason, the declining rider takes no penalty, and the pickup photo plus the recorded actual size stay on the order as proof. The Check Centre can see repeat wrong size declarers in the order list.
* Fragile parcels: the rider must confirm he can carry the parcel safely before the pickup completes.

## Payment integration (redesign 4)
* The pay step uses Razorpay TEST mode when the live service has both env keys set: RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET. Sam pastes them into the Render env himself. The secret is read from env only, never hardcoded and never logged or sent to a client.
* Without the keys, the app runs a built in simulation checkout with the same steps (amount split, Pay, Payment failed). The panel carries the line: Payment simulation. Connect Razorpay to take real payments.
* The same two modes cover the parcel extra payment (Ask more).
