import { areaWithAddress } from '../behavior/address_areas';
import { approximablePoint, setMaxError } from '../behavior/approximate_points';
import { decisionChoices, ignorableAddresses, IGNORE_REASONS, ignoredAmongOthers, isIgnoreChoice, SAVED_TEXTS, savedRemarks, takeDecision, undoDecision, type DecisionChoice } from '../behavior/decisions';
import { errorLineEnd, hideErrorLine, showErrorLine } from '../behavior/error_line';
import { hasPossibleDuplicate, leftToDo, loadLeftToDo, nothingToDoText } from '../behavior/next_address';
import { placeDoor } from '../behavior/registry_links';
import { warningsAbout } from '../behavior/registry_warnings';
import { elementsStillInOsm, postponedPart, removeFromOsm } from '../behavior/removed_address';
import { t } from '../core/localizer';
import { errorBetween, farthestCorner, locAtDistance, MAX_ERROR_M } from '../core/registry_approximation';
import type { DecidedPlace } from '../core/registry_lots';
import { postponedText } from '../core/registry_postponed';
import type { DoorDecision } from '../core/registry_types';
import type { Vec2 } from '../geo/vector';
import { services } from '../services';
import { svgIcon } from '../svg/icon';
import { utilDisplayLabel } from '../util/utilDisplayLabel';

/** Decision of the list, with its text alone and as it is shown */
interface ListedDecision {
    decision: DoorDecision | 'approximate';
    text: string;
    label: string;
    /** Whether it no longer applies: the address is to validate again */
    isToValidate?: boolean;
    /** The only address ignored, when its units have others: the action is then not the one of the whole place */
    address?: string;
}

/** Text given at first by a choice, in French, to complete or change */
function defaultText(choice: string): string {
    const reason = IGNORE_REASONS.find((other) => other === choice);
    return reason ? SAVED_TEXTS[reason] : '';
}

/** Value of the menu of the addresses to ignore for all of them */
const ALL_ADDRESSES = 'all';

/** Choice of the menu and its text */
interface FilledChoice {
    choice: DecisionChoice | '';
    text: string;
}

/** Decisions from the one which settles the most to a simple note: the first one saved is the active action (chosen by us) */
const BY_IMPORTANCE: ListedDecision['decision'][] = [
    'ignore', 'postpone', 'report', 'report_mamh', 'no_postal_code', 'confirm_osm_place', 'approximate', 'note'
];

/** Choice and text which gave a saved decision */
function choiceOf({ decision, text }: ListedDecision, choices: DecisionChoice[]): FilledChoice {
    if (decision === 'ignore') {
        const choice = IGNORE_REASONS.find((reason) => text.startsWith(defaultText(reason)));
        return { choice: choice ?? 'ignore_other', text };
    }
    const demolished = SAVED_TEXTS.probably_demolished;
    if (decision === 'postpone' && text.startsWith(demolished) && choices.includes('probably_demolished')) {
        return { choice: 'probably_demolished', text: text.slice(demolished.length).replace(/^: /, '') };
    }
    return { choice: decision === 'report' && !choices.includes('report') ? 'report_missing' : decision, text };
}

/** Active action of a place, among its choices: none when nothing is saved, or when it is to validate again */
function activeChoice(listed: ListedDecision[], choices: DecisionChoice[]): FilledChoice {
    return BY_IMPORTANCE
        .flatMap((decision) => listed.filter((saved) => saved.decision === decision && !saved.isToValidate && !saved.address))
        .map((saved) => choiceOf(saved, choices))
        .find(({ choice }) => choice && choices.includes(choice)) ?? { choice: '', text: '' };
}

/** Active action each form was last given */
const _activeByForm = new WeakMap<HTMLFormElement, FilledChoice>();

/** What `confirm_osm_place` confirms for a place, with the key of its texts: several nodes with the same address, the address of
 * an area without node, or else the position of its node */
function confirmedOf(context: iD.Context, place: DecidedPlace) {
    if (hasPossibleDuplicate(context, place)) return { key: 'confirm_osm_duplicates' };
    const area = areaWithAddress(context, place);
    return area ? { key: 'confirm_osm_area', area: utilDisplayLabel(area, context.graph()) } : { key: 'confirm_osm_place' };
}

