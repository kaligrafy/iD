import { actionChangeTags } from '../../../modules/actions';
import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import { asyncPrefs, prefs } from '../../../modules/core/preferences';
import { t } from '../../../modules/core/localizer';
import type { RegistryTile } from '../../../modules/core/registry_types';
import { uiRestore } from '../../../modules/ui/restore';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('ui/restore', () => {
    describe('moved points of the property registry', () => {
        const DOOR = metersFrom(FAKE_LOC, 6, 4);
        const CONTENT: Partial<RegistryTile> = { lots: [fakeLot()], units: [fakeUnit()], rqaPoints: [fakeRqaPoint()] };
        let map: Awaited<ReturnType<typeof addressMap>>;

        /** Open iD, whose page before is closed: it has the lock of the saved edits */
        async function open(content = CONTENT, apiUrl?: string) {
            document.cookie = 'lock=; expires=Thu, 01 Jan 1970 00:00:00 GMT';
            map = await addressMap(content, undefined, undefined, apiUrl);
            behaviorAddressPoints(map.context)();
            map.container.call(uiRestore(map.context));
        }

        /** Close the page, once iD has saved its edits */
        async function close() {
            map.context.history().save();
            await vi.waitFor(() => expect(Boolean(prefs('has_saved_history'))).toBe(map.context.history().hasChanges()));
            map.context.history().unlock();
            map.remove();
        }

        async function reload(content?: Partial<RegistryTile>) {
            await close();
            await open(content);
        }

        beforeEach(() => open());

        afterEach(async () => {
            map.context.history().unlock();
            map.remove();
            localStorage.clear();
            await asyncPrefs.del('saved_history');
        });

        const place = () => map.click(DOOR, { shiftKey: true });
        const everything = () => ({ units: map.positions(), rqaPoints: map.rqaPositions() });
        const button = (name: string) => map.container.select(`.modal button.${name}`).node() as HTMLButtonElement | null;
        const editOsm = () => {
            map.addNode(metersFrom(FAKE_LOC, -5, 0), { amenity: 'bench' }, 'n1');
            map.context.perform(actionChangeTags('n1', { amenity: 'table' }), 'Change tags');
        };

        it('are put back when the page is loaded again, as one step', async () => {
            const before = everything();
            place();
            const moved = everything();
            expect(moved).not.toEqual(before);
            await reload();
            expect(everything()).toEqual(moved);
            expect(map.service.pendingCount()).toBe(2);
            expect(button('restore')).toBeNull();
            expect(map.context.history().undoAnnotation()).toBe(t('address_validation.restore_annotation'));
            map.context.undo();
            expect(everything()).toEqual(before);
            expect(map.service.pendingCount()).toBe(0);
        });

        it('are kept from one page to the next', async () => {
            place();
            const moved = everything();
            await reload();
            await reload();
            expect(everything()).toEqual(moved);
        });

        it('are saved without their tile loaded again', async () => {
            place();
            await reload({});
            expect(map.service.pendingCount()).toBe(2);
            await map.service.save();
            const [{ event, arg }] = map.socket.requests;
            expect(event).toBe('propertyRegistry.savePoints');
            expect(arg).toMatchObject({ points: [{ ids: ['unit-1'], aligned: true }], rqaPoints: [{ ids: ['rqa-1'], moved: { link: { unitId: 'unit-1' } } }] });
        });

        it.each([
            { description: 'saved', settle: () => map.service.save() },
            { description: 'undone', settle: () => { map.context.undo(); } }
        ])('are forgotten once $description', async ({ settle }) => {
            place();
            await settle();
            await reload();
            expect(map.service.pendingCount()).toBe(0);
            expect(map.context.history().undoAnnotation()).toBeUndefined();
        });

        it.each([
            { choice: 'restore', count: 2 },
            { choice: 'reset', count: 0 }
        ])('follow the choice made for the OSM edits: $choice', async ({ choice, count }) => {
            editOsm();
            place();
            await reload();
            expect(map.service.pendingCount()).toBe(0);
            button(choice)!.click();
            await vi.waitFor(() => expect(map.service.pendingCount()).toBe(count));
            expect(map.context.history().hasChanges()).toBe(choice === 'restore');
            map.context.history().reset();
            await reload();
            expect(map.service.pendingCount()).toBe(count);
        });

        it('are kept while the choice is not made', async () => {
            editOsm();
            place();
            await reload();
            map.context.history().unlock();
            map.remove();
            await open();
            button('restore')!.click();
            await vi.waitFor(() => expect(map.service.pendingCount()).toBe(2));
        });

        it('are only kept by the tab keeping the OSM edits', async () => {
            map.context.history().unlock();
            place();
            await reload();
            expect(map.service.pendingCount()).toBe(0);
        });

        it('are only put back with the API they come from', async () => {
            place();
            await close();
            await open(CONTENT, 'localhost:3002');
            expect(map.service.pendingCount()).toBe(0);
            await reload();
            expect(map.service.pendingCount()).toBe(2);
        });
    });
});
