# When is Corabase ready for 1.0

The bar for calling 1.0 ready, written on 22 December 2026 after 0.43.0. Each
line needs evidence: a test, a run or a commit. "It looked fine" is not
evidence. Cutting the release stays the owner's call.

## Framework

| # | Bar | State |
| --- | --- | --- |
| F1 | Every public name and wire shape has a baseline, and losing one fails CI | Names since 0.43.0; response bodies, `--json` output, `cora` tables and HTTP routes on `hardening-0.44` |
| F2 | No open bug that loses data, leaks data or lets someone in | Open: fixes in progress |
| F3 | Two hunts in a row over the whole request path, auth, realtime, storage, offline and the CMS find nothing of that kind | Open: rounds 1 and 2 both found some. Access rules agree with an independent model (150 schemas, about 140,000 answers), offline sync with another (about 6,100 runs); a review of accounts is running |
| F4 | A project on 0.38, 0.40 and 0.42 upgrades to this version with its data, policies and sessions intact, by following the written guide only | 0.38.1, 0.40.0 and 0.42.0 to 0.43.0: data, policies and sessions intact, but the guide and `cora upgrade` fell short; both are fixed. To repeat against this version |
| F5 | A backend survives the database restarting, a full disk, a killed process and a slow network without losing an acknowledged write | Not met: no acknowledged write was lost in about 40 drills, but a dropped database connection stops the process, a keyed retry can write twice and a storage hang lasts until a restart. Fixes running, then the drills are repeated |
| F6 | Every template goes from `cora init` to a saved row by its README alone | Open |
| F7 | The decisions that cannot change after 1.0 are taken and written in `docs/compatibility.md` | Taken on 22 December; the text of `docs/compatibility.md` is being written |
| F8 | Every documented command, route, option and example is true | `verify:docs:strict` checks names; behaviour is open |
| F9 | Every lane CI runs is green on the release commit, twice | Open |

## Cloud

| # | Bar | State |
| --- | --- | --- |
| C1 | No path from one customer to another's data, secrets or control | First hunt fixed and reviewed; a second one covers what the first left out |
| C2 | No path that loses a database, a volume or the last good backup | First hunt fixed and reviewed; a second one covers what the first left out |
| C3 | Metered use equals an independent model over random histories, and the console shows what is invoiced | The billing fixes are reviewed; the independent model is still to be repeated on the final code |
| C4 | A deploy, wake, rollback or restart that fails half way leaves the old version serving and says so | Fixed, with a random-order test that stops the control plane after every step; review of the last three fixes is running |
| C5 | The control plane builds and passes its tests against this framework version | Backend 7,778 and console 2,101 tests pass against this branch; the suites that need a real Postgres are running |
| C6 | Deployed bundles that still import a name removed in 0.43 are known before the runtime rolls | Open: needs the live fleet |
| C7 | A restore drill and an upgrade of one real project, on the live platform | Owner: needs the live platform |

## Not part of 1.0

New features, new prices, MongoDB, and the packages that
[compatibility.md](../compatibility.md#what-10-promises) calls experimental.