/** Decisions saved on a place: each text once */
function listedDecisions(place: DecidedPlace, confirmed: ReturnType<typeof confirmedOf>): ListedDecision[] {
    const postponed = [...place.units, ...place.rqaPoints].flatMap(({ postponed: decision }) => decision ?? []).map((decision) => ({
        decision: 'postpone' as const,
        text: decision.reason ?? '',
        isToValidate: decision.revalidate,
        label: t(`address_validation.postpone.panel.${decision.revalidate ? 'to_validate' : 'postponed'}`, { decision: postponedText(decision) })
    }));
    const points = place.units.length ? place.units : [approximablePoint(place) ?? []].flat();
    const approximate = points.filter((point) => point.approximate && point.maxErrorM !== undefined).map(({ maxErrorM }) => ({
        decision: 'approximate' as const,
        text: '',
        label: maxErrorM
            ? t('address_validation.approximate.saved_within', { distance: maxErrorM })
            : t('address_validation.approximate.saved')
    }));
    const remarks = savedRemarks(place).map(({ kind, text }) => {
        const saved = kind === 'confirm_osm_place'
            ? t(`address_validation.decisions.saved.${confirmed.key}`, { area: confirmed.area })
            : t(`address_validation.decisions.saved.${kind}`);
        return { decision: kind, text: text ?? '', label: text ? `${saved}: ${text}` : saved };
    });
    const ignored = ignoredAmongOthers(place).map(({ text: address, reason }) => ({
        decision: 'ignore' as const,
        text: reason ?? '',
        address,
        label: `${t('address_validation.decisions.saved.ignore')}: ${reason ? `${address} (${reason})` : address}`
    }));
    return [...new Map([...approximate, ...postponed, ...remarks, ...ignored].map((listed) => [`${listed.decision} ${listed.label}`, listed])).values()];
}

/**
 * Draw the decisions on the addresses of a door (fork): what is left to do for them, or why nothing is, the saved ones,
 * each with a button to undo it, a button removing the postponed ones from OSM when they are still there, then a menu and a
 * text to take another one or to change the text of a saved one. The active action is selected at first. An approximate
 * point has a distance instead of a text, also given by a line on the map once it is chosen or its distance is clicked: the
 * one to the farthest corner of its lot at first. What is typed is kept when it is drawn again for the same place.
 * @param context The iD application context
 * @param body Selection of the element with them
 * @param place What the decisions are on
 */
