import { hasPictures, pictureUrl } from '../../../modules/core/street_level_pictures';
import type { Vec2 } from '../../../modules/geo/vector';
import { FAKE_LOC, metersFrom } from '../../fake_address_api';

type Fake = { id: string; loc?: Vec2; angle: number | null; is360?: boolean };

/** Answer of the API of an imagery with these pictures */
function answerOf(imagery: string, pictures: Fake[]) {
    if (imagery === 'panoramax') {
        return {
            features: pictures.map(({ id, loc = FAKE_LOC, angle, is360 = true }) => ({
                id,
                geometry: { type: 'Point', coordinates: loc },
                properties: { 'view:azimuth': angle, 'pers:interior_orientation': { field_of_view: is360 ? 360 : 69 } }
            }))
        };
    }
    return {
        data: pictures.map(({ id, loc = FAKE_LOC, angle, is360 = true }) => ({
            id,
            computed_geometry: { type: 'Point', coordinates: loc },
            computed_compass_angle: angle,
            camera_type: is360 ? 'spherical' : 'perspective'
        }))
    };
}

describe('core/street_level_pictures', () => {
    let fetched: ReturnType<typeof vi.fn>;

    function answer(json: object, ok = true) {
        fetched = vi.fn().mockResolvedValue({ ok, status: ok ? 200 : 500, json: () => Promise.resolve(json) });
        vi.stubGlobal('fetch', fetched);
    }

    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    it.each([
        { id: 'mapillary', expected: true },
        { id: 'panoramax', expected: true },
        { id: 'custom', expected: false }
    ])('hasPictures: $id', ({ id, expected }) => {
        expect(hasPictures(id)).toBe(expected);
    });

    it.each([
        { imagery: 'mapillary', angle: 210, heading: 210, expected: 'https://www.mapillary.com/app/?pKey=a&focus=photo&x=0.5000&y=0.5&zoom=0' },
        { imagery: 'mapillary', angle: 210, heading: 120, expected: 'https://www.mapillary.com/app/?pKey=a&focus=photo&x=0.2500&y=0.5&zoom=0' },
        { imagery: 'mapillary', angle: 10, heading: 350, expected: 'https://www.mapillary.com/app/?pKey=a&focus=photo&x=0.4444&y=0.5&zoom=0' },
        { imagery: 'mapillary', angle: 350, heading: 80, expected: 'https://www.mapillary.com/app/?pKey=a&focus=photo&x=0.7500&y=0.5&zoom=0' },
        { imagery: 'mapillary', angle: 350, heading: 160, expected: 'https://www.mapillary.com/app/?pKey=a&focus=photo&x=0.9722&y=0.5&zoom=0' },
        { imagery: 'panoramax', angle: 210, heading: 120, expected: 'https://api.panoramax.xyz/?focus=pic&pic=a&xyz=120/0/0' }
    ])('turns a 360° picture of $imagery at $angle° to $heading°', async ({ imagery, angle, heading, expected }) => {
        answer(answerOf(imagery, [{ id: 'a', angle }]));
        expect(await pictureUrl(imagery, FAKE_LOC, heading)).toBe(expected);
    });

    describe.each(['mapillary', 'panoramax'])('%s', (imagery) => {
        const idOf = (url: string | undefined) => url?.match(/(?:pKey|pic)=(\w+)(?:&|$)/)?.[1];

        it.each<{ description: string; pictures: Fake[]; heading?: number; expected: string | undefined }>([
            { description: 'the nearest', pictures: [{ id: 'far', loc: metersFrom(FAKE_LOC, 20, 0), angle: 0 }, { id: 'near', loc: metersFrom(FAKE_LOC, 0, 10), angle: 0 }], expected: 'near' },
            { description: 'a flat one looking there', pictures: [{ id: 'flat', angle: 330, is360: false }], heading: 0, expected: 'flat' },
            { description: 'a farther one when the nearest looks elsewhere', pictures: [{ id: 'flat', angle: 90, is360: false }, { id: 'around', loc: metersFrom(FAKE_LOC, 20, 0), angle: 90 }], heading: 0, expected: 'around' },
            { description: 'none looking elsewhere', pictures: [{ id: 'flat', angle: 40, is360: false }], heading: 0, expected: undefined },
            { description: 'none without a known direction', pictures: [{ id: 'unknown', angle: null }], expected: undefined },
            { description: 'none farther than 30 m, in the corners of the search', pictures: [{ id: 'far', loc: metersFrom(FAKE_LOC, 25, 25), angle: 0 }], expected: undefined },
            { description: 'none when there is none', pictures: [], expected: undefined }
        ])('gives $description', async ({ pictures, heading = 0, expected }) => {
            answer(answerOf(imagery, pictures));
            expect(idOf(await pictureUrl(imagery, FAKE_LOC, heading))).toBe(expected);
        });

        it('searches around the place', async () => {
            answer(answerOf(imagery, []));
            await pictureUrl(imagery, FAKE_LOC, 0);
            const bbox = new URL(fetched.mock.lastCall![0]).searchParams.get('bbox')!.split(',').map(Number);
            const [southWest, northEast] = [metersFrom(FAKE_LOC, -30, -30), metersFrom(FAKE_LOC, 30, 30)];
            expect(bbox).toEqual([...southWest, ...northEast].map((degrees) => expect.closeTo(degrees, 4)));
        });

        it.each([
            { description: 'an error', fail: () => answer({}, false) },
            { description: 'no network', fail: () => vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))) }
        ])('gives none after $description of the API', async ({ fail }) => {
            const error = vi.spyOn(console, 'error').mockImplementation(() => {});
            fail();
            expect(await pictureUrl(imagery, FAKE_LOC, 0)).toBeUndefined();
            expect(error).toHaveBeenCalledOnce();
        });
    });
});
