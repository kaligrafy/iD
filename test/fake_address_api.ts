import { createAddressApi, setAddressApiUrl, type ApiSocket } from '../modules/core/address_api';
import type {
    DestroyedAddress,
    RemovedAddress,
    DgeqDetails,
    Lot,
    RegistryAddress,
    RegistryTile,
    RegistryUnit,
    RqaDetails,
    RqaPoint,
    Sector,
    Warning
} from '../modules/core/registry_types';
import { geoExtent, geoMetersToLat, geoMetersToLon, geoRawMercator, geoZoomToScale } from '../modules/geo';
import type { Vec2 } from '../modules/geo/vector';
import { osmNode, osmWay, type OsmEntity } from '../modules/osm';
import { createAddressValidation } from '../modules/services/address_validation';

/**
 * Socket of an address API without server: `accept`, `refuse` and `lose` play the events of the connection, `answer`
 * gives the acknowledgements.
 */
export class FakeSocket implements ApiSocket {
    connected = false;
    /** Connection dead without being known yet: as Socket.IO does, the requests are kept for the next one */
    isStale = false;
    sendBuffer: unknown[] = [];
    /** Requests received, in their order */
    requests: { event: string; arg: unknown }[] = [];
    /** Acknowledgement of a request: a promise not resolved is a request without answer yet */
    answer: (event: string, arg: unknown) => unknown = () => ({ status: 'ok', result: null });
    private handlers = new Map<string, Set<(...args: unknown[]) => void>>();
    /** Reject the requests without answer yet, as Socket.IO does after `disconnect` */
    private dropRequests = () => {};

    on(event: string, handler: (...args: unknown[]) => void) {
        this.handlers.set(event, (this.handlers.get(event) ?? new Set()).add(handler));
    }

    off(event: string, handler: (...args: unknown[]) => void) {
        this.handlers.get(event)?.delete(handler);
    }

    emitWithAck(event: string, arg: unknown) {
        if (this.isStale) {
            this.sendBuffer.push({ event, arg });
            return new Promise(() => {});
        }
        this.requests.push({ event, arg });
        const { promise, resolve, reject } = Promise.withResolvers<unknown>();
        const { dropRequests } = this;
        this.dropRequests = () => {
            dropRequests();
            reject(new Error('socket has been disconnected'));
        };
        Promise.resolve(this.answer(event, arg)).then(resolve);
        return promise;
    }

    disconnect() {
        if (this.connected) this.lose();
    }

    /** The server accepts the connection */
    accept() {
        this.connected = true;
        this.isStale = false;
        this.requests.push(...this.sendBuffer as typeof this.requests);
        this.sendBuffer = [];
        this.fire('connect');
    }

    /** The server cannot be reached */
    refuse() {
        this.fire('connect_error');
    }

    /** The connection is lost */
    lose() {
        this.connected = false;
        this.fire('disconnect');
        this.dropRequests();
    }

    private fire(event: string) {
        for (const handler of [...(this.handlers.get(event) ?? [])]) handler();
    }
}

/** `connect` of `createAddressApi` keeping its calls and the sockets it gives */
export function fakeConnect() {
    const calls: { url: string; options: { transports: string[] }; socket: FakeSocket }[] = [];
    const connect = (url: string, options: { transports: string[] }) => {
        const socket = new FakeSocket();
        calls.push({ url, options, socket });
        return socket;
    };
    return { calls, connect };
}

/** Location at these distances, in metres, to the east and to the north of another one */
export function metersFrom([lon, lat]: Vec2, east: number, north: number): Vec2 {
    return [lon + geoMetersToLon(east, lat), lat + geoMetersToLat(north)];
}

/** Closed ring of a rectangle, whose width and height are in metres, from its south-west corner */
export function rectangleRing(center: Vec2, width: number, height: number): Vec2[] {
    const [west, south] = metersFrom(center, -width / 2, -height / 2);
    const [east, north] = metersFrom(center, width / 2, height / 2);
    return [[west, south], [east, south], [east, north], [west, north], [west, south]];
}

