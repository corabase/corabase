import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

/**
 * A setting the scaffold documents reaches the server the scaffold runs.
 *
 * Compose gives a container the variables its file names. `.env.example` listed
 * SMTP, S3 and the rest, the README said to set them in `.env`, and
 * docker-compose.yml named none of them: a password reset sent no email, and
 * uploads stayed on the disk, with nothing anywhere saying the variable had not
 * arrived.
 */
const CLI_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (file: string) => fs.readFileSync(path.join(CLI_ROOT, file), "utf8");

const SCAFFOLD = "templates/template/docker-compose.yml";
const EJECTED = "templates/eject/docker-compose.custom.yml";
const SELFHOST = "../../infra/docker/docker-compose.selfhost.yml";

/** Documented in `.env.example`, and not the server container's to be given. */
const NOT_PASSED: Record<string, string> = {
    ALLOW_LOCALHOST_IN_PRODUCTION: "loopback in a container is the container",
    CORABASE_BASE_URL: "read by the CLI",
    DATABASE_PASSWORD: "already inside DATABASE_URL",
    FRONTEND_URL: "the development server's in .env; the file says to write it there",
    GCS_BUCKET: "the image does not ship the Google Cloud Storage library",
    GCS_KEY_FILENAME: "as GCS_BUCKET",
    GCS_PROJECT_ID: "as GCS_BUCKET",
    PG_DUMP_PATH: "the image has its own",
    PG_RESTORE_PATH: "the image has its own",
    CORABASE_VERSION: "the image's tag"
};

function documented(): string[] {
    const names = [...read("templates/template/.env.example").matchAll(/^#?\s*([A-Z][A-Z0-9_]{3,})=/gm)].map(m => m[1]);
    // A named bucket's variables are the project's to add; VITE_* are the build's.
    return [...new Set(names)].filter(name => !name.includes("__") && !name.startsWith("VITE_"));
}

/** The keys of the server's `environment:`; no other service in these files is the runtime. */
function passed(file: string): Set<string> {
    const compose = read(file);
    const api = compose.slice(compose.indexOf("\n  api:"));
    const environment = api.slice(api.indexOf("\n    environment:"), api.indexOf("\n    volumes:"));
    return new Set([...environment.matchAll(/^ {6}([A-Z][A-Z0-9_]*):/gm)].map(m => m[1]));
}

describe("the self-hosted server's environment", () => {
    it.each([SCAFFOLD, SELFHOST])("%s passes every setting .env.example documents", file => {
        const env = passed(file);
        const own = file === SELFHOST
            // No volume there, no superuser split, and its operator writes the whole .env.
            ? new Set(["ADMIN_CONNECTION_STRING", "NODE_ENV", "STORAGE_PATH", "FORCE_LOCAL_STORAGE"])
            : new Set<string>();
        const names = documented();
        expect(names).toContain("SMTP_HOST");
        expect(names.filter(name => !env.has(name) && !(name in NOT_PASSED) && !own.has(name))).toEqual([]);
    });

    // Compose reads `S3_ENDPOINT=    # Required for R2` as an endpoint named
    // "# Required for R2"; `cora dev` reads it as empty.
    it("no empty setting in .env.example has a comment behind it", () => {
        const lines = read("templates/template/.env.example").split("\n");
        expect(lines.filter(line => /^#?\s*[A-Z][A-Z0-9_]*=\s+#/.test(line))).toEqual([]);
    });

    it("the ejected stack reads all of .env, and overrides what is only true of a laptop", () => {
        const compose = read(EJECTED);
        expect(compose).toContain("\n    env_file: .env\n");
        expect(compose).toMatch(/\n {6}FRONTEND_URL: ""\n/);
    });

    it("the ejected stack opens the scaffold's volume with the image that wrote it", () => {
        // Another image is another C library: text indexes sorted by one are
        // searched wrongly by the other, and nothing errors.
        const image = (file: string) => /\n {2}db:\n(?:.*\n)*? {4}image: (\S+)/.exec(read(file))?.[1];
        expect(image(SCAFFOLD)).toBeDefined();
        expect(image(EJECTED)).toBe(image(SCAFFOLD));
    });
});
