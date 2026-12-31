import { modeSelect } from '../../../../modules/modes/select';
import type { NodeId } from '../../../../modules/osm';
import { uiEntityEditor } from '../../../../modules/ui/entity_editor';
import { addressMap } from '../../../address_map';
import { FAKE_LOC, fakeLot, fakeUnit, metersFrom } from '../../../fake_address_api';

describe('ui/sections/address_groups', () => {
    const NEXT_LOT = metersFrom(FAKE_LOC, 20, 0);
    let map: Awaited<ReturnType<typeof addressMap>>;
    let panel: any;

    beforeEach(async () => {
        map = await addressMap({ lots: [fakeLot(), fakeLot({ number: '2', loc: NEXT_LOT })], units: [fakeUnit()] });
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

    it('has one button for the addresses of several lots', () => {
        map.addNode(metersFrom(NEXT_LOT, 0, 0), { 'addr:housenumber': '20', 'addr:street': 'Rue A' }, 'n4');
        map.addNode(metersFrom(NEXT_LOT, 0, 1.2), { 'addr:housenumber': '22', 'addr:street': 'Rue A' }, 'n5');
        const ids: NodeId[] = ['n1', 'n2', 'n4', 'n5'];
        map.context.enter(modeSelect(map.context, ids) as any);
        show(ids);
        expect(texts()).toEqual(['Group the addresses of the selection (2)']);
        buttons()[0].click();
        expect(['n1', 'n4'].map((id) => map.context.entity(id as NodeId).tags['addr:housenumber'])).toEqual(['12;14', '20;22']);
    });

    it('is hidden for another element', () => {
        show(['n3']);
        expect(texts()).toEqual([]);
    });
});
