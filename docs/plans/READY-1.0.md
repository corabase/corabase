# When is Corabase ready for 1.0

The bar for calling 1.0 ready, written on 22 December 2026 after 0.43.0. Each
line needs evidence: a test, a run or a commit. "It looked fine" is not
evidence. Cutting the release stays the owner's call.

## Framework

| # | Bar | State |
| --- | --- | --- |
| F1 | Every public name and wire shape has a baseline, and losing one fails CI | Names since 0.43.0; response bodies, `--json` output, `cora` tables and HTTP routes on `hardening-0.44` |
| F2 | No open bug that loses data, leaks data or lets someone in | Open: fixes in progress |
| F3 | Two hunts in a row over the whole request path, auth, realtime, storage, offline and the CMS find nothing of that kind | Open: rounds 1 and 2 both found some |
| F4 | A project on 0.38, 0.40 and 0.42 upgrades to this version with its data, policies and sessions intact, by following the written guide only | Open |
| F5 | A backend survives the database restarting, a full disk, a killed process and a slow network without losing an acknowledged write | Open |
| F6 | Every template goes from `cora init` to a saved row by its README alone | Open |
| F7 | The decisions that cannot change after 1.0 are taken and written in `docs/compatibility.md` | Open |
| F8 | Every documented command, route, option and example is true | `verify:docs:strict` checks names; behaviour is open |
| F9 | Every lane CI runs is green on the release commit, twice | Open |

## Cloud

| # | Bar | State |
| --- | --- | --- |
| C1 | No path from one customer to another's data, secrets or control | Open: hunt running |
| C2 | No path that loses a database, a volume or the last good backup | Open: hunt running |
| C3 | Metered use equals an independent model over random histories, and the console shows what is invoiced | Open: hunt running |
| C4 | A deploy, wake, rollback or restart that fails half way leaves the old version serving and says so | Open: hunt running |
| C5 | The control plane builds and passes its tests against this framework version | Open |
| C6 | Deployed bundles that still import a name removed in 0.43 are known before the runtime rolls | Open: needs the live fleet |
| C7 | A restore drill and an upgrade of one real project, on the live platform | Owner: needs the live platform |

## Not part of 1.0

New features, new prices, MongoDB, and the packages that
[compatibility.md](../compatibility.md#what-10-promises) calls experimental.
