import React from "react";
import { useTranslation } from "@corabase/app";

const GAP = "\u0000";

/** A translated sentence with an element in it: `children`, where the language puts `{{gap}}`. */
export function TranslatedAround({ sentence, gap, children }: { sentence: string; gap: string; children: React.ReactNode }) {
    const { t } = useTranslation();
    const [before, after] = t(sentence, { [gap]: GAP }).split(GAP);
    return <>{before}{children}{after}</>;
}
