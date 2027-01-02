import { groupBy, uniqBy } from 'es-toolkit';

import { t } from '../core/localizer';
import { accuracyTags } from '../core/registry_approximation';
import type { PlacedUnit } from '../core/registry_lots';
import { joinedMoves } from '../core/registry_moves';
import { modeBrowse } from '../modes/browse';
import type { osmNode } from '../osm';
import { services } from '../services';
import { addressChoices, buildingActions, buildingWarnings, groupAddresses, groupEdit, type AddressChoices } from './address_groups';
import { isAligning, performMoves, showMessage } from './address_points';
import { selectedPlaces } from './selected_units';
import { addressAction } from './missing_address';
import { isAddressDoor, isDoorNode } from './registry_links';

/** Edits of all the selected addresses at once (fork): created in OSM, or grouped on one node for the ones close to each
 * other */

const selectedNodes = (context: iD.Context): osmNode[] => context.selectedIDs().flatMap((id) => {
    const entity = context.hasEntity(id);
    return entity?.type === 'node' ? [entity as osmNode] : [];
});

/** What can be grouped in the selection */
export interface SelectedGroups {
    /** One group for each node to make */
    groups: AddressChoices[];
    /** Number of groups not made because their postal codes differ */
    blockedCount: number;
    /** Whether the addresses are only grouped by their distance: the ones of units selected together, of a lasso, or in several lots */
    isByDistance: boolean;
}

/** What can be done with the addresses close to each other, from the units and the nodes with an address. The groups with
 * an address out of the selection are not given, nor twice the same one. */
function choicesByDistance(context: iD.Context, nodes: osmNode[], places: PlacedUnit[][]): AddressChoices[] {
    const doors = nodes.filter((node) => isAddressDoor(context, node));
    const selectedIds = new Set(doors.map(({ id }) => id));
    const usedIds = new Set<string>();
    const found: AddressChoices[] = [];
    const add = (choices: AddressChoices | undefined) => {
        if (!choices || choices.grouped.some(({ id }) => !selectedIds.has(id) || usedIds.has(id))) return;
        choices.grouped.forEach(({ id }) => usedIds.add(id));
        found.push(choices);
    };
    for (const units of places) add(addressChoices(context, [], units));
    for (const door of doors) if (!usedIds.has(door.id)) add(addressChoices(context, [door]));
    return found;
}

/**
 * Groups of the selected addresses. Nodes of a lot selected one by one are a single group, whatever their distance, and
 * the units or the node of a single place are grouped as with the button of its panel.
 * @param context The iD application context
 */
export function selectedGroups(context: iD.Context): SelectedGroups {
    const nodes = selectedNodes(context);
    const together = selectedPlaces(context);
    const units = services.addressValidation.getError(context.selectedErrorID() ?? '')?.units ?? [];
    const single = together ? undefined : addressChoices(context, nodes, units);
    const choices = single ? [single] : choicesByDistance(context, nodes, together ?? []);
    return {
        groups: choices.filter(({ group }) => group),
        blockedCount: choices.filter(({ hasOtherPostcode }) => hasOtherPostcode).length,
        isByDistance: !single
    };
}

/**
 * Put the selected addresses on one node for each group, as one step to undo. The node of a single group is then selected.
 * @returns false when it does not apply: nothing is selected, or the units are not shown
 */
export function groupSelectedAddresses(context: iD.Context): boolean {
    if (!isAligning(context) || context.mode()!.id === 'browse') return false;
    const { groups, blockedCount } = selectedGroups(context);
    if (groups.length === 1) {
        groupAddresses(context, groups[0]);
    } else if (groups.length) {
        const edits = groups.map((choices) => groupEdit(context, choices));
        const actions = edits.flatMap((edit) => edit.actions);
        performMoves(context, joinedMoves(edits.map(({ moves }) => moves)), {
            action: (graph) => actions.reduce((edited, action) => action(edited), graph),
            annotation: t('address_validation.groups.group.annotation.addresses')
        });
        context.enter(modeBrowse(context) as any);
    }
    const messages = [
        ...(groups.length > 1 || (groups.length && blockedCount) ? [t('address_validation.groups.selection.grouped', { count: groups.length })] : []),
        ...(blockedCount ? [t('address_validation.groups.selection.blocked', { count: blockedCount })] : [])
    ];
    if (messages.length) showMessage(context, messages.join(' '));
    else if (!groups.length) showMessage(context, t('address_validation.groups.selection.none'));
    return true;
}

/** Addresses missing in OSM at the selected places, one for each place as with the button of its panel, and the number of
 * places left: with several missing addresses, to group or to separate, with the address of another selected place, which
 * one it is for being for the user to tell, or with the one of a building which is not as in the RQA, to check */
export function selectedCreations(context: iD.Context): { creations: AddressChoices[]; leftCount: number } {
    const places = [
        ...(selectedPlaces(context) ?? []).map((units) => addressChoices(context, [], units)),
        ...selectedNodes(context).filter((node) => isDoorNode(context, node)).map((door) => addressChoices(context, [door]))
    ].filter((choices) => choices !== undefined && choices.areUnitsHere && choices.missing.length > 0) as AddressChoices[];
    // The units on a selected door are at the same place
    const missing = uniqBy(places, ({ node, units }) => node?.id ?? units[0].id);
    const byAddress = groupBy(missing.filter((choices) => choices.isCreation && !buildingWarnings(choices).length), (choices) => choices.missing[0].text);
    const creations = Object.values(byAddress).filter((same) => same.length === 1).flat();
    return { creations, leftCount: missing.length - creations.length };
}

/** Create the missing addresses of the selected places in OSM, as one step to undo: on the door of their units, or on a
 * node where they are */
export function createSelectedAddresses(context: iD.Context) {
    const { creations, leftCount } = selectedCreations(context);
    const actions = creations.flatMap((choices) => {
        const { node, units, missing: [{ osmTags }] } = choices;
        return [addressAction({ ...osmTags, ...accuracyTags(units) }, units[0].loc, node), ...buildingActions(choices)];
    });
    context.perform((graph) => actions.reduce((edited, action) => action(edited), graph), t('address_validation.add_addresses_annotation'));
    context.enter(modeBrowse(context) as any);
    showMessage(context, t('address_validation.addresses_added', { count: creations.length, left: leftCount }));
}
