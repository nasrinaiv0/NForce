import type { DateKey, UserId } from '@nforce/core';
import { useRef, useState } from 'react';
import { View } from 'react-native';

import { validSchedule } from '@/data/personnel';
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
  const [pattern, setPattern] = useState(current);
  const saving = useRef(false);
  const valid = validSchedule(pattern);
  const changed =
    pattern.start !== current.start ||
    pattern.end !== current.end ||
    [...pattern.restDays].sort().join() !== [...current.restDays].sort().join();
  const save = () => {
    if (saving.current || publish.isPending || !valid || !changed) return;
    saving.current = true;
    publish.mutate(
      { id, pattern },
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
          {i18n.t(valid ? 'people.schedule.failed' : 'people.schedule.invalid')}
        </Text>
      )}
      <Button title={i18n.t('people.schedule.publish')} disabled={!valid || !changed} loading={publish.isPending} onPress={save} />
      <Button title={i18n.t('common.cancel')} variant="plain" disabled={publish.isPending} onPress={() => onClose(false)} />
    </Card>
  );
}
