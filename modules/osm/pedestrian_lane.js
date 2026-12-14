/**
 * Pedestrian lanes: a strip of the roadway reserved for pedestrians, with no kerb and
 * separated from traffic only by a painted solid line. They are tagged on the road with the
 * two methods suggested by https://wiki.openstreetmap.org/wiki/Pedestrian_lanes together:
 * `sidewalk:<side>=yes` with `sidewalk:<side>:kerb=no`, and
 * `sidewalk:<side>:separation:<road side>=no` with `sidewalk:<side>:marking:<road side>=solid_line`.
 *
 * The road side is the side of the lane that faces the carriageway, relative to the
 * direction of the way: `left` for the right lane and `right` for the left lane.
 */

/** Side of a pedestrian lane that faces the carriageway, by side of the road. */
const ROAD_SIDE = { left: 'right', right: 'left' };

/**
 * Tags of a pedestrian lane on one side of a road.
 * @param {'left'|'right'} side side of the road, relative to the direction of the way
 * @returns {Record<string, string>}
 */
export function pedestrianLaneTags(side) {
    const prefix = `sidewalk:${side}`;
    const roadSide = ROAD_SIDE[side];
    return {
        [prefix]: 'yes',
        [`${prefix}:kerb`]: 'no',
        [`${prefix}:separation:${roadSide}`]: 'no',
        [`${prefix}:marking:${roadSide}`]: 'solid_line'
    };
}

/**
 * Whether a road has all the tags of a pedestrian lane (see `pedestrianLaneTags`) on one side.
 * @param {Record<string, string>} tags tags of the road
 * @param {'left'|'right'} side side of the road, relative to the direction of the way
 * @returns {boolean}
 */
export function isPedestrianLane(tags, side) {
    return Object.entries(pedestrianLaneTags(side)).every(([key, value]) => tags[key] === value);
}