/** Projection of a map of 600 by 600 pixels centered on a location */
export function fakeProjection(loc: Vec2, zoom: number) {
    const projection = geoRawMercator().scale(geoZoomToScale(zoom)).translate([0, 0]);
    const [x, y] = projection(loc);
    return projection.translate([300 - x, 300 - y]).clipExtent([[0, 0], [600, 600]]);
}

/** Center of the made up lot and unit of the tests */
export const FAKE_LOC: Vec2 = [-73.745, 45.535];

/** Address with this text, a number and a street name, in the property registry and the RQA, with these properties
 * replaced */
export function fakeAddress(text: string, properties: Partial<RegistryAddress> = {}): RegistryAddress {
    const [civic, ...street] = text.split(' ');
    return { text, street: street.join(' '), civics: [civic], sources: ['PR', 'RQA'], ...properties };
}

/** Unit of the property registry on `FAKE_LOC` or at this location, not aligned, with these properties replaced */
export function fakeUnit({ loc = FAKE_LOC, ...properties }: Partial<RegistryUnit> & { loc?: Vec2 } = {}): RegistryUnit {
    return {
        id: 'unit-1',
        lon: loc[0],
        lat: loc[1],
        aligned: null,
        separated: false,
        approximate: false,
        maxErrorM: null,
        flats: 1,
        rentalRooms: null,
        otherSpaces: null,
        levels: 1,
        builtYear: 1970,
        levelsAreaM2: 120,
        landAreaM2: 500,
        buildingValue: 250000,
        useCode: 1000,
        useDescription: 'Logement',
        addresses: [fakeAddress('12 Rue A')],
        civic: '12',
        postponed: null,
        remarks: [],
        ...properties
    };
}

/** RQA point on `FAKE_LOC` or at this location, where the RQA has it, with these properties replaced */
export function fakeRqaPoint({ loc = FAKE_LOC, ...properties }: Partial<RqaPoint> & { loc?: Vec2 } = {}): RqaPoint {
    return {
        ids: ['rqa-1'],
        lon: loc[0],
        lat: loc[1],
        civic: '12',
        address: fakeAddress('12 Rue A'),
        category: 'RESI',
        declaredLots: [],
        link: null,
        remarks: [],
        ...properties
    };
}

/** RQA address of a destroyed building on `FAKE_LOC` or at this location, with these properties replaced */
export function fakeDestroyed({ loc = FAKE_LOC, ...properties }: Partial<DestroyedAddress> & { loc?: Vec2 } = {}): DestroyedAddress {
    return { id: 'rqa-9', lon: loc[0], lat: loc[1], text: '10 Rue A', destroyedOn: '2026-02-01', ...properties };
}

/** RQA address removed from it on `FAKE_LOC` or at this location, with these properties replaced */
export function fakeRemoved({ loc = FAKE_LOC, ...properties }: Partial<RemovedAddress> & { loc?: Vec2 } = {}): RemovedAddress {
    return {
        id: 'rqa-removed',
        lon: loc[0],
        lat: loc[1],
        text: '6 Rue A',
        firstVersion: null,
        lastVersion: '2026-03-01',
        destroyedOn: null,
        ...properties
    };
}

/** RQA address with its details, `12 Rue A` by default */
export function fakeRqaDetails(properties: Partial<RqaDetails> = {}): RqaDetails {
    return {
        id: 'rqa-1',
        civic: '12',
        street: 'Rue A',
        unitType: null,
        unitNumber: null,
        postalCode: null,
        municipality: null,
        borough: null,
        state: 'Certifiée',
        category: 'RESI',
        useCode: null,
        unitCount: null,
        positioning: 'Géocodée',
        characteristic: null,
        lots: null,
        assessmentId: null,
        createdOn: null,
        modifiedOn: null,
        ...properties
    };
}

/** DGEQ address with its details, of the number 12 by default */
export function fakeDgeqDetails(properties: Partial<DgeqDetails> = {}): DgeqDetails {
    return {
        id: 1,
        civic: '12',
        unitNumber: null,
        postalCode: null,
        category: null,
        categoryDescription: null,
        modifiedOn: null,
        ...properties
    };
}

