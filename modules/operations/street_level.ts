import { streetLevelName } from '../behavior/street_level';
import { traceHeading } from '../behavior/trace_heading';
import { t } from '../core/localizer';
import { prefs } from '../core/preferences';
import {
    hasHeading,
    listStreetLevelImagery,
    selectedStreetLevelImagery,
    STREET_LEVEL_SELECTED_PREF,
    type StreetLevelProvider
} from '../core/street_level_imagery';
import type { Vec2 } from '../geo/vector';

/**
 * Operations opening each street-level imagery (fork): in a direction drawn next on the map, or else where the menu is
 * when its links have none. The last chosen one is marked: `behaviorTraceHeading` opens it too.
 * @param context The iD application context
 */
export function operationsStreetLevel(context: iD.Context) {
    const selectedId = selectedStreetLevelImagery().id;
    return listStreetLevelImagery().map((provider) => operationOf(context, provider, provider.id === selectedId));
}

function operationOf(context: iD.Context, provider: StreetLevelProvider, isSelected: boolean) {
    let _loc: Vec2;

    const operation = () => {
        prefs(STREET_LEVEL_SELECTED_PREF, provider.id);
        traceHeading(context, provider, _loc);
    };

    /** Tell where the menu is, in pixels */
    operation.point = (point: Vec2) => { _loc = context.projection.invert(point); };
    operation.available = () => true;
    operation.disabled = () => false as const;
    operation.tooltip = () => t.append(`operations.street_level.${hasHeading(provider) ? 'description' : 'description_no_heading'}`);
    operation.annotation = () => streetLevelName(provider);
    operation.icon = () => (isSelected ? '#iD-icon-apply' : '#iD-operation-street_level');
    operation.id = `street_level_${provider.id}`;
    operation.keys = [] as string[];
    operation.title = (selection: d3.Selection) => { selection.text(streetLevelName(provider)); };
    operation.hasLabel = true;
    operation.group = 'street_level';
    return operation;
}

/** Operations of the edit menu: the street-level imageries, then the ones of the mode */
export function editMenuOperations(context: iD.Context): any[] {
    const mode: any = context.mode();
    return [...operationsStreetLevel(context), ...(mode.operations?.() ?? [])];
}
