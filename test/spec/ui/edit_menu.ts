import { uiEditMenu } from '../../../modules/ui/edit_menu';
import { addressMap } from '../../address_map';

describe('ui/edit_menu', () => {
    let map: Awaited<ReturnType<typeof addressMap>>;

    afterEach(() => { map.remove(); });

    /** Operation of the menu, which opens a flyout with these ones when there are some */
    function fakeOperation(id: string, subOperations?: unknown[]) {
        return Object.assign(() => {}, {
            id,
            title: (selection: d3.Selection) => { selection.text(id); },
            tooltip: () => (selection: d3.Selection) => { selection.text(id); },
            disabled: () => false,
            ...(subOperations && { subOperations: () => subOperations })
        });
    }

    it.each([
        { description: 'beside its button when there is room', bottom: 500, top: -4 },
        { description: 'higher near the bottom of the map', bottom: 655, top: -104 }
    ])('opens a flyout $description', async ({ bottom, top }) => {
        map = await addressMap({});
        // With a margin of 45 pixels at the bottom of the map
        vi.spyOn(map.context, 'surfaceRect').mockReturnValue({ width: 600, height: 600, bottom: 600 } as DOMRect);
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ bottom } as DOMRect);
        const menu: any = uiEditMenu(map.context);
        menu.anchorLoc([300, 300]).operations([fakeOperation('a', [fakeOperation('b')])]);
        map.container.select('.main-map').call(menu);
        map.container.select('.edit-menu-item-a').dispatch('mouseenter');
        expect(map.container.select('.edit-menu-submenu').style('top')).toBe(`${top}px`);
    });
});
