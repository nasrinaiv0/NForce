import type { Activity, HourRow, MinuteKey } from '@/data/hourLedger';
import type { Copy } from './copy';

export function activityName(l: Copy, activity: Activity) {
  const label: Record<Activity, string> = {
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
  return label[activity];
}
export function hourName(l: Copy, key: MinuteKey) {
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
  return key in names ? names[key as keyof typeof names] : activityName(l, key as Activity);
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
