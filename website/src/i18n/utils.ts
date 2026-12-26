import { ui, defaultLang } from "./locales";
import { existsInEveryLanguage } from "./localised-routes";
import { withTrailingSlash } from "./trailing-slash";

export { withTrailingSlash };

export function getLangFromUrl(url: URL) {
  const [, lang] = url.pathname.split("/");
  if (lang in ui) return lang as keyof typeof ui;
  return defaultLang;
}

export function getUnlocalizedPath(url: URL) {
  const [, lang, ...rest] = url.pathname.split("/");
  if (lang in ui) {
    return "/" + rest.join("/");
  }
  return url.pathname;
}

export function useTranslations(lang: keyof typeof ui) {
  return function t(key: keyof (typeof ui)[typeof defaultLang]): string {
    const text: string = ui[lang][key] || ui[defaultLang][key];
    return lang === defaultLang ? text : localiseLinks(text, lang);
  };
}

/**
 * Links written inside a translated string (`<a href="/pricing/">`) keep the
 * reader in their language. The strings carry the English path in every locale,
 * so a German reader who followed one was on the English site from there on.
 */
function localiseLinks(text: string, lang: string): string {
  return text.replace(/(<a\b[^>]*?\shref=["'])(\/[^"']*)/g, (match, before: string, path: string) =>
    existsInEveryLanguage(path.replace(/[?#].*$/, "")) ? `${before}/${lang}${path}` : match
  );
}

export function useTranslatedPath(lang: keyof typeof ui) {
  return function translatePath(path: string, l: string = lang) {
    return withTrailingSlash(l === defaultLang ? path : `/${l}${path}`);
  };
}
