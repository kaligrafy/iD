import { select as d3_select } from 'd3-selection';

import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import { behaviorPresetShortcuts } from '../../../modules/behavior/preset_shortcuts';
import { presetShortcuts } from '../../../modules/core/preset_shortcuts';
import type { Vec2 } from '../../../modules/geo/vector';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeSector, fakeUnit, metersFrom } from '../../fake_address_api';

describe('behavior/shortcut_actions', () => {
    const [NORTH, FAR] = [200, 400].map((north) => metersFrom(FAKE_LOC, 0, north));
    let map: Awaited<ReturnType<typeof addressMap>>;

    beforeEach(async () => {
        const units = [fakeUnit({ id: 'a', loc: NORTH }), fakeUnit({ id: 'b', loc: FAR })];
        map = await addressMap({ units }, fakeSector({ units: [['a', ...NORTH], ['b', ...FAR]] }));
        behaviorAddressPoints(map.context)();
        d3_select(document).call(behaviorPresetShortcuts(map.context) as any);
    });

    afterEach(() => {
        d3_select(document).on('.preset-shortcuts', null);
        presetShortcuts.clearAll();
        map.remove();
    });

    function type(keys: string) {
        for (const key of keys) {
            document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        }
    }

    const at = (loc: Vec2) => loc.map((degrees) => expect.closeTo(degrees, 6));

    it.each(['9', '42', '8a'])('%s goes to the next address, then to it again with it selected, until it is settled', async (shortcut) => {
        presetShortcuts.setShortcut('action/next-address', shortcut);
        type(shortcut);
        await vi.waitFor(() => expect(map.center()).toEqual(at(NORTH)));
        await vi.waitFor(() => expect(map.context.selectedErrorID()).toBe('a'));
        map.context.map().center(FAKE_LOC);
        type(shortcut);
        await vi.waitFor(() => expect(map.center()).toEqual(at(NORTH)));
        vi.spyOn(map.service.sector, 'left').mockReturnValue([{ id: 'b', loc: FAR }]);
        type(shortcut);
        await vi.waitFor(() => expect(map.center()).toEqual(at(FAR)));
    });
});
