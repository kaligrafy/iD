import { goToNextWarning, goToSector, isAligning, savePoints } from '../behavior/address_points';
import { addAlignedAddresses } from '../behavior/aligned_addresses';
import { completeAddresses } from '../behavior/incomplete_address';
import { goToNextAddress } from '../behavior/next_address';
import { warningsLeft } from '../behavior/registry_warnings';
import { localizer, t } from '../core/localizer';
import type { Sector } from '../core/registry_types';
import { services } from '../services';
import { uiCmd } from './cmd';

/**
 * Bar of the property registry over the map (fork), there when its units can be placed: the active sector, with a
 * checkbox keeping it wherever the map goes, how many
 * units are left to align and addresses to check there, the latter being a button going to the next one, the button going
 * to the next address to process, whatever is left to do there, the button adding to OSM the addresses of the aligned
 * units of the view, the one completing the OSM addresses of the view, and the one saving the moved units.
 * @param context The iD application context
 * @returns A function appending the bar to a selection
 */
export function uiAddressBar(context: iD.Context) {
    let _container: any;
    let _isShown = false;

    // Not hidden while a unit is dragged: the mode is back right after
    const isToShow = () => isAligning(context) || (_isShown && context.mode()?.id === 'drag-unit-point');

    function renderSector(bar: any, sector: Sector | null) {
        const names = sector ? [sector.name, ...sector.others].sort((a, b) => a.localeCompare(b, 'fr')) : [];
        bar.selectAll('span.address-bar-sector')
            .data(names.length === 1 ? names : [])
            .join((enter: any) => enter.insert('span', ':first-child').attr('class', 'address-bar-sector'))
            .text((name: string) => name);
        const select = bar.selectAll('select.address-bar-sector')
            .data(names.length > 1 ? [names] : [])
            .join((enter: any) => (
                enter.insert('select', ':first-child')
                    .attr('class', 'address-bar-sector')
                    .attr('aria-label', t('address_validation.sector'))
                    .on('change', function(this: HTMLSelectElement) {
                        // For the shortcuts, not taken while a field has the focus
                        this.blur();
                        // Drawn again after: the sector stays the same when the chosen one is not loaded
                        goToSector(context, this.value).then(render);
                    })
            ));
        select.selectAll('option')
            .data(names)
            .join('option')
            .attr('value', (name: string) => name)
            .text((name: string) => name);
        select.property('value', sector?.name);
    }

    /** Freeze the active sector, or go back at once to the one of the map */
    function freezeSector(isFrozen: boolean) {
        const { sector } = services.addressValidation;
        sector.freeze(isFrozen);
        // When it fails, tried again at the next drawing of the map
        if (!isFrozen) sector.follow(context.map().center()).catch(() => {});
    }

    function render() {
        _isShown = isToShow();
        const service = services.addressValidation;
        const bar = _container.selectAll('.address-bar')
            .data(_isShown ? [0] : [])
            .join((enter: any) => {
                const div = enter.append('div').attr('class', 'address-bar fillD2');
                const label = div.append('label')
                    .attr('class', 'address-bar-freeze')
                    .attr('title', t('address_validation.freeze_sector_title'));
                label.append('input')
                    .attr('type', 'checkbox')
                    .on('change', function(this: HTMLInputElement) {
                        // For the shortcuts, not taken while a field has the focus
                        this.blur();
                        freezeSector(this.checked);
                    });
                label.append('span').text(t('address_validation.freeze_sector'));
                div.append('span').attr('class', 'address-bar-remaining');
                div.append('button')
                    .attr('class', 'address-bar-to-check')
                    .attr('title', t('address_validation.to_check_title'))
                    .on('click', () => { goToNextWarning(context); });
                div.append('button')
                    .attr('class', 'address-bar-next')
                    .attr('title', t('address_validation.next_address_title'))
                    .text(t('address_validation.next_address'))
                    .on('click', () => { goToNextAddress(context); });
                div.append('button')
                    .attr('class', 'address-bar-add')
                    .attr('title', t('address_validation.add_addresses_title'))
                    .text(t('address_validation.add_addresses'))
                    .on('click', () => { addAlignedAddresses(context); });
                div.append('button')
                    .attr('class', 'address-bar-complete')
                    .attr('title', t('address_validation.complete_addresses_title'))
                    .text(t('address_validation.complete_addresses'))
                    .on('click', () => { completeAddresses(context); });
                div.append('button')
                    .attr('class', 'address-bar-save')
                    .attr('title', t('address_validation.save_points_title', { shortcut: uiCmd('⌘⇧S') }))
                    .on('click', () => { savePoints(context); });
                return div;
            });
        if (!_isShown) return;

        const sector = service.sector.current();
        renderSector(bar, sector);
        bar.select('.address-bar-freeze input')
            .property('disabled', !sector)
            .property('checked', service.sector.isFrozen());
        bar.select('.address-bar-remaining').text(sector ? t('address_validation.remaining', {
            count: service.sector.remaining().toLocaleString(localizer.localeCode())
        }) : '');
        const toCheck = warningsLeft(context)?.length;
        bar.select('.address-bar-to-check')
            .property('disabled', !sector || toCheck === 0)
            .text(sector ? t('address_validation.to_check', {
                count: toCheck?.toLocaleString(localizer.localeCode()) ?? '?'
            }) : '');
        const pending = service.pendingCount();
        bar.select('.address-bar-save')
            .property('disabled', !pending || service.isSaving())
            .text(t('address_validation.save_points', { count: pending }));
    }

    function renderIfToggled() {
        if (isToShow() !== _isShown) render();
    }

    return (selection: any) => {
        if (!services.addressValidation) return;
        _container = selection;
        render();
        services.addressValidation.onChange(render);
        // An edit of OSM can settle a warning
        context.history().on('change.address-bar', render);
        context.on('enter.address-bar', renderIfToggled);
        context.map().on('drawn.address-bar', renderIfToggled);
    };
}
