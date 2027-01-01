/** House numbers in ascending order, each one before its suffixes, e.g. `12`, `12A`, `14`, as in `addr:housenumber` (fork) */
export function sortedHouseNumbers(housenumbers: string[]): string[] {
    return [...housenumbers].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
