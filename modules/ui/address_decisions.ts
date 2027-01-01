import { decisionChoices, isIgnoreChoice, savedRemarks, takeDecision, undoDecision, type DecisionChoice } from '../behavior/decisions';
import { t } from '../core/localizer';
import type { DecidedPlace } from '../core/registry_lots';
import { postponedText } from '../core/registry_postponed';
import type { DoorDecision } from '../core/registry_types';
import { svgIcon } from '../svg/icon';

/** Decision of the list, with its text alone and as it is shown */
interface ListedDecision {
    decision: DoorDecision;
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
    const remarks = savedRemarks(place).map(({ kind, text }) => {
        const saved = t(`address_validation.decisions.saved.${kind}`);
        return { decision: kind, text: text ?? '', label: text ? `${saved}: ${text}` : saved };
    });
    return [...new Map([...postponed, ...remarks].map((listed) => [`${listed.decision} ${listed.label}`, listed])).values()];
}

/**
 * Draw the decisions on the addresses of a door (fork): the saved ones, each with a button to undo it, then a menu and a
 * text to take another one or to change the text of a saved one. What is typed is kept when it is drawn again for the same
 * place.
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
            form.append('button').attr('type', 'submit').text(t('address_validation.decisions.save'));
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
    items.select('button').on('click', (_: Event, { decision }: ListedDecision) => { undoDecision(context, place, decision); });

    const form = sections.select('form').classed('hide', !choices.length);
    form.select('select').selectAll('option')
        .data(['', ...choices], (choice: string) => choice)
        .join('option')
        .order()
        .attr('value', (choice: string) => choice)
        .text((choice: string) => t(`address_validation.decisions.${choice ? `choices.${choice}` : 'choose'}`));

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
    }

    /** On the click of the button: iD prevents the forms from being submitted */
    async function save(event: Event) {
        event.preventDefault();
        const button = event.currentTarget as HTMLButtonElement;
        const { form: filled } = button;
        if (!filled!.reportValidity()) return;
        button.disabled = true;
        const choice = filled!.querySelector('select')!.value as DecisionChoice;
        const isSaved = await takeDecision(context, place, choice, filled!.querySelector('textarea')!.value.trim());
        button.disabled = false;
        if (isSaved) filled!.reset();
    }

    form.select('select').on('change', choose);
    form.select('button').on('click', save);
}
