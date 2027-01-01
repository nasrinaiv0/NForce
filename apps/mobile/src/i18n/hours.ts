import type { Activity, StandardActivity, ActivityLabels, HourRow, MinuteKey } from '@/data/hourLedger';
import type { Copy } from './copy';

export function activityName(l: Copy, activity: Activity, labels?:ActivityLabels) {
  if(labels?.[activity])return labels[activity]!;
  const label: Record<StandardActivity, string> = {
    work: l('Regular work', 'Trabajo habitual', 'Regular na trabaho'),
    break: l('Break', 'Descanso', 'Pahinga'),
    lunch: l('Lunch', 'Almuerzo', 'Tanghalian'),
    special_project: l('Special Project', 'Proyecto especial', 'Espesyal na proyekto'),
    coaching: l('Coaching', 'Orientación', 'Coaching'),
    meeting: l('Meeting', 'Reunión', 'Pulong'),
    training: l('Training', 'Capacitación', 'Pagsasanay'),
    admin: l('Admin work', 'Administración', 'Administrasyon'),
    system_issue: l('System issue', 'Fallo de sistema', 'Problema sa sistema'),
  };
  return label[activity as StandardActivity]??l('Custom activity','Actividad personalizada','Sariling aktibidad')+' '+activity.slice(-2);
}
export function hourName(l: Copy, key: MinuteKey,labels?:ActivityLabels) {
  const names: Record<Exclude<MinuteKey, Activity>, string> = {
    schedule: l('Schedule hours', 'Horas previstas', 'Oras sa iskedyul'),
    worked: l('Worked hours', 'Horas trabajadas', 'Oras ng trabaho'),
    pto: l('PTO hours', 'Horas de permiso', 'Oras ng PTO'),
    preOT: l('Pre-shift OT', 'Extra antes del turno', 'OT bago ang shift'),
    postOT: l('Post-shift OT', 'Extra tras el turno', 'OT pagkatapos ng shift'),
    totalOT: l('Total OT', 'Extra total', 'Kabuuang OT'),
    rdot: l('RDOT', 'Día de descanso', 'RDOT'),
    night: l('ND hours', 'Horas nocturnas', 'Oras ng ND'),
    nightOT: l('ND OT', 'Extra nocturna', 'ND OT'),
    nightRD: l('ND RDOT', 'Noche de descanso', 'ND RDOT'),
    undertime: l('Undertime', 'Salida anticipada', 'Kulang na oras'),
    late: l('Late', 'Retraso', 'Huli'),
    deductible: l('Total deductible hours', 'Total deducible', 'Kabuuang bawas'),
    special: l('Special holiday', 'Festivo especial', 'Espesyal na pista'),
    regularHoliday: l('Regular holiday', 'Festivo ordinario', 'Regular na pista'),
    authorizedOT: l('Approved OT', 'Extra aprobada', 'Aprubadong OT'),
    reviewOT: l('OT for review', 'Extra por revisar', 'OT para sa pagsusuri'),
    otherOT: l('Other OT', 'Otras extras', 'Iba pang OT'),
    excess: l('Below OT minimum', 'Menos del mínimo', 'Kulang sa OT'),
    absence: l('Absence', 'Ausencia', 'Pagliban'),
    unpaidExcess: l('Excess breaks', 'Exceso de pausas', 'Sobrang pahinga'),
    adjusted: l('Adjustments', 'Ajustes', 'Mga pagbabago'),
  };
  if (key in names) return names[key as keyof typeof names];
  const tag = key as Activity;
  const label = activityName(l, tag, labels);
  // A renamed tag may share a translated metric or a different historical
  // tag's name across a combined report. Keep export headings identifiable.
  const same = (other:string) => other.normalize('NFC').toLowerCase()===label.normalize('NFC').toLowerCase();
  if (Object.values(names).some(same) || Object.entries(labels??{}).some(([id,name])=>id!==key&&same(name))) {
    return label + ' (' + activityName(l,tag) + ')';
  }
  return label;
}
export const hourStatus = (l: Copy, key: HourRow['status']) =>
  ({
    open: l('Clocked in', 'En curso', 'Nasa trabaho'),
    complete: l('Closed', 'Cerrado', 'Tapos'),
    pending: l('Pending review', 'Pendiente', 'Hinihintay'),
    future: l('Upcoming', 'Próximo', 'Paparating'),
    locked: l('Locked', 'Bloqueado', 'Naka-lock'),
    scheduled: l('Scheduled', 'Programado', 'Nakatakda'),
    review: l('Check time', 'Revisar', 'Suriin'),
  })[key];
export const payLabel = (l: Copy, paid: boolean) =>
  paid ? l('Paid', 'Pagado', 'Bayad') : l('Unpaid', 'No pagado', 'Hindi bayad');
export const clockMinutes = (n: number | null) => {
  if (n === null) return '—';
  const abs = Math.round(Math.abs(n));
  return (n < 0 && abs ? '−' : '') + Math.floor(abs / 60) + ':' + String(abs % 60).padStart(2, '0');
};
