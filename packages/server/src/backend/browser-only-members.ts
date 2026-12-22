import { warnDeprecated } from "@corabase/common";

/** What a client in the browser is told about who is signed in. */
interface BrowserOnlyMembers {
    setToken: (token: string | null) => void;
    setAuthTokenGetter: (getter: () => Promise<string | null>) => void;
    setOnUnauthorized: (handler: () => Promise<boolean>) => void;
}

/**
 * The members of the server's own client that change whose calls it makes. One
 * client is shared by every request, so they were never right to call there;
 * they still do what they did, and say so once.
 */
export function browserOnlyMembers(client: BrowserOnlyMembers): BrowserOnlyMembers {
    const { setToken, setAuthTokenGetter, setOnUnauthorized } = client;
    const warn = (member: keyof BrowserOnlyMembers) => warnDeprecated(
        `corabase.${member}`,
        `\`corabase.${member}\` is for a client in the browser. The server's client signs its own calls and every request ` +
        "shares it, so changing whose they are changes it for all of them. To act as a caller, use the request's `getSql(c)` or `c.get(\"driver\")`."
    );
    return {
        setToken: token => {
            warn("setToken");
            setToken(token);
        },
        setAuthTokenGetter: getter => {
            warn("setAuthTokenGetter");
            setAuthTokenGetter(getter);
        },
        setOnUnauthorized: handler => {
            warn("setOnUnauthorized");
            setOnUnauthorized(handler);
        }
    };
}
