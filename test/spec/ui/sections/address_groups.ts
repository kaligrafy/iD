import type { NodeId } from '../../../../modules/osm';
import { uiEntityEditor } from '../../../../modules/ui/entity_editor';
import { addressMap } from '../../../address_map';
import { FAKE_LOC, fakeLot, fakeUnit, metersFrom } from '../../../fake_address_api';

describe('ui/sections/address_groups', () => {
    let map: Awaited<ReturnType<typeof addressMap>>;
    let panel: any;

    beforeEach(async () => {
        map = await addressMap({ lots: [fakeLot()], units: [fakeUnit()] });
        ['12', '14'].forEach((housenumber, i) => {
            map.addNode(metersFrom(FAKE_LOC, 0, 1.2 * i), { 'addr:housenumber': housenumber, 'addr:street': 'Rue A' }, `n${i + 1}`);
        });
        map.addNode(metersFrom(FAKE_LOC, 300, 0), { amenity: 'bench' }, 'n3');
        panel = map.container.append('div');
    });

    afterEach(() => { map.remove(); });

    const show = (ids: NodeId[]) => {
        panel.html('');
        (uiEntityEditor(map.context) as any).state('select').entityIDs(ids)(panel);
    };
    const buttons = () => [...panel.node().querySelectorAll('.section-registry-groups:not(.hide) button')] as HTMLElement[];
    const texts = () => buttons().map(({ textContent }) => textContent);

    it('has the buttons of a node, and of several ones, above their fields', () => {
        show(['n1', 'n2']);
        expect(texts()).toEqual(['Group the civic numbers into a single address node']);
        const names = [...panel.node().querySelectorAll('.section')].map(({ classList }) => classList[1]);
        expect(names.indexOf('section-registry-groups')).toBeLessThan(names.indexOf('section-preset-fields'));
        buttons()[0].click();
        expect(map.context.entity('n1').tags['addr:housenumber']).toBe('12;14');
        show(['n1']);
        expect(texts()).toEqual(['Separate the civic numbers into distinct address nodes']);
    });

    it('is hidden for another element', () => {
        show(['n3']);
        expect(texts()).toEqual([]);
    });
});
