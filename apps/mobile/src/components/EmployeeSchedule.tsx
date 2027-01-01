import { addDays,isDateKey,localDateKey,type DateKey,type UserId } from '@nforce/core';
import { useRef, useState } from 'react';
import { View } from 'react-native';

import { useCopy } from '@/i18n/copy';
import { validSchedule,validEffectiveDay,mealDuration } from '@/data/personnel';
import { usePublishSchedule } from '@/data/queries';
import type { WeeklySchedule } from '@/data/types';
import { haptics } from '@/design/haptics';
import { useTheme } from '@/design/theme';
import { useI18n } from '@/i18n';
import { AuthField } from './AuthLayout';
import { Button } from './Button';
import { Icon } from './Icon';
import { Card } from './Surface';
import { Text } from './Text';
import { Touchable } from './Touchable';

export function EmployeeSchedule({
  id,
  current,
  zone,
  onClose,
}: {
  id: UserId;
  current: WeeklySchedule;
  zone: string;
  onClose: (published: boolean) => void;
}) {
  const i18n = useI18n();
  const t = useTheme();
  const publish = usePublishSchedule();
  const l=useCopy();
  const today=localDateKey(new Date(),zone);
  const earliest=current.effectiveFrom&&current.effectiveFrom>today?current.effectiveFrom:addDays(today,1);
  const [pattern, setPattern] = useState(current);
  const [effective,setDate]=useState<string>(earliest);
  const [meal,setMeal]=useState<string>(current.mealStart??'');
  const [minutes,setMinutes]=useState(String(mealDuration(current)));
  const proposed:WeeklySchedule={...pattern,mealMinutes:/^\d{1,3}$/.test(minutes)?Number(minutes):NaN,
    mealStart:meal||undefined, effectiveFrom:isDateKey(effective)?effective:undefined};
  const saving = useRef(false);
  const validDate=isDateKey(effective)&&validEffectiveDay(effective,today,current.effectiveFrom);
  const valid = validDate&&validSchedule(proposed);
  const changed =
    proposed.mealStart!==current.mealStart ||
    proposed.mealMinutes!==mealDuration(current) ||
    pattern.start !== current.start ||
    pattern.end !== current.end ||
    [...pattern.restDays].sort().join() !== [...current.restDays].sort().join();
  const save = () => {
    if (saving.current || publish.isPending || !valid || !changed) return;
    saving.current = true;
    publish.mutate(
      { id, pattern:proposed },
      {
        onSuccess: () => {
          haptics.success();
          onClose(true);
        },
        onError: () => {
          saving.current = false;
          haptics.error();
        },
      },
    );
  };
  return (
    <Card style={{ gap: t.space.md }}>
      <Text variant="headline" accessibilityRole="header">
        {i18n.t('people.schedule.edit')}
      </Text>
      <Text variant="footnote" color="textSecondary">
        {i18n.t('people.schedule.help', { zone })}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space.md }}>
        {(['start', 'end'] as const).map((key) => (
          <View key={key} style={{ flexGrow: 1, flexBasis: 112 }}>
            <AuthField
              label={i18n.t(`people.schedule.${key}`)}
              value={pattern[key]}
              autoCorrect={false}
              autoCapitalize="none"
              maxLength={5}
              autoComplete="off"
              editable={!publish.isPending}
              onChangeText={(v) => setPattern({ ...pattern, [key]: v })}
            />
          </View>
        ))}
      </View>
      <View style={{flexDirection:'row',flexWrap:'wrap',gap:t.space.md}}>
        <View style={{flexGrow:1,flexBasis:138}}>
          <AuthField label={l('Effective from','Vigente desde','Magsisimula sa')} placeholder="YYYY-MM-DD" maxLength={10}
            value={effective} onChangeText={setDate} editable={!publish.isPending} autoComplete="off"/>
        </View>
        <View style={{flexGrow:1,flexBasis:126}}>
          <AuthField label={l('Lunch starts','Inicio del almuerzo','Oras ng tanghalian')} placeholder="HH:MM" maxLength={5}
            value={meal} onChangeText={setMeal} editable={!publish.isPending} autoComplete="off"/>
        </View>
        <View style={{flexGrow:1,flexBasis:116}}>
          <AuthField label={l('Lunch minutes','Minutos de almuerzo','Minuto ng tanghalian')} keyboardType="number-pad" maxLength={3}
            value={minutes} onChangeText={setMinutes} editable={!publish.isPending} autoComplete="off"/>
        </View>
      </View>
      <Text variant="footnote" color="textSecondary">
        {l('Earliest date','Primera fecha','Pinakamaagang petsa')} · {earliest}. {l('Leave the lunch start blank to use mid-shift. Enter 0 minutes for no lunch.','Deje la hora vacía para usar la mitad del turno. Use 0 minutos si no hay almuerzo.','Iwanang blangko para gamitin ang gitna ng shift. Ilagay ang 0 kung walang tanghalian.')}
      </Text>
      {valid && pattern.start > pattern.end && (
        <Text variant="footnote" color="textSecondary" accessibilityLiveRegion="polite">
          {i18n.t('people.schedule.overnight')}
        </Text>
      )}
      <Text variant="footnote" weight="600">
        {i18n.t('people.restDays')}
      </Text>
      <View style={{ flexDirection: 'row', gap: t.space.xs, flexWrap: 'wrap' }}>
        {[1, 2, 3, 4, 5, 6, 7].map((day) => {
          const checked = pattern.restDays.includes(day);
          const date = `2024-01-0${day}` as DateKey;
          return (
            <Touchable
              key={day}
              accessibilityRole="checkbox"
              accessibilityState={{ checked }}
              disabled={publish.isPending}
              accessibilityLabel={i18n.date(date, { weekday: 'long' })}
              feedback="highlight"
              style={{
                minHeight: t.minTouch,
                minWidth: t.minTouch,
                borderRadius: t.shape.control,
                paddingHorizontal: t.space.sm,
                alignItems: 'center',
                justifyContent: 'center',
                gap: t.space.xs,
                flexDirection: 'row',
                backgroundColor: checked ? t.colors.primaryContainer : t.colors.fill,
              }}
              onPress={() =>
                setPattern({ ...pattern, restDays: checked ? pattern.restDays.filter((n) => n !== day) : [...pattern.restDays, day] })
              }
            >
              <Icon
                name={checked ? 'checkCircle' : 'circle'}
                size={14}
                color={checked ? t.colors.onPrimaryContainer : t.colors.textSecondary}
              />
              <Text variant="footnote" color={checked ? 'onPrimaryContainer' : 'text'}>
                {i18n.date(date, { weekday: 'short' })}
              </Text>
            </Touchable>
          );
        })}
      </View>
      {(!valid || publish.isError) && (
        <Text variant="footnote" color="danger" accessibilityRole="alert">
          {!validDate ? l('Choose a future date within 366 days, on or after the latest pattern.','Elija una fecha futura dentro de 366 días desde el último patrón o después.','Pumili ng petsa sa loob ng 366 araw, mula sa pinakahuling iskedyul.') :
      !valid ? l('Check the shift and rest days. Allow 0–180 minutes for lunch, entirely within the shift.','Revise el turno y los descansos. El almuerzo debe durar de 0 a 180 minutos dentro del turno.','Suriin ang shift at pahinga. Ang tanghalian ay 0–180 minuto sa loob ng shift.') :
      i18n.t('people.schedule.failed')}
        </Text>
      )}
      <Button title={i18n.t('people.schedule.publish')} disabled={!valid || !changed} loading={publish.isPending} onPress={save} />
      <Button title={i18n.t('common.cancel')} variant="plain" disabled={publish.isPending} onPress={() => onClose(false)} />
    </Card>
  );
}
