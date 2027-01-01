import { approximablePoint, setMaxError } from '../behavior/approximate_points';
import { decisionChoices, isIgnoreChoice, savedRemarks, takeDecision, undoDecision, type DecisionChoice } from '../behavior/decisions';
import { errorLineEnd, hideErrorLine, showErrorLine } from '../behavior/error_line';
import { elementsStillInOsm, postponedPart, removeFromOsm } from '../behavior/removed_address';
import { t } from '../core/localizer';
import { errorBetween, farthestCorner, locAtDistance, MAX_ERROR_M } from '../core/registry_approximation';
import type { DecidedPlace } from '../core/registry_lots';
import { postponedText } from '../core/registry_postponed';
import type { DoorDecision } from '../core/registry_types';
import type { Vec2 } from '../geo/vector';
import { services } from '../services';
import { svgIcon } from '../svg/icon';

/** Decision of the list, with its text alone and as it is shown */
interface ListedDecision {
    decision: DoorDecision | 'approximate';
    text: string;
    label: string;
}

/** Text given at first by a choice, to complete or change */
function defaultText(choice: string): string {
    return choice === 'ignore_nonexistent' || choice === 'ignore_gone' ? t(`address_validation.decisions.default_texts.${choice}`) : '';
}

/** Decisions saved on a place: each text once */
function listedDecisions(place: DecidedPlace): ListedDecision[] {
    const postponed = [...place.units, ...place.rqaPoints].flatMap(({ postponed: decision }) => decision ?? []).map((decision) => ({
        decision: 'postpone' as const,
        text: decision.reason ?? '',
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
        const saved = t(`address_validation.decisions.saved.${kind}`);
        return { decision: kind, text: text ?? '', label: text ? `${saved}: ${text}` : saved };
    });
    return [...new Map([...approximate, ...postponed, ...remarks].map((listed) => [`${listed.decision} ${listed.label}`, listed])).values()];
}

/**
 * Draw the decisions on the addresses of a door (fork): the saved ones, each with a button to undo it, a button removing
 * the postponed ones from OSM when they are still there, then a menu and a
 * text to take another one or to change the text of a saved one. An approximate point has a distance instead of a
 * text, also given by a line on the map: the one to the farthest corner of its lot at first. What is typed is kept when it
 * is drawn again for the same place.
 * @param context The iD application context
 * @param body Selection of the element with them
 * @param place What the decisions are on
 */
export function renderDecisions(context: iD.Context, body: any, place: DecidedPlace) {
    const choices = decisionChoices(place);
    const listed = listedDecisions(place);
    const isShown = choices.length > 0 || listed.length > 0;
    const key = [...place.units, ...place.rqaPoints].map(({ id }) => id).join();

    const sections = body.selectAll('.registry-decisions')
        .data(isShown ? [key] : [], (id: string) => id)
        .join((enter: any) => {
            const section = enter.append('div').attr('class', 'registry-decisions');
            section.append('ul');
            const form = section.append('form');
            form.append('select').attr('required', '').attr('aria-label', t('address_validation.decisions.choose'));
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
    items.select('button').on('click', (_: Event, { decision }: ListedDecision) => {
        if (decision === 'approximate') setMaxError(context, place, null);
        else undoDecision(context, place, decision);
    });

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
        .text((choice: string) => t(`address_validation.decisions.${choice ? `choices.${choice}` : 'choose'}`));

    const formNode: HTMLFormElement | null = form.node();
    const distanceInput = formNode?.querySelector('input');
    const isApproximate = () => formNode?.querySelector('select')!.value === 'approximate';

    /** Show what the choice needs, and the line of the distance */
    function showFields() {
        if (!formNode || !distanceInput) return;
        const isDistance = isApproximate();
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
        if (!isGiven) distanceInput!.value = String(maxErrorM ?? (corner ? errorBetween(loc, corner) : ''));
        const meters = distanceInput!.valueAsNumber;
        const towards = (isGiven ? errorLineEnd(context, formNode!) : undefined) ?? corner ?? loc;
        if (meters > 0) drawLine(locAtDistance(loc, towards, meters));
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

    function clear() {
        formNode!.reset();
        delete distanceInput!.dataset.given;
        showFields();
    }

    /** Give the text of the choice, or the one already saved to change it, unless another one is typed */
    function choose(event: Event) {
        const select = event.currentTarget as HTMLSelectElement;
        const textarea = select.form!.querySelector('textarea')!;
        const { value: choice } = select;
        const given = [...listed.map(({ text }) => text), ...choices.map(defaultText)];
        const isTyped = textarea.value && !given.includes(textarea.value);
        const isIgnored = isIgnoreChoice(choice);
        const decision = isIgnored ? 'ignore' : choice === 'report_missing' ? 'report' : choice;
        if (!isTyped) textarea.value = defaultText(choice) || (listed.find((saved) => saved.decision === decision)?.text ?? '');
        textarea.required = choice === 'note' || isIgnored;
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
        const isSaved = await takeDecision(context, place, choice, filled!.querySelector('textarea')!.value.trim());
        button.disabled = false;
        if (isSaved) clear();
    }

    form.select('select').on('change', choose);
    form.select('button').on('click', save);
    form.select('input').on('input', () => {
        distanceInput!.dataset.given = '';
        showDistance();
    });
    showFields();
}
