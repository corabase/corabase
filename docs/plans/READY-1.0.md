# When is Corabase ready for 1.0

The bar for calling 1.0 ready, written on 22 December 2026 after 0.43.0. Each
line needs evidence: a test, a run or a commit. "It looked fine" is not
evidence. Cutting the release stays the owner's call.

## Framework

| # | Bar | State |
| --- | --- | --- |
| F1 | Every public name and wire shape has a baseline, and losing one fails CI | Met on `hardening-0.44`: names, response bodies, `--json` output, `cora` tables and HTTP routes. The last build added names and removed none |
| F2 | No open bug that loses data, leaks data or lets someone in | None known that lets someone in or shows what is private. Two rare ones left: offline, with the device's storage full and an answer lost, a row can be stored twice. Decisions for the owner: a write may delete join-table rows whose other columns have constant defaults; a `numeric` past 15 digits is rounded when a row is sent back whole |
| F3 | Two hunts in a row over the whole request path, auth, realtime, storage, offline and the CMS find nothing of that kind | Close: the last rounds over access, realtime, offline and the CMS models ended with nothing wrong, but each round before them found something, and a second reader found faults in most of the speed-ups of the night of 25 December. One more hunt on the frozen code is needed |
| F4 | A project on 0.38, 0.40 and 0.42 upgrades to this version with its data, policies and sessions intact, by following the written guide only | 0.43.1 to this version and back: no data lost, no access opened, by the guide, which now gives the steps in the order they are needed. 0.38, 0.40 and 0.42 were done to 0.43.0 only |
| F5 | A backend survives the database restarting, a full disk, a killed process and a slow network without losing an acknowledged write | Database restarted, killed, paused and frozen under load with two servers: about 35,000 writes, none lost, none twice (`74a978f539`). The other faults of the first drills are fixed with a test each; not every drill was run again |
| F6 | Every template goes from `cora init` to a saved row by its README alone | The four templates: yes, from the README alone, 45 seconds to the first row (`e796e7ae51`); two of them again on 25 December, by the scripts of the `cli` lane. The examples were fixed since, and are to be gone through once more |
| F7 | The decisions that cannot change after 1.0 are taken and written in `docs/compatibility.md` | Taken on 22 December and written in `docs/compatibility.md`, which a test compares with the code |
| F8 | Every documented command, route, option and example is true | `verify:docs:strict` passes, and each line written for this version was checked against the code; older pages were checked by name only |
| F9 | Every lane CI runs is green on the release commit, twice | Locally, on 25 December, all green: every package's tests, the static and build gates, the Postgres, command line, new project, self-host and browser suites (`verify:selfhost:docker` and `verify:corpus` were not run). CI has not run: the branch is not pushed |

## Cloud

| # | Bar | State |
| --- | --- | --- |
| C1 | No path from one customer to another's data, secrets or control | First hunt fixed and reviewed; a second one covers what the first left out |
| C2 | No path that loses a database, a volume or the last good backup | First hunt fixed and reviewed; a second one covers what the first left out |
| C3 | Metered use equals an independent model over random histories, and the console shows what is invoiced | Met on `hardening-cloud` (4aef030). Payments: 12,500 random histories over the real code on 25 December, none wrong, against a model of Stripe and not Stripe itself. The version live since 23 December fails 37 of 200. Metered use: 6,000 random histories on 26 December, none wrong, after one fault they found was fixed (a pass that stalled counted up to five minutes of visits twice) |
| C4 | A deploy, wake, rollback or restart that fails half way leaves the old version serving and says so | Fixed, with a random-order test that stops the control plane after every step; review of the last three fixes is running |
| C5 | The control plane builds and passes its tests against this framework version | On 26 December: backend 8,410 tests with a real Postgres (the ten of the alerting file ran apart, on a migrated database), console 2,182 |
| C6 | Deployed bundles that still import a name removed in 0.43 are known before the runtime rolls | The bundles of the seven hosted projects were checked before they went to 0.43.1 on 24 December |
| C7 | A restore drill and an upgrade of one real project, on the live platform | The seven hosted projects were upgraded to 0.43.1 on 24 December. The restore drill on the live platform is open, and needs the owner |

## Not part of 1.0

New features, new prices, MongoDB, and the packages that
[compatibility.md](../compatibility.md#what-10-promises) calls experimental.