export function renderDecisions(context: iD.Context, body: any, place: DecidedPlace) {
    loadLeftToDo();
    const reasons = leftToDo(context, place);
    const choices = decisionChoices(place);
    const confirmed = confirmedOf(context, place);
    const listed = listedDecisions(place, confirmed);
    const isShown = choices.length > 0 || listed.length > 0 || reasons.length > 0;
    const key = [...place.units, ...place.rqaPoints].map(({ id }) => id).join();

    const sections = body.selectAll('.registry-decisions')
        .data(isShown ? [key] : [], (id: string) => id)
        .join((enter: any) => {
            const section = enter.append('div').attr('class', 'registry-decisions');
            section.append('ul');
            const form = section.append('form');
            form.append('select').attr('required', '').attr('aria-label', t('address_validation.decisions.choose'));
            form.append('select')
                .attr('class', 'registry-ignored-address')
                .attr('required', '')
                .attr('aria-label', t('address_validation.decisions.choose_address'));
            form.append('textarea').attr('rows', 2).attr('placeholder', t('address_validation.decisions.text'));
            const label = form.append('label').attr('class', 'registry-max-error');
            label.append('span').text(t('address_validation.approximate.distance'));
            label.append('input').attr('type', 'number').attr('min', 1).attr('max', MAX_ERROR_M).attr('step', 1).attr('required', '');
            form.append('button').attr('type', 'submit');
            return section;
        });

    const items = sections.select('ul').selectAll('li')
        .data(listed, ({ decision, label }: ListedDecision) => `${decision} ${label}`)
        .join((enter: any) => {
            const item = enter.append('li');
            item.append('span');
            item.append('button')
                .attr('title', t('address_validation.decisions.undo'))
                .call(svgIcon('#iD-icon-close'));
            return item;
        })
        .order();
    items.select('span').text(({ label }: ListedDecision) => label);
    items.select('button').on('click', (_: Event, { decision, address }: ListedDecision) => {
        if (decision === 'approximate') setMaxError(context, place, null);
        else undoDecision(context, place, decision, address);
    });

    sections.selectAll('.registry-to-process')
        .data(reasons)
        .join((enter: any) => enter.insert('p', 'ul').attr('class', 'registry-to-process'))
        .text((reason: string) => reason);

    const door = place.units.length ? placeDoor(context, place.units) : place.door;
    const isToCheck = warningsAbout(context, place.units, door).length > 0;
    sections.selectAll('.registry-nothing-to-do')
        .data(reasons.length || isToCheck ? [] : [nothingToDoText(context, place)])
        .join((enter: any) => enter.insert('p', 'ul').attr('class', 'registry-nothing-to-do'))
        .text((text: string) => text);

    sections.selectAll('.registry-still-in-osm')
        .data(elementsStillInOsm(context, place).length ? [0] : [])
        .join((enter: any) => {
            const stillInOsm = enter.insert('div', 'form').attr('class', 'registry-still-in-osm');
            stillInOsm.append('p').text(t('address_validation.postpone.still_in_osm'));
            stillInOsm.append('button').text(t('address_validation.postpone.remove'));
            return stillInOsm;
        })
        .select('button')
        .on('click', () => {
            removeFromOsm(context, postponedPart(place));
            renderDecisions(context, body, place);
        });

    const form = sections.select('form').classed('hide', !choices.length);
    form.select('select').selectAll('option')
        .data(['', ...choices], (choice: string) => choice)
        .join('option')
        .order()
        .attr('value', (choice: string) => choice)
        .text((choice: string) => (choice === 'confirm_osm_place'
            ? t(`address_validation.decisions.choices.${confirmed.key}`, { area: confirmed.area })
            : t(`address_validation.decisions.${choice ? `choices.${choice}` : 'choose'}`)));

    const toIgnore = ignorableAddresses(place);
    form.select('.registry-ignored-address').selectAll('option')
        .data(toIgnore.length ? ['', ...toIgnore, ALL_ADDRESSES] : [], (address: string) => address)
        .join('option')
        .order()
        .attr('value', (address: string) => address)
        .text((address: string) => (
            !address ? t('address_validation.decisions.choose_address')
            : address === ALL_ADDRESSES ? t('address_validation.decisions.all_addresses')
            : address
        ));

    const formNode: HTMLFormElement | null = form.node();
    const distanceInput = formNode?.querySelector('input');
    const isApproximate = () => formNode?.querySelector('select')!.value === 'approximate';

    /** Show what the choice needs, and the line of the distance */
    function showFields() {
        if (!formNode || !distanceInput) return;
        const isDistance = isApproximate();
        const addressSelect = formNode.querySelector<HTMLSelectElement>('.registry-ignored-address')!;
        addressSelect.disabled = !toIgnore.length || !isIgnoreChoice(formNode.querySelector('select')!.value);
        addressSelect.classList.toggle('hide', addressSelect.disabled);
        formNode.querySelector('textarea')!.classList.toggle('hide', isDistance);
        distanceInput.disabled = !isDistance;
        distanceInput.parentElement!.classList.toggle('hide', !isDistance);
        formNode.querySelector('button')!.textContent = t(isDistance ? 'address_validation.approximate.confirm' : 'address_validation.decisions.save');
        if (isDistance) showDistance();
        else hideErrorLine(context, formNode);
    }

    /** Propose a distance, until another one is given, and draw it from the point */
    function showDistance() {
        const { loc, maxErrorM } = approximablePoint(place)!;
        const lot = services.addressValidation.propertyAt(loc);
        const corner = lot && farthestCorner(lot, loc);
        const isGiven = 'given' in distanceInput!.dataset;
        const isAdjusted = 'adjusted' in distanceInput!.dataset;
        if (!isGiven) distanceInput!.value = String(maxErrorM ?? (corner ? errorBetween(loc, corner) : ''));
        const meters = distanceInput!.valueAsNumber;
        const towards = (isGiven ? errorLineEnd(context, formNode!) : undefined) ?? corner ?? loc;
        if (isAdjusted && meters > 0) drawLine(locAtDistance(loc, towards, meters));
        else hideErrorLine(context, formNode!);
    }

    const drawLine = (end: Vec2) => {
        showErrorLine(context, { form: formNode!, start: approximablePoint(place)!.loc, end, onDrag, onCancel: clear });
    };

    function onDrag(loc: Vec2) {
        distanceInput!.dataset.given = '';
        distanceInput!.value = String(errorBetween(approximablePoint(place)!.loc, loc));
        drawLine(loc);
    }

    /** Empty the form, then select the active action */
    function clear() {
        formNode!.reset();
        delete distanceInput!.dataset.given;
        delete distanceInput!.dataset.adjusted;
        const { choice, text } = _activeByForm.get(formNode!)!;
        formNode!.querySelector('select')!.value = choice;
        formNode!.querySelector('textarea')!.value = text;
        setRequired(choice);
        showFields();
    }

    /** Select the active action when it is another one than before, unless the form was changed since */
    function selectActive() {
        if (!formNode) return;
        const former = _activeByForm.get(formNode) ?? { choice: '', text: '' };
        const active = activeChoice(listed, choices);
        _activeByForm.set(formNode, active);
        const isChanged = formNode.querySelector('select')!.value !== former.choice
            || formNode.querySelector('textarea')!.value !== former.text
            || 'adjusted' in distanceInput!.dataset;
        if (!isChanged && (active.choice !== former.choice || active.text !== former.text)) clear();
    }

    function setRequired(choice: string) {
        formNode!.querySelector('textarea')!.required = choice === 'note' || isIgnoreChoice(choice);
    }

    /** Show the line of the distance, to change it */
    function adjust() {
        distanceInput!.dataset.adjusted = '';
        showDistance();
    }

    /** Give the text of the choice, or the one already saved to change it, unless another one is typed */
    function choose(event: Event) {
        const select = event.currentTarget as HTMLSelectElement;
        const textarea = select.form!.querySelector('textarea')!;
        const { value: choice } = select;
        const saved = listed.map((decision) => choiceOf(decision, choices));
        const given = [...saved.map(({ text }) => text), ...choices.map(defaultText)];
        const isTyped = textarea.value && !given.includes(textarea.value);
        if (!isTyped) textarea.value = saved.find((other) => other.choice === choice)?.text ?? defaultText(choice);
        setRequired(choice);
        if (choice === 'approximate') distanceInput!.dataset.adjusted = '';
        else delete distanceInput!.dataset.adjusted;
        showFields();
    }

    /** On the click of the button: iD prevents the forms from being submitted */
    async function save(event: Event) {
        event.preventDefault();
        const button = event.currentTarget as HTMLButtonElement;
        const { form: filled } = button;
        if (!filled!.reportValidity()) return;
        if (isApproximate()) {
            const meters = distanceInput!.valueAsNumber;
            clear();
            setMaxError(context, place, meters);
            return;
        }
        button.disabled = true;
        const choice = filled!.querySelector('select')!.value as Exclude<DecisionChoice, 'approximate'>;
        const { disabled, value } = filled!.querySelector<HTMLSelectElement>('.registry-ignored-address')!;
        const address = disabled || value === ALL_ADDRESSES ? undefined : value;
        const isSaved = await takeDecision(context, place, choice, filled!.querySelector('textarea')!.value.trim(), address);
        button.disabled = false;
        if (isSaved) clear();
    }

    form.select('select').on('change', choose);
    form.select('button').on('click', save);
    form.select('input')
        .on('input', () => {
            distanceInput!.dataset.given = '';
            adjust();
        })
        .on('focus', adjust);
    selectActive();
    showFields();
}
