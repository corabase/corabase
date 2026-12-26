import React from "react";
import { en } from "../../../app/src/locales/en";

/**
 * The panel's words as an English reader sees them, for tests that look for
 * them. `english` stands in where a test replaces `@corabase/app`; `InEnglish`
 * is the wrapper for a component rendered on its own.
 */
const WORDS: Record<string, string | undefined> = { ...en };

function t(key: string, vars: Record<string, string | number> = {}): string {
    const words = (vars.count === 1 ? WORDS[`${key}_one`] : undefined) ?? WORDS[key] ?? key;
    return words.replace(/\{\{\s*(\w+)\s*\}\}/g, (gap, name: string) => String(vars[name] ?? gap));
}

export const english = { t };

export function InEnglish({ children }: { children: React.ReactNode }) {
    // Read when rendered: a test that replaces the package may not be able to load it.
    const { CorabaseI18nProvider } = jest.requireActual<typeof import("@corabase/app")>("@corabase/app");
    return <CorabaseI18nProvider locale="en">{children}</CorabaseI18nProvider>;
}
