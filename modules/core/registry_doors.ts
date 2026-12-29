/** Civic numbers of OSM and of the property registry, to link its units with their door (fork) */

/** One civic number with its suffix, as in OSM: `12`, `12A`, `12-a` */
const CIVIC = /^(\d+)[- ]?([a-z]?)$/i;

/**
 * Civic number written as the address API does, e.g. `12A`.
 * @param housenumber Value of `addr:housenumber`
 * @returns null for several numbers, a unit, or none
 */
export function civicOf(housenumber: string | undefined): string | null {
    const [, number, suffix] = CIVIC.exec(housenumber?.trim() ?? '') ?? [];
    return number ? number + suffix.toUpperCase() : null;
}

/** Civic number of all these units, null when they differ or when one has none, or several */
export function sharedCivic(units: { civic: string | null }[]): string | null {
    const [first] = units;
    return units.every(({ civic }) => civic === first.civic) ? first.civic : null;
}
