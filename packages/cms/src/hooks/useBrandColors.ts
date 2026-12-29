import { useLayoutEffect } from "react";

export interface BrandColorsOptions {
    /**
     * Primary brand color applied to `--color-primary` on `:root`
     * (for example `"#0D9488"` or `"oklch(0.58 0.16 250)"`).
     *
     * `@corabase/ui/theme.css` derives `--color-primary-light`, `--color-primary-dark`,
     * `--color-primary-bg`, and WCAG contrast-adaptive `--color-on-primary`
     * automatically from `--color-primary`.
     */
    primaryColor?: string;
    /**
     * Secondary accent color applied to `--color-secondary` on `:root`.
     */
    secondaryColor?: string;
}

const UNSAFE_CSS_VALUE_PATTERN = /[;{}\r\n\\]|\/\*|\*\/|url\s*\(/i;

/**
 * Validates that a candidate CSS color value cannot break out of a custom
 * property declaration or trigger an external `url(...)` fetch.
 */
export function isSafeCssColorValue(value: string): boolean {
    const trimmed = value.trim();
    if (trimmed.length === 0 || trimmed.length > 128) return false;
    return !UNSAFE_CSS_VALUE_PATTERN.test(trimmed);
}

/**
 * Applies optional white-label `--color-primary` and `--color-secondary`
 * overrides onto `document.documentElement` (`:root`) so derived relative-color
 * tokens (`--color-on-primary`, `--color-primary-bg`, etc.), the login screen,
 * and document-level portals all inherit the brand palette.
 */
export function useBrandColors({ primaryColor, secondaryColor }: BrandColorsOptions): void {
    const normalizedPrimary = primaryColor?.trim();
    const normalizedSecondary = secondaryColor?.trim();

    useLayoutEffect(() => {
        if (typeof document === "undefined") return;
        const rootStyle = document.documentElement.style;
        const restored: Array<() => void> = [];

        const applyToken = (property: "--color-primary" | "--color-secondary", raw: string | undefined) => {
            if (raw === undefined || raw === "") return;
            if (!isSafeCssColorValue(raw)) return;
            const previous = rootStyle.getPropertyValue(property);
            rootStyle.setProperty(property, raw);
            restored.push(() => {
                if (previous) {
                    rootStyle.setProperty(property, previous);
                } else {
                    rootStyle.removeProperty(property);
                }
            });
        };

        applyToken("--color-primary", normalizedPrimary);
        applyToken("--color-secondary", normalizedSecondary);

        return () => {
            for (let i = restored.length - 1; i >= 0; i--) {
                restored[i]();
            }
        };
    }, [normalizedPrimary, normalizedSecondary]);
}
