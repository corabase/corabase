import { en } from "@corabase/app";

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** What a message says outside the panel, where no language was chosen. */
export function inEnglish(key: string, vars: Record<string, string | number> = {}): string {
    const text = Object.entries(en).find(([name]) => name === key)?.[1] ?? key;
    return text.replace(/{{(\w+)}}/g, (whole: string, name: string) => name in vars ? String(vars[name]) : whole);
}
