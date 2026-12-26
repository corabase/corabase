import { useEffect, useLayoutEffect } from "react";

/** A layout effect, and on a server, which has no layout, one that does not run. */
export const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
