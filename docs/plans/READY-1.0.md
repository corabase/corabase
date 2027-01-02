# What is left before 1.0

Rewritten on 1 January 2027. The earlier bar asked for two bug hunts in a row
that find nothing. A hunt over a codebase this size nearly always finds
something, so that bar could not be met, and each find became one more minor.
This list is finite. It does not grow.

## The rule

- **0.47.0 carries this list, and the version after it is the 1.0 release
  candidate.** The owner chose on 1 January 2027 to release it as a minor first.
- **No features and no speed-ups** go in until 1.0 is out.
- **Three things stop 1.0:** a bug that loses data, a bug that leaks data, and a
  bug that lets someone in. Such a bug is fixed on the candidate, and nothing
  else starts again because of it.
- **Everything else waits for 1.0.1.** 1.0 promises that the API does not break.
  It does not promise that there are no bugs.

Cutting the candidate and 1.0 stays the owner's call.

## The list

| # | Item | State |
| --- | --- | --- |
| 1 | The fixes of the 28 December audit: a stuck `db migrate`, a backup without its admin-only rows, a unique index left out in silence | Merged |
| 2 | `cora schema introspect` no longer makes the server overwrite dates the app sends | Fixed |
| 3 | Who may join a realtime channel is decided and written in [compatibility.md](../compatibility.md#decided-as-they-are) | Written |
| 4 | Projects on 0.38, 0.40 and 0.42 upgrade to this version with data, policies and sessions intact, and `cora init` works from a registry install | Rehearsed on 1 January 2027: every row, file, password and deployed session kept. One fault found, a move that went ahead when the login was never granted `cora_user`; fixed with tests |
| 5 | One security pass over sign-in with Supabase accounts, new in 0.46 | Done on 1 January 2027: nobody outside can forge a session; five faults found, all fixed with a test each |
| 6 | Every lane CI runs is green on the candidate's commit | Green on a Mac on 1 January 2027: static, build, unit and every end-to-end lane. CI itself runs once the branch is pushed |

## After the candidate

Our own apps first, then the client projects, Unfeigned last. Then 1.0.

## Met before this list

The API lock (every public name and wire shape has an enforced baseline), the
drills with a restarted, killed, paused and frozen database, and the payment and
metering models on Cloud. The evidence is in this file's history.

## Not part of 1.0

New features, new prices, MongoDB, the packages that
[compatibility.md](../compatibility.md#what-10-promises) calls experimental, and
Cloud's own operations, the restore drill on a hosted project among them: Cloud
ships apart from the framework.
