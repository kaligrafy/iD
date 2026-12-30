import { groupBy, uniqBy } from 'es-toolkit';

import { t } from '../core/localizer';
import { roundedLoc } from '../core/registry_doors';
import { services } from '../services';
import { showMessage } from './address_points';
import { addressSourcesAround } from './address_sources';
import { addressAction, areMissingInOsm, missingAddress } from './missing_address';
import { linkedPlace } from './registry_links';

/**
 * Add to OSM, as one step of the edits of iD, the addresses missing there of the units of the view already on their door
 * (fork), e.g. aligned before iD added them. The same ones as when a unit is put on its door (see `missingAddress`), where
 * it is: neither the units nor the RQA points move. An address that several lots have is left out: which one it is for is
 * for the user to tell. A message gives how many are added, and how many aligned points are still without address.
 */
export function addAlignedAddresses(context: iD.Context) {
    const extent = context.map().extent();
    const sourcesOf = addressSourcesAround(context, extent);
    const missing = services.addressValidation.units(extent)
        .filter((unit) => unit.aligned && areMissingInOsm(context, [unit], sourcesOf));

    const found = missing.flatMap((unit) => {
        const place = linkedPlace(context, [unit]);
        const tags = unit.separated ? undefined : missingAddress(context, place, unit.loc, sourcesOf)?.osmTags;
        return tags ? [{ tags, unit, door: place.door }] : [];
    });
    const sameAddresses = groupBy(found, ({ tags }) => `${tags['addr:housenumber']} ${tags['addr:street']}`);
    const added = Object.values(sameAddresses).filter(({ length }) => length === 1).flat();
    if (added.length) {
        const actions = added.map(({ tags, unit, door }) => addressAction(tags, unit.loc, door));
        context.perform(
            (graph) => actions.reduce((edited, action) => action(edited), graph),
            t('address_validation.add_addresses_annotation')
        );
    }

    const left = uniqBy(missing, ({ loc }) => roundedLoc(loc).join()).length - added.length;
    showMessage(context, added.length
        ? t('address_validation.addresses_added', { count: added.length, left })
        : t('address_validation.no_address_to_add', { left }));
}
