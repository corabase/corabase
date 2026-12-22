import { cronJobsFrom, loadCrons } from "../../../server/src/cron";
import { projectFile, projectModule, type Project } from "./kit";
import fs from "node:fs";
import path from "node:path";

/** The project's job as the scheduler registers it: read from its file by the real loader. */
export async function loadCron(name: string) {
    const jobs = cronJobsFrom(await loadCrons(projectFile("backend/crons"), {
        importModule: async (spec: string) => projectModule(`backend/crons/${path.basename(spec).replace(/\.[cm]?[jt]s$/, "")}`)
    } as never));
    const job = jobs.find(j => j.id === name);
    if (!job) throw new Error(`No cron "${name}" in ${fs.existsSync(projectFile("backend/crons")) ? fs.readdirSync(projectFile("backend/crons")) : "a missing backend/crons"}`);
    return job.definition;
}

/** Run a job once over the booted project's own data plane, with what it e-mails captured. */
export async function runCron(p: Project, name: string, scheduledAt: Date, send?: (message: any) => Promise<unknown>) {
    const definition = await loadCron(name);
    const logs: string[] = [];
    const server = p.backend.corabase as unknown as object;
    const email = { isConfigured: () => true, send: async (message: unknown) => { await send?.(message); return { messageId: "m" }; } };
    const corabase = new Proxy(server, { get: (target, key) => key === "email" ? email : Reflect.get(target, key) });
    const result = await definition.handler({
        jobId: name, scheduledAt, log: (...args: unknown[]) => { logs.push(args.map(String).join(" ")); },
        signal: new AbortController().signal, corabase
    } as never);
    return { result, logs };
}
