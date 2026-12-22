/** An unnamed array item is headed by its position, `#1`, not by its path (`ingredients.0`). */
export function arrayItemTitle(propertyKey: string): string {
    const index = /\.(\d+)$/.exec(propertyKey)?.[1];
    return index === undefined ? propertyKey : `#${Number(index) + 1}`;
}
