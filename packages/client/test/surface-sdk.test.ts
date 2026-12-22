/**
 * `contracts/surfaces/sdk.txt` lists every function a client really has.
 *
 * The baseline is read from the types (`tooling/scripts/type-surface.mjs`). This
 * asks the other side: a client is made, and every function on it, at any
 * depth, has to have a line. A scan that stopped seeing what a factory returns,
 * which is how `auth` and `functions` went unrecorded until 0.44, fails here.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "@jest/globals";
import { createCorabaseClient } from "../src/index";

const lines = fs.readFileSync(path.resolve(__dirname, "../../../contracts/surfaces/sdk.txt"), "utf8").split("\n");

/** What each path or type holds: member name → the line's text after the name. */
const members = new Map<string, Map<string, string[]>>();
for (const line of lines) {
    const found = /^((?:[\w$@/[\]]|\.(?=\w)|\(\w*\))+)\.([\w$]+)\??([<(:].*)$/.exec(line);
    if (!found) continue;
    const [, owner, name, rest] = found;
    const held = members.get(owner) ?? new Map<string, string[]>();
    held.set(name, [...held.get(name) ?? [], rest]);
    members.set(owner, held);
}

/** Where the members of `owner.name` are listed: under its path, and under each type its line names. */
function ownersOf(owners: string[], name: string): string[] {
    return owners.flatMap(owner => (members.get(owner)?.get(name) ?? []).flatMap(rest => {
        const types = rest.startsWith(":") ? rest.slice(1).split(/[&|]/).map(type => type.trim().replace(/<.*$/, "").replace(/ \(readonly\)$/, "")) : [];
        return [`${owner}.${name}`, ...types];
    }));
}

const client = createCorabaseClient({
    baseUrl: "http://localhost:1",
    offline: true,
    auth: { autoRefresh: false, persistSession: false }
});
afterAll(() => client.close());

interface Found { path: string; listed: boolean; ofClass: boolean }

/**
 * Every function of an object of ours, by path. An instance's methods are its
 * class's, `private` ones among them, which a running object does not tell from
 * the rest: they are marked, and only what a factory builds is held to have a line.
 */
function functionsOf(value: object, at: string[], owners: string[], out: Found[]): void {
    const ofClass = ![Object.prototype, null].includes(Object.getPrototypeOf(value));
    const names = new Set<string>();
    for (let level: object | null = value; level && level !== Object.prototype; level = Object.getPrototypeOf(level)) {
        for (const name of Object.getOwnPropertyNames(level)) names.add(name);
    }
    for (const name of names) {
        if (name === "constructor" || name.startsWith("_")) continue;
        const held: unknown = Reflect.get(value, name);
        const here = [...at, name];
        if (typeof held === "function") {
            out.push({ path: here.join("."), ofClass, listed: owners.some(owner => members.get(owner)?.has(name)) });
        } else if (typeof held === "object" && held !== null && here.length < 6 && !Array.isArray(held)) {
            const next = ownersOf(owners, name);
            if (next.length > 0) functionsOf(held, here, next, out);
        }
    }
}

describe("contracts/surfaces/sdk.txt", () => {
    const found: Found[] = [];
    functionsOf(client, ["client"], ["client"], found);

    it("has a line for every function a factory puts on a client, but for those outside the promise", () => {
        const page = fs.readFileSync(path.resolve(__dirname, "../../../docs/compatibility.md"), "utf8");
        const outside = [...page.matchAll(/^- `(auth\.\w+)`/gm)].map(match => `client.${match[1]}`);
        expect(found.filter(({ listed, ofClass }) => !listed && !ofClass).map(({ path: at }) => at).sort()).toEqual(outside.sort());
    });

    it("was asked about the parts factories build", () => {
        const paths = found.filter(({ listed }) => listed).map(({ path: at }) => at);
        expect(paths).toEqual(expect.arrayContaining([
            "client.auth.signInWithEmail", "client.auth.mfa.enroll", "client.functions.invoke", "client.rpc", "client.batch",
            "client.storage.putObject", "client.realtime.channel", "client.push.subscribe", "client.offline.sync", "client.admin.listUsers"
        ]));
        expect(paths.length).toBeGreaterThan(120);
    });
});
