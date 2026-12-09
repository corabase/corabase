import React from "react";
import { Sequence } from "remotion";
import { Sting } from "./Sting";
import { STING_FRAMES } from "./cues";

/**
 * Every film opens on the logo sting: the sting's 100 frames, then the film
 * from its own frame 0. The film runs inside its own Sequence, so its timing,
 * its take and its sound are untouched — only shifted.
 *
 * `sting: false` renders the film alone, at its own frame numbers: the frame
 * audit (scripts/audit-film.ts) passes it, because it reads frames off the
 * film's own timing. The recording page plays the film components directly,
 * never these compositions, so it is unaffected.
 */
export type StingProps = { sting?: boolean };

/** How many frames the sting adds in front of the film. */
export const stingLead = (props: StingProps): number => (props.sting === false ? 0 : STING_FRAMES);

export function withSting<P extends object>(Film: React.ComponentType<P>): React.FC<P & StingProps> {
    const Opened: React.FC<P & StingProps> = (props) => {
        const lead = stingLead(props);
        if (lead === 0) return <Film {...props} />;
        return (
            <>
                <Sequence durationInFrames={lead} name="Sting">
                    <Sting />
                </Sequence>
                <Sequence from={lead} name="Film">
                    <Film {...props} />
                </Sequence>
            </>
        );
    };
    Opened.displayName = `WithSting(${Film.displayName ?? Film.name ?? "Film"})`;
    return Opened;
}
