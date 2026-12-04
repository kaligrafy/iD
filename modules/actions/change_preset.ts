import type { Action } from '../core/history';
import type { EntityId } from '../osm';
import type { presetPreset } from '../presets';
import { utilArrayDifference, utilObjectOmit } from '../util';
import { accessCategoryTagSets, matchAccessCategory } from '../../data/custom-tagging/src/presets/highway/access_grid';

// Presets that always start from a blank tag set when picked, instead of
// preserving leftover tags from whatever the entity used to be. Used for
// "fresh start" presets (e.g. a disused road) where surviving subtags like
// surface/lit/lanes/name from the old preset would be misleading.
const RESET_TAGS_PRESET_IDS = new Set(['highway/service/disused']);

/**
 * True for `routing:entrance` presets. Applying one only adds its tag.
 * It must not strip tags already on the node, such as `entrance=main`.
 * @param preset - the preset being applied
 */
function addsTagsOnly(preset: presetPreset): boolean {
    return preset.id === 'routing_entrance' || preset.id.startsWith('routing_entrance_');
}

export function actionChangePreset(entityID: EntityId, oldPreset: presetPreset | undefined, newPreset: presetPreset | undefined, skipFieldDefaults?: boolean): Action {
    return function action(graph) {
        const entity = graph.entity(entityID);
        const geometry = entity.geometry(graph);
        let tags = entity.tags;
        const loc = entity.extent(graph).center();

        if (newPreset && RESET_TAGS_PRESET_IDS.has(newPreset.id)) {
            tags = newPreset.setTags({}, geometry, skipFieldDefaults, loc);
            return graph.replace(entity.update({tags: tags}));
        }

        if (newPreset && addsTagsOnly(newPreset)) {
            tags = newPreset.setTags(tags, geometry, skipFieldDefaults, loc);
            return graph.replace(entity.update({tags: tags}));
        }

        // preserve tags that the new preset might care about, if any
        let preserveKeys: TagKey[] | undefined;
        if (newPreset) {
            preserveKeys = [];
            if (newPreset.addTags) {
                preserveKeys = preserveKeys.concat(Object.keys(newPreset.addTags));
            }
            if (oldPreset) {
                const wasSubPreset = oldPreset.id.startsWith(newPreset.id);
                newPreset.fields(loc).concat(newPreset.moreFields(loc))
                    .filter(f => f.matchGeometry(geometry))
                    .flatMap(f => f.allKeys(tags))
                    .filter(key => {
                        if (wasSubPreset) {
                            // if old preset was a sub-preset of the new one:
                            // don't preserve tags which defined the old sub-preset,
                            // even if the new preset has a field for it
                            // for example:
                            //   amenity=restaurant + cuisine=pizza + name, etc.
                            //   should result in: amenity=restaurant + name, etc.
                            // https://github.com/openstreetmap/iD/issues/9372
                            return oldPreset.tags[key] === undefined;
                        }
                        return true;
                    })
                    .filter(Boolean)
                    .forEach(key => preserveKeys!.push(key));

                // The access category tags of an access grid preset (e.g. access=customers)
                // are replaced by the tags of the new preset, not kept by its access field.
                const oldAccessCategory = matchAccessCategory(oldPreset.tags);
                if (oldAccessCategory) {
                    const replacedKeys = accessCategoryTagSets(oldAccessCategory)
                        .flatMap(tagSet => Object.keys(tagSet))
                        .filter(key => newPreset.addTags[key] === undefined);
                    preserveKeys = preserveKeys.filter(key => !replacedKeys.includes(key));
                }

                if (oldPreset.id !== newPreset.id) {
                    // 'field-keys' are keys used by fields (different to the keys used by preset itself)
                    const oldPresetFieldKeys = [
                        ...oldPreset.fields(loc),
                        ...oldPreset.moreFields(loc)
                    ]
                        .filter(f => !f.universal) // https://github.com/openstreetmap/iD/issues/13105
                        .flatMap(f => f.allKeys(tags));

                    // field-keys used by the old preset but not the new preset
                    const fieldKeysToRemove = utilArrayDifference(oldPresetFieldKeys, preserveKeys);
                    let reducedTags = utilObjectOmit(tags, fieldKeysToRemove);
                    reducedTags = oldPreset.unsetTags(reducedTags, geometry, preserveKeys, false, loc);
                    reducedTags = newPreset.setTags(reducedTags, geometry, skipFieldDefaults, loc);

                    if (oldPreset.matchScore(reducedTags) === -1 /* -1 means, the preset does not match */) {
                        // only actually remove tags if the old preset is fully orthogonal
                        // with the new one: if the old preset also matches reduced set of tags of
                        // the new preset, it is likely a case where the new preset is a "collective"
                        // preset that is meant to include both presets
                        // e.g. when changing from building to a school which has a field for the building
                        // tag, building-specific subtags should remain on the feature
                        // https://github.com/openstreetmap/iD/issues/12071
                        tags = reducedTags;
                    }
                }
            }
        }
        if (oldPreset) tags = oldPreset.unsetTags(tags, geometry, preserveKeys, false, loc);
        if (newPreset) tags = newPreset.setTags(tags, geometry, skipFieldDefaults, loc);

        return graph.replace(entity.update({tags: tags}));
    };
}
