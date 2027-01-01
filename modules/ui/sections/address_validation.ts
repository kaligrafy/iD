import { getAddressApiUrl, setAddressApiUrl } from '../../core/address_api';
import { t } from '../../core/localizer';
import { services } from '../../services';
import { uiSection } from '../section';

/**
 * Map data section of the address validation (fork): the address of the address API, what is missing from it, and
 * whether the layer and the history of the RQA are shown.
 * @param context The iD application context
 * @returns The section
 */
export function uiSectionAddressValidation(context: iD.Context) {
    const service = services.addressValidation;
    // uiSection is authored in JS; its fluent setters are not visible to TS
    const section: any = (uiSection('map-data-address-validation', context) as any)
        .label(() => t.append('address_validation.title'))
        .shouldDisplay(() => Boolean(service))
        .disclosureContent(renderDisclosureContent);
    /** Last address typed, when it was refused */
    let _refusedUrl: string | null = null;

    function changeUrl(this: HTMLInputElement) {
        _refusedUrl = setAddressApiUrl(this.value) ? null : this.value;
        section.reRender();
    }

    /** One element of this class with this text, none without text */
    function renderText(container: any, className: string, text: string | null) {
        const elements = container.selectAll('.' + className).data(text ? [text] : []);
        elements.exit().remove();
        elements.enter().append('div')
            .attr('class', className)
            .merge(elements)
            .text((d: string) => d);
    }

    function renderUrl(container: any) {
        const enter = container.selectAll('.address-api').data([0]).enter().append('div').attr('class', 'address-api');
        const label = enter.append('label');
        label.append('span').call(t.append('address_validation.api_url'));
        label.append('input')
            .attr('type', 'text')
            .attr('class', 'address-api-url')
            .attr('placeholder', 'http://127.0.0.1:3001')
            .on('change', changeUrl);
        enter.append('div')
            .attr('class', 'editing-option-description')
            .call(t.append('address_validation.api_url_description'));

        const input = container.select('.address-api-url');
        // Not while it is typed: the section is also rendered when the connection changes
        if (input.node() !== document.activeElement || _refusedUrl) input.property('value', getAddressApiUrl() ?? '');
        renderText(
            container.select('.address-api'),
            'address-api-refused',
            _refusedUrl && t('address_validation.refused', { url: _refusedUrl })
        );
    }

    /** What to do about the address, or why data is missing, null when nothing is or when the API is not used */
    function problem(): string | null {
        if (service.needsReload()) return t('address_validation.reload');
        const status = service.status();
        if (status === 'off') return null;
        if (status !== 'connected') return t('address_validation.' + status);
        const error = service.error();
        if (error) return t('address_validation.load_failed', { error });
        return service.hasLots() === false ? t('address_validation.no_lots') : null;
    }

    function renderCheckboxes(container: any) {
        const layer = context.layers().layer('address-validation');
        const list = container.selectAll('.layer-list').data(service.status() === 'off' ? [] : [0]);
        list.exit().remove();
        const lines = list.enter().append('ul').attr('class', 'layer-list');

        function addCheckbox(className: string, title: string, onChange: (isChecked: boolean) => void) {
            const label = lines.append('li').attr('class', className).append('label');
            label.append('input')
                .attr('type', 'checkbox')
                .on('change', function(this: HTMLInputElement) { onChange(this.checked); });
            label.append('span').call(t.append(title));
        }
        addCheckbox('address-show-layer', 'address_validation.show_layer', (isChecked) => { layer.enabled(isChecked); });
        addCheckbox('address-show-history', 'address_validation.show_history', service.showHistory);
        container.select('.address-show-layer input').property('checked', layer.enabled());
        container.select('.address-show-history input').property('checked', service.isHistoryShown());
    }

    function renderDisclosureContent(selection: any) {
        let container = selection.selectAll('.address-validation-container').data([0]);
        container = container.enter().append('div').attr('class', 'address-validation-container').merge(container);
        renderUrl(container);
        renderText(container, 'address-api-state', problem());
        renderCheckboxes(container);
    }

    service?.onChange(section.reRender);

    return section;
}
