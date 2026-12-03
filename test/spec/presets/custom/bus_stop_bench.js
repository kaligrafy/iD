/** Upstream platform point fields, as the built schema lists them in each preset. */
const PLATFORM_POINT_FIELDS = [
    'name',
    'ref_stop_position',
    'network',
    'operator',
    'vehicles',
    'departures_board',
    'shelter'
];
const PLATFORM_POINT_MORE_FIELDS = [
    'bench',
    'bin',
    'level',
    'lit',
    'wheelchair'
];

/** Minimal upstream transit presets for stop amenity field promotion tests. */
const UPSTREAM_TRANSIT_PRESETS = {
    'public_transport/platform_point': {
        icon: 'temaki-sign_and_bench',
        fields: [...PLATFORM_POINT_FIELDS],
        moreFields: [...PLATFORM_POINT_MORE_FIELDS],
        geometry: ['point'],
        tags: { public_transport: 'platform' },
        name: 'Transit Stop / Platform'
    },
    'public_transport/platform/bus_point': {
        icon: 'temaki-bus',
        fields: [...PLATFORM_POINT_FIELDS],
        moreFields: [...PLATFORM_POINT_MORE_FIELDS],
        geometry: ['point', 'vertex'],
        tags: { public_transport: 'platform', bus: 'yes' },
        addTags: { public_transport: 'platform', bus: 'yes', highway: 'bus_stop' },
        name: 'Bus Stop'
    },
    'public_transport/platform/tram_point': {
        icon: 'temaki-tram',
        fields: ['name', 'operator'],
        moreFields: ['bench', 'lit'],
        geometry: ['point', 'vertex'],
        tags: { public_transport: 'platform', tram: 'yes' },
        name: 'Tram Stop'
    },
    'highway/residential': {
        icon: 'fas-road',
        fields: ['name', 'oneway'],
        geometry: ['line'],
        tags: { highway: 'residential' },
        name: 'Residential Road'
    }
};

const UPSTREAM_STOP_AMENITY_FIELDS = {
    shelter: { key: 'shelter', type: 'check', label: 'Shelter' },
    bench: { key: 'bench', type: 'check', label: 'Bench' },
    bin: { key: 'bin', type: 'check', label: 'Waste Basket' }
};

describe('transit stop amenity fields (custom_fields)', function() {
    beforeAll(async function() {
        const { customFields, customPresets } = await import('./setup.js').then(m => m.loadCustomDistJson());
        iD.fileFetcher.cache().preset_presets = UPSTREAM_TRANSIT_PRESETS;
        iD.fileFetcher.cache().preset_fields = UPSTREAM_STOP_AMENITY_FIELDS;
        iD.fileFetcher.cache().preset_custom_fields = customFields;
        iD.fileFetcher.cache().preset_custom_presets = customPresets;
        await iD.presetManager.ensureLoaded(true);
    });

    it.each([
        'public_transport/platform_point',
        'public_transport/platform/bus_point'
    ])('shows shelter, bench and bin together in the fields of %s', function(presetID) {
        const preset = iD.presetManager.item(presetID);
        expect(preset.originalFields).to.deep.equal([
            'name', 'ref_stop_position', 'network', 'operator', 'vehicles', 'departures_board',
            'shelter', 'bench', 'bin'
        ]);
        expect(preset.originalMoreFields).to.deep.equal(['level', 'lit', 'wheelchair']);
    });

    it('appends the stop amenity fields to a platform point preset without shelter', function() {
        const preset = iD.presetManager.item('public_transport/platform/tram_point');
        expect(preset.originalFields).to.deep.equal(['name', 'operator', 'shelter', 'bench', 'bin']);
        expect(preset.originalMoreFields).to.deep.equal(['lit']);
    });

    it('does not add the stop amenity fields to non-transit presets', function() {
        const preset = iD.presetManager.item('highway/residential');
        expect(preset.originalFields).to.deep.equal(['name', 'oneway']);
    });
});
