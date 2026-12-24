const React = require("react");

/**
 * react-router, stubbed for every suite: its ESM build does not load under
 * this jest setup. The query string is real state, so a view that keeps its
 * selection in `?table=` reads back what it wrote; navigation is recorded on
 * `navigated` instead of happening.
 *
 * A suite that needs something specific still says so with its own
 * `jest.mock("react-router", …)`, which wins over this file.
 */
const navigated = [];

// One query string for every component on the page, and an empty one again when
// the last of them is gone.
let query = new URLSearchParams();
const readers = new Set();
const subscribe = (notify) => {
    readers.add(notify);
    return () => {
        readers.delete(notify);
        if (readers.size === 0) query = new URLSearchParams();
    };
};
const setQuery = (next) => {
    const value = typeof next === "function" ? next(query) : next;
    if (value === query) return;
    query = new URLSearchParams(value);
    [...readers].forEach((notify) => notify());
};

function useSearchParams() {
    return [React.useSyncExternalStore(subscribe, () => query), setQuery];
}

function useNavigate() {
    return React.useCallback((to) => {
        navigated.push(to);
    }, []);
}

module.exports = {
    __esModule: true,
    navigated,
    useSearchParams,
    useNavigate,
    useLocation: () => ({ pathname: "/", search: "", hash: "", state: null, key: "default" }),
    useParams: () => ({}),
    Navigate: () => null,
    Link: ({ to, children, ...props }) => React.createElement("a", { href: String(to), ...props }, children),
    MemoryRouter: ({ children }) => children,
    Routes: ({ children }) => children,
    Route: () => null
};