/** Warning about the RQA address of `fakeRqaPoint`, for `fakeUnit`, with these properties replaced */
export function fakeWarning({ loc = FAKE_LOC, ...properties }: Partial<Warning> & { loc?: Vec2 } = {}): Warning {
    return {
        kind: 'other_lot',
        source: 'rqa',
        ids: ['rqa-1'],
        lon: loc[0],
        lat: loc[1],
        text: '12 Rue A',
        unitId: 'unit-1',
        ...properties
    };
}

/** Square lot of 20 m around `FAKE_LOC` or this location, with an owner of its own and these properties replaced */
export function fakeLot(
    { loc = FAKE_LOC, size = 20, number = '1', ...properties }: Partial<Lot> & { loc?: Vec2; size?: number } = {}
): Lot {
    return {
        number,
        shape: [[rectangleRing(loc, size, size)]],
        owners: [`Proprio ${number}`],
        state: 'current',
        ...properties
    };
}

/** Closed way of OSM, with its nodes: a square of this size around a location, in metres */
export function fakeArea(loc: Vec2, size: number, tags: Tags, id: `w${number}` = 'w1'): OsmEntity[] {
    const nodes = rectangleRing(loc, size, size).slice(0, 4).map((corner, i) => new osmNode({ id: `n${id.slice(1)}0${i}` as `n${number}`, loc: corner }));
    return [...nodes, new osmWay({ id, nodes: [...nodes, nodes[0]].map((node) => node.id), tags: { ...tags, area: 'yes' } })];
}

/** Answer of the API for the tile with these bounds, in a property registry with this content */
function tileOf(content: Partial<RegistryTile>, [west, south, east, north]: number[]): RegistryTile {
    const contains = ({ lon, lat }: { lon: number; lat: number }) => (
        lon >= west && lon < east && lat >= south && lat < north
    );
    const tile = new geoExtent([west, south], [east, north]);
    return {
        lots: content.lots?.filter(({ shape }) => (
            shape.flat(2).reduce((extent, loc) => extent.extend(loc), new geoExtent()).intersects(tile)
        )) ?? null,
        formerYear: 2025,
        units: content.units?.filter(contains) ?? [],
        rqaPoints: content.rqaPoints?.filter(contains) ?? [],
        destroyedAddresses: content.destroyedAddresses?.filter(contains),
        removedAddresses: content.removedAddresses?.filter(contains)
    };
}

/** Sector whose area is a square of 5 km around `FAKE_LOC` or this location, with these properties replaced */
export function fakeSector({ loc = FAKE_LOC, ...properties }: Partial<Sector> & { loc?: Vec2 } = {}): Sector {
    return {
        municipalityCode: 65005,
        name: 'Secteur A',
        others: [],
        area: [[rectangleRing(loc, 5000, 5000)]],
        units: [],
        ...properties
    };
}

/** Make the API answer the tiles with this content, the sectors with this one and its warnings, and `null` to its other
 * events */
export function answerTiles(
    socket: FakeSocket,
    content: Partial<RegistryTile>,
    sector: Sector | null = null,
    warnings: Warning[] = []
) {
    const results: Record<string, (arg: any) => unknown> = {
        'propertyRegistry.tile': ({ bounds }) => tileOf(content, bounds),
        'propertyRegistry.sectorAt': () => sector,
        'propertyRegistry.sector': () => sector,
        'propertyRegistry.warnings': () => warnings
    };
    socket.answer = (event, arg) => ({ status: 'ok', result: results[event]?.(arg) ?? null });
}

/**
 * Service of the address validation connected to a fake API, whose address is then in the preferences: to remove after
 * the test.
 */
export function connectedAddressValidation(url = 'localhost:3001') {
    setAddressApiUrl(url);
    const { calls, connect } = fakeConnect();
    const service = createAddressValidation(createAddressApi(connect));
    service.init();
    const { socket } = calls[0];
    socket.accept();
    return { service, socket };
}

/** Connection of iD to OSM whose data is loaded where `isDataLoaded` says it, with what the map, the menu and the
 * validations of iD call */
export function fakeOsmConnection(isDataLoaded: (loc: Vec2) => boolean = () => true): any {
    return {
        isDataLoaded,
        loadTileAtLoc: () => {},
        historyURL: () => '',
        imageryBlocklists: () => [],
        maxWayNodes: () => 2000,
        on: () => {},
        tileZoom: () => 16
    };
}
