import { actionChangeTags } from '../actions/change_tags';
import { t } from '../core/localizer';
import { validationIssue, validationIssueFix } from '../core/validation';
import { utilDisplayLabel } from '../util/utilDisplayLabel';
import type { coreGraph } from '../core';
import type { osmNode, osmWay } from '../osm';
import type { CreateValidator, Validator } from '../core/validation/models';

/** Values of `crossing` that a crossing way gives to its crossing nodes, as `crossing_ways` does when it connects them */
const CROSSING_VALUES = ['marked', 'unmarked', 'traffic_signals', 'uncontrolled'];
/** Tags of a crossing way that its crossing nodes must hold with the same value */
const CROSSING_KEYS = ['crossing', 'crossing:markings'] as const;

/**
 * Tags of the way that a crossing node must hold, or `undefined` when the way does not set the
 * crossing type: the `crossing` and `crossing:markings` tags it holds.
 */
function expectedNodeTags(way: osmWay): Tags | undefined {
    if (!CROSSING_VALUES.includes(way.tags.crossing)) return undefined;
    const tags: Tags = {};
    CROSSING_KEYS.forEach((key) => {
        if (way.tags[key] !== undefined) tags[key] = way.tags[key];
    });
    return tags;
}

/** Inner nodes of the way tagged `highway=crossing` whose crossing tags differ from `tags` */
function mismatchedNodes(way: osmWay, graph: coreGraph, tags: Tags): osmNode[] {
    return way.nodes.slice(1, -1)
        .map((id) => graph.entity(id))
        .filter((node) => node.tags.highway === 'crossing' &&
            Object.keys(tags).some((key) => node.tags[key] !== tags[key]));
}

/**
 * Warn when a crossing way (fork) and the `highway=crossing` node where it crosses a road hold
 * different crossing tags, which happens when the type of a crossing way is changed after its
 * node was added: a way changed from unmarked to marked lines keeps a `crossing=unmarked` node.
 * The fix copies the `crossing` and `crossing:markings` tags of the way to the node, the tags
 * that `crossing_ways` gives to a node it adds. The issue is raised on the way only; the
 * validator checks the ways of a node again when the node changes.
 */
export const validationMismatchedCrossingNode: CreateValidator = () => {
    const type = 'mismatched_crossing_node';

    const validation: Validator = function checkMismatchedCrossingNode(entity, graph) {
        if (entity.type !== 'way') return [];
        const tags = expectedNodeTags(entity);
        if (!tags) return [];

        return mismatchedNodes(entity, graph, tags).map((node) => new validationIssue({
            type,
            severity: 'warning',
            message(context) {
                const way = context.hasEntity(this.entityIds[0]);
                return way ? t.append(`issues.${type}.message`, { feature: utilDisplayLabel(way, context.graph()) }) : '';
            },
            reference: (selection: d3.Selection) => selection.selectAll('.issue-reference')
                .data([0])
                .enter()
                .append('div')
                .attr('class', 'issue-reference')
                .call(t.append(`issues.${type}.reference`)),
            entityIds: [entity.id, node.id],
            loc: node.loc,
            dynamicFixes() {
                return [new validationIssueFix({
                    icon: 'temaki-pedestrian',
                    title: t.append(`issues.${type}.fix`),
                    onClick(context) {
                        const current = context.hasEntity(node.id);
                        if (!current) return;
                        context.perform(
                            actionChangeTags(node.id, { ...current.tags, ...tags }),
                            t(`issues.${type}.annotation`)
                        );
                    }
                })];
            }
        }));
    };

    validation.type = type;
    return validation;
};
