import { t } from '../../core/localizer';
import { rendererStreetFocusFilter } from '../../renderer/street_focus_filter';
import { svgIcon } from '../../svg';
import { uiTooltip } from '../tooltip';

/**
 * Top bar button (fork) that hides the landuse areas and the address interpolations, to work
 * on the streets and sidewalks without them in the way (`rendererStreetFocusFilter`); it is
 * pressed while they are hidden, and its label tells what a click does.
 * @param context - the iD application context
 * @returns the tool
 */
export function uiToolLanduseToggle(context: any) {
    const filter = rendererStreetFocusFilter(context);
    let labelSelection: any;

    function renderLabel() {
        labelSelection.selectAll('*').remove();
        labelSelection.call(t.append(filter.enabled() ? 'landuse_toggle.show_label' : 'landuse_toggle.hide_label'));
    }

    const tool: any = {
        id: 'landuse_toggle',
        // the top bar renders the label under the button once; the click renders it again
        label: (selection: any) => {
            labelSelection = selection;
            renderLabel();
        }
    };

    tool.render = (selection: any) => {
        // uiTooltip is authored in JS; its fluent setters are not visible to TS
        const tooltip: any = uiTooltip();
        const button = selection
            .append('button')
            .attr('class', 'bar-button')
            .on('click', () => {
                filter.toggle();
                button.classed('active', filter.enabled());
                renderLabel();
            })
            .call(tooltip
                .placement('bottom')
                .title(() => t.append(filter.enabled() ? 'landuse_toggle.show' : 'landuse_toggle.hide'))
                .scrollContainer(context.container().select('.top-toolbar'))
            )
            .call(svgIcon('#iD-icon-area'))
            .classed('active', filter.enabled());
    };

    return tool;
}
