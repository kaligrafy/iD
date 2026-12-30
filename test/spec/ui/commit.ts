import { actionAddEntity, actionChangeTags, actionMoveNode } from '../../../modules/actions';
import { prefs } from '../../../modules/core/preferences';
import type { RegistryTile } from '../../../modules/core/registry_types';
import { osmNode } from '../../../modules/osm';
import { presetManager } from '../../../modules/presets';
import { uiCommit } from '../../../modules/ui/commit';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

const RQA = 'RQA;MRNF';
const REGISTRY = 'MAMH;Rôle d\'évaluation foncière';
const TAGS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
const DOOR = metersFrom(FAKE_LOC, 5, 0);

describe('ui/commit', () => {
    let map: Awaited<ReturnType<typeof addressMap>>;
    let commit: any;

    beforeEach(() => {
        prefs('source', null);
        // The panel deletes the id of a changeset, which this mode freezes
        iD.setDebug(false);
        const fields = ['comment', 'source', 'hashtags'].map((key) => [key, { key, type: 'text' }]);
        presetManager.merge({ fields: Object.fromEntries(fields) });
    });

    afterEach(() => {
        prefs('source', null);
        prefs('commentDate', null);
        iD.setDebug(true);
        map.remove();
    });

    async function start(content: Partial<RegistryTile> = {}) {
        map = await addressMap({ lots: [fakeLot()], units: [fakeUnit()], rqaPoints: [fakeRqaPoint()], ...content });
        const connection: any = map.context.connection();
        Object.assign(connection, {
            changesetURL: () => '',
            getClosedIDs: () => [],
            maxChangesetElements: () => 10_000,
            userChangesets: () => {},
            userDetails: () => {},
            userURL: () => ''
        });
        commit = uiCommit(map.context);
    }

    const add = (tags: Tags, loc = DOOR) => {
        const node = new osmNode({ loc, tags });
        map.context.perform(actionAddEntity(node), 'Add a node');
        return node;
    };

    /** Source of the changeset once the panel to save is opened */
    function source(): string | undefined {
        map.container.selectAll('.commit').remove();
        commit(map.container.append('div').attr('class', 'commit'));
        return map.context.changeset!.tags.source;
    }

    /** Type in the field of the sources of the panel */
    function type(value: string) {
        const input = map.container.select('.form-field-source input');
        input.property('value', value);
        input.node().dispatchEvent(new Event('change'));
    }

    describe('source of the addresses added to OSM', () => {
        type Added = { description: string; content?: Partial<RegistryTile>; tags?: Tags; expected: string | undefined };
        it.each<Added>([
            { description: 'both sources having the address', expected: `${RQA};${REGISTRY}` },
            {
                description: 'only the property registry',
                content: { units: [fakeUnit({ addresses: [fakeAddress('12 Rue A', { sources: ['PR', 'DGEQ'] })] })], rqaPoints: [] },
                expected: REGISTRY
            },
            {
                description: 'only the RQA',
                content: { units: [], rqaPoints: [fakeRqaPoint({ address: fakeAddress('12 Rue A', { sources: ['RQA'] }) })] },
                expected: RQA
            },
            { description: 'one of several numbers', tags: { ...TAGS, 'addr:housenumber': '10;12' }, expected: `${RQA};${REGISTRY}` },
            { description: 'nothing for a number they do not have', tags: { ...TAGS, 'addr:housenumber': '14' }, expected: undefined },
            { description: 'nothing for a street they do not have', tags: { ...TAGS, 'addr:street': 'Rue B' }, expected: undefined },
            {
                description: 'nothing from an address whose street is not combined',
                content: { units: [fakeUnit({ addresses: [fakeAddress('12 RUE A', { street: null, civics: ['12'] })] })], rqaPoints: [] },
                expected: undefined
            },
            { description: 'nothing without address', tags: { amenity: 'bench' }, expected: undefined }
        ])('has $description', async ({ content, tags = TAGS, expected }) => {
            await start(content);
            add(tags);
            expect(source()).toBe(expected);
        });

        type Edited = { description: string; before: Tags; action: () => any; expected: string | undefined };
        it.each<Edited>([
            {
                description: 'has them once an entrance gets its address',
                before: { entrance: 'yes' },
                action: () => actionChangeTags('n1', { entrance: 'yes', ...TAGS }),
                expected: `${RQA};${REGISTRY}`
            },
            {
                description: 'has them once the number is corrected',
                before: { ...TAGS, 'addr:housenumber': '14' },
                action: () => actionChangeTags('n1', TAGS),
                expected: `${RQA};${REGISTRY}`
            },
            {
                description: 'does not have them for an address which is only moved',
                before: TAGS,
                action: () => actionMoveNode('n1', FAKE_LOC),
                expected: undefined
            },
            {
                description: 'does not have them for another tag of an address',
                before: TAGS,
                action: () => actionChangeTags('n1', { ...TAGS, note: 'a' }),
                expected: undefined
            },
            {
                description: 'has the RQA once an address gets one of its tags',
                before: TAGS,
                action: () => actionChangeTags('n1', { ...TAGS, 'addr:city': 'Laval' }),
                expected: RQA
            },
            {
                description: 'does not have it for a value which is not the one of the RQA',
                before: TAGS,
                action: () => actionChangeTags('n1', { ...TAGS, 'addr:city': 'Sainte-Rose' }),
                expected: undefined
            },
            {
                description: 'does not have it for the tag of an address of another number',
                before: { ...TAGS, 'addr:housenumber': '14' },
                action: () => actionChangeTags('n1', { ...TAGS, 'addr:housenumber': '14', 'addr:city': 'Laval' }),
                expected: undefined
            },
            {
                description: 'does not have it when the tag was already there',
                before: { ...TAGS, 'addr:city': 'Laval' },
                action: () => actionChangeTags('n1', { ...TAGS, 'addr:city': 'Laval', note: 'a' }),
                expected: undefined
            }
        ])('$description', async ({ before, action, expected }) => {
            await start({ rqaPoints: [fakeRqaPoint({ osmTags: { ...TAGS, 'addr:city': 'Laval' } })] });
            map.addNode(DOOR, before, 'n1');
            map.context.perform(action(), 'Edit');
            expect(source()).toBe(expected);
        });

        it('is after the ones typed by the user, once each', async () => {
            await start();
            prefs('source', 'survey;MRNF');
            prefs('commentDate', Date.now());
            add(TAGS);
            expect(source()).toBe(`survey;MRNF;RQA;${REGISTRY}`);
        });

        it('is not kept for the next changesets, unlike what the user typed', async () => {
            await start();
            add(TAGS);
            expect(source()).toBe(`${RQA};${REGISTRY}`);
            type(`${RQA};${REGISTRY};survey`);
            expect(map.context.changeset!.tags.source).toBe(`${RQA};${REGISTRY};survey`);
            expect(prefs('source')).toBe('survey');
        });

        it('is kept when the user typed it for a changeset without address', async () => {
            await start();
            add({ amenity: 'bench' });
            source();
            type('MRNF');
            expect(prefs('source')).toBe('MRNF');
        });

        it('is added to a changeset left before, then opened again', async () => {
            await start();
            add({ amenity: 'bench' });
            expect(source()).toBeUndefined();
            add(TAGS);
            expect(source()).toBe(`${RQA};${REGISTRY}`);
        });
    });
});
