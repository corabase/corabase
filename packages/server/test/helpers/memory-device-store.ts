import { createHash } from "crypto";
import type { DeviceLoginPoll, DeviceLoginRecord, DeviceLoginStatus, DeviceLoginStore, NewDeviceLogin } from "../../src/auth/device-login-store";

interface Row extends NewDeviceLogin {
    status: DeviceLoginStatus;
    uid: string | null;
    aal: "aal1" | "aal2" | null;
    decidedAt: Date | null;
    createdAt: Date;
    lastPolledAt: Date | null;
}

/** The device sign-in store's contract in memory, on a clock the test moves. */
export function memoryDeviceStore() {
    let now = Date.now();
    const rows = new Map<string, Row>();
    const hash = (code: string) => createHash("sha256").update(code).digest("hex");
    const byUserCode = (userCode: string) => [...rows.values()].find(row => row.userCode === userCode);
    const expired = (row: Row) => row.expiresAt.getTime() <= now;

    const store: DeviceLoginStore = {
        ensureTables: async () => undefined,
        async create(deviceCode, login) {
            if (byUserCode(login.userCode)) return false;
            rows.set(hash(deviceCode), { ...login, status: "pending", uid: null, aal: null, decidedAt: null, createdAt: new Date(now), lastPolledAt: null });
            return true;
        },
        async findByUserCode(userCode): Promise<DeviceLoginRecord | null> {
            const row = byUserCode(userCode);
            if (!row) return null;
            return {
                userCode: row.userCode,
                clientName: row.clientName,
                requestIp: row.requestIp,
                requestUserAgent: row.requestUserAgent,
                status: row.status,
                createdAt: row.createdAt,
                expiresAt: row.expiresAt,
                expired: expired(row)
            };
        },
        async decide(userCode, decision) {
            const row = byUserCode(userCode);
            if (!row || row.status !== "pending" || expired(row)) return false;
            row.status = decision.approve ? "approved" : "denied";
            row.uid = decision.uid;
            row.aal = decision.approve ? decision.aal : null;
            // The application's clock, as the SQL store records it: what it
            // is compared with, the revocation watermark, is written by it.
            row.decidedAt = (decision.approve && decision.at) || new Date(Date.now());
            return true;
        },
        async poll(deviceCode): Promise<DeviceLoginPoll | null> {
            const row = rows.get(hash(deviceCode));
            if (!row) return null;
            const previous = row.lastPolledAt;
            row.lastPolledAt = new Date(now);
            return {
                status: row.status,
                expired: expired(row),
                intervalSeconds: row.intervalSeconds,
                secondsSincePreviousPoll: previous ? (now - previous.getTime()) / 1000 : null
            };
        },
        async slowDown(deviceCode, step) {
            const row = rows.get(hash(deviceCode));
            if (row) row.intervalSeconds += step;
        },
        async consume(deviceCode) {
            const row = rows.get(hash(deviceCode));
            if (!row || row.status !== "approved" || expired(row) || !row.uid || !row.decidedAt) return null;
            row.status = "consumed";
            return { uid: row.uid, aal: row.aal ?? "aal1", decidedAt: row.decidedAt };
        }
    };
    return { store, advance: (seconds: number) => { now += seconds * 1000; } };
}
