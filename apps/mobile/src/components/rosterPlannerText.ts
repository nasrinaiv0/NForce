import { addDays, dateRange, type DateKey } from '@nforce/core';

import type { Duty, PlannerDay, PlannerItem, PlannerPerson, PlannerSnapshot, Submission } from '@/data/rosterPlanner';
import { ApiError } from '@/data/types';
import type { I18n } from '@/i18n';
import type { Copy } from '@/i18n/copy';

export const weekDates = (start: DateKey) => dateRange(start, addDays(start, 6));
export const workLabel = (d: Pick<Duty, 'start' | 'end'>) => d.start + '–' + d.end + (d.end < d.start ? ' +1' : '');
export const personLabel = (p: PlannerPerson, i: I18n) =>
  [p.team, p.department, i.t(`role.${p.role}`)].filter(Boolean).join(' · ');
export const plannedLabel = (d: PlannerDay, i: I18n) => {
  if (d.shift) return workLabel(d.shift);
  return i.t(d.kind === 'leave' ? 'schedule.leave' : d.kind === 'holiday' ? 'field.holiday' : 'schedule.off');
};
export const actionLabel = (op: Submission['kind'], tr: Copy) =>
  ({
    assign: tr('Assignment', 'Asignación', 'Takdang shift'),
    move: tr('Move or exchange', 'Mover o intercambiar', 'Ilipat o ipagpalit'),
    swap: tr('Shift swap', 'Intercambio de turnos', 'Palitan ng shift'),
    pattern: tr('Repeating pattern', 'Patrón recurrente', 'Paulit-ulit na iskedyul'),
    need: tr('Coverage target', 'Meta de cobertura', 'Target na tauhan'),
  })[op];
export const statusLabel = (outcome: PlannerItem['outcome'], tr: Copy) =>
  ({
    pending: tr('Pending', 'Pendiente', 'Nakabinbin'),
    approved: tr('Approved', 'Aprobado', 'Aprubado'),
    published: tr('Published', 'Publicado', 'Inilathala'),
    coverage: tr('Declined · Coverage', 'Rechazado · Cobertura', 'Tinanggihan · Kulang ang tauhan'),
    conflict: tr('Declined · Conflict', 'Rechazado · Conflicto', 'Tinanggihan · Salungatan'),
    revised: tr('Declined · Plan changed', 'Rechazado · Cambio de plan', 'Tinanggihan · Nagbago ang plano'),
  })[outcome];

export function who(c: Submission, s: PlannerSnapshot) {
  if (c.kind === 'need') return s.people.find((p) => p.teamId === c.teamId)?.team ?? '—';
  return s.people.find((p) => p.id === c.userId)?.name ?? '—';
}
export function summary(c: Submission, i: I18n, tr: Copy) {
  const date = i.date(c.date);
  switch (c.kind) {
    case 'assign':
      return (
        date +
        ' · ' +
        (c.shift === 'default' ? tr('Default', 'Predeterminado', 'Orihinal') : c.shift ? workLabel(c.shift) : i.t('schedule.off'))
      );
    case 'pattern':
      return date + ' – ' + i.date(c.until);
    case 'need':
      return date + ' · ' + workLabel(c);
    case 'move':
      return date + ' ⇄ ' + i.date(c.toDate);
    case 'swap':
      return date + ' ⇄ ' + (c.date === c.wanted ? tr('Same day', 'Mismo día', 'Parehong araw') : i.date(c.wanted));
  }
}
export function plannerError(error: unknown, tr: Copy) {
  switch (error instanceof ApiError ? error.code : error) {
    case 'future':
      return tr(
        'Choose a future date within 366 days.',
        'Elige una fecha futura en los próximos 366 días.',
        'Pumili ng petsa sa loob ng susunod na 366 araw.',
      );
    case 'rest':
      return tr(
        'Allow 11 hours between shifts and a day off in every seven days.',
        'Deja 11 horas entre turnos y un día libre cada siete días.',
        'Maglaan ng 11 oras sa pagitan ng mga shift at isang araw na pahinga bawat pitong araw.',
      );
    case 'overlap':
      return tr(
        'This overlaps another shift. Check overnight hours.',
        'Hay turnos que se solapan. Revisa el horario nocturno.',
        'May magkapatong na shift. Suriin ang oras sa gabi.',
      );
    case 'absence':
      return tr(
        'Check approved leave and regular holidays, including the next day.',
        'Revisa las ausencias aprobadas y los feriados, incluso al día siguiente.',
        'Suriin ang aprubadong leave at mga regular na holiday, pati sa susunod na araw.',
      );
    case 'duplicate':
      return tr(
        'A change is already pending for this day.',
        'Ya hay un cambio pendiente para este día.',
        'May nakabinbin nang pagbabago sa araw na ito.',
      );
    case 'partner':
      return tr(
        'Select a different available teammate.',
        'Elige otro compañero disponible.',
        'Pumili ng ibang puwedeng katrabaho.',
      );
    case 'timezone':
      return tr(
        'This local time is skipped or repeated. Adjust the shift boundary.',
        'La hora local se omite o se repite. Ajusta el horario.',
        'Nilaktawan o naulit ang lokal na oras. Baguhin ang oras ng shift.',
      );
    case 'stale':
      return tr(
        'The plan changed. Reload before continuing.',
        'El plan cambió. Vuelve a cargar antes de continuar.',
        'Nagbago ang plano. I-reload bago magpatuloy.',
      );
    case 'forbidden':
      return tr(
        'Access changed or this person is outside your reporting line.',
        'El acceso cambió o esta persona no está a tu cargo.',
        'Nagbago ang access o hindi mo sakop ang empleyadong ito.',
      );
    case 'invalid':
      return tr(
        'Check the dates, times and values. Shifts can last up to 16 hours.',
        'Revisa las fechas, horas y valores. Los turnos pueden durar hasta 16 horas.',
        'Suriin ang petsa, oras at mga halaga. Hanggang 16 oras ang isang shift.',
      );
    default:
      return tr(
        'Could not confirm the plan. Reload to check its status.',
        'No se pudo confirmar el plan. Vuelve a cargar para verificarlo.',
        'Hindi makumpirma ang plano. I-reload upang makita ang katayuan.',
      );
  }
}
export const canPlan = (s: PlannerSnapshot, date: DateKey) => date > s.today && date <= addDays(s.today, 366);
