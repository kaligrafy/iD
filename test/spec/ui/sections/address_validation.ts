import { select as d3_select } from 'd3-selection';

import { getAddressApiUrl, setAddressApiUrl } from '../../../../modules/core/address_api';
import { localizer, t } from '../../../../modules/core/localizer';
import { registerCustomStrings } from '../../../../modules/presets/custom_strings';
import { services } from '../../../../modules/services';
import { uiSectionAddressValidation } from '../../../../modules/ui/sections/address_validation';
import { connectedAddressValidation, FAKE_LOC } from '../../../fake_address_api';

describe('ui/sections/address_validation', () => {
    let api: ReturnType<typeof connectedAddressValidation>;
    let container: d3.Selection<HTMLElement>;
    /** Whether the layer is shown */
    let isShown: boolean;

    const layer = {
        enabled(value?: boolean) {
            if (value !== undefined) isShown = value;
            return isShown;
        }
    };

    beforeAll(() => { registerCustomStrings(localizer); });

    beforeEach(() => {
        api = connectedAddressValidation();
        services.addressValidation = api.service;
        container = d3_select(document.body).append('div') as any;
        isShown = true;
        uiSectionAddressValidation({ layers: () => ({ layer: () => layer }) } as any).render(container);
    });

    afterEach(() => {
        container.remove();
        setAddressApiUrl('');
        delete (services as Partial<typeof services>).addressValidation;
    });

    const text = (selector: string) => container.select(selector).text();
    const type = (value: string) => {
        const input = container.select<HTMLInputElement>('input.address-api-url');
        input.property('value', value).dispatch('change');
        return input.node()!;
    };

    it('keeps the stored address of the API when another one is refused', () => {
        const input = type('https://evil.example');
        expect(getAddressApiUrl()).toBe('http://localhost:3001');
        expect(input.value).toBe('http://localhost:3001');
        expect(text('.address-api-refused')).toContain('https://evil.example');
        type('127.0.0.1:3002');
        expect(getAddressApiUrl()).toBe('http://127.0.0.1:3002');
        expect(container.select('.address-api-refused').empty()).toBe(true);
    });

    it('tells that another address is used once the page is loaded again', () => {
        type('127.0.0.1:3002');
        expect(text('.address-api-state')).toBe(t('address_validation.reload'));
        type('localhost:3001');
        expect(container.select('.address-api-state').empty()).toBe(true);
    });

    it('tells when the API does not answer', () => {
        expect(container.select('.address-api-state').empty()).toBe(true);
        api.socket.lose();
        expect(text('.address-api-state')).toBe(t('address_validation.unreachable'));
        api.socket.accept();
        expect(container.select('.address-api-state').empty()).toBe(true);
    });

    it.each([
        {
            description: 'why the data is not loaded',
            answer: { status: 'error', error: 'No database' },
            expected: { key: 'load_failed', values: { error: 'No database' } }
        },
        {
            description: 'that the API has no cadastre',
            answer: { status: 'ok', result: { lots: null, formerYear: null, units: [], rqaPoints: [] } },
            expected: { key: 'no_lots', values: {} }
        }
    ])('tells $description', async ({ answer, expected }) => {
        api.socket.answer = () => answer;
        api.service.loadTilesAround(FAKE_LOC);
        await vi.waitFor(() => (
            expect(text('.address-api-state')).toBe(t('address_validation.' + expected.key, expected.values))
        ));
    });

    it('shows and hides the history of the RQA, hidden at first', () => {
        const checkbox = container.select<HTMLInputElement>('.address-show-history input');
        expect(checkbox.property('checked')).toBe(false);
        checkbox.property('checked', true).dispatch('change');
        expect(api.service.isHistoryShown()).toBe(true);
        expect(isShown).toBe(true);
        checkbox.property('checked', false).dispatch('change');
        expect(api.service.isHistoryShown()).toBe(false);
    });

    it('shows and hides the layer, when an API is used', () => {
        const checkbox = container.select<HTMLInputElement>('.address-show-layer input');
        expect(checkbox.property('checked')).toBe(true);
        checkbox.property('checked', false).dispatch('change');
        expect(isShown).toBe(false);
        vi.spyOn(api.service, 'status').mockReturnValue('off');
        api.socket.lose();
        expect(container.select('.address-show-layer').empty()).toBe(true);
    });
});
