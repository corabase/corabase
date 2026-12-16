/**
 * `@corabase/server/testing`: what a project's tests import to stand in for
 * the backend. Node-only, like the root.
 *
 * `_setCorabaseMock(mock)` makes `corabase` (the singleton every function,
 * cron and hook reaches) answer from `mock`; `_resetCorabaseMock()` puts the
 * real one back. The root still exports both at runtime for bundles built
 * before this entry existed, but its types no longer name them.
 */
export { _setCorabaseMock, _resetCorabaseMock } from "./singleton";
