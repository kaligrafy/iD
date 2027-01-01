import { addressMap } from '../../address_map';
import { addressChoices, separateAddresses } from '../../../modules/behavior/address_groups';
import { t } from '../../../modules/core/localizer';
import { modeSelect } from '../../../modules/modes/select';
import type { DgeqDetails, RegistryUnit } from '../../../modules/core/registry_types';
import { isSamePoint } from '../../../modules/core/registry_doors';
import type { osmNode } from '../../../modules/osm';
import { renderAddAddress } from '../../../modules/ui/add_address';
import { FAKE_LOC, fakeAddress, fakeDgeqDetails, fakeLot, fakeUnit } from '../../fake_address_api';

describe('ui/add_address', () => {
    const TAGS = { 'addr:housenumber': '12', 'addr:street': 'Rue A', 'addr:postcode': 'H7X 1A1' };
    let map: Awaited<ReturnType<typeof addressMap>>;
    let panel: any;
    /** Answer of the API with the details of the addresses */
    let details: PromiseWithResolvers<any>;

    async function start(properties: Partial<RegistryUnit> = {}) {
        const unit = fakeUnit({ aligned: true, addresses: [fakeAddress('12 Rue A', { sources: ['PR', 'DGEQ'] })], ...properties });
        map = await addressMap({ lots: [fakeLot()], units: [unit] });
        details = Promise.withResolvers();
        vi.spyOn(map.service, 'addressDetails').mockReturnValue(details.promise);
        // iD prevents what a click on a button does by default, e.g. submitting its form (ui/init.js)
        panel = map.container.on('click', (event: Event) => { event.preventDefault(); }).append('div');
        render();
    }

    afterEach(() => { map.remove(); });

    /** Give the DGEQ addresses asked to the API */
    async function answerDgeq(dgeq: DgeqDetails[] | Error) {
        if (dgeq instanceof Error) details.reject(dgeq);
        else details.resolve({ rqa: [], dgeq });
        await details.promise.catch(() => {});
    }

    const units = () => map.service.getError('unit-1')!.units;
    const render = () => { renderAddAddress(map.context, panel, units()); };
    const form = (): HTMLFormElement | null => panel.node().querySelector('form');
    const input = (): HTMLInputElement => form()!.querySelector('input')!;
    const type = (text: string) => { input().value = text; };
    const submit = () => { form()!.querySelector('button')!.click(); };
    const created = () => map.context.history().changes().created as osmNode[];

    it.each([
        { typed: 'H7X 1A1' },
        { typed: ' h7x1a1 ' }
    ])('adds the address to OSM with the postal code typed as "$typed", and selects it', async ({ typed }) => {
        await start();
        expect(form()!.querySelector('p')!.textContent).toContain('12 Rue A');
        type(typed);
        submit();
        const [node, ...others] = created();
        expect(others).toEqual([]);
        expect(node.tags).toEqual(TAGS);
        expect(isSamePoint(node.loc, FAKE_LOC)).toBe(true);
        expect(map.context.selectedIDs()).toEqual([node.id]);
        render();
        expect(form()).toBeNull();

        map.context.undo();
        expect(created()).toEqual([]);
        render();
        expect(form()).not.toBeNull();
    });

    it('adds it to the entrance at the point of the unit', async () => {
        await start();
        map.addNode(FAKE_LOC, { entrance: 'main' }, 'n1');
        map.context.enter(modeSelect(map.context, ['n1']) as any);
        type('H7X 1A1');
        submit();
        expect(created()).toEqual([]);
        expect(map.context.entity('n1').tags).toEqual({ entrance: 'main', ...TAGS });
        expect(map.context.selectedIDs()).toEqual(['n1']);
    });

    it.each([
        { typed: '' },
        { typed: 'H7X' },
        { typed: 'H7X 1AA' },
        { typed: 'H7X 1A1 2' }
    ])('adds nothing with "$typed" as postal code', async ({ typed }) => {
        await start();
        type(typed);
        submit();
        expect(created()).toEqual([]);
    });

    it('has first the postal code of the DGEQ, once it is known', async () => {
        await start();
        expect(map.service.addressDetails).toHaveBeenCalledExactlyOnceWith(['unit-1'], [], ['12']);
        expect(input().value).toBe('');
        await answerDgeq([{ postalCode: 'H7X1A1' }, { postalCode: 'H7X1A1' }, { postalCode: null }].map(fakeDgeqDetails));
        expect(input().value).toBe('H7X 1A1');
        type('H7X 2B2');
        render();
        expect(input().value).toBe('H7X 2B2');
        expect(map.service.addressDetails).toHaveBeenCalledTimes(1);
    });

    it.each([
        { description: 'the DGEQ has several ones', dgeq: [{ postalCode: 'H7X1A1' }, { postalCode: 'H7X1A2' }].map(fakeDgeqDetails), typed: '', expected: '' },
        { description: 'the DGEQ has none', dgeq: [fakeDgeqDetails()], typed: '', expected: '' },
        { description: 'the API does not answer', dgeq: new Error('no answer'), typed: '', expected: '' },
        { description: 'another one is already typed', dgeq: [fakeDgeqDetails({ postalCode: 'H7X1A1' })], typed: 'H7X 2', expected: 'H7X 2' }
    ])('keeps what is typed when $description', async ({ dgeq, typed, expected }) => {
        await start();
        type(typed);
        await answerDgeq(dgeq);
        expect(input().value).toBe(expected);
    });

    it('adds the two ends of a range on one node, which can then be separated', async () => {
        await start({ civic: null, addresses: [fakeAddress('12 - 12A Rue A', { street: 'Rue A', civics: ['12', '12A'], sources: ['PR', 'DGEQ'] })] });
        expect(map.service.addressDetails).toHaveBeenCalledExactlyOnceWith(['unit-1'], [], ['12', '12A']);
        const text = form()!.querySelector('p')!.textContent;
        expect(text).toContain('12, 12A Rue A');
        expect(text).toContain(t('address_validation.add_address.range'));
        await answerDgeq(['H7X1A1', 'H7X1A1'].map((postalCode) => fakeDgeqDetails({ postalCode })));
        submit();
        const [node] = created();
        expect(node.tags).toEqual({ ...TAGS, 'addr:housenumber': '12;12A' });
        separateAddresses(map.context, addressChoices(map.context, [node])!);
        expect(created().map(({ tags }) => tags['addr:housenumber']).sort()).toEqual(['12', '12A']);
    });

    it('is not shown for an address the RQA has', async () => {
        await start({ addresses: [fakeAddress('12 Rue A')] });
        expect(form()).toBeNull();
        expect(map.service.addressDetails).not.toHaveBeenCalled();
    });
});
