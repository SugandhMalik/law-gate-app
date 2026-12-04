# JustEat campus delivery app

Fresh build (4 Dec 2026) from Sam's own Figma and Penpot design. A separate
project from Khavora: no subscriptions, no discount pool, no restaurant
onboarding, no delivery charge split. The customer sets the full delivery
price himself (Rs 15 to Rs 300), riders accept or counter with plus Rs 5 or
plus Rs 10, the platform holds the payment, the rider fronts the food cost,
and on delivery code confirmation the rider receives the fronted amount plus
the full delivery charge.

Run it:

    npm start            (PORT env, default 3200)

Pages: customer at /, rider at /rider, Check Centre at /admin (PIN 1234).
State file: JUSTEAT_STATE_FILE env or data/state.json. Login is a 6 digit
code; in this demo build the code is shown on the login screen itself.
Raise window: JUSTEAT_WINDOW_SECONDS env, default 60.

Tests:

    node tests/conditions_test.js    (52 checks)
    node tests/load_test.js          (100 concurrent users)
    ~/workspace/.pwenv/bin/python tests/screenshots.py

Not deployed. Local demo only.
