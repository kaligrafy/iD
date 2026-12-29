import { getAddressApiUrl, setAddressApiUrl } from '../../core/address_api';
import { t } from '../../core/localizer';
import { services } from '../../services';
import { uiSection } from '../section';

/**
 * Map data section of the address validation (fork): the address of the address API and the state of its connection.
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

    /** What to do about the address, or what is wrong with the connection, null without problem or without API */
    function problem(): string | null {
        if (service.needsReload()) return t('address_validation.reload');
        const status = service.status();
        return status === 'off' || status === 'connected' ? null : t('address_validation.' + status);
    }

    function renderDisclosureContent(selection: any) {
        let container = selection.selectAll('.address-validation-container').data([0]);
        container = container.enter().append('div').attr('class', 'address-validation-container').merge(container);
        renderUrl(container);
        renderText(container, 'address-api-state', problem());
    }

    service?.onChange(section.reRender);

    return section;
}
