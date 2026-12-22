/**
 * The address a rate limit counts by, from the address a request came from.
 *
 * One caller has to be one bucket, and an address has many spellings: a proxy
 * that appends `1.2.3.4:<port>` writes a new one per connection, and a
 * dual-stack socket says `::ffff:1.2.3.4` for the caller a proxy calls
 * `1.2.3.4`. An IPv6 network is also handed out as a /64, so everyone on it
 * holds 2^64 addresses to send from. Keyed by the string, each was a fresh
 * allowance.
 *
 * For the key only. What a session row or a log line shows is the address as
 * it was reported.
 *
 * Pure, and with no Node import, so `functions/rate-limit.ts` can use it.
 *
 * @module
 */
import { ipVersion } from "../utils/ip-address";

/**
 * The bucket of every caller whose address cannot be read. One for all of
 * them: a bucket per unreadable spelling would be a free one per request.
 */
const UNKNOWN_ADDRESS = "unknown";

/** `1.2.3.4` for an IPv4 caller, `2001:db8:1:2::/64` for an IPv6 one, `unknown` for anything else. */
export function rateLimitAddress(address: string): string {
    const host = hostOf(address.trim());
    const version = ipVersion(host);
    if (version === 4) return host;
    if (version === 0) return UNKNOWN_ADDRESS;

    const groups = ipv6Groups(host);
    const prefix = groups.slice(0, 6).join(":");
    // IPv4-mapped (::ffff:0:0/96), and an IPv4 caller seen through a NAT64
    // gateway (64:ff9b::/96), where one /64 would hold every IPv4 caller.
    if (prefix === "0:0:0:0:0:ffff" || prefix === "64:ff9b:0:0:0:0") {
        return groups.slice(6)
            .flatMap(group => { const bits = parseInt(group, 16); return [bits >> 8, bits & 0xff]; })
            .join(".");
    }
    return `${groups.slice(0, 4).join(":").replace(/(^|:)0(:0)*$/, "")}::/64`;
}

/** `address` without brackets, port or zone id. */
function hostOf(address: string): string {
    const bracketed = /^\[([^\]]*)\](?::\d+)?$/.exec(address);
    const unzoned = (bracketed ? bracketed[1] : address).split("%", 1)[0];
    if (bracketed || ipVersion(unzoned) !== 0) return unzoned;
    // Not an address as it stands: `1.2.3.4:51312`, or an unbracketed IPv6
    // address with a port after it.
    return unzoned.replace(/:\d{1,5}$/, "");
}

/** The eight groups of a valid IPv6 address, lower-case and without leading zeros. */
function ipv6Groups(address: string): string[] {
    const [head, tail] = address.split("::").map(part => part.split(":").filter(Boolean).flatMap(hexGroups));
    if (tail === undefined) return head;
    return [...head, ...Array<string>(8 - head.length - tail.length).fill("0"), ...tail];
}

/** One group, or the two a trailing dotted quad stands for. */
function hexGroups(group: string): string[] {
    if (!group.includes(".")) return [parseInt(group, 16).toString(16)];
    const [a, b, c, d] = group.split(".").map(Number);
    return [((a << 8) | b).toString(16), ((c << 8) | d).toString(16)];
}
